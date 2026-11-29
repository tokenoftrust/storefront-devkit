#!/usr/bin/env node
// Keeps every vendored copy of connector-kit identical to packages/connector-kit/src.
//
//   node packages/connector-kit/scripts/vendor.mjs          copy the kit into every app
//   node packages/connector-kit/scripts/vendor.mjs --check  exit 1 when a copy differs
//   node packages/connector-kit/scripts/vendor.mjs --manifest            print version, per-file sha256 and a digest
//   node packages/connector-kit/scripts/vendor.mjs --to <dir>            vendor into your own project
//   node packages/connector-kit/scripts/vendor.mjs --to <dir> --check    exit 1 when <dir> differs
//   (npm run vendor / npm run vendor:check at the repo root wrap the first two)
//
// An app is any directory directly under apps/private/recipes or apps/private/examples
// that has a package.json. Its copy lives at <app>/vendor/connector-kit/.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const KIT_SRC = join(ROOT, 'packages/connector-kit/src');
const APP_PARENTS = ['apps/private/recipes', 'apps/private/examples'];
export const VENDOR_DIR = 'vendor/connector-kit';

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

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).filter((p) => statSync(join(dir, p)).isFile()).sort();
}

/** Human-readable differences between the kit source and one vendored copy; empty when identical. */
export function diffCopy(copyDir, srcDir = KIT_SRC) {
  const want = listFiles(srcDir);
  const have = listFiles(copyDir);
  const problems = [];
  for (const f of want) {
    if (!have.includes(f)) problems.push(`missing ${f}`);
    else if (!readFileSync(join(srcDir, f)).equals(readFileSync(join(copyDir, f)))) problems.push(`differs ${f}`);
  }
  for (const f of have) if (!want.includes(f)) problems.push(`extra ${f}`);
  return problems;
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

const KIT_FILE = /\.(js|d\.ts)$/;

/**
 * Refuse a destination that vendoring must never replace: the kit source itself, any ancestor or
 * descendant of it, or a non-empty directory that is not shaped like a kit copy (only flat .js and
 * .d.ts files). Replacing a mistaken `--to .` or `--to ~/project` would otherwise delete real files.
 */
export function assertVendorTarget(target, srcDir = KIT_SRC) {
  const src = resolve(srcDir);
  if (target === src || src.startsWith(target + sep) || target.startsWith(src + sep)) {
    throw new Error(`refusing to vendor into ${target}: it is, contains or is inside the kit source`);
  }
  if (!existsSync(target)) return;
  if (!statSync(target).isDirectory()) throw new Error(`refusing to vendor into ${target}: not a directory`);
  const strangers = readdirSync(target, { withFileTypes: true }).filter((e) => !(e.isFile() && KIT_FILE.test(e.name)));
  if (strangers.length > 0) {
    throw new Error(`refusing to replace ${target}: it holds files that are not a connector-kit copy (${strangers.map((e) => e.name).slice(0, 3).join(', ')}); pass an empty or kit-only directory`);
  }
}

/** Copy the kit into a directory (replacing an existing kit copy), e.g. your project's vendor/connector-kit. */
export function vendorTo(dir, srcDir = KIT_SRC) {
  const target = resolve(dir);
  assertVendorTarget(target, srcDir);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(srcDir, target, { recursive: true });
  return target;
}

export function checkAll(root = ROOT) {
  return vendorTargets(root).flatMap((copy) => diffCopy(copy).map((p) => `${relative(root, copy)}: ${p}`));
}

export function syncAll(root = ROOT) {
  const targets = vendorTargets(root);
  for (const copy of targets) vendorTo(copy);
  return targets;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const toIndex = args.indexOf('--to');
  const to = toIndex >= 0 ? args[toIndex + 1] : undefined;
  if (toIndex >= 0 && !to) {
    console.error('--to needs a directory');
    process.exit(2);
  }
  if (args.includes('--manifest')) {
    console.log(JSON.stringify(kitManifest(), null, 2));
  } else if (to && args.includes('--check')) {
    const problems = diffCopy(resolve(to));
    if (problems.length > 0) {
      console.error(`${to} differs from packages/connector-kit/src:\n${problems.map((p) => `  ${p}`).join('\n')}`);
      console.error(`run: node packages/connector-kit/scripts/vendor.mjs --to ${to}`);
      process.exit(1);
    }
    console.log(`${to} matches connector-kit ${kitManifest().version}`);
  } else if (to) {
    try {
      console.log(`vendored connector-kit ${kitManifest().version} into ${vendorTo(to)}`);
    } catch (err) {
      console.error(err.message);
      process.exit(2);
    }
  } else if (args.includes('--check')) {
    const problems = checkAll();
    if (problems.length > 0) {
      console.error(`vendored connector-kit differs from packages/connector-kit/src:\n${problems.map((p) => `  ${p}`).join('\n')}`);
      console.error('run: node packages/connector-kit/scripts/vendor.mjs');
      process.exit(1);
    }
    console.log(`vendored connector-kit is in sync (${vendorTargets().length} apps)`);
  } else {
    for (const t of syncAll()) console.log(`vendored ${relative(ROOT, t)}`);
  }
}
