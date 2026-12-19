// Cloudflare Worker HTTP + Cron router for multi-tenant Storefront Private Apps.
//
// Standard routes:
//   GET  /health                  Public liveness + version/JWKS/observability readiness (zero PII)
//   GET  /.well-known/jwks.json   App's public signing JWKS (strictly allowlisted, dual-kid)
//   POST /webhooks                RFC 9421 + RFC 9530 verified Storefront webhook -> per-install DO
//   POST /admin/config-updated    RFC 9421 verified cache invalidation -> per-install DO
//   POST /admin/test-connection   RFC 9421 verified live connection probe -> per-install DO
//   POST /admin/status            RFC 9421 verified install diagnostics -> DO GET /internal/status
//   GET  /admin/status            RFC 9421 verified install diagnostics -> DO GET /internal/status
import { safeRequestId } from '../errors.js';
import { verifyContentDigest, verifyMessageSignature } from '../http-signature.js';
import { AuthorizationMetadata } from '../metadata.js';
import { DEFAULT_MAX_BODY_BYTES, normalizeHeaders } from '../webhook.js';
import { hasUsageAnalytics, writeUsageDataPoint } from './analytics.js';
import { createSafeError, createStructuredLogger } from './security.js';
import { resolveWorkerSigningConfig, verifySigningKeyReady } from './tot-worker.js';

export const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
  'https://storefront.tokenoftrust.store',
  'https://storefront.tokenoftrust.com',
]);

const VALID_INSTALL_ENVS = new Set(['test', 'production']);
const MAX_METADATA_CACHE_ENTRIES = 32;

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders },
  });
}

function normalizeUrlOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return '';
  }
}

/**
 * Allowed Storefront origins (exact origin match; prevents forged JWKS fetches).
 * When `ALLOWED_STOREFRONT_ORIGINS` is configured, ONLY those origins are permitted
 * (never merges hardcoded preview+production defaults across environments).
 */
export function allowedStorefrontOrigins(env = {}) {
  if (typeof env.ALLOWED_STOREFRONT_ORIGINS === 'string' && env.ALLOWED_STOREFRONT_ORIGINS.trim() !== '') {
    const explicitList = env.ALLOWED_STOREFRONT_ORIGINS.split(',').map((s) => normalizeUrlOrigin(s)).filter(Boolean);
    // Fail closed if ALLOWED_STOREFRONT_ORIGINS is explicitly configured but malformed.
    return [...new Set(explicitList)];
  }
  if (typeof env.STOREFRONT_ORIGIN === 'string' && env.STOREFRONT_ORIGIN.trim() !== '') {
    const primary = normalizeUrlOrigin(env.STOREFRONT_ORIGIN);
    // Fail closed if STOREFRONT_ORIGIN is explicitly configured but malformed.
    return primary ? [primary] : [];
  }
  return [...DEFAULT_ALLOWED_ORIGINS];
}

/**
 * Validate an incoming Storefront origin against this Worker's allowlist.
 * Fails closed (`null`) when candidate is missing, malformed, or unallowlisted.
 */
export function resolveAllowedOrigin(candidate, env = {}) {
  const normalized = normalizeUrlOrigin(candidate);
  if (!normalized) return null;
  const allowed = allowedStorefrontOrigins(env);
  return allowed.includes(normalized) ? normalized : null;
}

/**
 * Validate install env strictly against `'test' | 'production'`.
 */
export function normalizeInstallEnv(candidate, fallback) {
  const raw = typeof candidate === 'string' ? candidate.trim() : '';
  if (VALID_INSTALL_ENVS.has(raw)) return raw;
  if (raw === '' && typeof fallback === 'string' && VALID_INSTALL_ENVS.has(fallback.trim())) {
    return fallback.trim();
  }
  return null;
}

/**
 * Unambiguous, injection-safe Durable Object name isolating each
 * `(storefrontOrigin, tenantId, env, installId)` tuple.
 */
export function doNameForInstall({ storefrontOrigin, tenantId, env, installId }) {
  if (!storefrontOrigin || !tenantId || !installId || !VALID_INSTALL_ENVS.has(env)) {
    throw new TypeError('doNameForInstall requires storefrontOrigin, tenantId, valid env (test|production), and installId');
  }
  return JSON.stringify([String(storefrontOrigin), String(tenantId), String(env), String(installId)]);
}

/**
 * Read a request body up to `maxBytes`, returning `{ ok: false, status: 413, code: 'body_too_large' }`
 * before buffering unbounded payloads into memory.
 */
async function readBoundedBytes(request, maxBytes) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await request.body?.cancel?.().catch?.(() => {});
    return { ok: false, status: 413, code: 'body_too_large' };
  }
  if (!request.body || typeof request.body.getReader !== 'function') {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) return { ok: false, status: 413, code: 'body_too_large' };
    return { ok: true, bytes: buf };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, code: 'body_too_large' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

/**
 * Verify RFC 9530 Content-Digest + RFC 9421 Signature against Storefront's
 * AuthorizationMetadata JWKS (cached per metadata origin).
 */
async function verifyStorefrontSignedRequest({
  request,
  rawBytes,
  requireDigest,
  metadataOrigin,
  metadataCache,
  fetchImpl,
  nowMs,
}) {
  const headers = normalizeHeaders(request.headers);
  if (requireDigest || headers['content-digest']) {
    const digest = await verifyContentDigest(headers['content-digest'], rawBytes);
    if (!digest.ok) return { ok: false, status: 400, code: digest.code };
  }

  let keys = metadataCache.get(metadataOrigin);
  if (!keys) {
    if (metadataCache.size >= MAX_METADATA_CACHE_ENTRIES) {
      metadataCache.delete(metadataCache.keys().next().value);
    }
    keys = new AuthorizationMetadata({
      origin: metadataOrigin,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    metadataCache.set(metadataOrigin, keys);
  }

  const sig = await verifyMessageSignature({
    method: request.method,
    targetUri: request.url,
    headers,
    resolveKey: (keyid) => keys.resolveSigningKey(keyid),
    now: nowMs,
    maxAgeSeconds: 300,
    maxClockSkewSeconds: 60,
  });
  if (!sig.ok) return { ok: false, status: 401, code: sig.code };
  return { ok: true, keyid: sig.keyid };
}

function safeOriginFromSource(source) {
  if (typeof source !== 'string' || !source.startsWith('https://')) return '';
  return normalizeUrlOrigin(source);
}

/**
 * Create a standardized Cloudflare Worker handler (`{ fetch, scheduled }`) for
 * a hosted multi-tenant Storefront Private App.
 */
export function createHostedWorker({
  service,
  appId,
  version = '1.0.0',
  doBinding = 'INSTALL_DO',
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  fetchImpl,
  now = () => Date.now(),
  logWrite,
  onCustomRoute,
  onScheduled,
} = {}) {
  const metadataCache = new Map();

  return {
    async fetch(request, env = {}, ctx) {
      const startedAt = now();
      const url = new URL(request.url);
      const pathname = url.pathname;
      const appSlug = env.APP_SLUG || service || 'storefront-hosted-app';
      const resolvedService = service || `storefront-app-${appSlug}`;
      const resolvedAppId = appId || env.APP_ID || null;
      const workerEnv = env.WORKER_ENV || 'preview';
      const requestId =
        safeRequestId(request.headers.get('cf-ray')) ??
        safeRequestId(request.headers.get('tot-request-id')) ??
        null;
      const logger = createStructuredLogger({
        service: resolvedService,
        appId: resolvedAppId,
        env: workerEnv,
        now,
        ...(logWrite ? { write: logWrite } : {}),
      });

      if (request.method === 'GET' && pathname === '/health') {
        let jwksReady = false;
        let keyCount = 0;
        try {
          const signing = resolveWorkerSigningConfig(env);
          keyCount = signing.publicJwks.keys.length;
          jwksReady = keyCount > 0 && (await verifySigningKeyReady(signing.privateKey, signing.publicJwks, signing.keyId));
        } catch {
          jwksReady = false;
          keyCount = 0;
        }
        return jsonResponse({
          ok: true,
          service: resolvedService,
          appId: resolvedAppId,
          version,
          cfVersionId: env.CF_VERSION_METADATA?.id ?? null,
          env: workerEnv,
          jwksReady,
          keyCount,
          observability: {
            analyticsEngine: hasUsageAnalytics(env),
            logsEnabled: true,
          },
          checkedAt: new Date(now()).toISOString(),
        });
      }

      if (request.method === 'GET' && pathname === '/.well-known/jwks.json') {
        try {
          const signing = resolveWorkerSigningConfig(env);
          if (!signing.publicJwks.keys.length) {
            return jsonResponse({ error: 'jwks_unavailable' }, 503);
          }
          return jsonResponse(signing.publicJwks, 200, {
            'cache-control': 'public, max-age=300',
          });
        } catch {
          return jsonResponse({ error: 'jwks_unavailable' }, 503);
        }
      }

      const isSignedPost =
        request.method === 'POST' &&
        (pathname === '/webhooks' ||
          pathname === '/admin/config-updated' ||
          pathname === '/admin/test-connection' ||
          pathname === '/admin/status');
      const isSignedGetStatus = request.method === 'GET' && pathname === '/admin/status';

      if (isSignedPost || isSignedGetStatus) {
        const doNamespace = env[doBinding];
        if (!doNamespace || typeof doNamespace.idFromName !== 'function' || typeof doNamespace.get !== 'function') {
          writeUsageDataPoint(env, {
            appSlug,
            workerEnv,
            routeOrEvent: `${request.method} ${pathname}`,
            outcome: 'binding_missing',
            durationMs: Math.max(0, now() - startedAt),
            errorCount: 1,
          });
          return jsonResponse({ error: 'durable_object_binding_missing' }, 503);
        }

        let rawBytes = new Uint8Array(0);
        let parsed = {};
        if (isSignedPost) {
          const bounded = await readBoundedBytes(request, maxBodyBytes);
          if (!bounded.ok) {
            writeUsageDataPoint(env, {
              appSlug,
              workerEnv,
              routeOrEvent: `${request.method} ${pathname}`,
              outcome: bounded.code,
              durationMs: Math.max(0, now() - startedAt),
              errorCount: 1,
            });
            return jsonResponse({ error: bounded.code }, bounded.status);
          }
          rawBytes = bounded.bytes;
          try {
            parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawBytes));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              return jsonResponse({ error: 'invalid_json' }, 400);
            }
          } catch {
            return jsonResponse({ error: 'invalid_json' }, 400);
          }
        }

        const claimedOrigin = isSignedGetStatus
          ? url.searchParams.get('storefrontOrigin') || env.STOREFRONT_ORIGIN || ''
          : (typeof parsed.storefrontOrigin === 'string' && parsed.storefrontOrigin) ||
            safeOriginFromSource(parsed.source) ||
            env.STOREFRONT_ORIGIN ||
            '';

        const storefrontOrigin = resolveAllowedOrigin(claimedOrigin, env);
        if (!storefrontOrigin) {
          writeUsageDataPoint(env, {
            appSlug,
            workerEnv,
            routeOrEvent: `${request.method} ${pathname}`,
            outcome: 'origin_refused',
            durationMs: Math.max(0, now() - startedAt),
            bytesProcessed: rawBytes.byteLength,
            errorCount: 1,
          });
          logger.log('hosted_worker.origin_refused', {
            requestId,
            durationMs: Math.max(0, now() - startedAt),
            outcome: 'refused',
            errorCode: 'storefront_origin_not_allowed',
            route: pathname,
          });
          return jsonResponse({ error: 'storefront_origin_not_allowed' }, 403);
        }

        const metadataOrigin = env.TOT_METADATA_ORIGIN || storefrontOrigin;
        const verified = await verifyStorefrontSignedRequest({
          request,
          rawBytes,
          requireDigest: true,
          metadataOrigin,
          metadataCache,
          fetchImpl,
          nowMs: now(),
        });
        if (!verified.ok) {
          writeUsageDataPoint(env, {
            appSlug,
            workerEnv,
            routeOrEvent: `${request.method} ${pathname}`,
            outcome: 'signature_refused',
            durationMs: Math.max(0, now() - startedAt),
            bytesProcessed: rawBytes.byteLength,
            errorCount: 1,
          });
          logger.log('hosted_worker.signature_refused', {
            requestId,
            durationMs: Math.max(0, now() - startedAt),
            outcome: 'refused',
            errorCode: verified.code,
            route: pathname,
          });
          return jsonResponse({ error: verified.code }, verified.status);
        }

        if (pathname === '/webhooks') {
          const tenantId = typeof parsed.tenantid === 'string' ? parsed.tenantid.trim() : '';
          const installId = typeof parsed.appinstallid === 'string' ? parsed.appinstallid.trim() : '';
          const installEnv = normalizeInstallEnv(parsed.env, env.DEFAULT_INSTALL_ENV || 'test');
          // clientId is read ONLY from the RFC 9421-signed @target-uri query parameter (never unsigned headers).
          const signedClientId = (url.searchParams.get('clientId') || '').trim();
          if (!tenantId || !installId || !installEnv) {
            return jsonResponse({ error: 'missing_routing_fields' }, 400);
          }
          const doId = doNamespace.idFromName(doNameForInstall({ storefrontOrigin, tenantId, env: installEnv, installId }));
          const stub = doNamespace.get(doId);
          return stub.fetch(
            new Request('https://do.invalid/internal/webhook', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-tot-storefront-origin': storefrontOrigin,
                'x-tot-tenant-id': tenantId,
                'x-tot-install-env': installEnv,
                'x-tot-install-id': installId,
                ...(signedClientId ? { 'x-tot-signed-client-id': signedClientId } : {}),
                ...(requestId ? { 'x-tot-request-id': requestId } : {}),
                'x-tot-webhook-endpoint': request.url,
              },
              body: rawBytes,
            }),
          );
        }

        const tenantId = isSignedGetStatus
          ? (url.searchParams.get('tenantId') || '').trim()
          : typeof parsed.tenantId === 'string'
            ? parsed.tenantId.trim()
            : '';
        const installId = isSignedGetStatus
          ? (url.searchParams.get('installId') || '').trim()
          : typeof parsed.installId === 'string'
            ? parsed.installId.trim()
            : '';
        const installEnv = normalizeInstallEnv(
          isSignedGetStatus ? url.searchParams.get('env') : parsed.env,
          env.DEFAULT_INSTALL_ENV || 'test',
        );
        if (!tenantId || !installId || !installEnv) {
          return jsonResponse({ error: 'tenantId, installId, and valid env are required' }, 400);
        }

        const doId = doNamespace.idFromName(doNameForInstall({ storefrontOrigin, tenantId, env: installEnv, installId }));
        const stub = doNamespace.get(doId);
        if (pathname === '/admin/status') {
          return stub.fetch(
            new Request('https://do.invalid/internal/status', {
              method: 'GET',
              headers: {
                'x-tot-storefront-origin': storefrontOrigin,
                ...(requestId ? { 'x-tot-request-id': requestId } : {}),
              },
            }),
          );
        }

        const internalPath = pathname === '/admin/config-updated' ? '/internal/config-updated' : '/internal/test-connection';
        const internalUrl = new URL(internalPath, 'https://do.invalid');
        return stub.fetch(
          new Request(internalUrl.href, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-tot-storefront-origin': storefrontOrigin,
              ...(requestId ? { 'x-tot-request-id': requestId } : {}),
            },
            body: rawBytes,
          }),
        );
      }

      if (typeof onCustomRoute === 'function') {
        const custom = await onCustomRoute(request, env, {
          url,
          pathname,
          ctx,
          logger,
          now,
          resolveAllowedOrigin: (candidate) => resolveAllowedOrigin(candidate, env),
          doNameForInstall,
          readBoundedBytes: (req, cap = maxBodyBytes) => readBoundedBytes(req, cap),
          writeUsage: (point) => writeUsageDataPoint(env, { appSlug, workerEnv, ...point }),
        });
        if (custom) return custom;
      }

      return jsonResponse({ error: 'not_found' }, 404);
    },

    async scheduled(event, env = {}, ctx) {
      const startedAt = now();
      const appSlug = env.APP_SLUG || service || 'storefront-hosted-app';
      const workerEnv = env.WORKER_ENV || 'preview';
      const logger = createStructuredLogger({
        service: service || `storefront-app-${appSlug}`,
        appId: appId || env.APP_ID || null,
        env: workerEnv,
        now,
        ...(logWrite ? { write: logWrite } : {}),
      });
      try {
        if (typeof onScheduled === 'function') {
          await onScheduled(event, env, ctx, { logger, now });
        }
        writeUsageDataPoint(env, {
          tenantId: 'platform',
          appSlug,
          workerEnv,
          routeOrEvent: 'cron',
          outcome: 'ok',
          durationMs: Math.max(0, now() - startedAt),
        });
        logger.log('hosted_worker.cron_tick', {
          durationMs: Math.max(0, now() - startedAt),
          outcome: 'ok',
          cron: event?.cron ?? null,
        });
      } catch (err) {
        writeUsageDataPoint(env, {
          tenantId: 'platform',
          appSlug,
          workerEnv,
          routeOrEvent: 'cron',
          outcome: 'error',
          durationMs: Math.max(0, now() - startedAt),
          errorCount: 1,
        });
        logger.error('hosted_worker.cron_failed', err, {
          durationMs: Math.max(0, now() - startedAt),
          cron: event?.cron ?? null,
        });
        throw createSafeError(err, 'cron_failed');
      }
    },
  };
}
