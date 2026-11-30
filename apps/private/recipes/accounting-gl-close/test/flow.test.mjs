import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harness, json } from './support/demo.mjs';
const posts = h => h.calls.filter(c => c.method === 'POST');
test('settlement close includes reserve and chargeback terms and documented GL reference', async () => {
  const h = await harness(); assert.equal((await h.connector.receive(h.delivery)).status, 202);
  assert.equal(posts(h)[0].body.netMinor, 9635); assert.equal(posts(h)[0].body.rollingReserveWithheldMinor, 100);
  assert.match(posts(h)[1].url, /\/accounting\/settlements\/batch_demo\/external-ref$/);
  assert.equal(posts(h)[1].body.targetSystem, 'other');
  assert.equal(posts(h)[1].body.externalAccountingRef, posts(h)[0].body.externalAccountingRef);
});
test('unsafe or unbalanced amounts have no financial side effect', async () => {
  for (const change of [f => f.settlement.netMinor++, f => f.settlement.grossMinor = Number.MAX_SAFE_INTEGER + 1, f => f.settlement.feeMinor = -1]) {
    const h = await harness({ change }); assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(posts(h).length, 0);
  }
});
test('nested accounting cursors are followed with stable filters', async () => {
  const h = await harness({ transport: async (u, init, fixture) => u.pathname.endsWith('/accounting/settlements') && !u.searchParams.has('cursor')
    ? json({ settlements: [], page: { limit: 100, nextCursor: 'next_demo' } }) : undefined });
  assert.equal((await h.connector.receive(h.delivery)).status, 202);
  assert.equal(new URL(h.calls[1].url).searchParams.get('cursor'), 'next_demo');
  assert.equal(new URL(h.calls[0].url).searchParams.get('limit'), new URL(h.calls[1].url).searchParams.get('limit'));
});
test('repeated cursor, ambiguous settlement and conflicting prior reference fail before posting', async () => {
  for (const mode of ['cursor','ambiguous','conflict']) {
    const h = await harness({ change: f => { if (mode === 'conflict') f.settlement.externalAccountingRef = 'OTHER:document'; },
      transport: async (u, init, f) => u.pathname.endsWith('/accounting/settlements') && mode !== 'conflict'
        ? json({ settlements: mode === 'ambiguous' ? [f.settlement,f.settlement] : [], page: { limit: 100, nextCursor: mode === 'cursor' ? 'again' : null } }) : undefined });
    assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(posts(h).length, 0);
  }
});
test('writeback failure releases claim; retry preserves external and platform idempotency', async () => {
  const h = await harness({ failWritebackOnce: true });
  assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal((await h.connector.receive(h.delivery)).status, 202);
  assert.equal(posts(h).length, 4);
  assert.equal(posts(h)[0].headers['idempotency-key'], posts(h)[2].headers['idempotency-key']);
  assert.equal(posts(h)[1].headers['idempotency-key'], posts(h)[3].headers['idempotency-key']);
  assert.deepEqual(posts(h)[0].body, posts(h)[2].body);
});
