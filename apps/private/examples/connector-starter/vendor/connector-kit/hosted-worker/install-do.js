// Provider-agnostic Cloudflare Durable Object shell owning one
// (storefrontOrigin, tenantId, env, installId) Private App install lifecycle.
//
// Guarantees:
//   - Strict per-install FIFO serialization (no concurrent webhook/alarm races)
//   - Durable progress, non-secret metadata, and seen-event dedup in DO SQLite
//   - Zero secrets or PII in DO SQLite or logs; provider credentials stay in memory only
//   - Immediate cache eviction on POST /internal/config-updated
//   - Standard diagnostics on GET /internal/status and POST /internal/test-connection
//   - Zero-PII Cloudflare Analytics Engine usage attribution on every route & alarm
import { safeCode } from '../errors.js';
import { writeUsageDataPoint } from './analytics.js';
import { createDoStateStore, createFifoQueue, createSeenEventsStore } from './do-state-store.js';
import { createSafeError, createStructuredLogger, lookupOwn, safeErrorSummary, scrubForLog } from './security.js';
import { createWorkerTot, fetchProviderCredentials, resolveWorkerSigningConfig } from './tot-worker.js';

const META_KEY = 'meta:install';
const DIAG_KEY = 'meta:diagnostics';
const DEFAULT_CREDENTIAL_TTL_MS = 60_000;
const DEFAULT_SEEN_TTL_SECONDS = 24 * 60 * 60;
const TEST_CONNECTION_RESERVED_KEYS = new Set([
  'ok',
  'provider',
  'credentialSource',
  'keyVersion',
  'checkedAt',
  'code',
  'error',
  'status',
]);
const STATUS_RESERVED_KEYS = new Set([
  'configured',
  'tenantId',
  'env',
  'installId',
  'hasClientId',
  'credentialSource',
  'keyVersion',
  'lastWebhookAt',
  'lastAlarmAt',
  'lastErrorCode',
  'counts',
]);
const UNSAFE_DIAGNOSTIC_KEYS = /^(?:message|error|detail|details|body|payload|raw|headers|contact|customer|buyer|user|owner|account|note|notes|memo|comment|description|stack|trace)$/i;
const SAFE_DIAGNOSTIC_KEY = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;
const SAFE_DIAGNOSTIC_TOKEN = /^[a-zA-Z0-9._:/-]{1,64}$/;

function sanitizeDiagnosticValue(value, depth = 0) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    if (value === '[redacted]' || value === '[secret]' || value === '[truncated]') return undefined;
    return SAFE_DIAGNOSTIC_TOKEN.test(value) ? value : undefined;
  }
  if (depth >= 1 || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value.slice(0, 32)) {
      const clean = sanitizeDiagnosticValue(item, depth + 1);
      if (clean !== undefined) out.push(clean);
    }
    return out;
  }
  const out = Object.create(null);
  for (const [k, v] of Object.entries(value)) {
    if (!SAFE_DIAGNOSTIC_KEY.test(k) || UNSAFE_DIAGNOSTIC_KEYS.test(k)) continue;
    const clean = sanitizeDiagnosticValue(v, depth + 1);
    if (clean !== undefined) out[k] = clean;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeDiagnosticsExtra(raw, reservedKeys) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const scrubbed = scrubForLog(raw, 2);
  if (!scrubbed || typeof scrubbed !== 'object') return {};
  const out = Object.create(null);
  for (const [k, v] of Object.entries(scrubbed)) {
    if (!SAFE_DIAGNOSTIC_KEY.test(k) || reservedKeys.has(k) || UNSAFE_DIAGNOSTIC_KEYS.test(k)) continue;
    const clean = sanitizeDiagnosticValue(v, 0);
    if (clean !== undefined) out[k] = clean;
  }
  return out;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function parseJsonObjectSafe(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function defaultDiagnostics() {
  return {
    credentialSource: null,
    keyVersion: null,
    lastWebhookAt: null,
    lastAlarmAt: null,
    lastErrorCode: null,
    counts: {
      webhooks: 0,
      alarms: 0,
      errors: 0,
    },
  };
}

/**
 * Base Durable Object class for multi-tenant Storefront Private Apps.
 * Subclass or instantiate via `createInstallDurableObject(adapter)`.
 */
export class HostedInstallDO {
  constructor(ctx, env = {}, adapter = {}, deps = {}) {
    this.ctx = ctx;
    this.env = env ?? {};
    this.adapter = adapter ?? {};
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = deps.now ?? (() => Date.now());
    this.service = adapter.service || this.env.APP_SLUG || 'storefront-hosted-app';
    this.appSlug = adapter.appSlug || this.env.APP_SLUG || this.service;
    this.appId = adapter.appId || this.env.APP_ID || null;
    this.provider = adapter.provider || this.appSlug;
    this.workerEnv = this.env.WORKER_ENV || 'preview';
    this.credentialTtlMs =
      deps.credentialTtlMs ??
      (Number.isFinite(Number(this.env.CREDENTIAL_CACHE_TTL_MS)) && Number(this.env.CREDENTIAL_CACHE_TTL_MS) > 0
        ? Number(this.env.CREDENTIAL_CACHE_TTL_MS)
        : DEFAULT_CREDENTIAL_TTL_MS);

    this.logger =
      deps.logger ??
      createStructuredLogger({
        service: this.service,
        appId: this.appId,
        env: this.workerEnv,
        now: this.now,
        ...(deps.logWrite ? { write: deps.logWrite } : {}),
      });

    this.stateStore = createDoStateStore(ctx.storage.sql, { now: this.now });
    this.seenEvents = createSeenEventsStore(this.stateStore, { now: this.now });
    this.enqueue = createFifoQueue();

    // Strictly in-memory runtime/credential cache — never written to DO SQLite.
    this.cachedCreds = null;
    this.cachedCredsAt = 0;
    this.cachedCredsScope = null;
    this.credentialGeneration = 0;
    this.cachedRuntime = null;
    this.runtimeFingerprint = null;
  }

  async loadMeta() {
    return (await this.stateStore.get(META_KEY)) ?? null;
  }

  async saveMeta(patch) {
    const prev = (await this.loadMeta()) ?? {};
    const next = { ...prev };
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined && v !== null && v !== '') next[k] = v;
    }
    next.updatedAt = new Date(this.now()).toISOString();
    await this.stateStore.set(META_KEY, next);
    return next;
  }

  async loadDiagnostics() {
    const stored = await this.stateStore.get(DIAG_KEY);
    const base = defaultDiagnostics();
    if (!stored || typeof stored !== 'object') return base;
    return {
      ...base,
      ...stored,
      counts: { ...base.counts, ...(stored.counts && typeof stored.counts === 'object' ? stored.counts : {}) },
    };
  }

  async updateDiagnostics(mutator) {
    const current = await this.loadDiagnostics();
    const next = mutator(current) ?? current;
    await this.stateStore.set(DIAG_KEY, next);
    return next;
  }

  resolveClientId(meta, signedClientId, incomingInstallId) {
    if (typeof signedClientId === 'string' && signedClientId.trim()) {
      return signedClientId.trim();
    }
    if (typeof meta?.clientId === 'string' && meta.clientId.trim()) {
      return meta.clientId.trim();
    }
    const installId = (typeof incomingInstallId === 'string' && incomingInstallId.trim()) || meta?.installId || '';
    const map = parseJsonObjectSafe(this.env.TOT_INSTALL_CLIENTS_JSON);
    const mapped = installId ? lookupOwn(map, installId) : undefined;
    if (typeof mapped === 'string' && mapped.trim()) {
      return mapped.trim();
    }
    return null;
  }

  invalidateRuntime() {
    this.cachedCreds = null;
    this.cachedCredsAt = 0;
    this.cachedCredsScope = null;
    this.credentialGeneration += 1;
    this.cachedRuntime = null;
    this.runtimeFingerprint = null;
  }

  buildTot(meta) {
    const signing = resolveWorkerSigningConfig(this.env);
    if (!signing.privateKey) {
      throw Object.assign(new Error('APP_PRIVATE_JWK is not configured'), { code: 'signing_key_missing' });
    }
    if (!meta?.storefrontOrigin || !meta?.tenantId || !meta?.clientId) {
      throw Object.assign(new Error('install metadata incomplete'), { code: 'install_metadata_incomplete' });
    }
    return createWorkerTot({
      origin: meta.storefrontOrigin,
      metadataOrigin: this.env.TOT_METADATA_ORIGIN || meta.storefrontOrigin,
      tenant: meta.tenantId,
      clientId: meta.clientId,
      privateKey: signing.privateKey,
      keyId: signing.keyId,
      webhookEndpoint: meta.webhookEndpoint || `${this.env.PUBLIC_BASE_URL || ''}/webhooks`,
      installId: meta.installId,
      seenEvents: this.seenEvents,
      fetchImpl: this.fetchImpl,
    });
  }

  async hydrateCredentials(meta, tot, { force = false } = {}) {
    const scope = JSON.stringify([meta.storefrontOrigin, meta.tenantId, meta.installId, meta.clientId]);
    if (
      !force &&
      this.cachedCreds &&
      this.cachedCredsScope === scope &&
      this.now() - this.cachedCredsAt < this.credentialTtlMs
    ) {
      return this.cachedCreds;
    }
    const fetched = await fetchProviderCredentials({
      origin: meta.storefrontOrigin,
      tenant: meta.tenantId,
      auth: tot.auth,
      provider: this.provider,
      fetchImpl: this.fetchImpl,
      allowLoopbackHttp: this.env.ALLOW_LOOPBACK_HTTP === '1',
    });
    if (!fetched.loaded) {
      this.invalidateRuntime();
      return fetched;
    }
    this.cachedCreds = fetched;
    this.cachedCredsAt = this.now();
    this.cachedCredsScope = scope;
    // Every fresh credential hydration bumps generation and evicts any prior cached runtime
    // so rotated credentials or config changes are never masked by a stale runtime instance.
    this.credentialGeneration += 1;
    this.cachedRuntime = null;
    this.runtimeFingerprint = null;
    await this.updateDiagnostics((d) => ({
      ...d,
      credentialSource: fetched.credentialSource ?? null,
      keyVersion: fetched.keyVersion ?? null,
    }));
    return fetched;
  }

  async getRuntime(meta, options = {}) {
    const { forceRefresh = false } = options;
    const tot = this.buildTot(meta);
    const hydrated = await this.hydrateCredentials(meta, tot, { force: forceRefresh });
    if (!hydrated.loaded) {
      return { ok: false, reason: hydrated.reason, status: hydrated.status, tot, hydrated };
    }
    const fingerprint = JSON.stringify([
      meta.storefrontOrigin,
      meta.tenantId,
      meta.installId,
      meta.clientId,
      hydrated.credentialSource ?? '',
      hydrated.keyVersion ?? '',
      hydrated.updatedAt ?? '',
      this.credentialGeneration,
    ]);
    if (!forceRefresh && this.cachedRuntime && this.runtimeFingerprint === fingerprint) {
      return { ok: true, runtime: this.cachedRuntime, tot, hydrated };
    }
    const runtime =
      typeof this.adapter.createRuntime === 'function'
        ? await this.adapter.createRuntime({
            meta,
            env: this.env,
            tot,
            hydrated,
            store: this.stateStore,
            fetchImpl: this.fetchImpl,
            now: this.now,
            logger: this.logger,
            options,
          })
        : { credentials: hydrated.credentials, config: hydrated.config };
    this.cachedRuntime = runtime;
    this.runtimeFingerprint = fingerprint;
    return { ok: true, runtime, tot, hydrated };
  }

  async scheduleAlarmIfNeeded(meta, runtime) {
    if (!this.ctx?.storage?.setAlarm || typeof this.adapter.nextAlarmAt !== 'function') return;
    const nextAt = await this.adapter.nextAlarmAt({
      meta,
      runtime,
      store: this.stateStore,
      now: this.now,
    });
    if (typeof nextAt === 'number' && Number.isFinite(nextAt) && nextAt > 0) {
      await this.ctx.storage.setAlarm(nextAt);
      this.logger.log('hosted_worker.alarm_scheduled', {
        tenantId: meta?.tenantId,
        installId: meta?.installId,
        outcome: 'scheduled',
        nextAt,
      });
    }
  }

  async handleWebhook(request) {
    const startedAt = this.now();
    const requestId = request.headers.get('x-tot-request-id') || null;
    const rawBody = new Uint8Array(await request.arrayBuffer());
    const storefrontOrigin = request.headers.get('x-tot-storefront-origin') || '';
    const tenantId = request.headers.get('x-tot-tenant-id') || '';
    const installEnv = request.headers.get('x-tot-install-env') || '';
    const installId = request.headers.get('x-tot-install-id') || '';
    // Signed clientId extracted exclusively from verified @target-uri query parameter by Worker router.
    const signedClientId = request.headers.get('x-tot-signed-client-id') || '';
    const webhookEndpoint = request.headers.get('x-tot-webhook-endpoint') || '';

    const prevMeta = await this.loadMeta();
    const clientId = this.resolveClientId(prevMeta, signedClientId, installId);
    const meta = await this.saveMeta({
      storefrontOrigin,
      tenantId,
      env: installEnv,
      installId,
      clientId,
      webhookEndpoint,
    });

    const recordUsage = (outcome, { providerCalls = 0, providerStatus = '', errorCount = 0 } = {}) => {
      writeUsageDataPoint(this.env, {
        tenantId: meta.tenantId || tenantId,
        appSlug: this.appSlug,
        workerEnv: this.workerEnv,
        routeOrEvent: 'POST /webhooks',
        outcome,
        providerStatus,
        durationMs: Math.max(0, this.now() - startedAt),
        providerCalls,
        bytesProcessed: rawBody.byteLength,
        errorCount,
      });
    };

    if (!meta.clientId) {
      recordUsage('client_id_missing', { errorCount: 1 });
      this.logger.log('hosted_worker.missing_client_id', {
        tenantId: meta.tenantId,
        installId: meta.installId,
        requestId,
        durationMs: Math.max(0, this.now() - startedAt),
        outcome: 'error',
        errorCode: 'install_client_id_unregistered',
      });
      return jsonResponse({ error: 'install_client_id_unregistered' }, 503);
    }

    let event;
    try {
      event = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawBody));
    } catch {
      recordUsage('invalid_json', { errorCount: 1 });
      return jsonResponse({ error: 'invalid_json' }, 400);
    }
    const eventId = typeof event?.id === 'string' && event.id ? event.id : null;
    if (!eventId || typeof event?.type !== 'string') {
      recordUsage('invalid_event', { errorCount: 1 });
      return jsonResponse({ error: 'invalid_event' }, 400);
    }

    const claimed = await this.seenEvents.claim(eventId, this.adapter.seenEventTtlSeconds ?? DEFAULT_SEEN_TTL_SECONDS);
    if (!claimed) {
      recordUsage('duplicate');
      return jsonResponse({ accepted: true, duplicate: true }, 200);
    }

    let handled = false;
    try {
      const loaded = await this.getRuntime(meta);
      if (!loaded.ok) {
        await this.seenEvents.release(eventId);
        const reasonCode = safeCode(loaded.reason ?? 'credentials_unavailable');
        await this.updateDiagnostics((d) => ({
          ...d,
          lastErrorCode: reasonCode,
          counts: { ...d.counts, errors: d.counts.errors + 1 },
        }));
        recordUsage('credentials_unavailable', { providerStatus: loaded.status ?? '', errorCount: 1 });
        this.logger.log('hosted_worker.credentials_unavailable', {
          tenantId: meta.tenantId,
          installId: meta.installId,
          requestId,
          durationMs: Math.max(0, this.now() - startedAt),
          outcome: 'error',
          errorCode: reasonCode,
        });
        return jsonResponse({ error: 'provider_credentials_unavailable', reason: reasonCode }, 503);
      }

      let result = {};
      if (typeof this.adapter.onWebhook === 'function') {
        result =
          (await this.adapter.onWebhook({
            event,
            meta,
            runtime: loaded.runtime,
            tot: loaded.tot,
            hydrated: loaded.hydrated,
            store: this.stateStore,
            env: this.env,
            logger: this.logger,
          })) ?? {};
      } else {
        const handlers = loaded.runtime?.handlers;
        const handler = lookupOwn(handlers, event.type);
        if (typeof handler === 'function') {
          result = (await handler(event)) ?? {};
        }
      }
      // Once the webhook handler succeeds, never release seenEvents on post-processing failures
      // so a retry cannot execute provider side effects a second time.
      handled = true;

      let alarmErrorCode = null;
      try {
        await this.scheduleAlarmIfNeeded(meta, loaded.runtime);
      } catch (alarmErr) {
        alarmErrorCode = safeCode(alarmErr?.code ?? 'alarm_schedule_failed');
        this.logger.error('hosted_worker.alarm_schedule_failed', alarmErr, {
          tenantId: meta.tenantId,
          installId: meta.installId,
          requestId,
          eventType: event.type,
        });
      }

      await this.updateDiagnostics((d) => ({
        ...d,
        lastWebhookAt: new Date(this.now()).toISOString(),
        lastErrorCode: alarmErrorCode,
        counts: {
          ...d.counts,
          webhooks: d.counts.webhooks + 1,
          errors: d.counts.errors + (alarmErrorCode ? 1 : 0),
        },
      }));

      const durationMs = Math.max(0, this.now() - startedAt);
      recordUsage(alarmErrorCode ? 'alarm_schedule_failed' : 'ok', {
        providerCalls: result?.providerCalls ?? 0,
        providerStatus: result?.providerStatus ?? '',
        errorCount: alarmErrorCode ? 1 : 0,
      });
      this.logger.log('hosted_worker.webhook_processed', {
        tenantId: meta.tenantId,
        installId: meta.installId,
        requestId,
        durationMs,
        outcome: alarmErrorCode ? 'degraded' : 'ok',
        errorCode: alarmErrorCode,
        eventType: event.type,
      });
      return jsonResponse({ accepted: true, eventType: event.type }, 202);
    } catch (err) {
      if (!handled) {
        await this.seenEvents.release(eventId);
      }
      const errSummary = safeErrorSummary(err);
      const errorCode = errSummary.code === 'error' ? 'webhook_processing_failed' : errSummary.code;
      await this.updateDiagnostics((d) => ({
        ...d,
        lastErrorCode: errorCode,
        counts: { ...d.counts, errors: d.counts.errors + 1 },
      }));
      recordUsage('error', { providerStatus: errSummary.status ?? '', errorCount: 1 });
      this.logger.error('hosted_worker.webhook_failed', err, {
        tenantId: meta.tenantId,
        installId: meta.installId,
        requestId,
        durationMs: Math.max(0, this.now() - startedAt),
        eventType: event.type,
      });
      return jsonResponse({ error: 'webhook_processing_failed', code: errorCode }, 502);
    }
  }

  async handleConfigUpdated(request) {
    const startedAt = this.now();
    const requestId = request.headers.get('x-tot-request-id') || null;
    const rawText = await request.text();
    const body = parseJsonObjectSafe(rawText) ?? {};
    const storefrontOrigin = request.headers.get('x-tot-storefront-origin') || body.storefrontOrigin || '';
    const prevMeta = await this.loadMeta();
    const clientId = this.resolveClientId(prevMeta, body.clientId, body.installId);
    const meta = await this.saveMeta({
      storefrontOrigin,
      tenantId: body.tenantId,
      env: body.env,
      installId: body.installId,
      clientId,
    });
    this.invalidateRuntime();

    const durationMs = Math.max(0, this.now() - startedAt);
    writeUsageDataPoint(this.env, {
      tenantId: meta.tenantId,
      appSlug: this.appSlug,
      workerEnv: this.workerEnv,
      routeOrEvent: 'POST /internal/config-updated',
      outcome: 'ok',
      durationMs,
      bytesProcessed: rawText.length,
    });
    this.logger.log('hosted_worker.config_invalidated', {
      tenantId: meta.tenantId,
      installId: meta.installId,
      requestId,
      durationMs,
      outcome: 'ok',
      deleted: body.deleted === true,
      keyVersion: typeof body.keyVersion === 'number' ? body.keyVersion : null,
    });
    return jsonResponse({ ok: true, invalidated: true, installId: meta.installId }, 200);
  }

  async handleTestConnection(request) {
    const startedAt = this.now();
    const requestId = request.headers.get('x-tot-request-id') || null;
    const rawText = await request.text();
    const body = parseJsonObjectSafe(rawText) ?? {};

    if (typeof this.adapter.testConnection !== 'function') {
      const checkedAt = new Date(this.now()).toISOString();
      writeUsageDataPoint(this.env, {
        tenantId: typeof body.tenantId === 'string' && body.tenantId.trim() ? body.tenantId.trim() : 'platform',
        appSlug: this.appSlug,
        workerEnv: this.workerEnv,
        routeOrEvent: 'POST /internal/test-connection',
        outcome: 'not_implemented',
        durationMs: Math.max(0, this.now() - startedAt),
        providerCalls: 0,
        bytesProcessed: rawText.length,
        errorCount: 1,
      });
      return jsonResponse(
        {
          ok: false,
          provider: this.provider,
          code: 'test_connection_not_implemented',
          error: 'Connection test is not implemented for this connector.',
          checkedAt,
        },
        501,
      );
    }

    const storefrontOrigin = request.headers.get('x-tot-storefront-origin') || body.storefrontOrigin || '';
    const prevMeta = await this.loadMeta();
    const clientId = this.resolveClientId(prevMeta, body.clientId, body.installId);
    const meta = await this.saveMeta({
      storefrontOrigin,
      tenantId: body.tenantId,
      env: body.env,
      installId: body.installId,
      clientId,
    });

    const emitUsage = (outcome, { providerCalls = 0, providerStatus = '', errorCount = 0 } = {}) => {
      writeUsageDataPoint(this.env, {
        tenantId: meta.tenantId,
        appSlug: this.appSlug,
        workerEnv: this.workerEnv,
        routeOrEvent: 'POST /internal/test-connection',
        outcome,
        providerStatus,
        durationMs: Math.max(0, this.now() - startedAt),
        providerCalls,
        bytesProcessed: rawText.length,
        errorCount,
      });
    };

    if (!meta.clientId) {
      emitUsage('client_id_missing', { errorCount: 1 });
      return jsonResponse(
        {
          ok: false,
          code: 'install_client_id_missing',
          error: 'Install clientId is missing; bind private_key_jwt credentials and retry.',
        },
        409,
      );
    }

    let probeStarted = false;
    try {
      const loaded = await this.getRuntime(meta, { forceRefresh: true, forTestConnection: true });
      if (!loaded.ok) {
        const reasonCode = safeCode(loaded.reason ?? 'credentials_unavailable');
        emitUsage('credentials_unavailable', { providerStatus: loaded.status ?? '', errorCount: 1 });
        return jsonResponse(
          {
            ok: false,
            code: reasonCode,
            error:
              reasonCode === 'not_configured'
                ? 'No provider credentials saved for this install yet.'
                : `Unable to load credentials from Storefront (${reasonCode}).`,
          },
          reasonCode === 'not_configured' ? 409 : 502,
        );
      }

      probeStarted = true;
      const probe = await this.adapter.testConnection({
        meta,
        runtime: loaded.runtime,
        tot: loaded.tot,
        hydrated: loaded.hydrated,
        store: this.stateStore,
        env: this.env,
        logger: this.logger,
      });

      const checkedAt = new Date(this.now()).toISOString();
      if (probe && probe.ok === false) {
        const code = safeCode(probe.code ?? 'provider_test_failed');
        const status = Number.isInteger(probe.status) && probe.status >= 400 && probe.status <= 599 ? probe.status : 502;
        const providerStatus = Number.isInteger(probe.providerStatus) ? probe.providerStatus : undefined;
        await this.updateDiagnostics((d) => ({
          ...d,
          lastErrorCode: code,
          counts: { ...d.counts, errors: d.counts.errors + 1 },
        }));
        emitUsage('provider_refused', {
          providerCalls: probe.providerCalls ?? 0,
          providerStatus: providerStatus ?? status,
          errorCount: 1,
        });
        return jsonResponse(
          {
            ok: false,
            provider: this.provider,
            code,
            status: providerStatus,
            error:
              status === 401 || status === 403
                ? 'Provider rejected the configured credentials.'
                : 'Provider connection test failed.',
            checkedAt,
          },
          status,
        );
      }

      const safeSummary = sanitizeDiagnosticsExtra(probe?.providerSummary, TEST_CONNECTION_RESERVED_KEYS);
      emitUsage('ok', {
        providerCalls: probe?.providerCalls ?? 0,
        providerStatus: Number.isInteger(probe?.providerStatus) ? probe.providerStatus : 200,
      });
      this.logger.log('hosted_worker.test_connection_ok', {
        tenantId: meta.tenantId,
        installId: meta.installId,
        requestId,
        durationMs: Math.max(0, this.now() - startedAt),
        outcome: 'ok',
      });
      return jsonResponse(
        {
          ...safeSummary,
          ok: true,
          provider: this.provider,
          credentialSource: loaded.hydrated.credentialSource,
          keyVersion: loaded.hydrated.keyVersion,
          checkedAt,
        },
        200,
      );
    } catch (err) {
      const errSummary = safeErrorSummary(err);
      const code = errSummary.code === 'error' ? 'provider_unreachable' : errSummary.code;
      const status = errSummary.status === 401 || errSummary.status === 403 ? 401 : 502;
      await this.updateDiagnostics((d) => ({
        ...d,
        lastErrorCode: code,
        counts: { ...d.counts, errors: d.counts.errors + 1 },
      }));
      emitUsage('error', { providerCalls: probeStarted ? 1 : 0, providerStatus: errSummary.status ?? '', errorCount: 1 });
      this.logger.error('hosted_worker.test_connection_failed', err, {
        tenantId: meta.tenantId,
        installId: meta.installId,
        requestId,
        durationMs: Math.max(0, this.now() - startedAt),
      });
      return jsonResponse(
        {
          ok: false,
          provider: this.provider,
          code,
          status: errSummary.status,
          error: status === 401 ? 'Provider rejected the configured credentials.' : 'Provider connection test failed.',
          checkedAt: new Date(this.now()).toISOString(),
        },
        status,
      );
    }
  }

  async handleStatus(request) {
    const startedAt = this.now();
    const requestId = request.headers.get('x-tot-request-id') || null;
    const meta = await this.loadMeta();
    const diag = await this.loadDiagnostics();
    let rawExtra = {};
    if (meta) {
      try {
        const getDetails = this.adapter?.getStatusDetails;
        if (typeof getDetails === 'function') {
          rawExtra = (await getDetails.call(this.adapter, { meta, store: this.stateStore, env: this.env })) ?? {};
        }
      } catch (err) {
        this.logger.error('hosted_worker.status_details_failed', err, {
          tenantId: meta.tenantId,
          installId: meta.installId,
          requestId,
          durationMs: Math.max(0, this.now() - startedAt),
        });
        rawExtra = {};
      }
    }
    const safeExtra = sanitizeDiagnosticsExtra(rawExtra, STATUS_RESERVED_KEYS);

    writeUsageDataPoint(this.env, {
      tenantId: meta?.tenantId ?? 'platform',
      appSlug: this.appSlug,
      workerEnv: this.workerEnv,
      routeOrEvent: 'GET /internal/status',
      outcome: 'ok',
      durationMs: Math.max(0, this.now() - startedAt),
    });

    if (!meta) {
      return jsonResponse(
        {
          configured: false,
          tenantId: null,
          env: null,
          installId: null,
          hasClientId: false,
          credentialSource: diag.credentialSource,
          keyVersion: diag.keyVersion,
          lastWebhookAt: diag.lastWebhookAt,
          lastAlarmAt: diag.lastAlarmAt,
          lastErrorCode: diag.lastErrorCode,
          counts: diag.counts,
        },
        200,
      );
    }

    return jsonResponse(
      {
        ...safeExtra,
        configured: true,
        tenantId: meta.tenantId ?? null,
        env: meta.env ?? null,
        installId: meta.installId ?? null,
        hasClientId: Boolean(meta.clientId),
        credentialSource: diag.credentialSource,
        keyVersion: diag.keyVersion,
        lastWebhookAt: diag.lastWebhookAt,
        lastAlarmAt: diag.lastAlarmAt,
        lastErrorCode: diag.lastErrorCode,
        counts: diag.counts,
      },
      200,
    );
  }

  async alarm() {
    await this.enqueue(async () => {
      const startedAt = this.now();
      let meta = null;
      try {
        meta = await this.loadMeta();
        if (!meta?.clientId) return;
        const loaded = await this.getRuntime(meta);
        if (!loaded.ok) {
          if (loaded.reason === 'not_configured') return;
          const reasonCode = safeCode(loaded.reason ?? 'credentials_unavailable');
          throw Object.assign(new Error(`alarm credentials unavailable: ${reasonCode}`), {
            code: reasonCode,
            status: loaded.status,
          });
        }
        let result = {};
        if (typeof this.adapter.onAlarm === 'function') {
          result =
            (await this.adapter.onAlarm({
              meta,
              runtime: loaded.runtime,
              tot: loaded.tot,
              hydrated: loaded.hydrated,
              store: this.stateStore,
              env: this.env,
              logger: this.logger,
            })) ?? {};
        }
        await this.scheduleAlarmIfNeeded(meta, loaded.runtime);
        await this.updateDiagnostics((d) => ({
          ...d,
          lastAlarmAt: new Date(this.now()).toISOString(),
          lastErrorCode: null,
          counts: { ...d.counts, alarms: d.counts.alarms + 1 },
        }));
        writeUsageDataPoint(this.env, {
          tenantId: meta.tenantId,
          appSlug: this.appSlug,
          workerEnv: this.workerEnv,
          routeOrEvent: 'alarm',
          outcome: 'ok',
          providerCalls: result?.providerCalls ?? 0,
          providerStatus: result?.providerStatus ?? '',
          durationMs: Math.max(0, this.now() - startedAt),
        });
      } catch (err) {
        const safeErr = createSafeError(err, 'alarm_failed');
        try {
          await this.updateDiagnostics((d) => ({
            ...d,
            lastAlarmAt: new Date(this.now()).toISOString(),
            lastErrorCode: safeErr.code,
            counts: { ...d.counts, alarms: d.counts.alarms + 1, errors: d.counts.errors + 1 },
          }));
        } catch {
          // Never mask or leak storage write errors; still emit telemetry and rethrow sanitized error.
        }
        writeUsageDataPoint(this.env, {
          tenantId: meta?.tenantId ?? 'platform',
          appSlug: this.appSlug,
          workerEnv: this.workerEnv,
          routeOrEvent: 'alarm',
          outcome: 'error',
          providerStatus: safeErr.status ?? '',
          durationMs: Math.max(0, this.now() - startedAt),
          errorCount: 1,
        });
        this.logger.error('hosted_worker.alarm_failed', safeErr, {
          tenantId: meta?.tenantId ?? null,
          installId: meta?.installId ?? null,
          durationMs: Math.max(0, this.now() - startedAt),
        });
        // Rethrow a sanitized error so Cloudflare Durable Objects retries the alarm
        // with automatic backoff without leaking raw exception prose into Workers Logs.
        throw safeErr;
      }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    return this.enqueue(async () => {
      if (request.method === 'POST' && url.pathname === '/internal/webhook') {
        return this.handleWebhook(request);
      }
      if (request.method === 'POST' && url.pathname === '/internal/config-updated') {
        return this.handleConfigUpdated(request);
      }
      if (request.method === 'POST' && url.pathname === '/internal/test-connection') {
        return this.handleTestConnection(request);
      }
      if (request.method === 'GET' && url.pathname === '/internal/status') {
        return this.handleStatus(request);
      }
      if (typeof this.adapter.onInternalRequest === 'function') {
        const custom = await this.adapter.onInternalRequest(request, {
          doInstance: this,
          store: this.stateStore,
          env: this.env,
          logger: this.logger,
          now: this.now,
          loadMeta: () => this.loadMeta(),
          getRuntime: (meta, opts) => this.getRuntime(meta, opts),
          scheduleAlarmIfNeeded: (meta, runtime) => this.scheduleAlarmIfNeeded(meta, runtime),
          writeUsage: (point) => writeUsageDataPoint(this.env, { appSlug: this.appSlug, workerEnv: this.workerEnv, ...point }),
        });
        if (custom) return custom;
      }
      return jsonResponse({ error: 'not_found' }, 404);
    });
  }
}

/**
 * Factory returning a Cloudflare Durable Object class bound to a connector adapter.
 */
export function createInstallDurableObject(adapter) {
  return class BoundInstallDO extends HostedInstallDO {
    constructor(ctx, env, deps) {
      super(ctx, env, adapter, deps);
    }
  };
}
