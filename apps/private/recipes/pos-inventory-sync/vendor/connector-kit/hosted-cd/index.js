// Edge-safe helpers for Token of Trust hosted-app continuous delivery (CD).
// Zero Node built-ins: Web Crypto, TextDecoder, and ../encoding.js only.

import { hex, sha256, utf8 } from '../encoding.js';

export const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
export const COMPATIBILITY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DO_BINDING_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const DO_CLASS_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const MIGRATION_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const ENTRY_PATH_RE = /^[A-Za-z0-9._/-]{1,200}$/;

const ALLOWED_ROOT_ARTIFACT_FILES = new Set(['tot-app.json', 'infra-descriptor.json']);
const ALLOWED_BUNDLE_DIRS = new Set(['worker', 'dist']);

export const ALLOWED_BUNDLE_EXTENSIONS = Object.freeze([
  '.mjs',
  '.js',
  '.cjs',
  '.wasm',
  '.json',
  '.txt',
  '.bin',
  '.html',
  '.css',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ico',
  '.map',
]);
const ALLOWED_BUNDLE_EXTENSIONS_SET = new Set(ALLOWED_BUNDLE_EXTENSIONS);
const ALLOWED_ENTRY_EXTENSIONS = new Set(['.mjs', '.js', '.cjs']);

export const FORBIDDEN_ARTIFACT_BASENAMES = Object.freeze([
  'wrangler.toml',
  'wrangler.json',
  'wrangler.jsonc',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'tsconfig.json',
  'makefile',
  'dockerfile',
]);
const FORBIDDEN_ARTIFACT_BASENAMES_SET = new Set(FORBIDDEN_ARTIFACT_BASENAMES);

/**
 * Top-level Wrangler resource, routing, and build/naming keys that a hosted-app
 * `infra-descriptor.json` may never declare.
 */
export const FORBIDDEN_INFRA_KEYS = Object.freeze([
  'd1_databases',
  'kv_namespaces',
  'r2_buckets',
  'queues',
  'services',
  'routes',
  'route',
  'custom_domains',
  'zone_id',
  'analytics_engine_datasets',
  'hyperdrive',
  'vectorize',
  'ai',
  'browser',
  'dispatch_namespaces',
  'mtls_certificates',
  'send_email',
  'unsafe',
  'tail_consumers',
  'logpush',
  'env',
  'triggers',
  'assets',
  'site',
  'vars',
  'account_id',
  'observability',
  'version_metadata',
  'build',
  'name',
]);

const ALLOWED_DESCRIPTOR_KEYS = new Set([
  'main',
  'compatibility_date',
  'compatibility_flags',
  'workers_dev',
  'durable_objects',
  'migrations',
]);

const COMPATIBILITY_FLAG_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RESERVED_PLATFORM_BINDINGS = new Set(['APP_USAGE_ANALYTICS', 'CF_VERSION_METADATA']);
const RESERVED_PLATFORM_PREFIXES = [/^storefront(?:[-_]|$)/i, /^tot[-_]storefront(?:[-_]|$)/i];
const RESERVED_DO_BINDING_SUFFIX_RE = /_DB$/i;
const ALLOWED_MIGRATION_KEYS = new Set([
  'tag',
  'new_sqlite_classes',
  'new_classes',
  'deleted_classes',
  'renamed_classes',
]);

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function createHostedCdError(code, message) {
  const err = new Error(`[${code}] ${message}`);
  err.code = code;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isReservedPlatformName(value) {
  return RESERVED_PLATFORM_PREFIXES.some((re) => re.test(value));
}

function canonicalizeInner(value, seen) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw createHostedCdError('non_canonical_value', 'Non-finite numbers cannot be canonically serialized');
    }
    return JSON.stringify(value);
  }
  if (t === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw createHostedCdError('non_canonical_value', 'Cyclic structure cannot be canonically serialized');
    }
    seen.add(value);
    try {
      const items = [];
      for (let i = 0; i < value.length; i += 1) {
        items.push(canonicalizeInner(value[i], seen));
      }
      return `[${items.join(',')}]`;
    } finally {
      seen.delete(value);
    }
  }
  if (t === 'object') {
    if (seen.has(value)) {
      throw createHostedCdError('non_canonical_value', 'Cyclic structure cannot be canonically serialized');
    }
    seen.add(value);
    try {
      const keys = Object.keys(value).sort();
      const entries = [];
      for (const k of keys) {
        const v = value[k];
        if (v === undefined) continue;
        entries.push(`${JSON.stringify(k)}:${canonicalizeInner(v, seen)}`);
      }
      return `{${entries.join(',')}}`;
    } finally {
      seen.delete(value);
    }
  }
  throw createHostedCdError('non_canonical_value', `Unsupported value type '${t}' in canonical JSON`);
}

/**
 * Deterministic canonical JSON serializer (recursively sorted by UTF-16 code units).
 * Omits `undefined` object properties; refuses array `undefined`, non-finite numbers,
 * unsupported primitive types, top-level `undefined`, and cyclic references.
 */
export function canonicalizeJson(value) {
  return canonicalizeInner(value, new WeakSet());
}

/**
 * Compute deterministic `sha256:<hex>` digest over raw bytes (`Uint8Array`), raw UTF-8
 * string (unquoted), or any canonically serializable JSON value.
 */
export async function computeCanonicalDigest(input) {
  let bytes;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (typeof input === 'string') {
    bytes = utf8(input);
  } else {
    bytes = utf8(canonicalizeJson(input));
  }
  return `sha256:${hex(await sha256(bytes))}`;
}

/**
 * Validate a clean relative POSIX path inside an artifact root.
 */
export function validateRelativeArtifactPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || !ENTRY_PATH_RE.test(relPath)) {
    throw createHostedCdError('invalid_entry_path', `Invalid worker entry path '${String(relPath)}'`);
  }
  if (relPath.startsWith('/') || relPath.includes('\\') || relPath.includes('\0')) {
    throw createHostedCdError('invalid_entry_path', `Worker entry path must be a clean relative POSIX path: '${relPath}'`);
  }
  const segments = relPath.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw createHostedCdError('invalid_entry_path', `Worker entry path contains forbidden traversal segment: '${relPath}'`);
  }
  if (relPath === '..' || relPath.startsWith('../') || relPath.startsWith('..\\')) {
    throw createHostedCdError('invalid_entry_path', `Worker entry path escapes artifact root: '${relPath}'`);
  }
  return relPath;
}

/**
 * Strict deploy-file allowlist for immutable hosted-app artifact entries.
 * Permits only root `tot-app.json`, root `infra-descriptor.json`, and allowlisted
 * bundle files under `worker/` or `dist/`. Refuses dotfiles, dot-directories,
 * Wrangler configs, and package/build sidecars at any depth.
 */
export function validateArtifactFilePath(relPath) {
  const normalized = validateRelativeArtifactPath(relPath);
  const segments = normalized.split('/');

  for (const seg of segments) {
    if (seg.startsWith('.')) {
      throw createHostedCdError(
        'disallowed_artifact_file',
        `Dotfile or dot-directory is forbidden inside artifact: '${normalized}'`,
      );
    }
    if (FORBIDDEN_ARTIFACT_BASENAMES_SET.has(seg.toLowerCase())) {
      throw createHostedCdError(
        'disallowed_artifact_file',
        `Forbidden configuration or sidecar file inside artifact: '${normalized}'`,
      );
    }
  }

  if (segments.length === 1) {
    if (ALLOWED_ROOT_ARTIFACT_FILES.has(normalized)) {
      return { kind: 'metadata', relPath: normalized };
    }
    throw createHostedCdError(
      'disallowed_artifact_file',
      `Unexpected root file inside artifact (only tot-app.json, infra-descriptor.json, worker/**, and dist/** are permitted): '${normalized}'`,
    );
  }

  if (!ALLOWED_BUNDLE_DIRS.has(segments[0])) {
    throw createHostedCdError(
      'disallowed_artifact_file',
      `Artifact file outside allowed bundle directories (worker/, dist/): '${normalized}'`,
    );
  }

  const base = segments[segments.length - 1];
  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx > 0 ? base.slice(dotIdx).toLowerCase() : '';
  if (!ALLOWED_BUNDLE_EXTENSIONS_SET.has(ext)) {
    throw createHostedCdError(
      'disallowed_artifact_file',
      `Disallowed file extension '${ext || '<none>'}' inside artifact bundle: '${normalized}'`,
    );
  }

  return { kind: 'bundle', relPath: normalized };
}

/**
 * Compute all 4 canonical hosted-app release digests from an in-memory iterable of
 * `{ path, bytes }` artifact entries (edge-safe; zero filesystem access).
 */
export async function computeHostedReleaseDigestsFromEntries(entries) {
  if (entries === null || entries === undefined || typeof entries[Symbol.iterator] !== 'function') {
    throw createHostedCdError('invalid_artifact_entries', 'Artifact entries must be an iterable of { path, bytes }');
  }

  const seenPaths = new Set();
  const collected = [];
  let manifestEntry = null;
  let infraEntry = null;
  let bundleCount = 0;

  for (const entry of entries) {
    if (!isPlainObject(entry) || !Object.hasOwn(entry, 'path') || !Object.hasOwn(entry, 'bytes')) {
      throw createHostedCdError('invalid_artifact_entries', 'Each artifact entry must be an object with path and bytes');
    }
    const { kind, relPath } = validateArtifactFilePath(entry.path);
    if (seenPaths.has(relPath)) {
      throw createHostedCdError('duplicate_artifact_file', `Duplicate artifact file path: '${relPath}'`);
    }
    seenPaths.add(relPath);

    let rawBytes;
    if (entry.bytes instanceof Uint8Array) {
      rawBytes = entry.bytes;
    } else if (typeof entry.bytes === 'string') {
      rawBytes = utf8(entry.bytes);
    } else {
      throw createHostedCdError('invalid_artifact_entries', `Artifact entry '${relPath}' bytes must be a Uint8Array or string`);
    }

    const fileHash = hex(await sha256(rawBytes));
    const record = {
      path: relPath,
      size: rawBytes.byteLength,
      sha256: fileHash,
      bytes: rawBytes,
    };
    collected.push(record);
    if (relPath === 'tot-app.json') manifestEntry = record;
    else if (relPath === 'infra-descriptor.json') infraEntry = record;
    else if (kind === 'bundle') bundleCount += 1;
  }

  if (collected.length === 0) {
    throw createHostedCdError('empty_artifact_dir', 'Artifact contains no files');
  }
  if (!manifestEntry) {
    throw createHostedCdError('missing_manifest', 'Artifact must contain tot-app.json');
  }
  if (!infraEntry) {
    throw createHostedCdError('missing_infra_descriptor', 'Artifact must contain infra-descriptor.json');
  }
  if (bundleCount === 0) {
    throw createHostedCdError('missing_bundle_files', 'Artifact must contain at least one bundle file under worker/ or dist/');
  }

  collected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  let manifest;
  try {
    manifest = JSON.parse(utf8Decoder.decode(manifestEntry.bytes));
  } catch (err) {
    throw createHostedCdError(
      'invalid_manifest_json',
      `tot-app.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isPlainObject(manifest)) {
    throw createHostedCdError('invalid_manifest_json', 'tot-app.json must parse to a JSON object');
  }

  let infraDescriptor;
  try {
    infraDescriptor = JSON.parse(utf8Decoder.decode(infraEntry.bytes));
  } catch (err) {
    throw createHostedCdError(
      'invalid_infra_descriptor_json',
      `infra-descriptor.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isPlainObject(infraDescriptor)) {
    throw createHostedCdError('invalid_infra_descriptor_json', 'infra-descriptor.json must parse to a JSON object');
  }

  if (!Array.isArray(manifest.scopes) || !manifest.scopes.every((s) => typeof s === 'string' && s.trim().length > 0)) {
    throw createHostedCdError('invalid_manifest_scopes', 'tot-app.json must declare a scopes array of non-empty strings');
  }
  const normalizedScopes = [...new Set(manifest.scopes.map((s) => s.trim()))].sort();

  const files = collected.map(({ path, size, sha256: fileSha }) => ({ path, size, sha256: fileSha }));
  const [manifestDigest, scopesDigest, infraDigest, snapshotDigest] = await Promise.all([
    computeCanonicalDigest(manifest),
    computeCanonicalDigest(normalizedScopes),
    computeCanonicalDigest(infraDescriptor),
    computeCanonicalDigest(files),
  ]);

  return {
    snapshotDigest,
    manifestDigest,
    scopesDigest,
    infraDigest,
    manifest,
    infraDescriptor,
    normalizedScopes,
    files,
  };
}

/**
 * Inspect an infra descriptor for destructive Durable Object migrations
 * (`deleted_classes` or `renamed_classes`). Catches non-empty arrays and any
 * non-null/non-undefined value (including falsy values like `false`, `""`, `0`).
 */
export function findDestructiveDoMigrations(infraDescriptor) {
  if (!isPlainObject(infraDescriptor)) return [];
  if (!Object.hasOwn(infraDescriptor, 'migrations') || !Array.isArray(infraDescriptor.migrations)) {
    return [];
  }
  const destructiveTags = [];
  for (const entry of infraDescriptor.migrations) {
    if (!isPlainObject(entry)) continue;
    const deleted = Object.hasOwn(entry, 'deleted_classes') ? entry.deleted_classes : undefined;
    const renamed = Object.hasOwn(entry, 'renamed_classes') ? entry.renamed_classes : undefined;
    const hasDeleted = Array.isArray(deleted) ? deleted.length > 0 : deleted !== undefined && deleted !== null;
    const hasRenamed = Array.isArray(renamed) ? renamed.length > 0 : renamed !== undefined && renamed !== null;
    if (hasDeleted || hasRenamed) {
      const tag = Object.hasOwn(entry, 'tag') && typeof entry.tag === 'string' && entry.tag ? entry.tag : '<untagged>';
      destructiveTags.push(tag);
    }
  }
  return destructiveTags;
}

function addAllowlistEntries(targetSet, declaredDo) {
  for (const entry of declaredDo) {
    if (typeof entry === 'string' && entry.trim()) {
      targetSet.add(entry.trim());
    } else if (
      isPlainObject(entry) &&
      Object.hasOwn(entry, 'name') &&
      typeof entry.name === 'string' &&
      entry.name.trim() &&
      Object.hasOwn(entry, 'class_name') &&
      typeof entry.class_name === 'string' &&
      entry.class_name.trim()
    ) {
      targetSet.add(`${entry.name.trim()}:${entry.class_name.trim()}`);
    } else {
      throw createHostedCdError(
        'invalid_manifest_durable_objects',
        'manifest durableObjects entries must be non-empty strings or { name, class_name } objects',
      );
    }
  }
}

function extractDeclaredDoFromManifest(manifest, allowlist) {
  const hasCamel = Object.hasOwn(manifest, 'durableObjects') && manifest.durableObjects !== undefined;
  const hasSnake = Object.hasOwn(manifest, 'durable_objects') && manifest.durable_objects !== undefined;
  const declaredDo = hasCamel ? manifest.durableObjects : hasSnake ? manifest.durable_objects : undefined;
  if (declaredDo === undefined) return;
  if (!Array.isArray(declaredDo)) {
    throw createHostedCdError('invalid_manifest_durable_objects', 'manifest durableObjects must be an array');
  }
  addAllowlistEntries(allowlist, declaredDo);
}

/**
 * Validate a hosted-app `infra-descriptor.json` object against the public hosting
 * boundary and manifest Durable Object allowlist (fail-closed by default).
 */
export function validateInfraDescriptor(descriptor, manifestOrOptions) {
  if (!isPlainObject(descriptor)) {
    throw createHostedCdError('invalid_infra_descriptor', 'infraDescriptor must be a plain object');
  }

  for (const key of FORBIDDEN_INFRA_KEYS) {
    if (Object.hasOwn(descriptor, key)) {
      throw createHostedCdError(
        'forbidden_infra_binding',
        `Hosted app infra descriptor may not declare '${key}'`,
      );
    }
  }

  for (const key of Object.keys(descriptor)) {
    if (!ALLOWED_DESCRIPTOR_KEYS.has(key)) {
      throw createHostedCdError(
        'unknown_infra_field',
        `Hosted app infra descriptor contains unsupported field '${key}'`,
      );
    }
  }

  if (Object.hasOwn(descriptor, 'workers_dev') && descriptor.workers_dev !== true) {
    throw createHostedCdError(
      'workers_dev_hijack_forbidden',
      'Hosted app infra descriptor may not set workers_dev to a non-true value',
    );
  }

  let rawMain = 'worker/index.mjs';
  if (Object.hasOwn(descriptor, 'main')) {
    if (typeof descriptor.main !== 'string') {
      throw createHostedCdError('invalid_entry_path', `Worker entry path must be a string (got '${typeof descriptor.main}')`);
    }
    rawMain = descriptor.main;
  }
  const mainValidated = validateArtifactFilePath(rawMain);
  const main = mainValidated.relPath;
  const mainDotIdx = main.lastIndexOf('.');
  const mainExt = mainDotIdx > 0 ? main.slice(mainDotIdx).toLowerCase() : '';
  if (mainValidated.kind !== 'bundle' || !ALLOWED_ENTRY_EXTENSIONS.has(mainExt)) {
    throw createHostedCdError(
      'invalid_entry_path',
      `Worker entry path must be a JS module under worker/ or dist/: '${main}'`,
    );
  }

  const compatibilityDate = Object.hasOwn(descriptor, 'compatibility_date')
    ? descriptor.compatibility_date
    : '2025-02-01';
  if (typeof compatibilityDate !== 'string' || !COMPATIBILITY_DATE_RE.test(compatibilityDate)) {
    throw createHostedCdError(
      'invalid_compatibility_date',
      `compatibility_date must match YYYY-MM-DD (got '${String(compatibilityDate)}')`,
    );
  }

  let validatedFlags = ['nodejs_compat'];
  if (Object.hasOwn(descriptor, 'compatibility_flags') && descriptor.compatibility_flags !== undefined) {
    if (
      !Array.isArray(descriptor.compatibility_flags) ||
      !descriptor.compatibility_flags.every((f) => typeof f === 'string' && COMPATIBILITY_FLAG_RE.test(f)) ||
      new Set(descriptor.compatibility_flags).size !== descriptor.compatibility_flags.length
    ) {
      throw createHostedCdError(
        'invalid_compatibility_flags',
        'compatibility_flags must be an array of unique valid flag identifiers',
      );
    }
    validatedFlags = [...descriptor.compatibility_flags];
  }

  // Fail closed: default empty Set so omitting manifest DO declarations NEVER permits DO bindings.
  const doAllowlist = new Set();
  let allowDestructiveMigrations = false;

  if (manifestOrOptions !== null && manifestOrOptions !== undefined) {
    if (!isPlainObject(manifestOrOptions)) {
      throw createHostedCdError('invalid_manifest', 'manifestOrOptions must be a plain object when provided');
    }
    if (Object.hasOwn(manifestOrOptions, 'allowDestructiveMigrations')) {
      allowDestructiveMigrations = manifestOrOptions.allowDestructiveMigrations === true;
    }
    if (Object.hasOwn(manifestOrOptions, 'manifest') && manifestOrOptions.manifest !== null && manifestOrOptions.manifest !== undefined) {
      if (!isPlainObject(manifestOrOptions.manifest)) {
        throw createHostedCdError('invalid_manifest', 'manifest must be a plain object when provided');
      }
      extractDeclaredDoFromManifest(manifestOrOptions.manifest, doAllowlist);
    }
    if (Object.hasOwn(manifestOrOptions, 'allowedDurableObjects') && manifestOrOptions.allowedDurableObjects !== undefined) {
      const explicit = manifestOrOptions.allowedDurableObjects;
      if (explicit === null || typeof explicit[Symbol.iterator] !== 'function' || typeof explicit === 'string') {
        throw createHostedCdError(
          'invalid_manifest_durable_objects',
          'allowedDurableObjects must be an array or iterable of strings or { name, class_name } objects',
        );
      }
      addAllowlistEntries(doAllowlist, explicit);
    }
    extractDeclaredDoFromManifest(manifestOrOptions, doAllowlist);
  }

  const validatedDoBindings = [];
  const seenBindingNames = new Set();
  if (Object.hasOwn(descriptor, 'durable_objects') && descriptor.durable_objects !== undefined) {
    const rawDo = descriptor.durable_objects;
    if (!isPlainObject(rawDo)) {
      throw createHostedCdError('invalid_durable_objects', 'durable_objects must be an object with a bindings array');
    }
    for (const key of Object.keys(rawDo)) {
      if (key !== 'bindings') {
        throw createHostedCdError('invalid_durable_objects', `durable_objects contains unsupported key '${key}'`);
      }
    }
    if (!Object.hasOwn(rawDo, 'bindings') || !Array.isArray(rawDo.bindings)) {
      throw createHostedCdError('invalid_durable_objects', 'durable_objects.bindings must be an array');
    }
    for (const rawBinding of rawDo.bindings) {
      if (!isPlainObject(rawBinding)) {
        throw createHostedCdError('invalid_durable_object_binding', 'Each Durable Object binding must be an object');
      }
      if (Object.hasOwn(rawBinding, 'script_name')) {
        throw createHostedCdError(
          'cross_worker_do_forbidden',
          'Durable Object bindings may not declare script_name (cross-worker bindings are forbidden)',
        );
      }
      for (const k of Object.keys(rawBinding)) {
        if (k !== 'name' && k !== 'class_name') {
          throw createHostedCdError('invalid_durable_object_binding', `Unsupported Durable Object binding key '${k}'`);
        }
      }
      const name = Object.hasOwn(rawBinding, 'name') ? rawBinding.name : undefined;
      const className = Object.hasOwn(rawBinding, 'class_name') ? rawBinding.class_name : undefined;
      if (typeof name !== 'string' || !DO_BINDING_NAME_RE.test(name)) {
        throw createHostedCdError('invalid_durable_object_binding', `Invalid DO binding name '${String(name)}'`);
      }
      if (typeof className !== 'string' || !DO_CLASS_NAME_RE.test(className)) {
        throw createHostedCdError('invalid_durable_object_binding', `Invalid DO class_name '${String(className)}'`);
      }
      if (
        RESERVED_PLATFORM_BINDINGS.has(name) ||
        isReservedPlatformName(name) ||
        RESERVED_DO_BINDING_SUFFIX_RE.test(name)
      ) {
        throw createHostedCdError(
          'core_storefront_resource_forbidden',
          `DO binding name '${name}' collides with a reserved platform resource`,
        );
      }
      if (isReservedPlatformName(className)) {
        throw createHostedCdError(
          'core_storefront_resource_forbidden',
          `DO class_name '${className}' collides with a reserved platform resource`,
        );
      }
      if (seenBindingNames.has(name)) {
        throw createHostedCdError('duplicate_do_binding', `Duplicate DO binding name '${name}'`);
      }
      if (
        !doAllowlist.has(`${name}:${className}`) &&
        !doAllowlist.has(name) &&
        !doAllowlist.has(className)
      ) {
        throw createHostedCdError(
          'undeclared_do_binding',
          `DO binding '${name}:${className}' is not declared in tot-app.json`,
        );
      }
      seenBindingNames.add(name);
      validatedDoBindings.push({ name, class_name: className });
    }
  }

  const validatedMigrations = [];
  const seenTags = new Set();
  if (Object.hasOwn(descriptor, 'migrations') && descriptor.migrations !== undefined) {
    if (!Array.isArray(descriptor.migrations)) {
      throw createHostedCdError('invalid_migrations', 'migrations must be an array');
    }
    for (const rawMig of descriptor.migrations) {
      if (!isPlainObject(rawMig)) {
        throw createHostedCdError('invalid_migration', 'Each migration entry must be an object');
      }
      for (const k of Object.keys(rawMig)) {
        if (!ALLOWED_MIGRATION_KEYS.has(k)) {
          throw createHostedCdError('invalid_migration', `Unsupported migration key '${k}'`);
        }
      }
      const tag = Object.hasOwn(rawMig, 'tag') ? rawMig.tag : undefined;
      if (typeof tag !== 'string' || !MIGRATION_TAG_RE.test(tag)) {
        throw createHostedCdError('invalid_migration_tag', `Invalid migration tag '${String(tag)}'`);
      }
      if (seenTags.has(tag)) {
        throw createHostedCdError('duplicate_migration_tag', `Duplicate migration tag '${tag}'`);
      }
      seenTags.add(tag);

      const deleted = Object.hasOwn(rawMig, 'deleted_classes') ? rawMig.deleted_classes : undefined;
      const renamed = Object.hasOwn(rawMig, 'renamed_classes') ? rawMig.renamed_classes : undefined;
      if (deleted === null || renamed === null) {
        throw createHostedCdError(
          'invalid_migration_classes',
          `Migration '${tag}' deleted_classes and renamed_classes must be arrays when present`,
        );
      }
      const hasDeleted = Array.isArray(deleted) ? deleted.length > 0 : deleted !== undefined;
      const hasRenamed = Array.isArray(renamed) ? renamed.length > 0 : renamed !== undefined;
      if ((hasDeleted || hasRenamed) && !allowDestructiveMigrations) {
        throw createHostedCdError(
          'destructive_migration_forbidden',
          `Migration '${tag}' declares deleted_classes or renamed_classes, which is forbidden`,
        );
      }

      const cleanMigration = { tag };
      if (Object.hasOwn(rawMig, 'new_sqlite_classes') && rawMig.new_sqlite_classes !== undefined) {
        const newSqlite = rawMig.new_sqlite_classes;
        if (
          !Array.isArray(newSqlite) ||
          !newSqlite.every((c) => typeof c === 'string' && DO_CLASS_NAME_RE.test(c)) ||
          new Set(newSqlite).size !== newSqlite.length
        ) {
          throw createHostedCdError('invalid_migration_classes', `Migration '${tag}' has invalid new_sqlite_classes`);
        }
        for (const cls of newSqlite) {
          if (isReservedPlatformName(cls)) {
            throw createHostedCdError(
              'core_storefront_resource_forbidden',
              `Migration class '${cls}' collides with a reserved platform resource`,
            );
          }
        }
        if (newSqlite.length > 0) cleanMigration.new_sqlite_classes = [...newSqlite];
      }
      if (Object.hasOwn(rawMig, 'new_classes') && rawMig.new_classes !== undefined) {
        const newClasses = rawMig.new_classes;
        if (
          !Array.isArray(newClasses) ||
          !newClasses.every((c) => typeof c === 'string' && DO_CLASS_NAME_RE.test(c)) ||
          new Set(newClasses).size !== newClasses.length
        ) {
          throw createHostedCdError('invalid_migration_classes', `Migration '${tag}' has invalid new_classes`);
        }
        for (const cls of newClasses) {
          if (isReservedPlatformName(cls)) {
            throw createHostedCdError(
              'core_storefront_resource_forbidden',
              `Migration class '${cls}' collides with a reserved platform resource`,
            );
          }
        }
        if (newClasses.length > 0) cleanMigration.new_classes = [...newClasses];
      }
      validatedMigrations.push(cleanMigration);
    }
  }

  return {
    main,
    compatibility_date: compatibilityDate,
    compatibility_flags: validatedFlags,
    workers_dev: true,
    durable_objects: { bindings: validatedDoBindings },
    migrations: validatedMigrations,
  };
}

/**
 * Local fail-closed digest-diff preflight for hosted-app `cd-release` eligibility.
 *
 * Explicitly scoped as `"local-digest-only"`: server-side control-plane release
 * qualification additionally verifies active release state, commit provenance,
 * default-branch fast-forward ancestry, and remote byte parity.
 */
export function evaluateLocalCdReleaseDiff(previousDigests, nextDigests, options = {}) {
  const reasons = [];
  const changedDigests = [];

  const prevOk = isPlainObject(previousDigests);
  const nextOk = isPlainObject(nextDigests);
  if (!prevOk) {
    reasons.push({
      code: 'invalid_previous_digests',
      message: 'previousDigests must be a plain object containing manifestDigest, scopesDigest, and infraDigest',
    });
  }
  if (!nextOk) {
    reasons.push({
      code: 'invalid_next_digests',
      message: 'nextDigests must be a plain object containing manifestDigest, scopesDigest, and infraDigest',
    });
  }

  const requiredFields = [
    { field: 'manifestDigest', driftCode: 'manifest_digest_drift' },
    { field: 'scopesDigest', driftCode: 'scopes_digest_drift' },
    { field: 'infraDigest', driftCode: 'infra_digest_drift' },
  ];

  if (prevOk && nextOk) {
    for (const { field, driftCode } of requiredFields) {
      const prevVal = Object.hasOwn(previousDigests, field) ? previousDigests[field] : undefined;
      const nextVal = Object.hasOwn(nextDigests, field) ? nextDigests[field] : undefined;
      let validPair = true;
      if (typeof prevVal !== 'string' || !DIGEST_RE.test(prevVal)) {
        reasons.push({
          code: 'invalid_previous_digest',
          message: `Previous ${field} is missing or malformed`,
        });
        validPair = false;
      }
      if (typeof nextVal !== 'string' || !DIGEST_RE.test(nextVal)) {
        reasons.push({
          code: 'invalid_next_digest',
          message: `Next ${field} is missing or malformed`,
        });
        validPair = false;
      }
      if (validPair && prevVal !== nextVal) {
        changedDigests.push(field);
        reasons.push({
          code: driftCode,
          message: `${field} changed from active approved release (requires tot-app-lead approval)`,
        });
      }
    }

    if (Object.hasOwn(previousDigests, 'snapshotDigest') && previousDigests.snapshotDigest !== undefined) {
      if (typeof previousDigests.snapshotDigest !== 'string' || !DIGEST_RE.test(previousDigests.snapshotDigest)) {
        reasons.push({
          code: 'invalid_previous_digest',
          message: 'Previous snapshotDigest is malformed',
        });
      }
    }
    if (Object.hasOwn(nextDigests, 'snapshotDigest') && nextDigests.snapshotDigest !== undefined) {
      if (typeof nextDigests.snapshotDigest !== 'string' || !DIGEST_RE.test(nextDigests.snapshotDigest)) {
        reasons.push({
          code: 'invalid_next_digest',
          message: 'Next snapshotDigest is malformed',
        });
      }
    }
  }

  if (options !== null && options !== undefined) {
    if (!isPlainObject(options)) {
      reasons.push({
        code: 'invalid_options',
        message: 'evaluateLocalCdReleaseDiff options must be a plain object when provided',
      });
    } else if (Object.hasOwn(options, 'infraDescriptor') && options.infraDescriptor !== undefined && options.infraDescriptor !== null) {
      if (!isPlainObject(options.infraDescriptor)) {
        reasons.push({
          code: 'invalid_infra_descriptor',
          message: 'options.infraDescriptor must be a plain object when provided',
        });
      } else {
        const destructiveTags = findDestructiveDoMigrations(options.infraDescriptor);
        if (destructiveTags.length > 0) {
          reasons.push({
            code: 'destructive_do_migration_forbidden',
            message: `Destructive Durable Object migrations (${destructiveTags.join(', ')}) are forbidden on cd-release`,
          });
        }
      }
    }
  }

  const eligible = reasons.length === 0;
  return {
    scope: 'local-digest-only',
    eligible,
    changedDigests,
    reasons,
    requiresLeadApproval: !eligible,
  };
}
