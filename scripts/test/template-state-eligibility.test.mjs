import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
const sorted = (list) => [...list].sort();

// Source of truth: tokenoftrust/storefront
//   packages/public-runtime/src/compliance/ruleset.ts  STRICT_TOBACCO_B2C_BAN_STATES (pack `nicotine-pouch-us`)
//   apps/storefront/src/config/compliance/rulesets.ts  pack `vape-nicotine-us` (pilot-ut/vt/ar-ban rules)
const POUCH_BAN_STATES = ['NY', 'UT', 'VT', 'SD', 'HI', 'AR'];
const VAPE_BAN_STATES = ['UT', 'VT', 'AR'];

test('nicotine-pouch template restrictedStates equals the nicotine-pouch-us ban list', () => {
  const config = read('templates/regulated-nicotine-pouch/.tot/config.json');
  assert.equal(config.compliance.ruleProfile, 'nicotine-pouch-us');
  assert.deepEqual(sorted(config.compliance.stateEligibility.restrictedStates), sorted(POUCH_BAN_STATES));
});

test('vape template and snippet restrictedStates equal the vape-nicotine-us ban list', () => {
  const config = read('templates/regulated-vape/.tot/config.json');
  assert.equal(config.compliance.ruleProfile, 'vape-nicotine-us');
  assert.deepEqual(sorted(config.compliance.stateEligibility.restrictedStates), sorted(VAPE_BAN_STATES));
  const snippet = read('snippets/compliance/vape-nicotine.json');
  assert.deepEqual(sorted(snippet.stateEligibility.restrictedStates), sorted(VAPE_BAN_STATES));
});
