# Hosting Fast-Path: Cloudflare Workers + Durable Objects

**Topology:** Multi-Tenant Edge Serverless Isolates (`fetch` + SQLite Durable Objects + Alarms + Workers Analytics Engine)

Cloudflare Workers + SQLite Durable Objects is the standardized hosting architecture for Token of Trust Storefront Private Apps. The zero-dependency shared runtime lives in [`packages/connector-kit/src/hosted-worker/`](../../../../packages/connector-kit/src/hosted-worker/) and the hosted continuous-delivery helpers live in [`packages/connector-kit/src/hosted-cd/`](../../../../packages/connector-kit/src/hosted-cd/) (edge-safe helpers are re-exported from `packages/connector-kit/src/index.js` + `index.d.ts`, and the Node.js filesystem walker is exposed at `storefront-connector-kit/hosted-cd/node`). Connector repositories vendor `packages/connector-kit/src/` directly via `vendor/connector-kit/` and focus exclusively on provider-specific logic.

For a minimal single-tenant sample, see [`../../samples/fulfillment-connector/worker.js`](../../samples/fulfillment-connector/worker.js).

---

## Choosing a Deployment Flow

| Flow | When to Use | Configuration Artifact |
| :--- | :--- | :--- |
| **A. Managed Hosted-CD Descriptor Flow (Recommended)** | Storefront-managed hosted apps deployed through the control-plane continuous delivery pipeline across stages `test`, `ea`, and `production`. | [`infra-descriptor.json`](./infra-descriptor.example.json) validated against [`infra-descriptor.schema.json`](./infra-descriptor.schema.json) |
| **B. Legacy Self-Managed Wrangler Flow** | Operators deploying a connector directly into their own Cloudflare account without the managed hosted-CD control plane. | [`wrangler.toml.template`](./wrangler.toml.template), [`provision.sh.template`](./provision.sh.template), [`deploy.sh.template`](./deploy.sh.template), [`deploy-hosted-worker.yml.template`](./deploy-hosted-worker.yml.template) |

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
   - Uses **Durable Object Alarms** (`onAlarm` / `nextAlarmAt`) for bounded reconciliation instead of `setInterval` or Wrangler cron `[triggers]`.

### Minimal Connector Adapter (`worker/index.mjs`)

```js
import {
  createHostedWorker,
  createInstallDurableObject,
  safeFetch,
} from '../vendor/connector-kit/index.js';

export const ExampleInstallDO = createInstallDurableObject({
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

## 2. Managed Hosted-CD Descriptor Flow (`infra-descriptor.json`)

For Storefront-managed hosted apps, connector repositories ship a minimal, declarative `infra-descriptor.json` instead of a checked-in `wrangler.toml`:

- **Schema:** [`infra-descriptor.schema.json`](./infra-descriptor.schema.json)
- **Example:** [`infra-descriptor.example.json`](./infra-descriptor.example.json)
- **Hosted manifest Durable Objects overlay schema:** [`hosted-manifest-overlay.schema.json`](./hosted-manifest-overlay.schema.json)

### Allowed Surface & Fail-Closed Boundaries

- **Only declarative runtime fields are permitted:** optional `main` (defaults to `worker/index.mjs`; under `worker/` or `dist/`, ending in `.mjs`, `.js`, or `.cjs` case-insensitively), `compatibility_date`, unique `compatibility_flags`, `workers_dev: true`, same-worker `durable_objects.bindings`, and non-destructive `migrations` (empty `deleted_classes: []` / `renamed_classes: []` arrays are inert; non-empty or non-array values are refused).
- **Use Durable Object Alarms instead of `triggers`:** Top-level Wrangler `[triggers]` cron schedules are forbidden in `infra-descriptor.json`. Schedule per-install reconciliation using `HostedInstallDO` alarms (`onAlarm` and `nextAlarmAt`).
- **Control-plane generated configuration:** Worker `name`, `build` hooks, `vars`, `observability`, `version_metadata`, `analytics_engine_datasets`, custom routes, and external bindings (D1, KV, R2, Queues, Services, etc.) are rejected in `infra-descriptor.json`. The Storefront control plane generates the authoritative Wrangler config per stage.
- **Canonical `tot-app.schema.json` vs. hosted-CD `durableObjects` extension (fail-closed):**
  - **Stateless (zero-DO) hosted apps:** Omit `durableObjects` from `tot-app.json` and omit `durable_objects` (or set `"bindings": []`) in `infra-descriptor.json`. These manifests validate directly against canonical [`apps/private/contract/tot-app.schema.json`](../../contract/tot-app.schema.json) (which currently sets `additionalProperties: false` without `durableObjects`).
  - **Durable Object-enabled hosted apps:** Every Durable Object binding listed in `infra-descriptor.json` MUST be explicitly declared in `tot-app.json` under the hosted-CD `durableObjects` extension (documented in [`hosted-manifest-overlay.schema.json`](./hosted-manifest-overlay.schema.json), as `{ "name": "INSTALL_DO", "class_name": "ExampleInstallDO" }` or string entries). Omitting `durableObjects` from `tot-app.json` refuses all Durable Object bindings fail-closed, and cross-worker `script_name` bindings are always forbidden. The Storefront hosted-app control plane accepts `durableObjects` on hosted apps; upstream `tot-app.schema.json` contract sync is tracked separately.
- **Platform resource collision checks:** Local validation rejects already-public platform bindings (`APP_USAGE_ANALYTICS`, `CF_VERSION_METADATA`), reserved `storefront` / `tot-storefront` prefixes, and database-style binding suffixes. **Note:** the Storefront control plane enforces additional reserved platform binding and class collision checks at deploy time beyond what the local devkit validator knows.

### Stages, Four Canonical Digests, and Approval Gating

Managed hosted-CD deployments progress through three stages: **`test`**, **`ea`**, and **`production`**.

Every immutable release artifact (`tot-app.json`, `infra-descriptor.json`, and allowlisted bundle files under `worker/` or `dist/` — never dotfiles, `.env*`, or `wrangler.toml`) produces four deterministic `sha256:<hex>` digests:

1. **`snapshotDigest`** — canonical JSON digest over the sorted `{ path, size, sha256 }` manifest of every file in the artifact (including `tot-app.json` and `infra-descriptor.json`, with bare 64-char hex inner file hashes).
2. **`manifestDigest`** — canonical JSON digest of parsed `tot-app.json`.
3. **`scopesDigest`** — canonical JSON digest of the trimmed, deduplicated, sorted `tot-app.json` `scopes` array.
4. **`infraDigest`** — canonical JSON digest of parsed `infra-descriptor.json`.

Compute all four digests in memory (edge-safe) with `computeHostedReleaseDigestsFromEntries(entries)` from `vendor/connector-kit/index.js`, or from a local artifact directory in Node.js with `computeHostedReleaseDigests(artifactDir)` from `vendor/connector-kit/hosted-cd/node.js` (or `storefront-connector-kit/hosted-cd/node`).

- **Approval gating (`tot-app-lead`):** Provisioning into `ea` or `production`, or changing `manifestDigest`, `scopesDigest`, or `infraDigest`, requires explicit **`tot-app-lead`** approval. Destructive Durable Object migrations (`deleted_classes` or `renamed_classes`) are always refused on `cd-release`.
- **Local preflight vs. server-side `cd-release` qualification:**
  - `evaluateLocalCdReleaseDiff(previousDigests, nextDigests, { infraDescriptor })` returns a verdict tagged `scope: "local-digest-only"`. It helps developers and CI preview whether `manifestDigest`, `scopesDigest`, and `infraDigest` are unchanged (and free of destructive DO migrations) so a code-only patch may qualify for the `cd-release` fast-path.
  - **Server-side qualification is authoritative:** before executing a `cd-release` fast-path deploy, the Storefront control plane additionally verifies an active approved release for `(appId, repo, stage)`, commit provenance on the repository's default branch, fast-forward ancestry (no downgrade), remote byte parity for `tot-app.json` and `infra-descriptor.json`, and full reserved-resource collision checks.

```js
import {
  validateInfraDescriptor,
  evaluateLocalCdReleaseDiff,
} from '../vendor/connector-kit/index.js';
import { computeHostedReleaseDigests } from '../vendor/connector-kit/hosted-cd/node.js';

const next = await computeHostedReleaseDigests('./build-artifact');
validateInfraDescriptor(next.infraDescriptor, next.manifest);

const localPreflight = evaluateLocalCdReleaseDiff(activeApprovedDigests, next, {
  infraDescriptor: next.infraDescriptor,
});
// localPreflight.scope === 'local-digest-only'
// localPreflight.requiresLeadApproval === true whenever manifest/scopes/infra changed
```

---

## 3. Common Diagnostics & Usage Attribution Contract

Every hosted app exposes identical diagnostics, scrubbed structured logs, and zero-PII usage points (`writeUsageDataPoint`, safely no-oping when `APP_USAGE_ANALYTICS` is unbound in unit tests):

- `indexes: [tenantId || "platform"]`
- `blobs: [appSlug, workerEnv, routeOrEvent, outcome, String(providerStatus ?? "")]`
- `doubles: [durationMs, providerCalls, bytesProcessed, errorCount]`

| Surface | Auth | Response / Schema (Zero PII & Zero Secrets) |
| :--- | :--- | :--- |
| `GET /health` | Public | `{ ok, service, appId, version, cfVersionId, env, jwksReady, keyCount, observability: { analyticsEngine, logsEnabled: true }, checkedAt }` |
| `GET /internal/status` (via signed `GET`/`POST /admin/status`) | Signed RFC 9421 | `{ configured, tenantId, env, installId, hasClientId, credentialSource, keyVersion, lastWebhookAt, lastAlarmAt, lastErrorCode, counts }` |
| `POST /internal/test-connection` (via signed `POST /admin/test-connection`) | Signed RFC 9421 | `{ ok, provider, credentialSource, keyVersion, checkedAt, ...providerSummary }` |
| Structured JSON logs | Workers Logs | `{ at, event, service, appId, env, tenantId, installId, requestId, durationMs, outcome, errorCode }` (scrubbed via `scrubForLog`) |

---

## 4. Legacy Self-Managed Flow (`wrangler.toml.template`)

Use this flow only when deploying a connector directly into your own Cloudflare account outside Storefront's managed hosted-CD control plane.

### Wrangler Configuration (`wrangler.toml.template`)

Copy [`wrangler.toml.template`](./wrangler.toml.template) to `wrangler.toml`. Every self-managed Worker MUST declare:

- **Top-level deploy footgun guard:** `name = "tot-app-<slug>-unconfigured-do-not-deploy"` (refuses bare `wrangler deploy` without `--env`).
- **Workers Logs & Traces:** `[observability]` with `enabled = true`.
- **Version correlation:** `[version_metadata]` with `binding = "CF_VERSION_METADATA"`.
- **Analytics Engine binding** (repeated inside both `[env.preview]` and `[env.production]`, because named Cloudflare environments do not inherit top-level bindings):
  - `binding = "APP_USAGE_ANALYTICS"`
  - `dataset = "storefront_hosted_app_usage"`
- **Standardized metadata vars per environment:** `APP_SLUG`, `APP_ID`, `COST_CENTER = "storefront-hosted-apps"`, `OWNER_TEAM = "storefront-platform"`, `WORKER_ENV`.

### Standardized `provision.sh`, `deploy.sh`, and OIDC Lifecycle

Live and UAT tenant testing must never run off a developer laptop. Self-managed connector repositories adopt three templates from this directory:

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
