// Pure Clover POS webhook & batch mapper.
// Normalizes Clover orders, refunds, and stock adjustments (including epoch-ms timestamps)
// into the closed POST /api/apps/v1/inventory/pos-sync contract while stripping all PII.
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

function extractCloverLines(raw) {
  if (Array.isArray(raw?.lineItems?.elements)) return raw.lineItems.elements;
  if (Array.isArray(raw?.lineItems)) return raw.lineItems;
  if (Array.isArray(raw?.adjustments)) return raw.adjustments;
  if (Array.isArray(raw?.items)) return raw.items;
  return [];
}

function classifyCloverLine(line, { isRefundOrder, isAdjustmentEvent }) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new PosMapperError('invalid_items', 'each Clover line item must be an object');
  }
  const sku = line.item?.sku ?? line.sku;
  if (isAdjustmentEvent || line.kind === 'adjustment' || line.delta != null) {
    const rawDelta = line.quantityDelta ?? line.delta;
    const delta = parseStrictNumber(rawDelta, 'invalid_quantity_delta');
    if (delta === 0) return null;
    return { sku, quantityDelta: delta, kind: 'adjustment' };
  }

  // Clover orders commonly emit one element per scanned unit (quantity omitted/null -> 1),
  // or carry an explicit integer `quantity`. `unitQty` (Clover thousandths) is converted
  // when divisible by 1000.
  let rawQty;
  if (line.quantity != null) {
    rawQty = parseStrictNumber(line.quantity, 'invalid_quantity_delta');
  } else if (line.unitQty != null) {
    const scaled = parseStrictNumber(line.unitQty, 'invalid_quantity_delta') / 1000;
    if (!Number.isInteger(scaled)) {
      throw new PosMapperError('invalid_quantity_delta', 'Clover unitQty must resolve to a whole unit count');
    }
    rawQty = scaled;
  } else {
    rawQty = 1;
  }

  if (rawQty === 0) return null;

  const isReturn =
    isRefundOrder ||
    line.refunded === true ||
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
    throw new PosMapperError('invalid_payload', 'Clover payload must be an object');
  }
  const eventType = String(raw.eventType ?? raw.type ?? '').toLowerCase();
  const isAdjustmentEvent =
    eventType.includes('inventory') ||
    eventType.includes('adjust') ||
    raw.kind === 'adjustment' ||
    Array.isArray(raw.adjustments);
  const isRefundOrder =
    eventType.includes('refund') ||
    eventType.includes('return') ||
    raw.refunded === true ||
    String(raw.state ?? '').toLowerCase() === 'refunded';

  const rawTxId = raw.id ?? raw.orderId ?? raw.externalTxId;
  const externalTxId = normalizeIdentifier(rawTxId, {
    field: 'externalTxId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_external_tx_id',
    prefix: 'clv-',
  });

  const rawRegKey = raw.device?.id ?? raw.deviceId ?? raw.registerId;
  const registerId =
    rawRegKey !== undefined && rawRegKey !== null && String(rawRegKey).trim() !== ''
      ? normalizeIdentifier(rawRegKey, {
          field: 'registerId',
          regex: REGISTER_ID_RE,
          code: 'invalid_register_id',
          prefix: 'dev-',
        })
      : undefined;

  const storeId = raw.merchant?.id ?? raw.merchantId ?? raw.storeId;
  const locationId = resolveLocationId({
    registerId: rawRegKey !== undefined && rawRegKey !== null ? rawRegKey : registerId,
    storeId,
    locationId: raw.locationId,
    registerToLocationMap: options.registerToLocationMap,
    defaultLocationId: options.defaultLocationId,
  });

  const occurredAt =
    raw.clientCreatedTime ?? raw.createdTime ?? raw.modifiedTime ?? raw.occurredAt;

  const items = extractCloverLines(raw)
    .map((line) => classifyCloverLine(line, { isRefundOrder, isAdjustmentEvent }))
    .filter(Boolean);

  return {
    base: {
      posProvider: 'clover',
      externalTxId,
      ...(registerId !== undefined ? { registerId } : {}),
      locationId,
      occurredAt,
    },
    items,
  };
}

/**
 * Maps a single Clover POS webhook/order payload into one closed
 * `POST /api/apps/v1/inventory/pos-sync` request object.
 * Drops all customers, employee, cardTransaction, payment, and note fields.
 */
export function mapCloverWebhook(rawPayload, options = {}) {
  const { base, items } = extractBaseFields(rawPayload, options);
  return buildClosedPosSyncPayload({ ...base, items });
}

/**
 * Maps a Clover POS batch payload (`{ elements: [...] }`, `{ orders: [...] }`, or array)
 * into closed `POST /api/apps/v1/inventory/pos-sync` payloads.
 */
export function mapCloverBatch(rawBatch, options = {}) {
  const records = Array.isArray(rawBatch)
    ? rawBatch
    : Array.isArray(rawBatch?.elements)
      ? rawBatch.elements
      : Array.isArray(rawBatch?.orders)
        ? rawBatch.orders
        : null;
  if (!records || records.length === 0) {
    throw new PosMapperError('invalid_payload', 'Clover batch must contain a non-empty array of records');
  }
  const payloads = [];
  for (const record of records) {
    const { base, items } = extractBaseFields(record, options);
    payloads.push(...buildChunkedPosSyncPayloads(base, items));
  }
  return payloads;
}
