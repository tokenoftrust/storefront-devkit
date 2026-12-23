# connector-kit

The reviewed client half of the Storefront Private Apps contract
([`apps/private/contract/`](../../apps/private/contract/)). A connector that vendors this kit gets
four things right by default instead of rebuilding them:

| Concern | Kit piece |
|---|---|
| Installation tokens: `client_secret_basic`, `client_secret_post` or `private_key_jwt`, cached and refreshed early | `ConnectorAuthClient` |
| Webhook authenticity: `Content-Digest`, RFC 9421 `sig1`, the `created` window, keyid lookup in the published keys, replay guard | `WebhookReceiver` |
| API calls: `Idempotency-Key` on every write, reused on retry; `Retry-After` honored; bounded backoff; cursor pagination | `ApiClient` |
| One error model: a stable `code` to branch on, never remote text | `ConnectorError` and subclasses |

Zero dependencies, ESM, Web Crypto and `fetch` only. It runs unchanged on Node 20+ and on
fetch-based edge runtimes.

## Shipping model: vendored source

This kit is **source you copy**, not a package you install. It is `private: true` and is never
published to a registry.

1. Copy `packages/connector-kit/src/` into your project, for example as `vendor/connector-kit/`.
2. Import from `./vendor/connector-kit/index.js`.
3. Do not edit the copy. To upgrade, replace the directory with a newer one and read
   [`CHANGELOG.md`](../../CHANGELOG.md). `KIT_VERSION` names the copy you hold.

Recipes and the app scaffold vendor the kit the same way.

## API & connector versioning (`X-Tot-Api-Version`, `PIN.json`, and test doubles)

Connectors version along **two independent axes** so a stable production connector is never forced to upgrade in lockstep with a newer connector:

1. **Dated Storefront API release (`apiVersion`, "last tested against"):** Pass `apiVersion: 'YYYY-MM-DD'` (for example `'2026-12-01'`) to `new ApiClient({ origin, auth, apiVersion, onDeprecation })`. Every outbound call sends `X-Tot-Api-Version: <apiVersion>` by default, pinning the connector to the exact Storefront API release it was tested against. When Storefront deprecates a release, responses include RFC 9745 `Deprecation` and RFC 8594 `Sunset` headers (delivered to `onDeprecation`); retired releases fail closed with `400 unsupported_api_version`.
2. **Vendored SDK pin (`PIN.json` honesty):** Use the official vendoring CLI to stamp `PIN.json` with the commit SHA (keyed to the latest commit touching `packages/connector-kit/src`), `kitVersion`, `apiVersion` (when declared in `openapi.yaml`), and per-file SHA-256 digests:

```bash
node packages/connector-kit/scripts/vendor.mjs --to ../my-connector/vendor/connector-kit --pin
node packages/connector-kit/scripts/vendor.mjs --to ../my-connector/vendor/connector-kit --pin --check
```

Different connectors may intentionally sit on different supported `kitVersion` / `apiVersion` lines (for example `1.5.0 / 2026-12-01` in production alongside `2.0.0 / 2027-03-01` in development). **Two connectors declaring the same `kitVersion` must always hold identical commits and file hashes** — never ship two different byte trees under the same `kitVersion`.

3. **Isolated test doubles (`order-fixtures.js`):** Canonical wire-shape order fixtures (`contractOrder`, `contractOrderLineItem` refusing `lineId` fail-closed, `CONTRACT_ORDER_FIXTURES`, `fulfillmentAssignment`, and `createFakeStorefront`) live at the dedicated subpath `vendor/connector-kit/order-fixtures.js`. They are **never** re-exported from runtime `index.js` (enforced by `kit-boundary.test.js`), keeping production Worker bundles free of test doubles and synthetic fixtures.

## Typed API namespaces

`ApiClient` exposes `commerce`, `catalog`, `apps`, `exports`, and `attribution` namespaces.
Methods retain the public contract's operation names and use the same authentication,
idempotency, retry and error handling as `request()`:

```js
const product = await api.catalog.getCatalogProduct({ path: { handle: 'sample-product' } });
const exported = await api.exports.createExport({
  body: { dataset: 'catalog_products', format: 'csv' },
  idempotencyKey: 'sample-export-0001',
});
```

Path parameters go in `path`, filters in `query`, and JSON payloads in `body`.
The generated declarations type required arguments, closed enums and success payloads.
String formats and numeric bounds remain server-validated. Namespace methods cover the
bearer app API; operator administration and OAuth use separate authentication surfaces.
Report responses preserve either JSON or CSV according to the response content type.

`npm run generate` regenerates `src/generated.js` and `src/generated.d.ts` from the
canonical OpenAPI file. `npm run generate:check` rejects drift, and `npm run check:types`
compiles positive and negative consumer examples. The generator's YAML parser and compiler
are development dependencies only; copying `src/` still requires no runtime dependencies.

## Preview routing

Pass the actual preview surface as `origin`, with `stage: 'preview'`, to **both** clients.
For a shared host, also pass `tenant` (or a single tenant path segment in `origin`).
Alternatively, provide a bare `previewOrigin` override together with `stage: 'preview'`;
the selected tenant is preserved. `previewOrigin` is refused for any other stage.

```js
const surface = { origin: 'https://preview.example.com', tenant: 'sample-store', stage: 'preview' };
const auth = new ConnectorAuthClient({ ...surface, clientId, clientSecret });
const api = new ApiClient({ ...surface, auth });
```

Preview uses the app's own credentials, with no operator preview token. The host determines
the stage; a client option never overrides the server's stage wall. A test install belongs
on preview and a production install on publication. The client rejects conflicting configured
auth/API surfaces and makes its routing fields immutable. Create a separate auth/API pair
for each store and stage so cached tokens remain isolated. A custom auth provider must
supply a token for that selected surface; the server enforces the token's tenant and stage.

## Bounded SSE responses

`parseSse(response, options)` parses an existing `text/event-stream` response without fetching,
retrying or reconnecting. It yields `{ data, event, id }`; JSON data can be parsed by the caller.

```js
import { parseSse } from './vendor/connector-kit/index.js';

for await (const event of parseSse(response, { maxBytes: 1048576, maxEventBytes: 16384, maxEvents: 100, maxDurationMs: 10000, signal })) {
  consume(event);
}
```

Defaults are 8 MiB total input, 64 KiB per event, 1,000 events and 30 seconds.
Caps must be positive safe integers, with ceilings of 64 MiB, 1 MiB, 1,000,000 events
and one hour respectively. Total bytes include all input; event bytes include comments
and unknown fields but exclude line endings. Incomplete events at EOF are discarded.
Exceeding a cap throws `TransportError` (`sse_max_bytes`, `sse_max_event_bytes`,
`sse_max_events` or `sse_timeout`). Abort, timeout, failure and consumer break cancel the body;
the duration includes time paused by the consumer. Cancellation is initiated without awaiting
an unresponsive underlying source. This helper does not imply that a particular API route streams.

## Quick start

```js
import { ApiClient, AuthorizationMetadata, ConnectorAuthClient, WebhookReceiver } from './vendor/connector-kit/index.js';

const origin = process.env.TOT_STOREFRONT_ORIGIN; // e.g. https://acme.tokenoftrust.store
const tenant = process.env.TOT_TENANT; // store slug when using the shared host

const auth = new ConnectorAuthClient({
  origin,
  tenant,
  clientId: process.env.TOT_CLIENT_ID,
  clientSecret: process.env.TOT_CLIENT_SECRET, // client_secret_basic by default
});
const api = new ApiClient({ origin, tenant, auth });

// Writes: the kit adds an Idempotency-Key (or pass your own) and reuses it on every retry.
await api.post('/inventory/movements', { sku: 'SKU-1', quantityDelta: -2 }, { idempotencyKey: 'inv-0001-abcdef' });

// Lists: drain every page.
const { items, truncated } = await api.collect('/catalog/products', { limit: 100, updatedSince: lastSync });

// Webhooks: verify before parsing; only verified, first-seen events reach the handler.
const receiver = new WebhookReceiver({
  endpoint: 'https://connector.example.com/webhooks/tot', // exactly as registered in tot-app.json
  keys: new AuthorizationMetadata({ origin }),
});
export default { fetch: (request) => receiver.handleRequest(request, async (event) => { /* reconcile via api */ }) };
```

## `ConnectorAuthClient`

```js
new ConnectorAuthClient({ origin, tenant?, clientId, clientSecret?, privateKey?, keyId?, method?, refreshSkewSeconds = 60,
  assertionLifetimeSeconds = 60, retry?, fetch?, now?, sleep?, random?, randomId? })
```

- `method` defaults to `private_key_jwt` when `privateKey` is given, otherwise `client_secret_basic`.
  Pass `method: 'client_secret_post'` to send the secret in the form body. Exactly one method is
  used per request; mixing a secret and a key is refused at construction.
- `client_secret_basic` form-urlencodes each half before Base64, per RFC 6749 section 2.3.1.
- `private_key_jwt` signs an RFC 7523 assertion with `RS256` (RSA key) or `ES256` (EC P-256 key):
  `iss` and `sub` are the client id, `aud` is the exact token endpoint, `exp` is
  `assertionLifetimeSeconds` ahead (at most 300), and `jti` is fresh per request. `privateKey` is a
  private `CryptoKey` or a private JWK; `keyId` (or the JWK's `kid`) becomes the header `kid` and
  must match the public key registered for the client.
- For a shared host, pass the bare `origin` and a `tenant` slug to both clients, or supply a
  single tenant segment in their `origin`. The token endpoint then includes that segment, for
  example `https://storefront.tokenoftrust.store/acme/api/apps/oauth/token`.
  Pass the bare origin to `AuthorizationMetadata` in either case.

| Method | Purpose |
|---|---|
| `getAccessToken({ forceRefresh })` | A bearer token. Refreshes when less than `refreshSkewSeconds` (capped at half the lifetime) remain. Concurrent callers share one request. |
| `getToken()` | `{ accessToken, issuedAt, expiresAt, scope }` (`scope` is an array). |
| `invalidate(token?)` | Drop the cached token; with an argument, only if it is still the cached one. |
| `createClientAssertion()` | A signed assertion, for diagnostics. |

Token refusals throw `AuthError` whose `code` is the OAuth `error` (`invalid_client`,
`invalid_grant`, `invalid_request`, `unsupported_grant_type`, `temporarily_unavailable`) or
`unexpected`. `error_description` is never read. 503 and other retryable answers are retried up to
`retry.maxAttempts` (default 3), with a fresh assertion each time.

## `WebhookReceiver`

```js
new WebhookReceiver({ endpoint, keys, tenant?, appInstallId?, seenEvents?, maxAgeSeconds = 300, maxClockSkewSeconds = 60,
  replayTtlSeconds = 604800, maxBodyBytes = 1048576, now? })
```

- `endpoint` is your registered `webhooks.endpoint`, character for character. It is the signed
  `@target-uri`; the kit never reads it from the request.
- `keys` resolves a `keyid` to a public key: `new AuthorizationMetadata({ origin })` reads
  `webhook_signing_keys` (RSA `RS256` or Ed25519 `EdDSA`, e.g. `webhook-signing-1`) from
  `/.well-known/tot-app-authorization-metadata` on the bare storefront origin, caches it for its
  `max-age`, and refetches once (at most every 30 s) on an unknown keyid. `new StaticSigningKeys(jwks)`
  pins a key set (tests, air-gapped setups). Note that `/.well-known/jwks.json` publishes the
  OAuth bearer-token key (`app-gateway-1`), not webhook signing keys.
- `tenant` and `appInstallId` optionally bind the receiver to a single store slug and/or
  installation id; any delivery whose envelope `tenantid`, `appinstallid`, or `/tenants/<slug>/...`
  `source` mismatches is refused with `403 tenant_mismatch` before the replay store is touched.
- `seenEvents` is the replay guard: `{ claim(key, ttlSeconds) -> Promise<boolean>, release(key) }`.
  `claim` must be atomic (a unique-key insert with an expiry). The default `MemorySeenEventStore`
  is per-process; a deployment with more than one instance or any restart needs a durable store.
  The key is `<tenantid>/<id>`.

Checks, in order: method `POST`, body size, `Content-Digest` sha-256 over the raw bytes, `sig1`
`Signature-Input`/`Signature` (covers `@method`, `@target-uri`, `content-digest`; `alg`
`rsa-v1_5-sha256` or `ed25519`; `created` within `maxAgeSeconds` old and `maxClockSkewSeconds` ahead; `expires`
not passed), keyid lookup and key-type-to-algorithm match, signature, JSON, CloudEvents envelope (`specversion` 1.0,
`dataschemaversion` `"1"`, `datacontenttype` `"application/json"`, the required attributes, a
`com.tokenoftrust.storefront.` type, object `data`), tenant/installation boundary check, then the replay guard.
Event-specific `data` validation is yours, against [`asyncapi.yaml`](../../apps/private/contract/asyncapi.yaml).

| Method | Result |
|---|---|
| `verify({ method, headers, body })` | `{ ok: true, event, keyid, created, replayKey }` or `{ ok: false, status, code }`. On `ok: true` the id is claimed; call `release(replayKey)` if you then fail to handle it. |
| `receive(delivery, onEvent)` | Runs `onEvent(event, { keyid, created })` after `verify`. Answers `{ status, body }`: 202 accepted, 200 replay, refusal status, or 500 with the id released when `onEvent` throws (so the retry is processed). |
| `handleRequest(request, onEvent)` | `receive` for a fetch `Request`; resolves a `Response`. |

`body` must be the exact raw bytes (`Uint8Array`, `ArrayBuffer`, or the unmodified string). Refusal
codes and statuses are in `WEBHOOK_REFUSALS`: `method_not_allowed` 405, `body_too_large` 413,
`digest_*` 400, `signature_*`/`unsupported_alg`/`unknown_key` 401, `body_not_json` and
`envelope_invalid` 400, `tenant_mismatch` 403, `replayed_event` 200 (acknowledged, never handed to you).

A delivery is a notification, not an authorization: reconcile through the API before acting.

## `ApiClient`

```js
new ApiClient({ origin, tenant?, auth, retry?, fetch?, sleep?, random?, now?, onRetry? })
```

`auth` is anything with `getAccessToken()` (and optionally `invalidate(token)`), usually a
`ConnectorAuthClient`. Paths are relative to `/api/apps/v1` on the selected store. Pass `query` separately.

| Method | Purpose |
|---|---|
| `get(path, { query, traceparent, headers, signal })` | Read. |
| `post / put / patch(path, body, { idempotencyKey, query, traceparent, headers, signal })` | Write. |
| `delete(path, { idempotencyKey, ... })` | Write. |
| `request({ method, path, query, body, idempotencyKey, traceparent, headers, signal })` | Any of the above. |
| `pages(path, { query, limit, updatedSince, cursor, itemsKey, maxPages, signal })` | Async iterator of `{ items, nextCursor, truncated, body, requestId }`, following `nextCursor` until absent. |
| `items(path, options)` | Async iterator over every item. |
| `collect(path, options)` | `{ items, truncated, pages }`. `truncated: true` means a page said the server returned less than everything; run a full backfill without `updatedSince`. |

Success resolves `{ status, body, headers, requestId, idempotencyKey? }`.

- **Idempotency.** Every `POST`, `PUT`, `PATCH` and `DELETE` carries `Idempotency-Key`: yours, or one
  generated per call. The body is serialized once and every retry sends the same bytes under the
  same key, so a lost response is safe to retry. Use `deriveIdempotencyKey(prefix, ...parts)` for a
  key that survives a restart (the same fact always yields the same key) or `newIdempotencyKey()`.
- **Retries.** 408, 429, 502, 503, 504 and network failures are retried up to `retry.maxAttempts`
  (default 5). `Retry-After` (seconds or HTTP-date) is waited exactly; otherwise backoff is full
  jitter from `retry.baseDelayMs` (250) doubling to `retry.maxDelayMs` (20 000). A `Retry-After`
  longer than `retry.maxRetryAfterMs` (120 000) is not waited in-process: the error is thrown with
  `retryAfterMs` so you can schedule the retry. A failed write's error carries the
  `idempotencyKey` it was sent under (it may have committed): resend under that key, never a new one.
- **Auth.** One 401 invalidates the token, fetches a new one and repeats the call. A token
  failure is thrown as-is; `ConnectorAuthClient` has already retried it.
- **Pagination** refuses a cursor it has already seen (`pagination_stalled`) instead of looping.
- **Redirects** are refused, never followed.

## Pacing an outbound API

Share one limiter per vendor quota. Each wrapped call takes a token before making the request.
Set `burst` to the number of calls that can start together (default 1).

```js
import { createRateLimiter } from './vendor/connector-kit/index.js';

const limiter = createRateLimiter({ requestsPerMinute: 40 });
const vendorFetch = limiter.wrap(fetch);
const response = await vendorFetch(vendorUrl, options);
```

The wrapper reads `Retry-After` and `X-Rate-Limit-Reset` on HTTP 429 or when the response reports
zero remaining requests. It returns the original response so the connector controls retries.
Pass `parseResetSeconds` to `wrap()` to read a vendor-specific delay in seconds. Return `undefined`
to fall back to the standard headers. Use `await limiter.acquire()` with a different transport.

The vendored `index.d.ts` provides types for the kit and its Storefront wire payloads.

## Error model

Every failure is a `ConnectorError` with `kind`, `code`, and when known `status`, `requestId`
(`tot-request-id`), `retryable`, `retryAfterMs`, `holds` and, for a write, `idempotencyKey`.
`ApiError` can also carry a validated `field`, inventory batch `index`, or conflict `reasons`.
`message` is `kind:code (status)`. `toJSON()` returns the structured fields and excludes remote prose.
An optional `diagnosticRef` retains a valid opaque `TOT-P…` or `TOT-L…` reference from
`x-tot-diagnostic-ref`, `x-diagnostic-ref` or the error body; malformed values are discarded.
The reference can be resolved at `/diag/<ref>` on the service, without copying remote error text.

| Class | `kind` | `code` |
|---|---|---|
| `ApiError` | `api` | The response body's `code` (e.g. `scope_denied`, `idempotency-conflict`, `assignment-ended`), else `http_<status>` for an empty body, else `unexpected`. |
| `AuthError` | `auth` | The OAuth `error`, `invalid_token_response`, or `unexpected`. |
| `TransportError` | `transport` | `network`, `aborted`, `redirect_refused`, `pagination_stalled`, `metadata_unreachable`, `metadata_unavailable`, `token_endpoint_refused`. |

Branch on `code`. A code that is not shaped like one (`[a-z][a-z0-9_.:-]*`, up to 64 characters)
becomes `unexpected`, and remote `message`/`error` text is never copied.

Webhook refusals are results, not exceptions (see `WebhookReceiver`).

## Tests

`node --test packages/connector-kit/test/*.test.js` (also part of the repo's `npm run check`). The
webhook tests verify a fixed vector produced by the Storefront signer and reject a tampered body,
an expired window, an unknown keyid and a replayed event id.
