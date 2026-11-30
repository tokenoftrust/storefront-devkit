import assert from 'node:assert/strict';
import { harness } from './test/support/demo.mjs';
const demo = await harness();
if (demo.connector.startExport) await demo.connector.startExport({ runKey: 'demo-run' });
assert.equal((await demo.connector.receive(demo.delivery)).status, 202);
assert.equal((await demo.connector.receive(demo.delivery)).body.duplicate, true);
console.log(JSON.stringify({ ok: true, synthetic: true, externalActions: demo.calls.filter(call => call.method === 'POST').length }));
