#!/usr/bin/env node
// Keeps every vendored copy of connector-kit identical to packages/connector-kit/src.
//
//   node packages/connector-kit/scripts/vendor.mjs          copy the kit into every app
//   node packages/connector-kit/scripts/vendor.mjs --check  exit 1 when a copy differs
//   node packages/connector-kit/scripts/vendor.mjs --manifest            print version, per-file sha256 and a digest
//   node packages/connector-kit/scripts/vendor.mjs --to <dir>            vendor into your own project
//   node packages/connector-kit/scripts/vendor.mjs --to <dir> --pin      vendor + write PIN.json (commit, kitVersion, sha256s)
//   node packages/connector-kit/scripts/vendor.mjs --to <dir> --pin --check  exit 1 if files or PIN.json differ
//   node packages/connector-kit/scripts/vendor.mjs --to <dir> --adopt    also overwrite an old, manifest-less kit copy
//   node packages/connector-kit/scripts/vendor.mjs --to <dir> --check    exit 1 when <dir> differs
//   (npm run vendor / npm run vendor:check at the repo root wrap the first two)
//
// An app is any directory directly under apps/private/recipes or apps/private/examples
// that has a package.json. Its copy lives at <app>/vendor/connector-kit/.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const KIT_SRC = join(ROOT, 'packages/connector-kit/src');
const APP_PARENTS = ['apps/private/recipes', 'apps/private/examples'];
export const VENDOR_DIR = 'vendor/connector-kit';
export const MANIFEST_NAME = '.connector-kit-manifest.json';
export const PIN_NAME = 'PIN.json';

export function vendorTargets(root = ROOT) {
  return APP_PARENTS.flatMap((parent) => {
    const dir = join(root, parent);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .map((name) => join(dir, name))
      .filter((app) => statSync(app).isDirectory() && existsSync(join(app, 'package.json')))
      .map((app) => join(app, VENDOR_DIR));
  });
}

/** Walk `dir` using lstatSync (never following symlinks), returning POSIX-normalized relative paths. */
function walkEntries(dir, prefix = '') {
  const files = [];
  const dirs = [];
  const symlinks = [];
  if (!existsSync(dir)) return { files, dirs, symlinks };
  for (const name of readdirSync(dir).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const full = join(dir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      symlinks.push(rel);
    } else if (stat.isDirectory()) {
      dirs.push(rel);
      const nested = walkEntries(full, rel);
      files.push(...nested.files);
      dirs.push(...nested.dirs);
      symlinks.push(...nested.symlinks);
    } else if (stat.isFile()) {
      files.push(rel);
    } else {
      symlinks.push(rel);
    }
  }
  return { files: files.sort(), dirs: dirs.sort(), symlinks: symlinks.sort() };
}

function listFiles(dir) {
  return walkEntries(dir).files;
}

/** Human-readable differences between the kit source and one vendored copy; empty when identical. */
export function diffCopy(copyDir, srcDir = KIT_SRC) {
  const srcWalk = walkEntries(srcDir);
  if (srcWalk.symlinks.length > 0) {
    return srcWalk.symlinks.map((s) => `symlink ${s}`);
  }
  const copyWalk = walkEntries(copyDir);
  const want = srcWalk.files;
  const have = copyWalk.files.filter((f) => f !== MANIFEST_NAME);
  const problems = [];
  for (const s of copyWalk.symlinks) problems.push(`symlink ${s}`);
  for (const f of want) {
    if (!have.includes(f)) problems.push(`missing ${f}`);
    else if (!readFileSync(join(srcDir, f)).equals(readFileSync(join(copyDir, f)))) problems.push(`differs ${f}`);
  }
  for (const f of have) if (!want.includes(f)) problems.push(`extra ${f}`);
  problems.push(...manifestProblems(copyDir, srcDir, want));
  return problems;
}

/** A manifest, when present, must be a regular, parseable file whose hashes are the current kit's. */
function manifestProblems(copyDir, srcDir, want) {
  const path = join(copyDir, MANIFEST_NAME);
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return []; // a copy without a manifest is a legacy copy, not a drifted one
  }
  if (!stat.isFile()) return [`invalid ${MANIFEST_NAME}: not a regular file`];
  let files;
  try {
    files = JSON.parse(readFileSync(path, 'utf8')).files;
  } catch {
    return [`invalid ${MANIFEST_NAME}: not valid JSON`];
  }
  if (files === null || typeof files !== 'object' || Array.isArray(files)) return [`invalid ${MANIFEST_NAME}: no files map`];
  const expected = Object.fromEntries(want.map((f) => [f, sha256(readFileSync(join(srcDir, f)))]));
  return JSON.stringify(Object.entries(files).sort()) === JSON.stringify(Object.entries(expected).sort())
    ? []
    : [`mismatch ${MANIFEST_NAME}: hashes differ from the kit`];
}

/**
 * Manifest of the kit source: every file with its sha256 and size, plus one digest over all of them.
 * Record it in a vendoring project to prove which kit version it holds (`--manifest` prints it).
 */
export function kitManifest(srcDir = KIT_SRC) {
  const files = Object.fromEntries(
    listFiles(srcDir).map((f) => {
      const bytes = readFileSync(join(srcDir, f));
      return [f, { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }];
    }),
  );
  const digest = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const { version } = JSON.parse(readFileSync(join(srcDir, '..', 'package.json'), 'utf8'));
  return { kit: 'storefront-connector-kit', version, digest, files };
}

/** `path` with symlinks resolved through its nearest existing ancestor (the path itself may not exist yet). */
function canonical(path) {
  const abs = resolve(path);
  const tail = [];
  let head = abs;
  while (!existsSync(head)) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  return join(realpathSync(head), ...tail);
}

/**
 * Refuse a destination vendoring could damage. Vendoring never deletes anything: it writes the kit's
 * own files over the destination. So the destination must not be the kit source, an ancestor or
 * descendant of it (compared after resolving symlinks), nor hold ANY symlink or file/directory
 * outside the kit's own tree.
 * An empty, missing or existing kit-only copy (older versions of the same files) is accepted.
 */
export function assertVendorTarget(target, srcDir = KIT_SRC, { adopt = false, pin = false } = {}) {
  const src = canonical(srcDir);
  const dest = canonical(target);
  if (dest === src || src.startsWith(dest + sep) || dest.startsWith(src + sep)) {
    throw new Error(`refusing to vendor into ${target}: it is, contains or is inside the kit source`);
  }
  if (!existsSync(dest)) return;
  if (!lstatSync(dest).isDirectory()) throw new Error(`refusing to vendor into ${target}: not a directory`);

  const srcWalk = walkEntries(srcDir);
  const knownFiles = new Set(srcWalk.files);
  const knownDirs = new Set(srcWalk.dirs);

  const metaName = pin ? PIN_NAME : MANIFEST_NAME;
  const metaPath = join(dest, metaName);
  if (existsSync(metaPath) && !lstatSync(metaPath).isFile()) {
    throw new Error(`refusing to vendor into ${target}: ${metaName} is not a regular file`);
  }

  const destWalk = walkEntries(dest);
  if (destWalk.symlinks.length > 0) {
    throw new Error(`refusing to replace ${target}: it holds ${destWalk.symlinks.slice(0, 3).join(', ')}, which is not part of connector-kit; pass an empty or kit-only directory`);
  }
  const prior = pin ? readPinFiles(dest) : readManifest(dest);
  const strangerDirs = destWalk.dirs.filter((d) => !knownDirs.has(d));
  const destFiles = destWalk.files.filter((f) => f !== metaName && (!pin || f !== MANIFEST_NAME));
  const strangerFiles = destFiles.filter((f) => !knownFiles.has(f) && !(pin && Object.hasOwn(prior, f)));
  const strangers = [...strangerDirs, ...strangerFiles];
  if (strangers.length > 0) {
    throw new Error(`refusing to replace ${target}: it holds ${strangers.slice(0, 3).join(', ')}, which is not part of connector-kit; pass an empty or kit-only directory`);
  }

  const unowned = destFiles.filter((rel) => {
    const have = sha256(readFileSync(join(dest, rel)));
    const priorHash = Object.hasOwn(prior, rel) ? prior[rel] : undefined;
    if (!knownFiles.has(rel)) return priorHash !== have;
    return have !== sha256(readFileSync(join(srcDir, rel))) && priorHash !== have;
  });
  if (unowned.length > 0 && !adopt) {
    throw new Error(`refusing to overwrite ${target}: ${unowned.slice(0, 3).join(', ')} is not provably a connector-kit file (no matching ${pin ? 'PIN.json' : 'manifest'} entry); move it away, or pass --adopt if this directory is an old kit copy`);
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readManifest(dir) {
  try {
    const files = JSON.parse(readFileSync(join(dir, MANIFEST_NAME), 'utf8')).files;
    return files && typeof files === 'object' && !Array.isArray(files) ? files : Object.create(null);
  } catch {
    return Object.create(null);
  }
}

function readPinFiles(dir) {
  try {
    const files = JSON.parse(readFileSync(join(dir, PIN_NAME), 'utf8')).files;
    return files && typeof files === 'object' && !Array.isArray(files) ? files : Object.create(null);
  } catch {
    return Object.create(null);
  }
}

function readContractApiVersion(root = ROOT) {
  const openapiPath = join(root, 'apps/private/contract/openapi.yaml');
  if (!existsSync(openapiPath)) return null;
  const raw = readFileSync(openapiPath, 'utf8');
  const match = /x-tot-api-versioning:[\s\S]*?\n\s*currentStable:\s*['"]?(\d{4}-\d{2}-\d{2})['"]?/m.exec(raw);
  return match ? match[1] : null;
}

export function resolvePinCommit(root = ROOT, srcDir = KIT_SRC) {
  const relSrc = relative(root, srcDir);
  const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain', '--', relSrc], { encoding: 'utf8' }).trim();
  if (dirty) {
    throw new Error(`refusing to write ${PIN_NAME}: ${relSrc} has uncommitted changes`);
  }
  return execFileSync('git', ['-C', root, 'log', '-n', '1', '--format=%H', '--', relSrc], { encoding: 'utf8' }).trim();
}

export function diffPinnedCopy(copyDir, srcDir = KIT_SRC, { commit = null } = {}) {
  const srcWalk = walkEntries(srcDir);
  if (srcWalk.symlinks.length > 0) return srcWalk.symlinks.map((s) => `symlink ${s}`);
  const copyWalk = walkEntries(copyDir);
  const want = srcWalk.files;
  const have = copyWalk.files.filter((f) => f !== PIN_NAME);
  const problems = [];
  for (const s of copyWalk.symlinks) problems.push(`symlink ${s}`);
  for (const f of want) {
    if (!have.includes(f)) problems.push(`missing ${f}`);
    else if (!readFileSync(join(srcDir, f)).equals(readFileSync(join(copyDir, f)))) problems.push(`differs ${f}`);
  }
  for (const f of have) if (!want.includes(f)) problems.push(`extra ${f}`);

  const pinPath = join(copyDir, PIN_NAME);
  let pin;
  try {
    if (!lstatSync(pinPath).isFile()) return [...problems, `invalid ${PIN_NAME}: not a regular file`];
    pin = JSON.parse(readFileSync(pinPath, 'utf8'));
  } catch {
    return [...problems, `invalid ${PIN_NAME}: missing or unreadable JSON`];
  }
  const { version } = JSON.parse(readFileSync(join(srcDir, '..', 'package.json'), 'utf8'));
  if (pin.kitVersion !== version) problems.push(`mismatch ${PIN_NAME}: kitVersion ${pin.kitVersion} !== ${version}`);
  if (commit && pin.commit !== commit) problems.push(`mismatch ${PIN_NAME}: commit ${pin.commit} !== ${commit}`);
  const expected = Object.fromEntries(want.map((f) => [f, sha256(readFileSync(join(srcDir, f)))]));
  if (JSON.stringify(Object.entries(pin.files ?? {}).sort()) !== JSON.stringify(Object.entries(expected).sort())) {
    problems.push(`mismatch ${PIN_NAME}: file hashes differ from kit`);
  }
  return problems;
}

/**
 * Write the kit into a directory that is empty, missing or a provable kit copy, then record each
 * file's sha256 in the manifest (or PIN.json when `pin: true`) so a later upgrade can prove ownership.
 */
export function vendorTo(dir, srcDir = KIT_SRC, options = {}) {
  const target = canonical(dir);
  assertVendorTarget(target, srcDir, options);
  const priorPinFiles = options.pin ? readPinFiles(target) : Object.create(null);
  const commit = options.pin ? (options.commit ?? resolvePinCommit(options.root ?? ROOT, srcDir)) : null;
  mkdirSync(target, { recursive: true });
  cpSync(srcDir, target, { recursive: true, force: true });
  const currentFiles = listFiles(srcDir);
  const currentSet = new Set(currentFiles);
  const files = Object.fromEntries(currentFiles.map((f) => [f, sha256(readFileSync(join(srcDir, f)))]));
  if (options.pin) {
    // Remove only retired kit files proven owned by the prior PIN.json.
    for (const rel of Object.keys(priorPinFiles)) {
      if (!currentSet.has(rel) && existsSync(join(target, rel))) unlinkSync(join(target, rel));
    }
    if (existsSync(join(target, MANIFEST_NAME)) && lstatSync(join(target, MANIFEST_NAME)).isFile()) {
      unlinkSync(join(target, MANIFEST_NAME));
    }
    const { version } = JSON.parse(readFileSync(join(srcDir, '..', 'package.json'), 'utf8'));
    const apiVersion = options.apiVersion ?? readContractApiVersion(options.root ?? ROOT);
    const pinBody = {
      source: 'tokenoftrust/storefront-devkit',
      path: 'packages/connector-kit/src',
      commit,
      kitVersion: version,
      ...(apiVersion ? { apiVersion } : {}),
      files,
    };
    const staging = join(target, `${PIN_NAME}.tmp-${process.pid}`);
    writeFileSync(staging, `${JSON.stringify(pinBody, null, 2)}\n`, { flag: 'wx' });
    renameSync(staging, join(target, PIN_NAME));
    return target;
  }
  // write beside, then rename over: rename replaces the directory entry itself and never follows a link
  const staging = join(target, `${MANIFEST_NAME}.tmp-${process.pid}`);
  writeFileSync(staging, `${JSON.stringify({ kit: 'storefront-connector-kit', files }, null, 2)}\n`, { flag: 'wx' });
  renameSync(staging, join(target, MANIFEST_NAME));
  return target;
}

/**
 * Verify KIT_VERSION in src/index.js and every app's PIN.json `kitVersion` stay in lockstep
 * with packages/connector-kit/package.json so a kit bump can never leave stale pins behind.
 */
export function pinParityProblems(root = ROOT, srcDir = KIT_SRC) {
  const problems = [];
  const pkgPath = join(srcDir, '..', 'package.json');
  let expectedVersion = null;
  if (existsSync(pkgPath)) {
    try {
      expectedVersion = JSON.parse(readFileSync(pkgPath, 'utf8')).version ?? null;
    } catch {
      return [`invalid ${relative(root, pkgPath)}: not valid JSON`];
    }
  }
  if (typeof expectedVersion !== 'string' || !expectedVersion.trim()) {
    return [`invalid ${relative(root, pkgPath)}: missing version`];
  }

  const indexPath = join(srcDir, 'index.js');
  if (existsSync(indexPath)) {
    const match = /export\s+const\s+KIT_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(readFileSync(indexPath, 'utf8'));
    if (!match || match[1] !== expectedVersion) {
      problems.push(
        `${relative(root, indexPath)}: KIT_VERSION (${match ? match[1] : 'missing'}) differs from package.json (${expectedVersion})`,
      );
    }
  }

  for (const copy of vendorTargets(root)) {
    const appDir = dirname(dirname(copy));
    const pinPath = join(appDir, 'PIN.json');
    if (!existsSync(pinPath)) continue;
    try {
      const pin = JSON.parse(readFileSync(pinPath, 'utf8'));
      if (typeof pin?.kitVersion === 'string' && pin.kitVersion !== expectedVersion) {
        problems.push(
          `${relative(root, pinPath)}: kitVersion (${pin.kitVersion}) differs from connector-kit (${expectedVersion})`,
        );
      }
    } catch {
      problems.push(`${relative(root, pinPath)}: invalid JSON`);
    }
  }
  return problems;
}

export function checkAll(root = ROOT, srcDir = KIT_SRC) {
  return [
    ...vendorTargets(root).flatMap((copy) => diffCopy(copy, srcDir).map((p) => `${relative(root, copy)}: ${p}`)),
    ...pinParityProblems(root, srcDir),
  ];
}

/** Same provenance rules as --to: a locally edited copy is refused unless the caller passes adopt. */
export function syncAll(root = ROOT, options = {}) {
  const targets = vendorTargets(root);
  for (const copy of targets) assertVendorTarget(canonical(copy), KIT_SRC, options);
  for (const copy of targets) vendorTo(copy, KIT_SRC, options);
  return targets;
}

function parseCliArgs(args) {
  let to;
  let check = false;
  let manifest = false;
  let adopt = false;
  let pin = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--check') check = true;
    else if (arg === '--manifest') manifest = true;
    else if (arg === '--adopt') adopt = true;
    else if (arg === '--pin') pin = true;
    else if (arg === '--to') {
      const next = args[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--to needs a directory');
      to = next;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { to, check, manifest, adopt, pin };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (opts.manifest) {
    console.log(JSON.stringify(kitManifest(), null, 2));
  } else if (opts.to && opts.check && opts.pin) {
    let commit = null;
    try { commit = resolvePinCommit(); } catch (err) { console.error(err.message); process.exit(2); }
    const problems = diffPinnedCopy(resolve(opts.to), KIT_SRC, { commit });
    if (problems.length > 0) {
      console.error(`${opts.to} differs from pinned connector-kit (${commit.slice(0, 12)}):\n${problems.map((p) => `  ${p}`).join('\n')}`);
      console.error(`run: node packages/connector-kit/scripts/vendor.mjs --to ${opts.to} --pin`);
      process.exit(1);
    }
    console.log(`${opts.to} matches pinned connector-kit ${kitManifest().version} (${commit.slice(0, 12)})`);
  } else if (opts.to && opts.check) {
    const problems = diffCopy(resolve(opts.to));
    if (problems.length > 0) {
      console.error(`${opts.to} differs from packages/connector-kit/src:\n${problems.map((p) => `  ${p}`).join('\n')}`);
      console.error(`run: node packages/connector-kit/scripts/vendor.mjs --to ${opts.to}`);
      process.exit(1);
    }
    console.log(`${opts.to} matches connector-kit ${kitManifest().version}`);
  } else if (opts.to) {
    try {
      console.log(`vendored connector-kit ${kitManifest().version} into ${vendorTo(opts.to, KIT_SRC, { adopt: opts.adopt, pin: opts.pin })}`);
    } catch (err) {
      console.error(err.message);
      process.exit(2);
    }
  } else if (opts.check) {
    const problems = checkAll();
    if (problems.length > 0) {
      console.error(`vendored connector-kit differs from packages/connector-kit/src:\n${problems.map((p) => `  ${p}`).join('\n')}`);
      console.error('run: node packages/connector-kit/scripts/vendor.mjs');
      process.exit(1);
    }
    console.log(`vendored connector-kit is in sync (${vendorTargets().length} apps)`);
  } else {
    try {
      for (const t of syncAll(ROOT, { adopt: opts.adopt })) console.log(`vendored ${relative(ROOT, t)}`);
    } catch (err) {
      console.error(err.message);
      process.exit(2);
    }
  }
}
