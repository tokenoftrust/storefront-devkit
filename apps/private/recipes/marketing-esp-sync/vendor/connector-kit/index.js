// connector-kit: the reviewed client half of the Storefront Private Apps
// contract (apps/private/contract). Vendor this directory; do not edit it in
// place. Zero dependencies, ESM, Web Crypto and fetch only.

export const KIT_VERSION = '1.5.0';
export const CONTRACT_VERSION = 'private-apps@1.8';

export { ConnectorAuthClient, CLIENT_ASSERTION_TYPE, CLIENT_AUTH_METHODS, MAX_ASSERTION_LIFETIME_SECONDS } from './auth.js';
export { WebhookReceiver, MemorySeenEventStore, WEBHOOK_REFUSALS, EVENT_TYPE_PREFIX, DEFAULT_MAX_BODY_BYTES, normalizeHeaders } from './webhook.js';
export { ApiClient, newIdempotencyKey, deriveIdempotencyKey } from './api.js';
export { AuthorizationMetadata, StaticSigningKeys, importWebhookSigningKey, normalizeOrigin, METADATA_PATH, TOKEN_PATH, API_PREFIX } from './metadata.js';
export { ConnectorError, ApiError, AuthError, TransportError, safeCode } from './errors.js';
export { DEFAULT_RETRY_POLICY, RETRYABLE_STATUS, parseRetryAfter } from './retry.js';
export { createRateLimiter } from './rate-limit.js';
export { createNamespaces } from './generated.js';
export { parseSse } from './sse.js';
export {
  contentDigestFor,
  verifyContentDigest,
  verifyMessageSignature,
  SIGNATURE_LABEL,
  SIGNATURE_ALG,
  ED25519_SIGNATURE_ALG,
  SIGNATURE_ALGORITHMS,
  REQUIRED_COMPONENTS,
} from './http-signature.js';

export {
  lookupOwn,
  toOwnMap,
  safeFetch,
  scrubForLog,
  safeErrorSummary,
  createSafeError,
  createStructuredLogger,
  USAGE_ANALYTICS_BINDING,
  USAGE_ANALYTICS_DATASET,
  DEFAULT_COST_CENTER,
  DEFAULT_OWNER_TEAM,
  hasUsageAnalytics,
  buildUsageDataPoint,
  writeUsageDataPoint,
  createFifoQueue,
  createDoStateStore,
  createSeenEventsStore,
  DEFAULT_PROVIDER_CREDENTIALS_PATH,
  derivePublicJwk,
  verifySigningKeyReady,
  resolveWorkerSigningConfig,
  refusalBody,
  createWorkerTot,
  fetchProviderCredentials,
  HostedInstallDO,
  createInstallDurableObject,
  DEFAULT_ALLOWED_ORIGINS,
  allowedStorefrontOrigins,
  resolveAllowedOrigin,
  normalizeInstallEnv,
  doNameForInstall,
  createHostedWorker,
} from './hosted-worker/index.js';

export {
  DIGEST_RE,
  COMPATIBILITY_DATE_RE,
  DO_BINDING_NAME_RE,
  DO_CLASS_NAME_RE,
  MIGRATION_TAG_RE,
  ENTRY_PATH_RE,
  ALLOWED_BUNDLE_EXTENSIONS,
  FORBIDDEN_ARTIFACT_BASENAMES,
  FORBIDDEN_INFRA_KEYS,
  canonicalizeJson,
  computeCanonicalDigest,
  validateRelativeArtifactPath,
  validateArtifactFilePath,
  computeHostedReleaseDigestsFromEntries,
  findDestructiveDoMigrations,
  validateInfraDescriptor,
  evaluateLocalCdReleaseDiff,
} from './hosted-cd/index.js';

export {
  DEFAULT_TEST_CARRIERS,
  DEFAULT_TEST_RECIPIENT,
  contractOrderLineItem,
  contractOrder,
  CONTRACT_ORDER_FIXTURES,
  fulfillmentAssignment,
  createFakeStorefront,
} from './order-fixtures.js';
