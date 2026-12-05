#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'apps/private/contract');
const metadataPath = join(target, 'sync.json');
const pinnedSha = '41374c7a6cc6d23add165bd18a94a70a4b106510';
const args = process.argv.slice(2);
const check = args.includes('--check');
const sourceIndex = args.indexOf('--source');
if (sourceIndex !== -1 && (!args[sourceIndex + 1] || args[sourceIndex + 1].startsWith('--'))) {
  throw new Error('--source requires a directory');
}
if (args.some((arg, i) => arg !== '--check' && arg !== '--source' && i !== sourceIndex + 1)) {
  throw new Error('usage: node scripts/sync-private-contract.mjs [--check] [--source DIR]');
}
const source = sourceIndex === -1 ? null : resolve(args[sourceIndex + 1]);
const overlayMeta = existsSync(metadataPath) ? JSON.parse(readFileSync(metadataPath, 'utf8')).localOverlays : undefined;
const upstreamHashes = overlayMeta?.upstreamFiles ?? {};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const names = (dir) => [
  'openapi.yaml', 'asyncapi.yaml', 'scopes.json', 'tot-app.schema.json',
  ...readdirSync(join(dir, 'export-schemas')).filter((name) => name.endsWith('.schema.json')).sort().map((name) => `export-schemas/${name}`),
];
const expected = source ? names(source) : names(target);
if (source) {
  const sha = readFileSync(join(source, 'SOURCE_SHA.txt'), 'utf8').trim();
  if (sha !== pinnedSha) throw new Error(`source SHA mismatch: ${sha}`);
  const sums = new Map(readFileSync(join(source, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').map((line) => {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) throw new Error(`invalid checksum line: ${line}`);
    return [match[2], match[1]];
  }));
  if (sums.size !== expected.length || expected.some((name) => !sums.has(name))) throw new Error('source checksum inventory differs from contract files');
  for (const name of expected) {
    if (hash(readFileSync(join(source, name))) !== sums.get(name)) throw new Error(`source hash mismatch: ${name}`);
  }
}
if (!check && !source) throw new Error('import requires --source DIR; use --check for checked-in parity');
if (!check) {
  for (const name of expected) {
    const dest = join(target, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(join(source, name)));
  }
  const files = Object.fromEntries(expected.map((name) => [name, hash(readFileSync(join(target, name)))]));
  writeFileSync(metadataPath, `${JSON.stringify({ contractRelease: '1.8.1', sourceSha: pinnedSha, files, ...(overlayMeta ? { localOverlays: overlayMeta } : {}) }, null, 2)}\n`);
  console.log(`synced ${expected.length} files from pinned source ${pinnedSha}`);
} else {
  if (!existsSync(metadataPath)) throw new Error('sync metadata missing');
  const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
  if (metadata.sourceSha !== pinnedSha) throw new Error('sync metadata source SHA mismatch');
  const listed = Object.keys(metadata.files);
  if (listed.length !== expected.length || expected.some((name) => !listed.includes(name))) throw new Error('checked-in inventory differs from sync metadata');
  for (const name of expected) {
    const actual = hash(readFileSync(join(target, name)));
    if (actual !== metadata.files[name]) throw new Error(`checked-in hash mismatch: ${name}`);
    if (source && (upstreamHashes[name] ?? actual) !== hash(readFileSync(join(source, name)))) throw new Error(`source parity mismatch: ${name}`);
  }
  console.log(`contract parity passed: ${expected.length} files at ${metadata.sourceSha}`);
}
