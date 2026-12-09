import { createHash } from 'node:crypto';
import { runtime, ensure, segment, timestamp, deriveIdempotencyKey } from './runtime.mjs';

const RESUME_TOKEN_RE = /^v1\.([A-Za-z0-9_-]+)\.(\d+)\.([A-Za-z0-9_-]+)$/;
const PROVIDER_OPT_OUT_REASONS = Object.freeze({
  unsubscribed: 'unsubscribe',
  hardBounce: 'hard_bounce',
  spam: 'spam_complaint',
});

/**
 * Validates a signed checkout resume URL against the configured `TOT_STOREFRONT_ORIGIN`.
 * Enforces `https://`, exact origin match, `/api/commerce/checkout-resume` path, single `token`
 * query param matching `v1.<checkoutId>.<exp>.<mac>`, and zero extra/PII query parameters.
 */
export function validateSignedResumeUrl({ resumeUrl, storefrontOrigin, checkoutId } = {}) {
  try {
    const expected = new URL(storefrontOrigin);
    const parsed = new URL(resumeUrl);
    if (expected.protocol !== 'https:' || parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.origin !== expected.origin) return null;
    if (parsed.pathname !== '/api/commerce/checkout-resume') return null;
    const keys = [...parsed.searchParams.keys()];
    if (keys.length !== 1 || keys[0] !== 'token') return null;
    const token = parsed.searchParams.get('token');
    const match = RESUME_TOKEN_RE.exec(token ?? '');
    if (!match) return null;
    if (checkoutId && match[1] !== checkoutId) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Computes a keyed HMAC-SHA256 blind index (`hmac(BREVO_BLIND_INDEX_KEY, normalizeEmail(email))`,
 * RFC 2104 over SHA-256) so inbound ESP opt-out webhooks resolve `customerHash` without storing
 * or logging plaintext email.
 */
export function computeEmailBlindIndex({ email, key }) {
  ensure(typeof key === 'string' && key.length >= 32);
  ensure(typeof email === 'string' && email.trim().includes('@'));
  const blockSize = 64;
  let keyBuf = Buffer.from(key, 'utf8');
  if (keyBuf.length > blockSize) keyBuf = createHash('sha256').update(keyBuf).digest();
  const padded = Buffer.alloc(blockSize);
  keyBuf.copy(padded);
  const ipad = Buffer.alloc(blockSize);
  const opad = Buffer.alloc(blockSize);
  for (let i = 0; i < blockSize; i++) {
    ipad[i] = padded[i] ^ 0x36;
    opad[i] = padded[i] ^ 0x5c;
  }
  const inner = createHash('sha256').update(ipad).update(email.trim().toLowerCase(), 'utf8').digest();
  return createHash('sha256').update(opad).update(inner).digest('hex');
}

/** Maps email ESP opt-out webhook event names onto Storefront's closed `MarketingOptOutWrite.reason`. */
export function mapProviderOptOutReason(eventType) {
  return PROVIDER_OPT_OUT_REASONS[eventType] ?? null;
}

export function createConnector(config) {
  const app = runtime(config, async (event, { api, post }) => {
    const d = event.data;
    const key = await deriveIdempotencyKey('marketing', event.tenantid, event.appinstallid, event.id);
    if (event.type === 'com.tokenoftrust.storefront.order.paid') {
      segment(d.orderId);
      const { body: order } = await api.get(`/orders/${d.orderId}`);
      if (!order || typeof order.customerHash !== 'string' || !/^[a-f0-9]{64}$/.test(order.customerHash)) return;
      const { body: consent } = await api.get(`/customers/${order.customerHash}/consent`);
      ensure(consent.customerHash === order.customerHash);
      if (consent.emailConsent !== 'subscribed') return;
      const payload = {
        action: 'order_completed',
        customerHash: order.customerHash,
        orderId: order.orderId ?? d.orderId,
        currency: order.currency,
        subtotal: order.subtotal,
        total: order.total,
        items: Array.isArray(order.items) ? order.items : [],
      };
      if (order.verifiedAdultAttested === true) payload.verifiedAdultAttested = true;
      if (typeof order.shippingStateCode === 'string' && /^[A-Z]{2}$/.test(order.shippingStateCode)) {
        payload.shippingStateCode = order.shippingStateCode;
      }
      await post(payload, key);
      return;
    }
    ensure(/^[a-f0-9]{64}$/.test(d.customerHash));
    const path = `/customers/${d.customerHash}`;
    if (event.type === 'com.tokenoftrust.storefront.customer.marketing_consent.updated') {
      const { body: consent } = await api.get(`${path}/consent`);
      ensure(consent.customerHash === d.customerHash);
      // Provider adapter is app-owned, not a ToT API. A suppression command
      // carries only the install-scoped join key; it never re-subscribes anyone.
      await post({ action: 'suppress', customerHash: d.customerHash,
        email: consent.emailConsent !== 'subscribed', sms: consent.smsConsent !== 'subscribed' }, key);
      return;
    }
    ensure(event.type === 'com.tokenoftrust.storefront.checkout.abandoned');
    // A bounded payload must contain ALL lines before making a catalog decision.
    ensure(Array.isArray(d.items) && d.items.length > 0 && d.items.length === d.lineCount && d.items.length <= 50);
    const { body: contact } = await api.get(`${path}/marketing-contact`);
    ensure(contact.customerHash === d.customerHash);
    if (contact.smsConsent !== 'subscribed' || contact.verifiedAdultAttested !== true) return;
    const shippingState = d.shippingStateCode ?? contact.shippingStateCode;
    if (!/^\+[1-9][0-9]{6,14}$/.test(contact.phoneE164) || !/^[A-Z]{2}$/.test(shippingState)) return;
    for (const item of d.items) {
      ensure(typeof item.handle === 'string' && /^[a-z0-9][a-z0-9-]{0,119}$/.test(item.handle));
      const { body: product } = await api.get(`/catalog/products/${item.handle}`);
      if (product.handle !== item.handle || product.status !== 'active' || product.inStock !== true ||
          !['ends', 'e-liquid', 'other-nicotine', 'accessory', 'none'].includes(product.regulatedCategory) ||
          !Array.isArray(product.restrictedStates) || !product.restrictedStates.every(s => /^[A-Z]{2}$/.test(s)) ||
          product.restrictedStates.includes(shippingState)) return;
    }
    // No event-supplied resume URL is fetched or forwarded. Template and destination
    // are configured by the operator; this example only requests an approved SMS.
    await post({ action: 'recovery_sms', phoneE164: contact.phoneE164, template: 'approved-recovery' }, key);
  });
  return { receive: app.receive,
    // Call only AFTER authenticating a provider callback. This is not an HTTP handler.
    async recordOptOut({ customerHash, channel, reason, occurredAt, providerEventId }) {
      try {
        ensure(/^[a-f0-9]{64}$/.test(customerHash)); segment(providerEventId);
        ensure(['email','sms','all'].includes(channel) && ['unsubscribe','hard_bounce','spam_complaint','carrier_stop'].includes(reason));
        timestamp(occurredAt);
        const body = { channel, reason, occurredAt };
        const idempotencyKey = await deriveIdempotencyKey('optout', config.tenant, config.appInstallId, providerEventId, customerHash, body);
        await app.api.post(`/customers/${customerHash}/marketing-opt-out`, body, { idempotencyKey });
        return { recorded: true };
      } catch { throw new Error('operation_failed'); }
    } };
}
