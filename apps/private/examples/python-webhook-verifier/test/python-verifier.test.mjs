// Runs the Python unittest suite under `npm run check`, and verifies Python-signed
// private_key_jwt assertions with Node Web Crypto (an independent implementation).
// Requires python3 >= 3.11 on PATH; a missing interpreter FAILS, it never skips.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('..', import.meta.url));
const fixtures = JSON.parse(readFileSync(new URL('../fixtures/deliveries.json', import.meta.url), 'utf8'));

// A sanitized PATH can put an old system python3 (macOS ships 3.9) ahead of a newer one, so probe
// the usual names and locations and take the first interpreter that is 3.11 or newer.
function findPython() {
  const candidates = [
    process.env.PYTHON,
    process.env.PYTHON3,
    'python3',
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    'python3.14',
    'python3.13',
    'python3.12',
    'python3.11',
  ].filter(Boolean);
  for (const candidate of candidates) {
    const res = spawnSync(candidate, ['-I', '-c', 'import sys; print(sys.version_info >= (3, 11))'], { encoding: 'utf8' });
    if (res.error === undefined && res.stdout.trim() === 'True') return candidate;
  }
  return process.env.PYTHON ?? 'python3';
}

const python = findPython();

function run(args, input) {
  // -I isolates from user site/env (and ignores cwd), so callers put DIR on sys.path themselves.
  const res = spawnSync(python, ['-I', ...args], { cwd: DIR, encoding: 'utf8', input });
  assert.equal(res.error, undefined, `${python} must be on PATH (Python 3.11+ required): ${res.error}`);
  return res;
}

test('python is 3.11 or newer', () => {
  const res = run(['-c', 'import sys; print(sys.version_info >= (3, 11))']);
  assert.equal(res.stdout.trim(), 'True');
});

test('python unittest suite passes', () => {
  const res = run(['-m', 'unittest', 'discover', '-s', 'tests']);
  assert.equal(res.status, 0, res.stderr);
});

const b64u = (s) => Buffer.from(s, 'base64url');

for (const [name, alg, importAlg, verifyAlg] of [
  ['rsa', 'RS256', { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, { name: 'RSASSA-PKCS1-v1_5' }],
  ['ec', 'ES256', { name: 'ECDSA', namedCurve: 'P-256' }, { name: 'ECDSA', hash: 'SHA-256' }],
]) {
  test(`Node verifies a Python-signed ${alg} client assertion`, async () => {
    const keys = fixtures.clientKeys[name];
    const code = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(DIR)})`,
      'from tot_connector import create_client_assertion',
      'k = json.load(sys.stdin)',
      "print(create_client_assertion(client_id='client_1', token_endpoint='https://acme.tokenoftrust.store/api/apps/oauth/token', private_jwk=k))",
    ].join('\n');
    const res = run(['-c', code], JSON.stringify(keys.private));
    assert.equal(res.status, 0, res.stderr);
    const [head, body, sig] = res.stdout.trim().split('.');
    assert.equal(JSON.parse(b64u(head).toString()).alg, alg);
    assert.equal(JSON.parse(b64u(body).toString()).iss, 'client_1');
    const publicKey = await crypto.subtle.importKey('jwk', keys.public, importAlg, false, ['verify']);
    assert.equal(await crypto.subtle.verify(verifyAlg, publicKey, b64u(sig), new TextEncoder().encode(`${head}.${body}`)), true);
  });
}
