# Hosting Fast-Path: Cloudflare Workers + Durable Objects

**Topology:** Multi-Tenant Edge Serverless Isolates (`fetch` + SQLite Durable Objects + Alarms + Workers Analytics Engine)

Cloudflare Workers + SQLite Durable Objects is the standardized hosting architecture for Token of Trust Storefront Private Apps. The zero-dependency shared runtime lives in [`packages/connector-kit/src/hosted-worker/`](../../../../packages/connector-kit/src/hosted-worker/) (re-exported from `packages/connector-kit/src/index.js` + `index.d.ts`) so connector repositories vendor it directly via `vendor/connector-kit/` and focus exclusively on provider-specific logic.

For a minimal single-tenant sample, see [`../../samples/fulfillment-connector/worker.js`](../../samples/fulfillment-connector/worker.js).

---

## 1. Multi-Tenant Durable Object Pattern

A single deployed Worker serves all merchant installs without cross-tenant races or secret leakage:

1. **Edge router (`createHostedWorker`):**
   - Serves public `GET /health` and `GET /.well-known/jwks.json` (dual-kid ES256 rotation, strict public-field allowlist).
   - Validates inbound signed Storefront requests (`POST /webhooks`, `POST /admin/config-updated`, `POST /admin/test-connection`, `GET /admin/status`, `POST /admin/status`) in fail-closed order:
     1. Bounded body read (1 MiB cap → `413 body_too_large`).
     2. Exact `storefrontOrigin` match against `ALLOWED_STOREFRONT_ORIGINS` (`403 storefront_origin_not_allowed` before any JWKS fetch or DO wake).
     3. RFC 9530 `Content-Digest` + RFC 9421 `Signature` verification against cached `AuthorizationMetadata`.
     4. Unambiguous DO isolation key `doNameForInstall({ storefrontOrigin, tenantId, env, installId })`.
2. **Per-install Durable Object (`createInstallDurableObject` / `HostedInstallDO`):**
   - Strict FIFO serialization queue (`enqueue`) so rapid webhook sequences never race.
   - DO SQLite `StateStore` (`createDoStateStore`) + `createSeenEventsStore` for non-secret install metadata, progress, and replay deduplication.
   - Hydrates per-tenant provider credentials strictly into DO memory from Storefront's KMS vault (`GET /api/apps/internal/provider-credentials?provider=<slug>`) using `private_key_jwt` with `redirect: "manual"` (3xx refused fail-closed).
   - Evicts cached credentials immediately on signed `POST /admin/config-updated` (`POST /internal/config-updated`).
   - Uses Durable Object Alarms for bounded reconciliation instead of `setInterval`.

### Minimal Connector Adapter (`worker/index.mjs`)

```js
import {
  createHostedWorker,
  createInstallDurableObject,
  safeFetch,
} from '../vendor/connector-kit/index.js';

export const MyAppInstallDO = createInstallDurableObject({
  service: 'storefront-app-example',
  appSlug: 'example',
  appId: 'com.example.connector',
  provider: 'example',
  async createRuntime({ hydrated, fetchImpl }) {
    return {
      apiKey: hydrated.credentials.PROVIDER_API_KEY,
      config: hydrated.config,
      fetchImpl,
    };
  },
  async onWebhook({ event, runtime }) {
    // Handle verified Storefront CloudEvent using safeFetch (redirect: "manual")
    return { providerCalls: 0 };
  },
  async testConnection({ runtime }) {
    const res = await safeFetch(
      'https://api.example.com/v1/account',
      { headers: { authorization: `Bearer ${runtime.apiKey}` } },
      { fetchImpl: runtime.fetchImpl },
    );
    if (!res.ok) return { ok: false, code: 'provider_unauthorized', status: res.status };
    return { ok: true, providerCalls: 1, providerStatus: res.status, providerSummary: { reachable: true } };
  },
});

export default createHostedWorker({
  service: 'storefront-app-example',
  appId: 'com.example.connector',
  version: '1.0.0',
});
```

---

## 2. Cloudflare Usage & Consumption Attribution Metadata

Copy [`wrangler.toml.template`](./wrangler.toml.template) to `wrangler.toml`. Every hosted app MUST declare:

- **Top-level deploy footgun guard:** `name = "tot-app-<slug>-unconfigured-do-not-deploy"` (refuses bare `wrangler deploy` without `--env`).
- **Workers Logs & Traces:** `[observability]` with `enabled = true`.
- **Version correlation:** `[version_metadata]` with `binding = "CF_VERSION_METADATA"`.
- **Analytics Engine binding** (repeated inside both `[env.preview]` and `[env.production]`, because named Cloudflare environments do not inherit top-level bindings):
  - `binding = "APP_USAGE_ANALYTICS"`
  - `dataset = "storefront_hosted_app_usage"`
- **Standardized metadata vars per environment:** `APP_SLUG`, `APP_ID`, `COST_CENTER = "storefront-hosted-apps"`, `OWNER_TEAM = "storefront-platform"`, `WORKER_ENV`.

The shared `writeUsageDataPoint` writer emits zero-PII points on every webhook, DO alarm, cron tick, and internal route (and safely no-ops when unbound in unit tests):

- `indexes: [tenantId || "platform"]`
- `blobs: [appSlug, workerEnv, routeOrEvent, outcome, String(providerStatus ?? "")]`
- `doubles: [durationMs, providerCalls, bytesProcessed, errorCount]`

---

## 3. Common Diagnostics Contract

Every hosted app exposes identical diagnostics and scrubbed structured logs:

| Surface | Auth | Response / Schema (Zero PII & Zero Secrets) |
| :--- | :--- | :--- |
| `GET /health` | Public | `{ ok, service, appId, version, cfVersionId, env, jwksReady, keyCount, observability: { analyticsEngine, logsEnabled: true }, checkedAt }` |
| `GET /internal/status` (via signed `GET`/`POST /admin/status`) | Signed RFC 9421 | `{ configured, tenantId, env, installId, hasClientId, credentialSource, keyVersion, lastWebhookAt, lastAlarmAt, lastErrorCode, counts }` |
| `POST /internal/test-connection` (via signed `POST /admin/test-connection`) | Signed RFC 9421 | `{ ok, provider, credentialSource, keyVersion, checkedAt, ...providerSummary }` |
| Structured JSON logs | Workers Logs | `{ at, event, service, appId, env, tenantId, installId, requestId, durationMs, outcome, errorCode }` (scrubbed via `scrubForLog`) |

---

## 4. Standardized `provision.sh`, `deploy.sh`, and OIDC Lifecycle

Live and UAT tenant testing must never run off a developer laptop. Connector repositories adopt three templates from this directory:

1. **`scripts/provision.sh`** (from [`provision.sh.template`](./provision.sh.template)) — idempotent one-time operator bootstrap:
   - Connector developer ships and validates `./scripts/provision.sh --env=preview --dry-run`.
   - Platform operator runs `./scripts/provision.sh --env=<preview|production>` from a privileged environment with non-interactive `CLOUDFLARE_API_TOKEN` resolution (never interactive `wrangler login`).
   - Checks `wrangler secret list --format json` fail-closed for `APP_PRIVATE_JWK` (and legacy `TOT_APP_PRIVATE_KEY_JWK`) and generates + pipes an ES256 JWK via stdin **only if absent** (never printing key bytes or overwriting an existing signing key).
   - Verifies live `GET /health` (`jwksReady: true`) and `GET /.well-known/jwks.json`.
2. **`scripts/deploy.sh`** (from [`deploy.sh.template`](./deploy.sh.template)) — repeatable maintainer/CI deploy:
   - Requires explicit `--env=preview|production` (no silent default).
   - Verifies the `tot-app-<slug>-unconfigured-do-not-deploy` guard in `wrangler.toml`, runs `npm test`, deploys with `CI=1`, and verifies post-deploy `GET /health` (`ok: true`, `jwksReady: true`, and `cfVersionId` match).
3. **`.github/workflows/deploy-worker.yml`** (from [`deploy-hosted-worker.yml.template`](./deploy-hosted-worker.yml.template)) — GitHub Actions OIDC `workflow_dispatch` deploy so connector maintainers can ship fixes without local Cloudflare or cloud-provider credentials.

---

## 5. Security Checklist

- **Always use `safeFetch` (`redirect: "manual"`):** Refuses `3xx` redirects fail-closed so Bearer tokens, Basic Auth headers, API keys, and POST bodies are never replayed to redirect targets.
- **Always use `lookupOwn` / `toOwnMap`:** Prevents prototype-chain allowlist bypasses (`__proto__`, `constructor`, `toString`).
- **Zero PII in DO SQLite or logs:** Use `createStructuredLogger` / `scrubForLog` (truncates fail-closed past depth limit and never emits raw `err.message` or `err.stack`).
- **Keep `vendor/connector-kit/` unmodified:** Refresh from `storefront-devkit` via `node packages/connector-kit/scripts/vendor.mjs --to ./vendor/connector-kit` and record the manifest digest in `PIN.json`.
