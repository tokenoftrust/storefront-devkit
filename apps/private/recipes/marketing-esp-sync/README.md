# Marketing ESP sync

**Contract pin:** `private-apps@1.8.1` (`connector-kit` `1.3.0`; see [`PIN.json`](./PIN.json)).

A reference marketing ESP consent, abandoned-cart, order-completion, and opt-out adapter covering
both **email-only ESP connectors** (such as Brevo REST v3) and **gated SMS recovery** flows:

## Email-only ESP contract alignment (v1.8.1)

1. **Scopes & topics (`tot-app.json`):** `orders:read-minimal`, `orders:webhook`, `catalog:read`,
   `customers:read-minimal`, `customers:read-marketing-contact`, `customers:write-marketing-consent`,
   subscribed to `customer.marketing_consent.updated`, `checkout.abandoned`, and `order.paid`
   (requires live owner consent for `marketing-communications`).
2. **Order completed (`order.paid` -> `order_completed`):** Reads `GET /orders/{id}` (using
   `orders:read-minimal`, since order events carry no `customerHash`), verifies active email opt-in
   via `GET /customers/{customerHash}/consent` without pulling raw contact PII, and emits
   `order_completed` keyed by `customerHash` (`ext_id`) so the ESP cancels open abandoned-cart
   workflows. `TOT_VERIFIED_ADULT` (`verifiedAdultAttested`) and `SHIPPING_STATE`
   (`shippingStateCode`) are forwarded only when present (never downgraded to `false`).
3. **Signed `resumeUrl` validation (`validateSignedResumeUrl`):** When an email abandoned-cart flow
   forwards a checkout recovery link, validate `resumeUrl` strictly against `TOT_STOREFRONT_ORIGIN`
   (`https://` origin match, `/api/commerce/checkout-resume?token=v1.<checkoutId>.<positiveIntExp>.<64-hex-mac>`
   grammar, empty URL fragment/hash, zero extra/PII query parameters) before any contact read.
4. **Keyed HMAC-SHA256 email blind-index opt-out webhook (`computeEmailBlindIndex`):** Configure
   `blindIndexKey` (`BREVO_BLIND_INDEX_KEY` >= 32 chars, fail-closed at startup) and a durable
   `blindIndexStore` so contact sync indexes `hmac(key, normalizeEmail(email)) -> customerHash` and
   `recordOptOut({ email, channel: "email", reason, occurredAt, providerEventId })` resolves
   `customerHash` and maps provider events (`unsubscribed`, `hardBounce`, `spam`) to
   `POST /customers/{customerHash}/marketing-opt-out` with zero plaintext email stored or logged.
5. **Shipping confirmation email (`BREVO_SHIPPING_EMAIL=0` default):** Disabled by default because
   Storefront sends native Shipping Confirmation emails to all buyers (not only marketing opt-ins).
   Enabling `BREVO_SHIPPING_EMAIL=1` requires explicitly adding `order.fulfilled` to `tot-app.json`
   and validating `trackingUrl` against the closed carrier tracking-host allowlist.

## Gated SMS recovery & suppression demo

A signed `checkout.abandoned` event leads to `GET /customers/{customerHash}/marketing-contact`
and `GET /catalog/products/{handle}` for every checkout line. Only an actively
subscribed, adult-attested recipient with a known shipping state and eligible,
active, in-stock catalog items reaches the configured provider.

The provider receives `{ action: "recovery_sms", phoneE164, template }`, with a fixed
approved template name. Contact values exist only in memory and the provider request;
they never appear in output. Missing `verifiedAdultAttested`, unknown classification,
missing state, missing/restricted `restrictedStates`, unavailable items or a truncated
checkout item list prevents sending. The checkout shipping state takes precedence
over the contact's saved state when the event supplies it. The attestation is not a customer age or identity
record. The catalog restriction list is not a complete legal eligibility decision:
provider/template approval and any additional destination-specific rules must be
implemented before enabling real sends. This recipe never writes legal copy.

`customer.marketing_consent.updated` pulls current `/consent` and sends
`{ action: "suppress", customerHash, email, sms }`. True channel flags mean suppress;
false means leave unchanged, never subscribe. It reads no contact value on this path.

For an authenticated ESP unsubscribe/hard-bounce/spam/carrier-stop callback,
`recordOptOut({ customerHash, channel, reason, occurredAt, providerEventId })` writes
only the documented closed body to `POST /customers/{customerHash}/marketing-opt-out`.
The helper is not an exposed HTTP callback: authenticate the provider and securely
resolve its recipient to the install-scoped customer hash first. It cannot grant
consent. Marketing-contact reads require both the scope and live owner consent for
`marketing-communications`; a fulfillment consent does not qualify. A consent
refusal produces no send. No event-supplied URL is fetched or forwarded.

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
node packages/connector-kit/scripts/vendor.mjs --to apps/private/recipes/marketing-esp-sync/vendor/connector-kit
```
