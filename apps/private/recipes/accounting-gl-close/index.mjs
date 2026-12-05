import { runtime, ensure, segment, deriveIdempotencyKey } from './runtime.mjs';

export function balancedSettlement(row) {
  const fields = ['grossMinor', 'feeMinor', 'netMinor', 'rollingReserveWithheldMinor',
    'rollingReserveReleasedMinor', 'chargebackDebitsMinor', 'chargebackCreditsMinor'];
  const values = fields.map((key, index) => index < 3 ? row[key] : row[key] ?? 0);
  ensure(values.every(Number.isSafeInteger));
  const [gross, fee, net, withheld, released, debits, credits] = values.map(BigInt);
  ensure([fee, withheld, released, debits, credits].every(v => v >= 0n));
  ensure(gross - fee - withheld + released - debits + credits === net);
  ensure(/^[A-Z]{3}$/.test(row.currency));
  return { currency: row.currency, grossMinor: row.grossMinor, feeMinor: row.feeMinor, netMinor: row.netMinor,
    rollingReserveWithheldMinor: Number(withheld), rollingReserveReleasedMinor: Number(released),
    chargebackDebitsMinor: Number(debits), chargebackCreditsMinor: Number(credits) };
}
export function createConnector(config) {
  const app = runtime(config, async (event, { api, post }) => {
    ensure(event.type === 'com.tokenoftrust.storefront.settlement.recorded');
    const settlementId = event.data.settlementId;
    ensure(typeof settlementId === 'string' && /^[A-Za-z0-9._:/-]{1,256}$/.test(settlementId));
    // Accounting uses page.nextCursor, distinct from the kit's top-level cursor
    // convenience iterator. Keep filters fixed and refuse a repeated cursor.
    let cursor; let match; const cursors = new Set();
    do {
      const { body } = await api.get('/accounting/settlements', { query: { limit: 100, cursor } });
      ensure(Array.isArray(body.settlements) && body.page && ('nextCursor' in body.page));
      for (const row of body.settlements) if (row.settlementId === settlementId) {
        ensure(!match); match = row; // Provider ids can be ambiguous: never choose one.
      }
      cursor = body.page.nextCursor;
      ensure(cursor === null || (typeof cursor === 'string' && cursor.length > 0 && !cursors.has(cursor)));
      if (cursor !== null) cursors.add(cursor);
      ensure(cursors.size <= 1000);
    } while (cursor !== null);
    ensure(match);
    const amounts = balancedSettlement(match);
    const key = await deriveIdempotencyKey('gl-close', event.tenantid, event.appinstallid, settlementId);
    const externalAccountingRef = `GL:${key.slice(9)}`;
    if (match.externalAccountingRef) {
      ensure(match.externalAccountingRef === externalAccountingRef && match.targetSystem === 'other'); return;
    }
    await post({ externalAccountingRef, ...amounts }, key);
    await api.post(`/accounting/settlements/${encodeURIComponent(settlementId)}/external-ref`,
      { externalAccountingRef, targetSystem: 'other' }, { idempotencyKey: key });
  });
  return { receive: app.receive };
}
