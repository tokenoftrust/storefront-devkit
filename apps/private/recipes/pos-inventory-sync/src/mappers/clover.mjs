// Pure Clover POS webhook & batch mapper.
// Supports both:
// 1. Real Clover POS app webhook notifications (`{ appId, merchants: { [merchantId]: [{ objectId, type, ts }] } }`)
//    via bounded `parseCloverWebhookNotification` + `mapCloverNotification(..., { resolveOrder })`
//    (or synchronous `hydratedOrders` lookup on `mapCloverWebhook`).
//    Accepts Clover's documented single- and multi-letter entity tokens (e.g. O:, I:, IC:, IG:, C:, P:),
//    skipping non-inventory tokens, requiring positively proven payment/refund movement semantics
//    (never treating `state: "locked"` alone as paid; suppressing open, unpaid, voided, manual CREDITED
//    without discrete refund records, and ambiguous snapshots), preserving original sale legs
//    independently of later `line.refunded` flags, and requiring stable discrete refund record identity
//    (`refunds[].{ id, lineItems }` or explicit `refundId` / trusted `order.refunded` event) so partial
//    and cumulative refunds never collide or double-restock.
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
const FINALIZED_SALE_PAYMENT_STATES = new Set(['PAID', 'REFUNDED', 'PARTIALLY_REFUNDED']);
const TRUSTED_PAID_EVENTS = new Set(['order.paid']);
const TRUSTED_REFUND_EVENTS = new Set(['order.refunded']);
const TRUSTED_ADJUSTMENT_EVENTS = new Set(['inventory.adjusted']);
const VOIDED_STATES = new Set(['voided', 'cancelled', 'canceled', 'deleted']);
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
      : isPlainObject(raw?.refund)
        ? [raw.refund]
        : [];
  return list.filter((entry) => isPlainObject(entry));
}

function getDiscreteRefundRecordsWithLines(raw) {
  return extractCloverRefundRecords(raw).filter(
    (rec) => rec.id != null && String(rec.id).trim() !== '' && extractCloverLines(rec).length > 0,
  );
}

function isCloverAdjustmentEvent(raw) {
  const eventType = String(raw?.eventType ?? raw?.type ?? '').toLowerCase();
  return (
    TRUSTED_ADJUSTMENT_EVENTS.has(eventType) ||
    raw?.kind === 'adjustment' ||
    Array.isArray(raw?.adjustments)
  );
}

function isCloverVoided(raw) {
  const state = String(raw?.state ?? '').toLowerCase();
  const paymentState = String(raw?.paymentState ?? '').toUpperCase();
  const eventType = String(raw?.eventType ?? raw?.type ?? '').toLowerCase();
  return (
    raw?.voided === true ||
    VOIDED_STATES.has(state) ||
    paymentState === 'VOIDED' ||
    eventType === 'order.voided' ||
    eventType === 'order.cancelled'
  );
}

/**
 * Positive movement-semantics guard for hydrated Clover orders/adjustments.
 * Admits ONLY:
 * - explicit inventory adjustments (`eventType: "inventory.adjusted"`, `kind: "adjustment"`, or `adjustments[]`),
 * - non-voided orders with proven payment (`paymentState` in `PAID | REFUNDED | PARTIALLY_REFUNDED`),
 * - non-voided `CREDITED` orders ONLY when backed by discrete `refunds[].{ id, lineItems }` records, or
 * - non-voided trusted mapper events (`eventType: "order.paid"` or `eventType: "order.refunded"`)
 *   when `paymentState` is omitted.
 * Never treats `state: "locked"` alone as paid (Clover sets `locked` when line items are added).
 * Suppresses `open`, `OPEN`, `UNPAID`, `PARTIALLY_PAID`, `voided`, manual `CREDITED` without
 * discrete refund records, and ambiguous snapshots.
 */
export function isCloverOrderFinalized(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (isCloverAdjustmentEvent(raw)) return true;
  if (isCloverVoided(raw)) return false;

  const eventType = String(raw.eventType ?? raw.type ?? '').toLowerCase();
  const state = String(raw.state ?? '').toLowerCase();
  const hasPaymentState =
    raw.paymentState !== undefined &&
    raw.paymentState !== null &&
    String(raw.paymentState).trim() !== '';
  const paymentState = hasPaymentState ? String(raw.paymentState).toUpperCase() : '';

  if (hasPaymentState) {
    if (paymentState === 'CREDITED') {
      // Manual dollar credits do not move physical stock unless backed by discrete refund records.
      return getDiscreteRefundRecordsWithLines(raw).length > 0;
    }
    return FINALIZED_SALE_PAYMENT_STATES.has(paymentState);
  }

  // Without paymentState, accept ONLY explicit trusted mapper events (never state:"locked" alone).
  if (state === 'open') return false;
  if (TRUSTED_PAID_EVENTS.has(eventType)) return true;
  if (TRUSTED_REFUND_EVENTS.has(eventType)) return true;
  return false;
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

function parseCloverLineQuantity(line) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new PosMapperError('invalid_items', 'each Clover line item must be an object');
  }
  if (line.quantity != null) {
    return parseStrictNumber(line.quantity, 'invalid_quantity_delta');
  }
  if (line.unitQty != null) {
    const scaled = parseStrictNumber(line.unitQty, 'invalid_quantity_delta') / 1000;
    if (!Number.isInteger(scaled)) {
      throw new PosMapperError('invalid_quantity_delta', 'Clover unitQty must resolve to a whole unit count');
    }
    return scaled;
  }
  return 1;
}

/**
 * Classifies an original Clover order sale line.
 * Intentionally ignores historical `line.refunded` flags so regenerating the sale leg from a
 * later `PARTIALLY_REFUNDED` / `REFUNDED` snapshot preserves the exact `-qty` sale movement.
 */
function classifyCloverSaleLine(line) {
  const rawQty = parseCloverLineQuantity(line);
  if (rawQty === 0) return null;
  const sku = line.item?.sku ?? line.sku;
  return { sku, quantityDelta: -Math.abs(rawQty), kind: 'sale' };
}

/**
 * Classifies an explicit Clover return/refund line into a positive `+qty` return movement.
 */
function classifyCloverReturnLine(line) {
  const rawQty = parseCloverLineQuantity(line);
  if (rawQty === 0) return null;
  const sku = line.item?.sku ?? line.sku;
  return { sku, quantityDelta: Math.abs(rawQty), kind: 'return' };
}

/**
 * Classifies a Clover inventory adjustment line into a signed non-zero adjustment movement.
 */
function classifyCloverAdjustmentLine(line) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new PosMapperError('invalid_items', 'each Clover line item must be an object');
  }
  const sku = line.item?.sku ?? line.sku;
  const rawDelta = line.quantityDelta ?? line.delta;
  const delta = parseStrictNumber(rawDelta, 'invalid_quantity_delta');
  if (delta === 0) return null;
  return { sku, quantityDelta: delta, kind: 'adjustment' };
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

/**
 * Extracts one or more closed-schema movement specs from a hydrated Clover record using
 * positive movement semantics:
 * - Open, `locked`-without-paymentState, voided, manual `CREDITED` without discrete refund records,
 *   and ambiguous snapshots -> `[]`.
 * - Explicit inventory adjustments -> `[adj]`.
 * - Finalized orders with discrete `refunds` records carrying `{ id, lineItems }` -> `[sale, refund_1, ...]`
 *   where the `sale` leg is invariant to historical `line.refunded` flags so both paid-first and
 *   refund-first arrivals converge cleanly with zero 409 conflict and zero double-restock.
 * - Trusted standalone refund events (`eventType: "order.refunded"`) or whole-order refund snapshots
 *   carrying an explicit `refundId` / `refund.id` -> `[refund]`.
 * - Flag-only refunded snapshots (`PARTIALLY_REFUNDED` / `REFUNDED` or `line.refunded: true`) that
 *   omit discrete refund movement identity (`refunds[].{ id, lineItems }` or `refundId`) fail closed
 *   with `clover_refund_hydration_required` so cumulative flag updates never conflict or lose later items.
 * - Plain `PAID` (or trusted `order.paid`) orders -> `[sale]`.
 */
function extractCloverMovements(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PosMapperError('invalid_payload', 'Clover payload must be an object');
  }
  if (!isCloverOrderFinalized(raw)) {
    return [];
  }

  const rawOrderId = raw.id ?? raw.orderId ?? raw.externalTxId;
  const { registerId, storeId, locationId } = resolveCommonContext(raw, options);
  const saleOccurredAt = raw.clientCreatedTime ?? raw.createdTime ?? raw.modifiedTime ?? raw.occurredAt;

  // 1. Inventory adjustment event
  if (isCloverAdjustmentEvent(raw)) {
    const adjItems = extractCloverLines(raw).map(classifyCloverAdjustmentLine).filter(Boolean);
    return [
      {
        base: {
          posProvider: 'clover',
          externalTxId: deriveCloverMovementTxId({
            merchantId: storeId,
            movementKind: 'adj',
            orderId: rawOrderId,
          }),
          ...(registerId !== undefined ? { registerId } : {}),
          locationId,
          occurredAt: raw.modifiedTime ?? raw.clientCreatedTime ?? raw.createdTime ?? raw.occurredAt,
        },
        items: adjItems,
      },
    ];
  }

  const eventType = String(raw.eventType ?? raw.type ?? '').toLowerCase();
  const paymentState = String(raw.paymentState ?? '').toUpperCase();
  const refundRecords = extractCloverRefundRecords(raw);
  const refundRecordsWithLines = getDiscreteRefundRecordsWithLines(raw);
  const rawOrderLines = extractCloverLines(raw);
  const movements = [];

  // 2. Discrete refund records carrying stable refund.id and explicit line items
  if (refundRecordsWithLines.length > 0) {
    // Preserve original sale leg independently of later `line.refunded` flags (except manual CREDITED).
    if (paymentState !== 'CREDITED' && rawOrderLines.length > 0) {
      const saleItems = rawOrderLines.map(classifyCloverSaleLine).filter(Boolean);
      if (saleItems.length > 0) {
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
            occurredAt: saleOccurredAt,
          },
          items: saleItems,
        });
      }
    }

    for (const refund of refundRecordsWithLines) {
      const refundItems = extractCloverLines(refund).map(classifyCloverReturnLine).filter(Boolean);
      if (refundItems.length === 0) continue;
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
        items: refundItems,
      });
    }
    return movements;
  }

  // 3. Explicitly normalized standalone return event (`eventType: "order.refunded"`) carrying return-only lines.
  //    Raw Clover order snapshots (`PARTIALLY_REFUNDED` / `REFUNDED` / `CREDITED` or top-level `refundId`
  //    with amount-only refund records) NEVER reuse `order.lineItems` as returned merchandise.
  if (TRUSTED_REFUND_EVENTS.has(eventType)) {
    const explicitRefundId = raw.refundId ?? raw.refund?.id;
    const returnItems = rawOrderLines.map(classifyCloverReturnLine).filter(Boolean);
    return [
      {
        base: {
          posProvider: 'clover',
          externalTxId: deriveCloverMovementTxId({
            merchantId: storeId,
            movementKind: 'refund',
            orderId: rawOrderId,
            refundId: explicitRefundId,
          }),
          ...(registerId !== undefined ? { registerId } : {}),
          locationId,
          occurredAt: raw.modifiedTime ?? saleOccurredAt,
        },
        items: returnItems,
      },
    ];
  }

  // 4. Refuse flag-only or amount-only refund snapshots lacking discrete refund-scoped line items
  //    (`refunds[].{ id, lineItems }` or `refund.{ id, lineItems }`). Amount-only partial refunds and
  //    top-level `refundId` values do not describe merchandise movement and must never invent returns
  //    from `order.lineItems`.
  const hasFlaggedReturnLine = rawOrderLines.some(
    (line) => isPlainObject(line) && (line.refunded === true || line.kind === 'return'),
  );
  if (
    hasFlaggedReturnLine ||
    raw.refunded === true ||
    raw.refundId != null ||
    raw.refund != null ||
    refundRecords.length > 0 ||
    paymentState === 'PARTIALLY_REFUNDED' ||
    paymentState === 'REFUNDED' ||
    paymentState === 'CREDITED'
  ) {
    throw new PosMapperError(
      'clover_refund_hydration_required',
      'Clover refunded order snapshots require discrete refund records with refund-scoped lineItems (expand=refunds,lineItems) or a normalized standalone order.refunded event; amount-only and flag-only snapshots never invent returns from order.lineItems',
    );
  }

  // 5. Proven paid sale (`paymentState: "PAID"` or trusted `eventType: "order.paid"`)
  const saleItems = rawOrderLines.map(classifyCloverSaleLine).filter(Boolean);
  return [
    {
      base: {
        posProvider: 'clover',
        externalTxId: deriveCloverMovementTxId({
          merchantId: storeId,
          movementKind: 'sale',
          orderId: rawOrderId,
        }),
        ...(registerId !== undefined ? { registerId } : {}),
        locationId,
        occurredAt: saleOccurredAt,
      },
      items: saleItems,
    },
  ];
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
 * open/locked-without-payment/voided/ambiguous orders, requires discrete refund identity for
 * refund snapshots, preserves original sale legs independently of later `line.refunded` flags,
 * strips all PII, and returns closed-schema `POST /api/apps/v1/inventory/pos-sync` payloads.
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
 * Fails closed with `clover_order_not_finalized` on open, `locked`-without-paymentState, voided,
 * manual `CREDITED`, or ambiguous orders, with `clover_refund_hydration_required` on flag-only
 * refund snapshots lacking discrete refund identity, and with `clover_hydration_required` on raw
 * `{ appId, merchants }` notifications without `hydratedOrders`. Drops all PII fields.
 */
export function mapCloverWebhook(rawPayload, options = {}) {
  let target = rawPayload;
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
    target = {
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
  }

  const movements = extractCloverMovements(target, options);
  if (movements.length === 0) {
    throw new PosMapperError(
      'clover_order_not_finalized',
      'Clover order is open, locked without proven paymentState, voided, credited without discrete refunds, or lacks finalized movement semantics',
    );
  }
  if (movements.length > 1) {
    throw new PosMapperError(
      'clover_multiple_movements',
      'Clover order contains both sale and refund legs; use mapCloverNotification or mapCloverBatch',
    );
  }
  return buildClosedPosSyncPayload({ ...movements[0].base, items: movements[0].items });
}

/**
 * Maps a Clover POS batch payload (`{ elements: [...] }`, `{ orders: [...] }`, or array)
 * into closed `POST /api/apps/v1/inventory/pos-sync` payloads, suppressing open/locked-unpaid/voided/ambiguous
 * orders and splitting discrete refund records cleanly.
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
