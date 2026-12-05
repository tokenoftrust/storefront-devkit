# BI warehouse export

A minimal incremental **settlements** NDJSON export to a fixed warehouse adapter.
`startExport({ runKey, updatedSince })` calls `POST /exports` with the closed body
`{ dataset: "settlements", format: "ndjson", compression: "none", updatedSince? }`.
The operator supplies one stable `runKey` per scheduled run; retries reuse it and
the exact body. A later scheduled run uses a new key. No destination is sent to ToT.

On signed `export.completed`, the recipe reads `/exports/{exportId}`, then mints
links with authenticated `GET /exports/{exportId}/download?part=N`. No event URL is
used. Each link must match an operator-configured `downloadOrigins` origin and
pass the same public-DNS/TLS pinning guard; no ToT credential goes to the download
host. Expired links are refused. Per-part byte sizes and SHA-256 digests, overall
size and digest, row count, and the closed
[settlements row schema](../../contract/export-schemas/settlements.schema.json)
are checked before any upload. A schema mismatch, corrupt part or failed download
leaves the warehouse and checkpoint untouched.

The warehouse receives `{ dataset, schemaVersion, rows }` once verification passes.
Supply `checkpoint.commit({ exportId, watermarkMaxUpdatedAt })` backed by durable
storage. Commit only after the warehouse acknowledges its idempotent write. Use the
last committed watermark as the next `updatedSince`; upsert by the schema primary
key so overlap is harmless. Commit must be idempotent and monotonic, and scheduled
runs for an install must be serialized to prevent out-of-order watermark regression.
A failed upload never advances the checkpoint; `export.failed` retains it as well.

The offline demo uses an array checkpoint and has no durable state. The recipe
supports uncompressed NDJSON, at most 20 parts and 10 MiB total, deliberately keeping
validation in memory. For larger exports, stage all parts durably and promote only
after every integrity check passes; do not partially upload unverified data.

## Run offline

Requires Node.js 20 or newer. Copy this directory as a unit, including `vendor/` and
`test/`. From this directory:

```sh
npm test
npm run demo
```

No install, credentials, listeners or external network are needed. Tests and the demo
inject a mock transport and resolver; the signer under `test/support/` generates
fresh ephemeral RSA keys and a synthetic bearer credential at runtime. The summary
prints counts only. `fixtures/scenario.json` contains synthetic reserved-domain data.

## Connect a service

`createConnector(config)` takes `storeOrigin`, `target`, `endpoint`, `tenant`,
`appInstallId`, `auth`, `keys` and **an explicit `seenEvents` adapter**. Read the
[connector-kit guide](../../../../packages/connector-kit/README.md) for
`ConnectorAuthClient` and `AuthorizationMetadata`; configure these with the installed
store's discovery metadata, client identity and secret-manager-backed signing key.
The example manifest uses `private_key_jwt`; replace its example endpoint and JWKS
URL with your deployment. Pass exact raw request bytes to `receive({ method,
headers, body })` and return its sanitized `status` and `body` only. Enforce the
same 1 MiB ingress cap before buffering in your server adapter.

The vendored `WebhookReceiver` checks raw `Content-Digest`, RFC 9421 coverage and
signature, a 300-second age window with 60-second future skew, expected tenant and
installation, then replay state. It releases the claim on handler failure.
The demo's `MemorySeenEventStore` is **not durable and is not safe across restarts
or multiple instances**. Service use requires durable atomic claim/release with a
unique `(tenantid, id)` key and at least seven-day retention. Coordinate the replay
claim and durable work queue in one transaction; recover stale claims and resume
incomplete work after crashes. Never evict live replay entries to accept new work.

`target` is a fixed operator-configured HTTPS adapter endpoint, not a ToT API.
Its JSON request shape below is an example adapter contract that you implement for
your provider. It must honor the supplied `Idempotency-Key` durably: a provider
success followed by a failed ToT writeback is retried with the same key. No raw
provider response, contact, token, event or exception is logged. Do not add request
body logging in the host, proxy or provider adapter.

`runtime.mjs` requires pinned HTTPS origins, refuses URL userinfo, IP literals,
private hostnames and redirects, checks every resolved address, and pins a public
IPv4 address into the actual TLS socket lookup. IPv6-only destinations fail closed.
This avoids a second DNS lookup and DNS rebinding. TLS hostname verification stays
enabled. Each response is capped at 50 MiB and sockets time out after 15 seconds.
The default transport performs real network requests; `resolve` and `transport`
injections are test seams and must not accept request-controlled values. External
adapter authentication belongs in a host-bound transport integration backed by a
secret manager; never forward the ToT bearer token to that adapter.

The API client uses deterministic write keys; this example returns errors promptly
and relies on delivery/queue retries. Schedule reconciliation every five minutes
with persisted progress, using the same handler policies and external idempotency
keys. Failed actions must remain retryable; do not advance progress before success.
Public helpers throw only `operation_failed`, without a nested cause; export start
returns only its documented closed receipt. Timestamp inputs require an explicit
RFC 3339 timezone and valid calendar dates; leap-second instants are refused.
These are bounded reference recipes, not production queue or database adapters.

## Contract and validation

Public contract: [OpenAPI](../../contract/openapi.yaml),
[AsyncAPI](../../contract/asyncapi.yaml), [scopes](../../contract/scopes.json).
The reference targets v1.8.1; APIs remain alpha where the contract says so.
`tot-app.json` requests only the scopes used by this flow. No checkout,
age-verification, tax or compliance settings are changed.

Tests cover raw-body tampering, missing/forged/stale/future signatures, wrong
installation, duplicate delivery, SSRF/private DNS, redirect refusal and sanitized
errors, alongside the workflow assertions. Vendor updates are made from the repo
root with:

```sh
node packages/connector-kit/scripts/vendor.mjs --to apps/private/recipes/bi-warehouse-export/vendor/connector-kit
```
