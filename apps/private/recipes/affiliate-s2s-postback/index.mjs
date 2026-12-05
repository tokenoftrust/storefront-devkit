import { runtime, ensure, segment, deriveIdempotencyKey } from './runtime.mjs';

export function createConnector(config) {
  const commissionBps = config.commissionBps ?? 1000;
  ensure(Number.isInteger(commissionBps) && commissionBps >= 0 && commissionBps <= 10000);
  const app = runtime(config, async (event, { api, post }) => {
    ensure(event.type === 'com.tokenoftrust.storefront.order.paid');
    const orderId = event.data.id;
    const { body: context } = await api.get(`/orders/${segment(orderId)}/attribution-context`);
    ensure(context.orderId === orderId);
    if (context.status !== 'paid' || !context.click?.clickId) return;
    ensure(context.currency === 'USD'); // This minimal adapter supports two-decimal USD only.
    ensure(Number.isSafeInteger(context.commissionableSubtotalMinor) && context.commissionableSubtotalMinor >= 0);
    ensure(Array.isArray(context.lineItems) && context.lineItems.every(item => Number.isSafeInteger(item.commissionableLineMinor) && item.commissionableLineMinor >= 0));
    ensure(context.lineItems.reduce((sum, item) => sum + BigInt(item.commissionableLineMinor), 0n) === BigInt(context.commissionableSubtotalMinor));
    const amountMinor = Number(BigInt(context.commissionableSubtotalMinor) * BigInt(commissionBps) / 10000n);
    const key = await deriveIdempotencyKey('affiliate', event.tenantid, event.appinstallid, orderId);
    // Flat POST body to the configured partner. Nothing from the event/context
    // becomes a URL; tax, excise, shipping and compliance fees earn no commission.
    await post({ clickId: context.click.clickId, amountMinor, currency: context.currency }, key);
    await api.post('/attribution', { attributionId: key, orderId,
      commission: { amount: amountMinor / 100, currency: context.currency } }, { idempotencyKey: key });
  });
  return { receive: app.receive };
}
