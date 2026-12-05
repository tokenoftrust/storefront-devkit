// Pure KORONA POS webhook & batch mapper.
// Normalizes register receipts (sale/return) and stock adjustments into the closed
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

function classifyKoronaLine(line, { isReturnReceipt, isAdjustmentEvent }) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new PosMapperError('invalid_items', 'each KORONA line item must be an object');
  }
  const sku = line.product?.number ?? line.product?.sku ?? line.sku;
  if (
    isAdjustmentEvent ||
    String(line.bookingType ?? '').toUpperCase() === 'ADJUSTMENT' ||
    line.kind === 'adjustment'
  ) {
    const rawDelta = line.quantityDelta ?? line.delta ?? line.quantity;
    const delta = parseStrictNumber(rawDelta, 'invalid_quantity_delta');
    if (delta === 0) return null;
    return { sku, quantityDelta: delta, kind: 'adjustment' };
  }

  const rawQty = parseStrictNumber(line.quantity, 'invalid_quantity_delta');
  if (rawQty === 0) return null;

  const isReturn =
    isReturnReceipt ||
    line.returnItem === true ||
    String(line.bookingType ?? '').toUpperCase() === 'RETURN' ||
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
    throw new PosMapperError('invalid_payload', 'KORONA payload must be an object');
  }
  const eventType = String(raw.eventType ?? raw.type ?? '').toUpperCase();
  const bookingType = String(raw.bookingType ?? '').toUpperCase();
  const isAdjustmentEvent =
    eventType === 'STOCK_ADJUSTMENT' ||
    bookingType === 'ADJUSTMENT' ||
    raw.kind === 'adjustment';
  const isReturnReceipt =
    eventType === 'RECEIPT_RETURN' ||
    bookingType === 'RETURN' ||
    raw.voided === true;

  const rawTxId = raw.number ?? raw.receiptNumber ?? raw.id ?? raw.externalTxId;
  const externalTxId = normalizeIdentifier(rawTxId, {
    field: 'externalTxId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_external_tx_id',
    prefix: 'korona-',
  });

  const rawRegKey = raw.pointOfSale?.number ?? raw.pointOfSale?.id ?? raw.registerId;
  const registerId =
    rawRegKey !== undefined && rawRegKey !== null && String(rawRegKey).trim() !== ''
      ? normalizeIdentifier(rawRegKey, {
          field: 'registerId',
          regex: REGISTER_ID_RE,
          code: 'invalid_register_id',
          prefix: 'pos-',
        })
      : undefined;

  const storeId = raw.organizationalUnit?.number ?? raw.organizationalUnit?.id ?? raw.storeId;
  const locationId = resolveLocationId({
    registerId: rawRegKey !== undefined && rawRegKey !== null ? rawRegKey : registerId,
    storeId,
    locationId: raw.locationId,
    registerToLocationMap: options.registerToLocationMap,
    defaultLocationId: options.defaultLocationId,
  });

  const occurredAt =
    raw.finishTime ?? raw.bookingTime ?? raw.creationTime ?? raw.occurredAt;

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = rawItems
    .map((line) => classifyKoronaLine(line, { isReturnReceipt, isAdjustmentEvent }))
    .filter(Boolean);

  return {
    base: {
      posProvider: 'korona',
      externalTxId,
      ...(registerId !== undefined ? { registerId } : {}),
      locationId,
      occurredAt,
    },
    items,
  };
}

/**
 * Maps a single KORONA POS webhook payload (`RECEIPT_BOOKED`, `RECEIPT_RETURN`, `STOCK_ADJUSTMENT`)
 * into one closed `POST /api/apps/v1/inventory/pos-sync` request object.
 * Drops all customer, cashier, age-check metadata, payment, and free-text infoText fields.
 */
export function mapKoronaWebhook(rawPayload, options = {}) {
  const { base, items } = extractBaseFields(rawPayload, options);
  return buildClosedPosSyncPayload({ ...base, items });
}

/**
 * Maps a KORONA POS batch payload (`{ receipts: [...] }`, `{ results: [...] }`, or array)
 * into closed `POST /api/apps/v1/inventory/pos-sync` payloads.
 */
export function mapKoronaBatch(rawBatch, options = {}) {
  const records = Array.isArray(rawBatch)
    ? rawBatch
    : Array.isArray(rawBatch?.receipts)
      ? rawBatch.receipts
      : Array.isArray(rawBatch?.results)
        ? rawBatch.results
        : null;
  if (!records || records.length === 0) {
    throw new PosMapperError('invalid_payload', 'KORONA batch must contain a non-empty array of records');
  }
  const payloads = [];
  for (const record of records) {
    const { base, items } = extractBaseFields(record, options);
    payloads.push(...buildChunkedPosSyncPayloads(base, items));
  }
  return payloads;
}
