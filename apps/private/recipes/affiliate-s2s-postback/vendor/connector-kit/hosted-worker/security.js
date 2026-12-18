// Security primitives for hosted Storefront Private App Workers:
//   - safeFetch: enforces redirect: 'manual' and refuses 3xx fail-closed
//   - scrubForLog / createStructuredLogger: depth-bounded fail-closed PII/secret scrubbing
//   - lookupOwn: Object.hasOwn allowlist / dictionary lookup immune to prototype keys
// Zero Node built-in imports; runs on Cloudflare Workers and Node >= 20.
import { TransportError, safeCode, safeRequestId, extractDiagnosticRef } from '../errors.js';

const DEFAULT_MAX_SCRUB_DEPTH = 6;
const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const PII_KEYS = /email|phone|identifier|shipto|recipient|address|postal|name$|company|line[12]|city|region|country|zip|street|^dob$|birth|^ip$/i;
const SECRET_KEYS = /secret|token|authorization|password|privatekey|^jwk$|cookie|bearer|apikey|xapikey|credential|sessionid|accesskey|^d$|^p$|^q$|^dp$|^dq$|^qi$|^oth$|^k$/i;

/**
 * Own-property dictionary lookup immune to prototype-chain keys
 * (`__proto__`, `constructor`, `toString`, `valueOf`, etc.).
 */
export function lookupOwn(map, key) {
  if (map === null || map === undefined || typeof map !== 'object') return undefined;
  if (typeof key !== 'string' || key === '') return undefined;
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/**
 * Build a null-prototype lookup dictionary from a plain object or entries iterable.
 */
export function toOwnMap(source) {
  const out = Object.create(null);
  if (!source || typeof source !== 'object') return out;
  const entries = typeof source[Symbol.iterator] === 'function' ? source : Object.entries(source);
  for (const [k, v] of entries) {
    if (typeof k === 'string' && k !== '') out[k] = v;
  }
  return out;
}

/**
 * Validate an outbound URL (HTTPS required unless loopback is explicitly allowed,
 * no userinfo, optional origin allowlist) and perform fetch with `redirect: 'manual'`.
 * Any 3xx response cancels its body and fails closed with `TransportError('redirect_refused')`.
 */
export async function safeFetch(
  url,
  init = {},
  {
    fetchImpl = globalThis.fetch,
    allowedOrigins,
    allowLoopbackHttp = false,
    timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  } = {},
) {
  let parsed;
  try {
    parsed = url instanceof URL ? url : new URL(String(url));
  } catch {
    throw new TransportError({ code: 'invalid_url', retryable: false });
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new TransportError({ code: 'userinfo_not_allowed', retryable: false });
  }
  const isLoopback = parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(allowLoopbackHttp && isLoopback)) {
    throw new TransportError({ code: 'insecure_url', retryable: false });
  }
  if (allowedOrigins !== undefined) {
    if (!Array.isArray(allowedOrigins) && !(allowedOrigins && typeof allowedOrigins[Symbol.iterator] === 'function')) {
      throw new TransportError({ code: 'origin_not_allowed', retryable: false });
    }
    const normalized = new Set(
      [...allowedOrigins]
        .map((o) => {
          try {
            return new URL(String(o)).origin;
          } catch {
            return '';
          }
        })
        .filter(Boolean),
    );
    if (normalized.size === 0 || !normalized.has(parsed.origin)) {
      throw new TransportError({ code: 'origin_not_allowed', retryable: false });
    }
  }

  const requestInit = {
    ...init,
    redirect: 'manual',
  };
  if (!requestInit.signal && Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof AbortSignal?.timeout === 'function') {
    requestInit.signal = AbortSignal.timeout(timeoutMs);
  }

  let res;
  try {
    res = await fetchImpl(parsed.href, requestInit);
  } catch (cause) {
    throw new TransportError({ code: 'network', retryable: true, cause });
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel?.().catch?.(() => {});
    throw new TransportError({
      code: 'redirect_refused',
      status: res.status,
      requestId: safeRequestId(res.headers?.get?.('tot-request-id')),
      retryable: false,
    });
  }
  return res;
}

/**
 * Depth-bounded, fail-closed PII and secret scrubber for structured logs.
 * Never returns unscrubbed descendants past `maxDepth`, never invokes getters,
 * `toJSON`, or overridden array methods, and strips prototype chains.
 */
export function scrubForLog(value, maxDepth = DEFAULT_MAX_SCRUB_DEPTH, depth = 0) {
  if (depth > maxDepth) return '[truncated]';
  if (typeof value === 'function' || typeof value === 'bigint' || typeof value === 'symbol') return undefined;
  if (value === null || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    const out = [];
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.hasOwn(descriptors, String(i)) ? descriptors[String(i)] : undefined;
      if (!desc || !desc.enumerable || !Object.hasOwn(desc, 'value')) continue;
      out.push(scrubForLog(desc.value, maxDepth, depth + 1));
    }
    return out;
  }

  const out = Object.create(null);
  for (const [k, desc] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (k === 'toJSON' || !desc.enumerable || !Object.hasOwn(desc, 'value')) continue;
    const normalized = k.replace(/[_-]/g, '');
    if (PII_KEYS.test(normalized)) out[k] = '[redacted]';
    else if (SECRET_KEYS.test(normalized)) out[k] = '[secret]';
    else out[k] = scrubForLog(desc.value, maxDepth, depth + 1);
  }
  return out;
}

function ownDataProp(value, key) {
  if (value === null || value === undefined || typeof value !== 'object') return undefined;
  const desc = Object.getOwnPropertyDescriptor(value, key);
  return desc && Object.hasOwn(desc, 'value') ? desc.value : undefined;
}

/**
 * Extract bounded, non-PII error diagnostics without ever copying `err.message`,
 * `err.stack`, or invoking accessor hooks.
 */
export function safeErrorSummary(err) {
  const code = safeCode(ownDataProp(err, 'code') ?? 'error');
  const rawStatus = ownDataProp(err, 'status');
  const status = typeof rawStatus === 'number' && Number.isInteger(rawStatus) ? rawStatus : undefined;
  const requestId = safeRequestId(ownDataProp(err, 'requestId'));
  const diagnosticRef = extractDiagnosticRef(
    { get: () => null },
    { diagnosticRef: ownDataProp(err, 'diagnosticRef'), diagnostic_ref: ownDataProp(err, 'diagnostic_ref') },
  );
  const summary = Object.create(null);
  summary.code = code;
  if (status !== undefined) summary.status = status;
  if (requestId !== undefined) summary.requestId = requestId;
  if (diagnosticRef !== undefined) summary.diagnosticRef = diagnosticRef;
  return summary;
}

/**
 * Construct a sanitized Error suitable for rethrowing to Cloudflare Workers /
 * Durable Objects retry machinery without leaking raw provider exception prose
 * or PII into Workers Logs.
 */
export function createSafeError(err, fallbackCode = 'internal_error') {
  const summary = safeErrorSummary(err);
  const code = summary.code === 'error' && fallbackCode ? safeCode(fallbackCode) : summary.code;
  const sanitized = new Error(code);
  sanitized.name = 'HostedWorkerError';
  sanitized.code = code;
  if (summary.status !== undefined) sanitized.status = summary.status;
  if (summary.requestId !== undefined) sanitized.requestId = summary.requestId;
  if (summary.diagnosticRef !== undefined) sanitized.diagnosticRef = summary.diagnosticRef;
  return sanitized;
}

/**
 * Create a structured JSON logger adhering to the Hosted Private Apps diagnostics contract:
 *   { at, event, service, appId, env, tenantId, installId, requestId, durationMs, outcome, errorCode }
 */
export function createStructuredLogger({
  service = 'storefront-hosted-app',
  appId = null,
  env = 'preview',
  now = () => Date.now(),
  write = (line) => console.log(line),
} = {}) {
  function emit(event, fields = {}) {
    const scrubbed = scrubForLog(fields);
    const record = Object.create(null);
    record.at = new Date(now()).toISOString();
    record.event = typeof event === 'string' ? event : 'event';
    record.service = service;
    record.appId = appId ?? null;
    record.env = env;
    record.tenantId = scrubbed && typeof scrubbed.tenantId === 'string' ? scrubbed.tenantId : null;
    record.installId = scrubbed && typeof scrubbed.installId === 'string' ? scrubbed.installId : null;
    record.requestId = scrubbed && typeof scrubbed.requestId === 'string' ? scrubbed.requestId : null;
    record.durationMs = scrubbed && typeof scrubbed.durationMs === 'number' && Number.isFinite(scrubbed.durationMs) ? scrubbed.durationMs : null;
    record.outcome = scrubbed && typeof scrubbed.outcome === 'string' ? scrubbed.outcome : null;
    record.errorCode = scrubbed && typeof scrubbed.errorCode === 'string' ? safeCode(scrubbed.errorCode) : null;
    if (scrubbed && typeof scrubbed === 'object') {
      for (const [k, v] of Object.entries(scrubbed)) {
        if (Object.hasOwn(record, k)) continue;
        record[k] = v;
      }
    }
    write(JSON.stringify(record));
    return record;
  }

  function error(event, err, fields = {}) {
    const summary = safeErrorSummary(err);
    return emit(event, {
      ...fields,
      outcome: fields.outcome ?? 'error',
      errorCode: fields.errorCode ?? summary.code,
      error: summary,
    });
  }

  return { log: emit, error };
}
