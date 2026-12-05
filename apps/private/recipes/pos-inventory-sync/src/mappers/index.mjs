// Provider mapper registry & closed-schema POS sync normalizer exports.
// Null-prototype dispatch table prevents Object.prototype key traversal.
import { PosMapperError } from './shared.mjs';
import { mapLightspeedBatch, mapLightspeedWebhook } from './lightspeed.mjs';
import { mapKoronaBatch, mapKoronaWebhook } from './korona.mjs';
import { mapCloverBatch, mapCloverWebhook } from './clover.mjs';

export {
  ALLOWED_ITEM_KEYS,
  ALLOWED_TOP_LEVEL_KEYS,
  EXTERNAL_TX_ID_RE,
  FORBIDDEN_SERVER_DERIVED_KEYS,
  LOCATION_ID_RE,
  MAX_BATCH_ITEMS,
  MAX_BODY_BYTES,
  POS_ITEM_KINDS,
  POS_PROVIDERS,
  PosMapperError,
  REGISTER_ID_RE,
  SKU_RE,
  assertClosedPosSyncPayload,
  buildChunkedPosSyncPayloads,
  buildClosedPosSyncPayload,
  deriveChunkExternalTxId,
  normalizeIdentifier,
  normalizeOccurredAt,
  normalizePosItem,
  resolveLocationId,
} from './shared.mjs';

export { mapLightspeedWebhook, mapLightspeedBatch } from './lightspeed.mjs';
export { mapKoronaWebhook, mapKoronaBatch } from './korona.mjs';
export {
  isCloverOrderFinalized,
  isCloverWebhookNotification,
  mapCloverBatch,
  mapCloverNotification,
  mapCloverWebhook,
  parseCloverWebhookNotification,
} from './clover.mjs';

export const PROVIDER_MAPPERS = Object.freeze(
  Object.assign(Object.create(null), {
    lightspeed: Object.freeze({ mapWebhook: mapLightspeedWebhook, mapBatch: mapLightspeedBatch }),
    korona: Object.freeze({ mapWebhook: mapKoronaWebhook, mapBatch: mapKoronaBatch }),
    clover: Object.freeze({ mapWebhook: mapCloverWebhook, mapBatch: mapCloverBatch }),
  }),
);

function getProviderMapper(provider) {
  const key = typeof provider === 'string' ? provider.toLowerCase() : '';
  if (!Object.hasOwn(PROVIDER_MAPPERS, key)) {
    throw new PosMapperError('invalid_provider', 'Unsupported POS provider (expected lightspeed, korona, or clover)');
  }
  return PROVIDER_MAPPERS[key];
}

export function mapPosWebhook(provider, rawPayload, options = {}) {
  return getProviderMapper(provider).mapWebhook(rawPayload, options);
}

export function mapPosBatch(provider, rawBatch, options = {}) {
  return getProviderMapper(provider).mapBatch(rawBatch, options);
}
