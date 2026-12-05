// Pure Lightspeed Retail (R-Series / X-Series) webhook & batch mapper.
// Normalizes register sales, returns/refunds, and stock adjustments into the closed
// POST /api/apps/v1/inventory/pos-sync contract while stripping all shopper/cashier PII.
import {
  PosMapperError,
  buildChunkedPosSyncPayloads,
  buildClosedPosSyncPayload,
  normalizeIdentifier,
  parseStrictNumber,
  resolveLocationId,
  REGISTER_ID_RE,
  EXTERNAL_TX_ID_RE,
} from './shared.mjs';

function extractRawLines(raw) {
  if (raw?.SaleLines?.SaleLine !== undefined) {
    return Array.isArray(raw.SaleLines.SaleLine) ? raw.SaleLines.SaleLine : [raw.SaleLines.SaleLine];
  }
  if (Array.isArray(raw?.register_sale_products)) return raw.register_sale_products;
  if (Array.isArray(raw?.adjustments)) return raw.adjustments;
  if (Array.isArray(raw?.items)) return raw.items;
  return [];
}

function resolveLineSku(line) {
  return (
    line?.Item?.customSku ??
    line?.Item?.systemSku ??
    line?.item?.customSku ??
    line?.item?.sku ??
    line?.product_sku ??
    line?.sku
  );
}

function classifyLightspeedLine(line, { isReturnReceipt, isAdjustmentEvent }) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new PosMapperError('invalid_items', 'each Lightspeed line item must be an object');
  }
  const sku = resolveLineSku(line);
  if (isAdjustmentEvent || line.kind === 'adjustment' || line.delta != null) {
    const rawDelta = line.quantityDelta ?? line.delta ?? line.unitQuantity;
    const delta = parseStrictNumber(rawDelta, 'invalid_quantity_delta');
    if (delta === 0) return null;
    return { sku, quantityDelta: delta, kind: 'adjustment' };
  }

  const rawQtyInput = line.unitQuantity ?? line.quantity;
  const rawQty = parseStrictNumber(rawQtyInput, 'invalid_quantity_delta');
  if (rawQty === 0) return null;

  const isReturn =
    isReturnReceipt ||
    line.isReturn === true ||
    line.kind === 'return' ||
    rawQty < 0;

  const magnitude = Math.abs(rawQty);
  if (isReturn) {
    return { sku, quantityDelta: magnitude, kind: 'return' };
  }
  return { sku, quantityDelta: -magnitude, kind: 'sale' };
}

function extractBaseFields(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PosMapperError('invalid_payload', 'Lightspeed payload must be an object');
  }
  const eventType = String(raw.eventType ?? raw.topic ?? '').toLowerCase();
  const isAdjustmentEvent =
    eventType.includes('inventory') ||
    eventType.includes('adjustment') ||
    raw.kind === 'adjustment' ||
    Array.isArray(raw.adjustments);
  const isReturnReceipt =
    eventType.includes('return') ||
    eventType.includes('refund') ||
    String(raw.status ?? '').toUpperCase() === 'RETURNED' ||
    raw.isReturn === true;

  const rawTxId = raw.saleID ?? raw.adjustmentID ?? raw.id ?? raw.externalTxId;
  const externalTxId = normalizeIdentifier(rawTxId, {
    field: 'externalTxId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_external_tx_id',
    prefix: 'ls-',
  });

  const rawRegId = raw.registerID ?? raw.register_id ?? raw.registerId;
  const registerId =
    rawRegId !== undefined && rawRegId !== null && String(rawRegId).trim() !== ''
      ? normalizeIdentifier(rawRegId, {
          field: 'registerId',
          regex: REGISTER_ID_RE,
          code: 'invalid_register_id',
          prefix: 'reg-',
        })
      : undefined;

  const storeId = raw.shopID ?? raw.outlet_id ?? raw.shopId;
  const locationId = resolveLocationId({
    registerId: rawRegId !== undefined && rawRegId !== null ? rawRegId : registerId,
    storeId,
    locationId: raw.locationId,
    registerToLocationMap: options.registerToLocationMap,
    defaultLocationId: options.defaultLocationId,
  });

  const occurredAt =
    raw.completeTime ?? raw.completed_at ?? raw.timeStamp ?? raw.updatedAt ?? raw.occurredAt;

  const items = extractRawLines(raw)
    .map((line) => classifyLightspeedLine(line, { isReturnReceipt, isAdjustmentEvent }))
    .filter(Boolean);

  return {
    base: {
      posProvider: 'lightspeed',
      externalTxId,
      ...(registerId !== undefined ? { registerId } : {}),
      locationId,
      occurredAt,
    },
    items,
  };
}

/**
 * Maps a single Lightspeed Retail webhook payload (sale, refund/return, or stock adjustment)
 * into one closed `POST /api/apps/v1/inventory/pos-sync` request object.
 * Drops all Customer, Employee, SalePayments, loyalty, and free-text note fields.
 */
export function mapLightspeedWebhook(rawPayload, options = {}) {
  const { base, items } = extractBaseFields(rawPayload, options);
  return buildClosedPosSyncPayload({ ...base, items });
}

/**
 * Maps a Lightspeed Retail batch payload (`{ sales: [...] }`, `{ events: [...] }`, or array)
 * into closed `POST /api/apps/v1/inventory/pos-sync` payloads, automatically chunking any
 * single transaction with >250 items.
 */
export function mapLightspeedBatch(rawBatch, options = {}) {
  const records = Array.isArray(rawBatch)
    ? rawBatch
    : Array.isArray(rawBatch?.sales)
      ? rawBatch.sales
      : Array.isArray(rawBatch?.events)
        ? rawBatch.events
        : null;
  if (!records || records.length === 0) {
    throw new PosMapperError('invalid_payload', 'Lightspeed batch must contain a non-empty array of records');
  }
  const payloads = [];
  for (const record of records) {
    const { base, items } = extractBaseFields(record, options);
    payloads.push(...buildChunkedPosSyncPayloads(base, items));
  }
  return payloads;
}
