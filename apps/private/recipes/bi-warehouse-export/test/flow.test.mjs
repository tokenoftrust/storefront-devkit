import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harness, json } from './support/demo.mjs';
const uploads = h => h.calls.filter(c => new URL(c.url).hostname === 'sink.example.com');
test('create export is closed and idempotent per scheduled run', async () => {
  const h = await harness(); await h.connector.startExport({ runKey: 'run-one' }); await h.connector.startExport({ runKey: 'run-one' }); await h.connector.startExport({ runKey: 'run-two' });
  assert.deepEqual(h.calls[0].body, { dataset: 'settlements', format: 'ndjson', compression: 'none' });
  assert.equal(h.calls[0].headers['idempotency-key'], h.calls[1].headers['idempotency-key']);
  assert.notEqual(h.calls[0].headers['idempotency-key'], h.calls[2].headers['idempotency-key']);
});
test('completion verifies data then uploads and commits the watermark', async () => {
  const h = await harness(); assert.equal((await h.connector.receive(h.delivery)).status, 202);
  assert.deepEqual(uploads(h)[0].body.rows, [h.fixture.row]); assert.equal(h.checkpoints.length, 1);
  assert.equal(h.checkpoints[0].watermarkMaxUpdatedAt, h.fixture.row.updatedAt);
  const download = h.calls.find(c => new URL(c.url).hostname === 'downloads.example.com');
  assert.equal(download.headers.authorization, undefined);
});
test('corrupt download or extra row fields produce no upload or checkpoint', async () => {
  for (const options of [{ corruptDownload: true }, { change: f => f.row.extra = 'forbidden' }]) {
    const h = await harness(options); assert.equal((await h.connector.receive(h.delivery)).status, 500);
    assert.equal(uploads(h).length, 0); assert.equal(h.checkpoints.length, 0);
  }
});
test('download link outside the pinned origin is refused even if returned by the API', async () => {
  const h = await harness({ transport: async u => u.pathname.endsWith('/download') ? json({ url: 'https://another.example.com/data', expiresAt: new Date(Date.now()+900000).toISOString() }) : undefined });
  assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(uploads(h).length, 0); assert.equal(h.calls.length, 2);
});
test('failed export has no network action and retains checkpoint', async () => {
  const h = await harness(); h.event.type = 'com.tokenoftrust.storefront.export.failed';
  h.event.data = { exportId: h.fixture.data.exportId, dataset: 'settlements', errorCode: 'source_unavailable', failedAt: h.event.time };
  assert.equal((await h.connector.receive(await h.signed())).status, 202); assert.equal(h.calls.length, 0); assert.equal(h.checkpoints.length, 0);
});
test('failed warehouse upload never advances the watermark', async () => {
  const h = await harness({ transport: async u => u.hostname === 'sink.example.com' ? json({ code: 'unavailable' }, 503) : undefined });
  assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(h.checkpoints.length, 0);
});
test('non-RFC3339 and impossible row timestamps prevent upload and checkpoint', async () => {
  for (const field of ['settledAt', 'updatedAt']) for (const value of ['0', '2026-02-30T12:00:00Z', '2026-11-29', '2026-11-29T24:00:00Z', '2026-11-29T12:00:00+25:00']) {
    const h = await harness({ change: f => f.row[field] = value });
    assert.equal((await h.connector.receive(h.delivery)).status, 500, 'invalid row date must be refused');
    assert.equal(uploads(h).length, 0); assert.equal(h.checkpoints.length, 0);
  }
});
test('invalid job watermark or download expiry prevents upload and checkpoint', async () => {
  for (const mode of ['watermark','expiry']) {
    const h = await harness({ jobPatch: mode === 'watermark' ? { watermarkMaxUpdatedAt: '0' } : {},
      transport: async u => mode === 'expiry' && u.pathname.endsWith('/download')
        ? json({ url: 'https://downloads.example.com/part.ndjson', expiresAt: '9999', sha256Digest: '0'.repeat(64) }) : undefined });
    assert.equal((await h.connector.receive(h.delivery)).status, 500, 'invalid metadata date must be refused');
    assert.equal(h.calls.filter(c => new URL(c.url).hostname === 'downloads.example.com').length, 0, 'invalid metadata date must prevent download');
    assert.equal(uploads(h).length, 0); assert.equal(h.checkpoints.length, 0);
  }
});
test('export incremental timestamp must be RFC3339 before calling the API', async () => {
  const h = await harness(); await assert.rejects(h.connector.startExport({ runKey: 'run-one', updatedSince: '0' })); assert.equal(h.calls.length, 0);
});
test('public export helper sanitizes authentication and transport exceptions', async () => {
  for (const options of [{ config: { auth: { getAccessToken: async () => { throw new Error('opaque-sensitive-marker'); } } } }, { transport: async () => { throw new Error('opaque-sensitive-marker'); } }]) {
    const h = await harness(options);
    await assert.rejects(h.connector.startExport({ runKey: 'run-one' }), error => {
      assert.equal(error.message, 'operation_failed'); assert.equal(error.cause, undefined);
      assert.ok(!JSON.stringify(error).includes('opaque-sensitive-marker')); return true;
    });
  }
});
test('public export helper returns only the documented closed receipt', async () => {
  const h = await harness({ transport: async (u, init, f) => u.pathname.endsWith('/exports') && init.method === 'POST'
    ? json({ exportId: f.data.exportId, dataset: 'settlements', format: 'ndjson', status: 'queued', schemaVersion: '1', createdAt: '2026-11-29T12:00:00Z', unexpected: 'opaque-sensitive-marker' }, 202) : undefined });
  const receipt = await h.connector.startExport({ runKey: 'run-one' });
  assert.deepEqual(Object.keys(receipt).sort(), ['createdAt','dataset','exportId','format','schemaVersion','status']);
});
