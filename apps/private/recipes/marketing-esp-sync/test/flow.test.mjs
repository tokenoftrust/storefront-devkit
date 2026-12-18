import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { harness, json } from './support/demo.mjs';
import { computeEmailBlindIndex, mapProviderOptOutReason, validateSignedResumeUrl } from '../index.mjs';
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

test('order.paid hydrates order (data.id, lineItems, 3-char ISO subdivision) + consent without contact PII and emits order_completed', async () => {
  const order = {
    id: 'ord_paid_1',
    customerHash: 'a'.repeat(64),
    currency: 'USD',
    subtotal: 2500,
    total: 2750,
    lineItems: [{ sku: 'SKU-1', quantity: 1 }],
    verifiedAdultAttested: true,
    shippingStateCode: 'ENG',
  };
  const h = await harness({
    transport: async (u) => {
      if (u.pathname.endsWith('/orders/ord_paid_1')) return json(order);
      if (u.pathname.endsWith('/consent')) return json({ customerHash: order.customerHash, emailConsent: 'subscribed', smsConsent: 'unsubscribed' });
      return undefined;
    },
  });
  h.event.type = 'com.tokenoftrust.storefront.order.paid';
  h.event.data = { id: 'ord_paid_1' };
  assert.equal((await h.connector.receive(await h.signed())).status, 202);
  assert.equal(sent(h).length, 1);
  assert.deepEqual(sent(h)[0].body, {
    action: 'order_completed',
    customerHash: order.customerHash,
    orderId: 'ord_paid_1',
    currency: 'USD',
    subtotal: 2500,
    total: 2750,
    items: [{ sku: 'SKU-1', quantity: 1 }],
    verifiedAdultAttested: true,
    shippingStateCode: 'ENG',
  });
  assert.ok(h.calls.every(c => !c.url.endsWith('/marketing-contact')));
});

test('signed resumeUrl validation enforces exact v1.<checkoutId>.<exp>.<64-hex-mac> grammar and rejects fragments and exp<=0', () => {
  const mac64 = 'a'.repeat(64);
  const validUrl = `https://store.example.com/api/commerce/checkout-resume?token=v1.chk:123.1900000000.${mac64}`;
  assert.equal(
    validateSignedResumeUrl({ resumeUrl: validUrl, storefrontOrigin: 'https://store.example.com', checkoutId: 'chk:123' }),
    validUrl,
  );
  assert.equal(
    validateSignedResumeUrl({ resumeUrl: `${validUrl}#email=person@example.com`, storefrontOrigin: 'https://store.example.com', checkoutId: 'chk:123' }),
    null,
  );
  assert.equal(
    validateSignedResumeUrl({ resumeUrl: `https://store.example.com/api/commerce/checkout-resume?token=v1.chk:123.0.${mac64}`, storefrontOrigin: 'https://store.example.com', checkoutId: 'chk:123' }),
    null,
  );
  assert.equal(
    validateSignedResumeUrl({ resumeUrl: 'https://store.example.com/api/commerce/checkout-resume?token=v1.chk_123.1900000000.shortmac', storefrontOrigin: 'https://store.example.com', checkoutId: 'chk_123' }),
    null,
  );
  assert.equal(
    validateSignedResumeUrl({ resumeUrl: validUrl, storefrontOrigin: 'https://other.example.com', checkoutId: 'chk:123' }),
    null,
  );
  assert.equal(
    validateSignedResumeUrl({ resumeUrl: `${validUrl}&email=person@example.com`, storefrontOrigin: 'https://store.example.com', checkoutId: 'chk:123' }),
    null,
  );
  assert.equal(
    validateSignedResumeUrl({ resumeUrl: validUrl, storefrontOrigin: 'https://store.example.com', checkoutId: 'chk_wrong' }),
    null,
  );

  const syntheticKey = 'EXAMPLE_BLIND_INDEX_KEY_32_CHARS_MIN';
  const digestA = computeEmailBlindIndex({ email: '  Person@Example.COM ', key: syntheticKey });
  const digestB = computeEmailBlindIndex({ email: 'person@example.com', key: syntheticKey });
  assert.equal(digestA, digestB);
  assert.equal(digestA, createHmac('sha256', syntheticKey).update('person@example.com').digest('hex'));
  assert.match(digestA, /^[a-f0-9]{64}$/);
  assert.throws(() => computeEmailBlindIndex({ email: 'person@example.com', key: 'EXAMPLE_SHORT' }));

  assert.equal(mapProviderOptOutReason('unsubscribed'), 'unsubscribe');
  assert.equal(mapProviderOptOutReason('hardBounce'), 'hard_bounce');
  assert.equal(mapProviderOptOutReason('spam'), 'spam_complaint');
  assert.equal(mapProviderOptOutReason('unknown'), null);

  const manifest = JSON.parse(readFileSync(new URL('../tot-app.json', import.meta.url), 'utf8'));
  assert.ok(manifest.scopes.includes('orders:read-minimal'));
  assert.ok(manifest.webhooks.topics.includes('order.paid'));
  const pin = JSON.parse(readFileSync(new URL('../PIN.json', import.meta.url), 'utf8'));
  assert.equal(pin.contractVersion, '1.8.1');
  assert.equal(pin.kitVersion, '1.4.0');
});

test('blind-index startup guard and email-resolved recordOptOut map provider events without storing plaintext email', async () => {
  await assert.rejects(harness({ config: { blindIndexKey: 'EXAMPLE_SHORT_KEY' } }));

  const syntheticKey = 'EXAMPLE_BLIND_INDEX_KEY_32_CHARS_MIN';
  const h = await harness({ config: { blindIndexKey: syntheticKey } });
  // Contact upsert via checkout.abandoned populates the blind index automatically.
  assert.equal((await h.connector.receive(h.delivery)).status, 202);
  h.connector.indexEmail('Person@Example.COM', h.fixture.data.customerHash);

  const before = h.calls.length;
  await h.connector.recordOptOut({
    email: '  person@example.com ',
    channel: 'email',
    reason: 'hardBounce',
    occurredAt: '2026-11-29T12:00:00Z',
    providerEventId: 'esp_evt_1',
  });
  assert.equal(h.calls.length, before + 1);
  assert.ok(h.calls.at(-1).url.endsWith(`/customers/${h.fixture.data.customerHash}/marketing-opt-out`));
  assert.deepEqual(h.calls.at(-1).body, {
    channel: 'email',
    reason: 'hard_bounce',
    occurredAt: '2026-11-29T12:00:00Z',
  });
});
