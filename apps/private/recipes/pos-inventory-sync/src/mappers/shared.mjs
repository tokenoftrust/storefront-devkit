// Shared closed-schema normalization, register-to-location resolution, and strict PII guard
// for POST /api/apps/v1/inventory/pos-sync. Zero external dependencies, zero I/O.
import { createHash } from 'node:crypto';

export const POS_PROVIDERS = Object.freeze(['lightspeed', 'korona', 'clover', 'custom']);
export const POS_ITEM_KINDS = Object.freeze(['sale', 'return', 'adjustment']);
export const MAX_BATCH_ITEMS = 250;
export const MAX_BODY_BYTES = 131_072;

export const EXTERNAL_TX_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const REGISTER_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
export const LOCATION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const SKU_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
const ISO_8601_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const STRICT_NUMBER_STRING_RE = /^[+-]?\d+(?:\.\d+)?$/;
const EMAIL_LIKE_RE = /@/;
const PHONE_LIKE_RE = /(?:\+\d[\d ()-]{8,}\d|\b\d{3}[- .]\d{3}[- .]\d{4}\b)/;

export const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'posProvider',
  'externalTxId',
  'registerId',
  'locationId',
  'occurredAt',
  'items',
]);
export const ALLOWED_ITEM_KEYS = new Set(['sku', 'quantityDelta', 'kind']);
export const FORBIDDEN_SERVER_DERIVED_KEYS = new Set(['asOf', 'source', 'sourceEventId', 'actorId']);

/**
 * Typed mapper refusal whose message never echoes raw customer/cashier input.
 */
export class PosMapperError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PosMapperError';
    this.code = code;
  }
}

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Strictly parses a finite numeric value from a JS number or decimal numeric string.
 * Rejects booleans, null, undefined, blank strings, objects, arrays, NaN, and Infinity.
 */
export function parseStrictNumber(raw, code = 'invalid_quantity_delta') {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new PosMapperError(code, 'numeric value must be finite');
    }
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!STRICT_NUMBER_STRING_RE.test(trimmed)) {
      throw new PosMapperError(code, 'numeric string is malformed');
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      throw new PosMapperError(code, 'numeric value must be finite');
    }
    return parsed;
  }
  throw new PosMapperError(code, 'numeric value must be a finite number or numeric string');
}

/**
 * Validates and normalizes an opaque identifier (`externalTxId`, `registerId`, `locationId`, `sku`).
 * Accepts only strings or safe integers; fails closed on booleans, objects, empty values,
 * whitespace, `@` (email-like PII), phone-like patterns, or out-of-range characters.
 */
export function normalizeIdentifier(raw, { field, regex, code, prefix = '' }) {
  if (typeof raw !== 'string' && !(typeof raw === 'number' && Number.isSafeInteger(raw))) {
    throw new PosMapperError(code, `${field} is required`);
  }
  const trimmed = String(raw).trim();
  if (!trimmed || EMAIL_LIKE_RE.test(trimmed) || PHONE_LIKE_RE.test(trimmed)) {
    throw new PosMapperError(code, `${field} must be an opaque non-PII identifier`);
  }
  const value = prefix && !trimmed.startsWith(prefix) ? `${prefix}${trimmed}` : trimmed;
  if (!regex.test(value)) {
    throw new PosMapperError(code, `${field} does not match the closed identifier pattern`);
  }
  return value;
}

function assertStrictWireIdentifier(raw, { field, regex, code }) {
  if (typeof raw !== 'string' || raw !== raw.trim()) {
    throw new PosMapperError(code, `${field} must be a trimmed non-empty string`);
  }
  if (!raw || EMAIL_LIKE_RE.test(raw) || PHONE_LIKE_RE.test(raw) || !regex.test(raw)) {
    throw new PosMapperError(code, `${field} does not match the closed identifier pattern`);
  }
  return raw;
}

/**
 * Resolves a POS register or store identifier to an active Storefront `locationId`
 * using `Object.hasOwn` lookups (never consulting Object.prototype).
 */
export function resolveLocationId({
  registerId,
  storeId,
  locationId,
  registerToLocationMap,
  defaultLocationId,
} = {}) {
  const map = registerToLocationMap && typeof registerToLocationMap === 'object' ? registerToLocationMap : null;
  const candidates = [];
  if (map && (typeof registerId === 'string' || (typeof registerId === 'number' && Number.isSafeInteger(registerId)))) {
    const k = String(registerId).trim();
    if (k && Object.hasOwn(map, k)) candidates.push(map[k]);
  }
  if (map && (typeof storeId === 'string' || (typeof storeId === 'number' && Number.isSafeInteger(storeId)))) {
    const k = String(storeId).trim();
    if (k && Object.hasOwn(map, k)) candidates.push(map[k]);
  }
  if (locationId !== undefined && locationId !== null) candidates.push(locationId);
  if (defaultLocationId !== undefined && defaultLocationId !== null) candidates.push(defaultLocationId);

  const chosen = candidates.find(
    (v) => (typeof v === 'string' && v.trim() !== '') || (typeof v === 'number' && Number.isSafeInteger(v)),
  );
  return normalizeIdentifier(chosen, {
    field: 'locationId',
    regex: LOCATION_ID_RE,
    code: 'invalid_location_id',
  });
}

function parseStrictIso8601(raw) {
  if (typeof raw !== 'string') {
    throw new PosMapperError('invalid_occurred_at', 'occurredAt must be a strict ISO-8601 timestamp string');
  }
  const match = ISO_8601_RE.exec(raw);
  if (!match) {
    throw new PosMapperError('invalid_occurred_at', 'occurredAt must be a strict ISO-8601 timestamp with timezone');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const frac = match[7] ?? '';
  const tz = match[8];
  const tzSign = match[9];
  const tzHour = match[10] ? Number(match[10]) : 0;
  const tzMin = match[11] ? Number(match[11]) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new PosMapperError('invalid_occurred_at', 'occurredAt contains out-of-range calendar or clock components');
  }
  if (tz !== 'Z' && (tzHour > 23 || tzMin > 59)) {
    throw new PosMapperError('invalid_occurred_at', 'occurredAt timezone offset is out of range');
  }
  // Verify the calendar date exists (rejects impossible dates such as 2026-02-31).
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new PosMapperError('invalid_occurred_at', 'occurredAt calendar date does not exist');
  }
  const ms = Number(frac.slice(0, 3).padEnd(3, '0'));
  const offsetMinutes = tz === 'Z' ? 0 : (tzSign === '+' ? 1 : -1) * (tzHour * 60 + tzMin);
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  const date = new Date(utcMs);
  if (Number.isNaN(date.getTime())) {
    throw new PosMapperError('invalid_occurred_at', 'occurredAt timestamp could not be parsed');
  }
  return date.toISOString();
}

/**
 * Normalizes an ISO-8601 / RFC 3339 timestamp string (including up to 9 fractional second digits)
 * or Unix epoch timestamp (milliseconds or seconds) into a strict UTC ISO-8601 string.
 */
export function normalizeOccurredAt(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Values below 1e11 are treated as epoch seconds; otherwise epoch milliseconds.
    const ms = Math.abs(raw) < 1e11 ? raw * 1000 : raw;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) {
      throw new PosMapperError('invalid_occurred_at', 'occurredAt epoch timestamp is invalid');
    }
    return date.toISOString();
  }
  if (typeof raw === 'string') {
    return parseStrictIso8601(raw.trim());
  }
  throw new PosMapperError('invalid_occurred_at', 'occurredAt is required');
}

/**
 * Normalizes a single POS item into the closed `{ sku, quantityDelta, kind }` contract shape
 * and enforces the API sign invariants (`sale < 0`, `return > 0`, `adjustment !== 0`).
 */
export function normalizePosItem(rawItem) {
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
    throw new PosMapperError('invalid_items', 'each item must be an object');
  }
  const sku = normalizeIdentifier(rawItem.sku, {
    field: 'sku',
    regex: SKU_RE,
    code: 'invalid_sku',
  });
  const kind = rawItem.kind;
  if (typeof kind !== 'string' || !POS_ITEM_KINDS.includes(kind)) {
    throw new PosMapperError('invalid_kind', 'item kind must be sale, return, or adjustment');
  }
  const delta = parseStrictNumber(rawItem.quantityDelta, 'invalid_quantity_delta');
  if (!Number.isSafeInteger(delta) || delta === 0) {
    throw new PosMapperError('invalid_quantity_delta', 'quantityDelta must be a non-zero safe integer');
  }
  if (kind === 'sale' && delta >= 0) {
    throw new PosMapperError('invalid_quantity_delta', 'sale items must have a negative quantityDelta');
  }
  if (kind === 'return' && delta <= 0) {
    throw new PosMapperError('invalid_quantity_delta', 'return items must have a positive quantityDelta');
  }
  return { sku, quantityDelta: delta, kind };
}

/**
 * Defense-in-depth wire validator proving a payload conforms strictly to the closed
 * `POST /api/apps/v1/inventory/pos-sync` JSON contract with strict wire types,
 * zero server-derived fields, and zero PII.
 */
export function assertClosedPosSyncPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new PosMapperError('invalid_payload', 'payload must be a plain object');
  }
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_SERVER_DERIVED_KEYS.has(key)) {
      throw new PosMapperError('forbidden_server_field', 'server-derived field is forbidden');
    }
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      throw new PosMapperError('pii_detected', 'unexpected top-level field rejected by closed schema');
    }
  }
  if (typeof payload.posProvider !== 'string' || !POS_PROVIDERS.includes(payload.posProvider)) {
    throw new PosMapperError('invalid_provider', 'posProvider must be lightspeed, korona, clover, or custom');
  }
  assertStrictWireIdentifier(payload.externalTxId, {
    field: 'externalTxId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_external_tx_id',
  });
  if (payload.registerId !== undefined) {
    assertStrictWireIdentifier(payload.registerId, {
      field: 'registerId',
      regex: REGISTER_ID_RE,
      code: 'invalid_register_id',
    });
  }
  assertStrictWireIdentifier(payload.locationId, {
    field: 'locationId',
    regex: LOCATION_ID_RE,
    code: 'invalid_location_id',
  });
  if (typeof payload.occurredAt !== 'string' || payload.occurredAt !== payload.occurredAt.trim()) {
    throw new PosMapperError('invalid_occurred_at', 'occurredAt must be a trimmed ISO-8601 string');
  }
  parseStrictIso8601(payload.occurredAt);
  if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > MAX_BATCH_ITEMS) {
    throw new PosMapperError('invalid_items', `items must contain 1..${MAX_BATCH_ITEMS} entries`);
  }
  for (const item of payload.items) {
    if (!isPlainObject(item)) {
      throw new PosMapperError('invalid_items', 'each item must be a plain object');
    }
    for (const key of Object.keys(item)) {
      if (!ALLOWED_ITEM_KEYS.has(key)) {
        throw new PosMapperError('pii_detected', 'unexpected item field rejected by closed schema');
      }
    }
    assertStrictWireIdentifier(item.sku, {
      field: 'sku',
      regex: SKU_RE,
      code: 'invalid_sku',
    });
    if (typeof item.kind !== 'string' || !POS_ITEM_KINDS.includes(item.kind)) {
      throw new PosMapperError('invalid_kind', 'item kind must be sale, return, or adjustment');
    }
    if (typeof item.quantityDelta !== 'number' || !Number.isSafeInteger(item.quantityDelta) || item.quantityDelta === 0) {
      throw new PosMapperError('invalid_quantity_delta', 'quantityDelta must be a non-zero safe integer number');
    }
    if (item.kind === 'sale' && item.quantityDelta >= 0) {
      throw new PosMapperError('invalid_quantity_delta', 'sale items must have a negative quantityDelta');
    }
    if (item.kind === 'return' && item.quantityDelta <= 0) {
      throw new PosMapperError('invalid_quantity_delta', 'return items must have a positive quantityDelta');
    }
  }
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (bytes > MAX_BODY_BYTES) {
    throw new PosMapperError('payload_too_large', `serialized payload exceeds ${MAX_BODY_BYTES} bytes`);
  }
  return payload;
}

/**
 * Constructs a strictly closed `POST /api/apps/v1/inventory/pos-sync` request object from
 * allowlisted scalar fields, structurally dropping all shopper/cashier PII and extra fields.
 */
export function buildClosedPosSyncPayload({
  posProvider,
  externalTxId,
  registerId,
  locationId,
  occurredAt,
  items,
}) {
  if (!POS_PROVIDERS.includes(posProvider)) {
    throw new PosMapperError('invalid_provider', 'posProvider must be lightspeed, korona, clover, or custom');
  }
  const cleanExternalTxId = normalizeIdentifier(externalTxId, {
    field: 'externalTxId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_external_tx_id',
  });
  const cleanRegisterId =
    registerId !== undefined && registerId !== null && String(registerId).trim() !== ''
      ? normalizeIdentifier(registerId, {
          field: 'registerId',
          regex: REGISTER_ID_RE,
          code: 'invalid_register_id',
        })
      : undefined;
  const cleanLocationId = normalizeIdentifier(locationId, {
    field: 'locationId',
    regex: LOCATION_ID_RE,
    code: 'invalid_location_id',
  });
  const cleanOccurredAt = normalizeOccurredAt(occurredAt);
  if (!Array.isArray(items) || items.length === 0) {
    throw new PosMapperError('invalid_items', 'at least one non-zero item is required');
  }
  const cleanItems = items.map(normalizePosItem);

  const payload = {
    posProvider,
    externalTxId: cleanExternalTxId,
    ...(cleanRegisterId !== undefined ? { registerId: cleanRegisterId } : {}),
    locationId: cleanLocationId,
    occurredAt: cleanOccurredAt,
    items: cleanItems,
  };
  return assertClosedPosSyncPayload(payload);
}

const CHUNK_ID_DOMAIN = 'pos-sync-chunk/v1';

/**
 * Derives a deterministic, bounded (<=128 char) chunk `externalTxId` from the full original
 * `externalTxId` and 1-based part index, domain-separated from unchunked transaction ids.
 */
export function deriveChunkExternalTxId(cleanExternalTxId, partIndex) {
  const digest = createHash('sha256')
    .update(`${CHUNK_ID_DOMAIN}:${cleanExternalTxId}:${partIndex}`)
    .digest('hex')
    .slice(0, 32);
  const suffix = `:p${partIndex}`;
  const overhead = 5 + digest.length + suffix.length; // "chk:" + ":" + digest + suffix
  const prefix = cleanExternalTxId.slice(0, Math.max(0, 128 - overhead));
  return prefix ? `chk:${prefix}:${digest}${suffix}` : `chk:${digest}${suffix}`;
}

/**
 * Splits a large list of normalized POS items (>250) into deterministic closed-schema payloads.
 * Payloads with <= 250 items are returned as a 1-element array preserving the exact `externalTxId`.
 */
export function buildChunkedPosSyncPayloads(base, rawItems, maxItems = MAX_BATCH_ITEMS) {
  if (!base || typeof base !== 'object' || Array.isArray(base)) {
    throw new PosMapperError('invalid_payload', 'base payload metadata must be an object');
  }
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > MAX_BATCH_ITEMS) {
    throw new PosMapperError('invalid_items', `maxItems must be an integer between 1 and ${MAX_BATCH_ITEMS}`);
  }
  const cleanExternalTxId = normalizeIdentifier(base.externalTxId, {
    field: 'externalTxId',
    regex: EXTERNAL_TX_ID_RE,
    code: 'invalid_external_tx_id',
  });
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new PosMapperError('invalid_items', 'at least one non-zero item is required');
  }
  if (rawItems.length <= maxItems) {
    return [buildClosedPosSyncPayload({ ...base, externalTxId: cleanExternalTxId, items: rawItems })];
  }
  const totalParts = Math.ceil(rawItems.length / maxItems);
  const payloads = [];
  for (let i = 0; i < totalParts; i++) {
    const slice = rawItems.slice(i * maxItems, (i + 1) * maxItems);
    payloads.push(
      buildClosedPosSyncPayload({
        ...base,
        externalTxId: deriveChunkExternalTxId(cleanExternalTxId, i + 1),
        items: slice,
      }),
    );
  }
  return payloads;
}
