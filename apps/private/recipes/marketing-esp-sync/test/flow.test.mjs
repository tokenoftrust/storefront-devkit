import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harness, json } from './support/demo.mjs';
const sent = h => h.calls.filter(c => new URL(c.url).hostname === 'sink.example.com');
test('SMS requires active consent, adult attestation, known state, eligible catalog and every line', async () => {
  for (const change of [f => f.contact.smsConsent = 'unsubscribed', f => f.contact.verifiedAdultAttested = false,
    f => delete f.contact.shippingStateCode, f => f.product.restrictedStates = ['MN'], f => f.data.shippingStateCode = 'CA', f => delete f.product.restrictedStates,
    f => f.product.inStock = false, f => f.product.regulatedCategory = null, f => f.data.lineCount = 2]) {
    const h = await harness({ change }); await h.connector.receive(h.delivery); assert.equal(sent(h).length, 0);
  }
});
test('recovery uses freshly read contact and a fixed template, never an event URL', async () => {
  const h = await harness(); h.event.data.resumeUrl = 'https://unexpected.example.com/link';
  assert.equal((await h.connector.receive(await h.signed())).status, 202);
  assert.deepEqual(sent(h)[0].body, { action: 'recovery_sms', phoneE164: h.fixture.contact.phoneE164, template: 'approved-recovery' });
  assert.ok(h.calls.every(c => !c.url.includes('unexpected')));
});
test('contact consent refusal prevents provider effect', async () => {
  const h = await harness({ transport: async u => u.pathname.endsWith('/marketing-contact') ? json({ code: 'consent_required' }, 403) : undefined });
  assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(sent(h).length, 0);
});
test('consent event hydrates current state and suppresses without reading contact', async () => {
  const h = await harness(); h.event.type = 'com.tokenoftrust.storefront.customer.marketing_consent.updated';
  h.event.data = { customerHash: h.fixture.data.customerHash, marketingConsent: false };
  assert.equal((await h.connector.receive(await h.signed())).status, 202);
  assert.equal(sent(h)[0].body.action, 'suppress'); assert.equal(sent(h)[0].body.sms, true);
  assert.ok(h.calls.every(c => !c.url.endsWith('/marketing-contact')));
});
test('authenticated provider opt-out helper writes revoke-only schema and stable idempotency key', async () => {
  const h = await harness(); const input = { customerHash: h.fixture.data.customerHash, channel: 'sms', reason: 'carrier_stop', occurredAt: '2026-11-29T12:00:00Z', providerEventId: 'provider_demo' };
  await h.connector.recordOptOut(input); await h.connector.recordOptOut(input);
  assert.equal(h.calls[0].headers['idempotency-key'], h.calls[1].headers['idempotency-key']);
  assert.deepEqual(h.calls[0].body, { channel: input.channel, reason: input.reason, occurredAt: input.occurredAt });
  const count = h.calls.length; await assert.rejects(h.connector.recordOptOut({ ...input, reason: 'subscribe' })); assert.equal(h.calls.length, count);
});
test('provider opt-out timestamp rejects loose parser values and impossible dates before writeback', async () => {
  const h = await harness();
  for (const occurredAt of ['0','2026-02-30T12:00:00Z','2026-11-29']) {
    await assert.rejects(h.connector.recordOptOut({ customerHash: h.fixture.data.customerHash, channel: 'sms', reason: 'carrier_stop', occurredAt, providerEventId: 'provider_demo' }));
  }
  assert.equal(h.calls.length, 0);
});
test('public opt-out helper sanitizes authentication and transport exceptions', async () => {
  for (const options of [{ config: { auth: { getAccessToken: async () => { throw new Error('opaque-sensitive-marker'); } } } }, { transport: async () => { throw new Error('opaque-sensitive-marker'); } }]) {
    const h = await harness(options);
    await assert.rejects(h.connector.recordOptOut({ customerHash: h.fixture.data.customerHash, channel: 'sms', reason: 'carrier_stop', occurredAt: '2026-11-29T12:00:00Z', providerEventId: 'provider_demo' }), error => {
      assert.equal(error.message, 'operation_failed'); assert.equal(error.cause, undefined);
      assert.ok(!JSON.stringify(error).includes('opaque-sensitive-marker')); return true;
    });
  }
});
