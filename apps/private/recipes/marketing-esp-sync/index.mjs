import { runtime, ensure, segment, timestamp, deriveIdempotencyKey } from './runtime.mjs';

export function createConnector(config) {
  const app = runtime(config, async (event, { api, post }) => {
    const d = event.data;
    ensure(/^[a-f0-9]{64}$/.test(d.customerHash));
    const path = `/customers/${d.customerHash}`;
    const key = await deriveIdempotencyKey('marketing', event.tenantid, event.appinstallid, event.id);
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
