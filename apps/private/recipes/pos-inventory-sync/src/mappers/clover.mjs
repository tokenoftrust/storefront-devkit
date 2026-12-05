// Pure Clover POS webhook & batch mapper.
// Supports both:
// 1. Real Clover POS app webhook notifications (`{ appId, merchants: { [merchantId]: [{ objectId, type, ts }] } }`)
//    via bounded `parseCloverWebhookNotification` + `mapCloverNotification(..., { resolveOrder })`
//    (or synchronous `hydratedOrders` lookup on `mapCloverWebhook`).
//    Accepts Clover's documented single- and multi-letter entity tokens (e.g. O:, I:, IC:, IG:, C:, P:),
//    skipping non-inventory tokens, suppressing non-finalized (`open`/`OPEN`) orders, and scoping
//    `externalTxId` to merchant + movement kind (+ refund record id) so open->paid->refund transitions
//    never collide while duplicate deliveries replay idempotently.
// 2. Hydrated Clover order/refund/adjustment payloads and batch exports (`{ elements }`, `{ orders }`).
// Normalizes Unix epoch-ms timestamps into strict ISO-8601 UTC and strips all shopper/cashier PII.
import { createHash } from 'node:crypto';
import {
  PosMapperError,
  buildChunkedPosSyncPayloads,
  buildClosedPosSyncPayload,
  isPlainObject,
  normalizeIdentifier,
  normalizeOccurredAt,
  parseStrictNumber,
  resolveLocationId,
  REGISTER_ID_RE,
  EXTERNAL_TX_ID_RE,
} from './shared.mjs';

// Clover webhooks use 1..4 uppercase letter entity prefixes (e.g. O:, I:, IC:, IG:, IM:, CA:, C:, P:, A:, E:, M:).
const CLOVER_OBJECT_ID_RE = /^([A-Z]{1,4}):([A-Za-z0-9._:-]{1,120})$/;
const CLOVER_EVENT_TYPES = new Set(['CREATE', 'UPDATE', 'DELETE']);
const NON_FINALIZED_PAYMENT_STATES = new Set(['OPEN', 'UNPAID', 'PARTIALLY_PAID']);
const FINALIZED_PAYMENT_STATES = new Set(['PAID', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CREDITED']);
const DEFAULT_MAX_MERCHANTS = 50;
const DEFAULT_MAX_EVENTS_PER_MERCHANT = 250;

function extractCloverLines(raw) {
  if (Array.isArray(raw?.lineItems?.elements)) return raw.lineItems.elements;
  if (Array.isArray(raw?.lineItems)) return raw.lineItems;
  if (Array.isArray(raw?.adjustments)) return raw.adjustments;
  if (Array.isArray(raw?.items)) return raw.items;
  return [];
}

function extractCloverRefundRecords(raw) {
  const list = Array.isArray(raw?.refunds?.elements)
    ? raw.refunds.elements
    : Array.isArray(raw?.refunds)
      ? raw.refunds
      : [];
  return list.filter((entry) => isPlainObject(entry));
}

function isCloverAdjustmentEvent(raw) {
  const eventType = String(raw?.eventType ?? raw?.type ?? '').toLowerCase();
  return (
    eventType.includes('inventory') ||
    eventType.includes('adjust') ||
    raw?.kind === 'adjustment' ||
    Array.isArray(raw?.adjustments)
  );
}

/**
 * Returns true when a hydrated Clover order/adjustment is finalized for inventory posting.
 * Non-finalized Clover orders (`state: "open"` or `paymentState: "OPEN" | "UNPAID" | "PARTIALLY_PAID"`)
 * return false so in-progress register carts never decrement stock before payment or refund.
 */
export function isCloverOrderFinalized(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (isCloverAdjustmentEvent(raw)) return true;

  const eventType = String(raw.eventType ?? raw.type ?? '').toLowerCase();
  const state = String(raw.state ?? '').toLowerCase();
  const paymentState = String(raw.paymentState ?? '').toUpperCase();

  if (NON_FINALIZED_PAYMENT_STATES.has(paymentState)) return false;
  if (state === 'open') {
    if (FINALIZED_PAYMENT_STATES.has(paymentState)) return true;
    if (raw.refunded === true || eventType.includes('paid') || eventType.includes('refund')) return true;
    return false;
  }
  return true;
}

function deriveCloverMovementTxId({ merchantId, movementKind, orderId, refundId }) {
  const cleanOrderId = normalizeIdentifier(orderId, {
    field: 'externalTxId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_external_tx_id',
  });
  const cleanMerchantId =
    merchantId !== undefined && merchantId !== null && String(merchantId).trim() !== ''
      ? normalizeIdentifier(merchantId, {
          field: 'merchantId',
          regex: EXTERNAL_TX_ID_RE,
          code: 'invalid_external_tx_id',
        })
      : null;
  const cleanRefundId =
    refundId !== undefined && refundId !== null && String(refundId).trim() !== ''
      ? normalizeIdentifier(refundId, {
          field: 'refundId',
          regex: EXTERNAL_TX_ID_RE,
          code: 'invalid_external_tx_id',
        })
      : null;

  const parts = ['clv'];
  if (cleanMerchantId) parts.push(cleanMerchantId);
  parts.push(movementKind);
  parts.push(cleanOrderId);
  if (cleanRefundId) parts.push(cleanRefundId);

  const direct = parts.join(':');
  if (direct.length <= 128 && EXTERNAL_TX_ID_RE.test(direct)) {
    return direct;
  }

  // Bounded deterministic fallback preserving full-input entropy when merchant+order+refund > 128 chars.
  const digest = createHash('sha256')
    .update(`clover-tx/v1:${direct}`)
    .digest('hex')
    .slice(0, 32);
  const head = `clv:${movementKind}:`;
  const maxBody = 128 - head.length - 1 - digest.length;
  const prefix = cleanOrderId.slice(0, Math.max(0, maxBody));
  return prefix ? `${head}${prefix}:${digest}` : `${head}${digest}`;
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

function resolveCommonContext(raw, options = {}) {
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

  return { registerId, storeId, locationId };
}

function extractBaseFields(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PosMapperError('invalid_payload', 'Clover payload must be an object');
  }
  if (!isCloverOrderFinalized(raw)) {
    throw new PosMapperError(
      'clover_order_not_finalized',
      'Clover order is still open/unpaid and must not post inventory movements until paid or refunded',
    );
  }
  const eventType = String(raw.eventType ?? raw.type ?? '').toLowerCase();
  const paymentState = String(raw.paymentState ?? '').toUpperCase();
  const isAdjustmentEvent = isCloverAdjustmentEvent(raw);
  const isRefundOrder =
    !isAdjustmentEvent &&
    (eventType.includes('refund') ||
      eventType.includes('return') ||
      raw.refunded === true ||
      String(raw.state ?? '').toLowerCase() === 'refunded' ||
      paymentState === 'REFUNDED');

  const rawTxId = raw.id ?? raw.orderId ?? raw.externalTxId;
  const { registerId, storeId, locationId } = resolveCommonContext(raw, options);

  const refundRecords = extractCloverRefundRecords(raw);
  const explicitRefundId =
    raw.refundId ??
    raw.refund?.id ??
    (isRefundOrder && refundRecords.length === 1 ? refundRecords[0].id : undefined);

  const movementKind = isAdjustmentEvent ? 'adj' : isRefundOrder ? 'refund' : 'sale';
  const externalTxId = deriveCloverMovementTxId({
    merchantId: storeId,
    movementKind,
    orderId: rawTxId,
    refundId: isRefundOrder ? explicitRefundId : undefined,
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
 * Extracts one or more closed-schema movement specs for a finalized Clover record.
 * - Non-finalized (`open` / `OPEN`) orders return `[]` (suppressed).
 * - Orders carrying discrete `refunds` records with their own `id` and `lineItems` emit
 *   the sale movement (when line items exist) plus one distinct `refund:<orderId>:<refundId>`
 *   movement per refund record, so open -> paid -> partial refund 1 -> partial refund 2
 *   stays conflict-free and idempotent on duplicate delivery.
 */
function extractCloverMovements(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PosMapperError('invalid_payload', 'Clover payload must be an object');
  }
  if (!isCloverOrderFinalized(raw)) {
    return [];
  }

  const isAdjustmentEvent = isCloverAdjustmentEvent(raw);
  const refundRecords = !isAdjustmentEvent ? extractCloverRefundRecords(raw) : [];
  const refundRecordsWithLines = refundRecords.filter(
    (rec) => rec.id != null && extractCloverLines(rec).length > 0,
  );

  if (refundRecordsWithLines.length > 0) {
    const rawOrderId = raw.id ?? raw.orderId ?? raw.externalTxId;
    const { registerId, storeId, locationId } = resolveCommonContext(raw, options);
    const movements = [];

    const orderLines = extractCloverLines(raw)
      .map((line) => classifyCloverLine(line, { isRefundOrder: false, isAdjustmentEvent: false }))
      .filter(Boolean);
    if (orderLines.length > 0) {
      movements.push({
        base: {
          posProvider: 'clover',
          externalTxId: deriveCloverMovementTxId({
            merchantId: storeId,
            movementKind: 'sale',
            orderId: rawOrderId,
          }),
          ...(registerId !== undefined ? { registerId } : {}),
          locationId,
          occurredAt: raw.clientCreatedTime ?? raw.createdTime ?? raw.modifiedTime ?? raw.occurredAt,
        },
        items: orderLines,
      });
    }

    for (const refund of refundRecordsWithLines) {
      const refundLines = extractCloverLines(refund)
        .map((line) => classifyCloverLine(line, { isRefundOrder: true, isAdjustmentEvent: false }))
        .filter(Boolean);
      if (refundLines.length === 0) continue;
      movements.push({
        base: {
          posProvider: 'clover',
          externalTxId: deriveCloverMovementTxId({
            merchantId: storeId,
            movementKind: 'refund',
            orderId: rawOrderId,
            refundId: refund.id,
          }),
          ...(registerId !== undefined ? { registerId } : {}),
          locationId,
          occurredAt:
            refund.clientCreatedTime ??
            refund.createdTime ??
            refund.occurredAt ??
            raw.modifiedTime ??
            raw.createdTime ??
            raw.occurredAt,
        },
        items: refundLines,
      });
    }
    return movements;
  }

  return [extractBaseFields(raw, options)];
}

/**
 * Returns true when `raw` matches Clover's app webhook notification envelope
 * (`{ appId, merchants: { [merchantId]: [{ objectId, type, ts }, ...] } }`).
 */
export function isCloverWebhookNotification(raw) {
  return Boolean(
    isPlainObject(raw) &&
      typeof raw.appId === 'string' &&
      isPlainObject(raw.merchants),
  );
}

/**
 * Parses and bounds a verified Clover POS app webhook notification envelope into
 * deduplicated inventory-relevant pointers (`O:` orders and `I:` inventory items).
 * Documented multi-letter and non-inventory tokens (e.g. `IC:` category, `IG:` modifier group,
 * `C:` customer, `P:` payment, `A:` app) are accepted and skipped cleanly without failing the envelope.
 */
export function parseCloverWebhookNotification(
  rawNotification,
  {
    maxMerchants = DEFAULT_MAX_MERCHANTS,
    maxEventsPerMerchant = DEFAULT_MAX_EVENTS_PER_MERCHANT,
  } = {},
) {
  if (!isCloverWebhookNotification(rawNotification)) {
    throw new PosMapperError('invalid_payload', 'Clover webhook notification must include appId and merchants map');
  }
  if (!Number.isSafeInteger(maxMerchants) || maxMerchants < 1 || maxMerchants > 500) {
    throw new PosMapperError('invalid_payload', 'maxMerchants must be a safe positive integer');
  }
  if (!Number.isSafeInteger(maxEventsPerMerchant) || maxEventsPerMerchant < 1 || maxEventsPerMerchant > 1000) {
    throw new PosMapperError('invalid_payload', 'maxEventsPerMerchant must be a safe positive integer');
  }

  const appId = normalizeIdentifier(rawNotification.appId, {
    field: 'appId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_payload',
  });

  const merchantIds = Object.keys(rawNotification.merchants);
  if (merchantIds.length === 0 || merchantIds.length > maxMerchants) {
    throw new PosMapperError('invalid_payload', 'Clover webhook notification merchants count is out of bounds');
  }

  const events = [];
  const seen = new Set();

  for (const rawMerchantId of merchantIds) {
    const merchantId = normalizeIdentifier(rawMerchantId, {
      field: 'merchantId',
      regex: EXTERNAL_TX_ID_RE,
      code: 'invalid_payload',
    });
    const list = rawNotification.merchants[rawMerchantId];
    if (!Array.isArray(list) || list.length > maxEventsPerMerchant) {
      throw new PosMapperError('invalid_payload', 'Clover merchant event list is invalid or exceeds bound');
    }
    for (const entry of list) {
      if (!isPlainObject(entry)) {
        throw new PosMapperError('invalid_payload', 'each Clover merchant notification entry must be an object');
      }
      if (typeof entry.objectId !== 'string') {
        throw new PosMapperError('invalid_payload', 'Clover notification objectId must be a string');
      }
      const match = CLOVER_OBJECT_ID_RE.exec(entry.objectId.trim());
      if (!match) {
        throw new PosMapperError('invalid_payload', 'Clover notification objectId is malformed');
      }
      const eventType = typeof entry.type === 'string' ? entry.type.toUpperCase() : '';
      if (!CLOVER_EVENT_TYPES.has(eventType)) {
        throw new PosMapperError('invalid_payload', 'Clover notification type must be CREATE, UPDATE, or DELETE');
      }
      const occurredAt = normalizeOccurredAt(entry.ts);
      const [, prefix, entityId] = match;
      // Only hydrate orders (`O:`) and inventory item updates (`I:`); skip IC:/IG:/C:/P:/A:/E:/M: etc.
      if (prefix !== 'O' && prefix !== 'I') continue;
      if (eventType === 'DELETE') continue;

      const dedupeKey = `${merchantId}:${prefix}:${entityId}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      events.push({
        merchantId,
        objectId: `${prefix}:${entityId}`,
        entityKind: prefix === 'O' ? 'order' : 'inventory',
        entityId,
        type: eventType,
        ts: entry.ts,
        occurredAt,
      });
    }
  }

  return { appId, events };
}

/**
 * Bounded async adapter for real Clover POS app webhook notifications (`{ appId, merchants }`).
 * Parses verified pointer notifications, skips non-inventory tokens (including multi-letter tokens
 * like `IC:`), hydrates each order (`O:<orderId>`) via caller-supplied `resolveOrder`, suppresses
 * non-finalized (`open`/`OPEN`) orders, strips all PII, and returns closed-schema
 * `POST /api/apps/v1/inventory/pos-sync` payloads with merchant- and movement-scoped `externalTxId`s.
 */
export async function mapCloverNotification(
  rawNotification,
  {
    resolveOrder,
    resolveInventoryAdjustment,
    registerToLocationMap,
    defaultLocationId,
    maxMerchants,
    maxEventsPerMerchant,
  } = {},
) {
  const parsed = parseCloverWebhookNotification(rawNotification, {
    maxMerchants,
    maxEventsPerMerchant,
  });
  const payloads = [];

  for (const ev of parsed.events) {
    let hydrated = null;
    if (ev.entityKind === 'order') {
      if (typeof resolveOrder !== 'function') {
        throw new PosMapperError(
          'clover_hydration_required',
          'Clover order notifications require a resolveOrder({ merchantId, orderId, objectId, type, occurredAt }) callback',
        );
      }
      hydrated = await resolveOrder({
        merchantId: ev.merchantId,
        orderId: ev.entityId,
        objectId: ev.objectId,
        type: ev.type,
        occurredAt: ev.occurredAt,
      });
    } else if (ev.entityKind === 'inventory') {
      if (typeof resolveInventoryAdjustment !== 'function') continue;
      hydrated = await resolveInventoryAdjustment({
        merchantId: ev.merchantId,
        itemId: ev.entityId,
        objectId: ev.objectId,
        type: ev.type,
        occurredAt: ev.occurredAt,
      });
    }

    if (hydrated == null) continue;
    const enriched = {
      ...hydrated,
      id: hydrated.id ?? hydrated.orderId ?? ev.entityId,
      merchant: hydrated.merchant ?? { id: ev.merchantId },
      occurredAt:
        hydrated.clientCreatedTime ??
        hydrated.createdTime ??
        hydrated.modifiedTime ??
        hydrated.occurredAt ??
        ev.occurredAt,
    };
    const movements = extractCloverMovements(enriched, {
      registerToLocationMap,
      defaultLocationId,
    });
    for (const { base, items } of movements) {
      payloads.push(...buildChunkedPosSyncPayloads(base, items));
    }
  }

  return payloads;
}

/**
 * Maps a single finalized hydrated Clover order/refund/adjustment payload into one closed
 * `POST /api/apps/v1/inventory/pos-sync` request object.
 * Fails closed with `clover_order_not_finalized` on `open`/`OPEN` orders, and with
 * `clover_hydration_required` on raw `{ appId, merchants }` notifications without `hydratedOrders`.
 * Drops all customers, employee, cardTransaction, payment, and note fields.
 */
export function mapCloverWebhook(rawPayload, options = {}) {
  if (isCloverWebhookNotification(rawPayload)) {
    const hydratedOrders = options.hydratedOrders;
    if (!hydratedOrders || typeof hydratedOrders !== 'object') {
      throw new PosMapperError(
        'clover_hydration_required',
        'Clover app webhook notifications carry objectId pointers only; hydrate via mapCloverNotification(..., { resolveOrder }) or pass hydratedOrders',
      );
    }
    const parsed = parseCloverWebhookNotification(rawPayload, {
      maxMerchants: options.maxMerchants,
      maxEventsPerMerchant: options.maxEventsPerMerchant,
    });
    const orderEvents = parsed.events.filter((ev) => ev.entityKind === 'order');
    if (orderEvents.length !== 1) {
      throw new PosMapperError(
        'clover_hydration_required',
        'mapCloverWebhook requires exactly one order notification when using hydratedOrders; use mapCloverNotification for multi-event notifications',
      );
    }
    const ev = orderEvents[0];
    const lookupKey = Object.hasOwn(hydratedOrders, ev.objectId)
      ? ev.objectId
      : Object.hasOwn(hydratedOrders, ev.entityId)
        ? ev.entityId
        : null;
    if (!lookupKey || !isPlainObject(hydratedOrders[lookupKey])) {
      throw new PosMapperError(
        'clover_hydration_required',
        'matching hydrated Clover order was not supplied in hydratedOrders',
      );
    }
    const hydrated = hydratedOrders[lookupKey];
    const enriched = {
      ...hydrated,
      id: hydrated.id ?? hydrated.orderId ?? ev.entityId,
      merchant: hydrated.merchant ?? { id: ev.merchantId },
      occurredAt:
        hydrated.clientCreatedTime ??
        hydrated.createdTime ??
        hydrated.modifiedTime ??
        hydrated.occurredAt ??
        ev.occurredAt,
    };
    const { base, items } = extractBaseFields(enriched, options);
    return buildClosedPosSyncPayload({ ...base, items });
  }

  const { base, items } = extractBaseFields(rawPayload, options);
  return buildClosedPosSyncPayload({ ...base, items });
}

/**
 * Maps a Clover POS batch payload (`{ elements: [...] }`, `{ orders: [...] }`, or array)
 * into closed `POST /api/apps/v1/inventory/pos-sync` payloads, suppressing non-finalized
 * (`open`/`OPEN`) orders and splitting discrete refund records cleanly.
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
    const movements = extractCloverMovements(record, options);
    for (const { base, items } of movements) {
      payloads.push(...buildChunkedPosSyncPayloads(base, items));
    }
  }
  return payloads;
}
