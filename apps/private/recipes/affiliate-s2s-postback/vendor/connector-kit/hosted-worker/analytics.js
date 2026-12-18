// Zero-PII Cloudflare Workers Analytics Engine usage attribution writer.
// Emits standardized points to `env.APP_USAGE_ANALYTICS` (dataset:
// `storefront_hosted_app_usage`) and safely no-ops when unbound in tests.

export const USAGE_ANALYTICS_BINDING = 'APP_USAGE_ANALYTICS';
export const USAGE_ANALYTICS_DATASET = 'storefront_hosted_app_usage';
export const DEFAULT_COST_CENTER = 'storefront-hosted-apps';
export const DEFAULT_OWNER_TEAM = 'storefront-platform';

function safeBlob(value, maxLen = 128) {
  if (value === undefined || value === null) return '';
  const str = String(value).replace(/[\r\n\0]/g, ' ').trim();
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

function safeDouble(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function safeProviderStatus(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 100 && value <= 599 ? String(value) : '';
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^[1-5]\d{2}$/.test(trimmed) ? trimmed : '';
  }
  return '';
}

/**
 * Returns true when the Worker environment exposes a usable Analytics Engine binding.
 */
export function hasUsageAnalytics(env) {
  return Boolean(env && env[USAGE_ANALYTICS_BINDING] && typeof env[USAGE_ANALYTICS_BINDING].writeDataPoint === 'function');
}

/**
 * Build the standardized zero-PII Analytics Engine data point:
 *   indexes: [tenantId || "platform"]
 *   blobs:   [appSlug, workerEnv, routeOrEvent, outcome, String(providerStatus ?? "")]
 *   doubles: [durationMs, providerCalls, bytesProcessed, errorCount]
 */
export function buildUsageDataPoint({
  tenantId,
  appSlug,
  workerEnv,
  routeOrEvent,
  outcome,
  providerStatus = '',
  durationMs = 0,
  providerCalls = 0,
  bytesProcessed = 0,
  errorCount = 0,
} = {}) {
  const index = safeBlob(tenantId, 96) || 'platform';
  return {
    indexes: [index],
    blobs: [
      safeBlob(appSlug, 64),
      safeBlob(workerEnv, 32),
      safeBlob(routeOrEvent, 96),
      safeBlob(outcome, 64),
      safeProviderStatus(providerStatus),
    ],
    doubles: [
      safeDouble(durationMs),
      safeDouble(providerCalls),
      safeDouble(bytesProcessed),
      safeDouble(errorCount),
    ],
  };
}

/**
 * Emit one zero-PII usage/consumption point to `env.APP_USAGE_ANALYTICS`.
 * Safe no-op when unbound (tests or local dev); never throws into request flow.
 */
export function writeUsageDataPoint(env, point) {
  if (!hasUsageAnalytics(env)) return false;
  try {
    const payload = buildUsageDataPoint({
      appSlug: env?.APP_SLUG ?? '',
      workerEnv: env?.WORKER_ENV ?? 'preview',
      ...point,
    });
    env[USAGE_ANALYTICS_BINDING].writeDataPoint(payload);
    return true;
  } catch {
    return false;
  }
}
