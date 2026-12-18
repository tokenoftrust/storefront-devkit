// Shared Cloudflare Workers + Durable Objects runtime for hosted Storefront Private Apps.
// Zero dependencies, Web Crypto + fetch only. Re-exported from packages/connector-kit/src/index.js.

export {
  lookupOwn,
  toOwnMap,
  safeFetch,
  scrubForLog,
  safeErrorSummary,
  createSafeError,
  createStructuredLogger,
} from './security.js';

export {
  USAGE_ANALYTICS_BINDING,
  USAGE_ANALYTICS_DATASET,
  DEFAULT_COST_CENTER,
  DEFAULT_OWNER_TEAM,
  hasUsageAnalytics,
  buildUsageDataPoint,
  writeUsageDataPoint,
} from './analytics.js';

export {
  createFifoQueue,
  createDoStateStore,
  createSeenEventsStore,
} from './do-state-store.js';

export {
  DEFAULT_PROVIDER_CREDENTIALS_PATH,
  derivePublicJwk,
  verifySigningKeyReady,
  resolveWorkerSigningConfig,
  refusalBody,
  createWorkerTot,
  fetchProviderCredentials,
} from './tot-worker.js';

export {
  HostedInstallDO,
  createInstallDurableObject,
} from './install-do.js';

export {
  DEFAULT_ALLOWED_ORIGINS,
  allowedStorefrontOrigins,
  resolveAllowedOrigin,
  normalizeInstallEnv,
  doNameForInstall,
  createHostedWorker,
} from './worker.js';
