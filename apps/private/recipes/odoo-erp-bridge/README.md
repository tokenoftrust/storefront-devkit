# Recipe: Odoo ERP Coexistence Bridge (`odoo-erp-bridge`)

**Target systems:** **Odoo 19** (External JSON-2 API) and **Odoo 18** (JSON-RPC `execute_kw`) running beside Token of Trust Storefront. Odoo stays the system of record for sales orders and stock; Storefront stays the system that sells and **fulfills**.

**Scopes required (`tot-app.json`):** `orders:read-minimal`, `orders:webhook`, `inventory:read`, `inventory:write`

**Zero PII.** No customer, recipient, address, email or phone data is requested, received, stored or sent. The app holds neither `fulfillment:process` nor `orders:read-recipient`.

---

## What This Recipe Demonstrates

1. **Signed intake bound to one tenant and one install.** `createOdooErpBridgeApp` hands a **mandatory** `tenant` and `appInstallId` to the vendored `WebhookReceiver` (Content-Digest + RFC 9421). A validly signed event for another tenant or install returns `403 tenant_mismatch` before any Odoo call, so shared platform signing keys cannot admit a foreign event. The handlers re-check the same pair. Missing bindings fail at startup.
2. **Pinned Odoo protocol, never negotiated.** `odooProtocol` is `"json2"` (Odoo 19, `POST /json/2/<model>/<method>`, bearer API key) or `"jsonrpc"` (Odoo 18, `POST /jsonrpc` `execute_kw`, database + uid + password). A failure on the pinned protocol is a failure: there is no fallback and no probing, so a downgrade cannot be forced.
3. **SSRF-safe egress.** The Odoo URL must be `https`, with no credentials, query or non-listed port. IPv4/IPv6 literals are checked (loopback, private, link-local, CGNAT, metadata, mapped, NAT64, 6to4, Teredo); decimal/octal/hex IP spellings and local hostnames are refused. Hostnames are resolved by an injected resolver, **every** answer must be public, and the connection is pinned to the checked address. Redirects are never followed (`redirect: "manual"`, any 3xx is an error).
4. **Idempotent on the Odoo side.** Orders and return pickings carry a deterministic, tenant-scoped reference (`client_order_ref`, `x_tot_event_id`). The bridge searches before it creates, treats a unique-key violation as "someone else won", and finishes a half-done return (picking created, validation failed) by validating the **same** picking. A lost reply after commit or a redelivery under a new event id never duplicates an order or a stock move.
5. **Odoo is non-fulfilling.** Shipment status flows Storefront → Odoo only, from `order.partially_fulfilled` / `order.fulfilled`, recorded in `x_tot_fulfillment_status` and never rolled back by a late partial.
6. **Bidirectional quarantine safety.**
   - **Outbound:** an `order.refunded` with `returnDisposition: "quarantined"` is received into a **configured** non-fulfillable bin. With no quarantine configured it fails closed before any Odoo call. Restocked, damaged and plain refunds never write Odoo stock. The `stock.move` fields follow the pinned Odoo version (Odoo 18 requires `name`; Odoo 19 dropped it and rejects unknown fields). `button_validate` can answer with a wizard before anything is done, so the webhook is acknowledged only after Odoo itself reports the picking `done` in a quarantine bin; otherwise it fails and the redelivery finishes the **same** picking.
   - **Inbound:** sellable stock is read from the mapped locations only. Quarantine bins and any `nonFulfillableOdooLocationIds` are excluded in the Odoo domain **and** re-checked client side. Each mapped Storefront location must be active and fulfillable, and the quarantine location must be non-fulfillable. Odoo deletes a quant when it reaches zero, so a SKU that moved wholly to quarantine or sold out vanishes from the read: after a complete read, a pair that Storefront still shows above zero, that is absent from the sellable set **and that this install itself published earlier** is reconciled to zero (`zeroed` in the result). Ownership comes from the injected `publishedStock` ledger, because a Storefront mirror row carries no source: a SKU another system stocks at the same location, or one this bridge never published, is never zeroed. Each entry is `pending` or `owned`. A `pending` intent is written **before** the Storefront write and proves nothing: it becomes `owned` only when Storefront accepts the write, and is removed when Storefront definitively rejects it (4xx), so a rejected write can never claim a balance another source holds. If the outcome is unknown (timeout, 5xx, or a ledger failure right after a committed write) the entry stays `pending` and the next sync settles it from the Storefront mirror: it is treated as ours only when the mirror shows exactly the quantity this install sent, as of its observation or later. A pair the bridge zeroes is released from the ledger. A lost ledger fails safe (nothing is zeroed until the next sync republishes the pairs). Quarantine quantities are never imported.
7. **Credential redaction and stable diagnostics.** Every error that leaves the bridge is rebuilt (no `cause`, no upstream body). Odoo prose is never copied into it, because Odoo can quote record data (names, contacts) in errors: the message is a local code plus an HTTP or RPC status. The Odoo API key, database, uid and password, the Storefront private key and the JSON-RPC `execute_kw` argument list are masked even when Odoo echoes the request back.

---

## Odoo prerequisites (one time)

Add these custom fields in Odoo (Studio or a small module):

| Model | Field | Type | Constraint |
|---|---|---|---|
| `sale.order` | `x_tot_event_id` | char | |
| `sale.order` | `x_tot_order_id` | char | |
| `sale.order` | `x_tot_fulfillment_status` | char | `none` / `partial` / `fulfilled` |
| `sale.order` | `x_tot_last_event_id` | char | |
| `sale.order` | `client_order_ref` | (standard) | **unique** per company (SQL constraint) |
| `stock.picking` | `x_tot_event_id` | char | **unique** (SQL constraint) |

The unique constraints are what make a concurrent race safe; the bridge also works without them but then relies on search-before-create alone.

Create **one** pseudonymous partner (for example "Storefront online orders") and pass its id as `partnerStrategy.partnerId`. It is the only partner strategy: V1 order events carry no customer identity and no scope here grants any.

## Configuration

```js
createOdooErpBridgeApp({
  tenant, appInstallId,                         // mandatory, bound into WebhookReceiver
  webhookEndpoint, authorizationMetadata,       // AuthorizationMetadata for RFC 9421 key lookup
  seenEvents,                                   // durable replay store (durable: true), see below
  publishedStock,                               // durable ownership ledger { durable, list(loc), put(loc, entries), remove(loc, skus) }
  odooBaseUrl: 'https://odoo.example.com',
  odooProtocol: 'json2',                        // or 'jsonrpc' (pinned)
  odooCredentials: { apiKey },                  // jsonrpc: { db, uid, password }
  dns,                                          // { resolve, fetchPinned } or { mode: 'platform-egress-filtered' }
  partnerStrategy: { kind: 'configured-pseudonym', partnerId: 42 },
  storefront: { baseUrl, clientAuth: { clientId, privateKey, kid } },   // private_key_jwt
  stockLocationMap: { 11: 'wh-main' },          // sellable Odoo location id -> declared Storefront location
  nonFulfillableOdooLocationIds: [13],          // e.g. damaged or scrap
  quarantine: { odooBinIds: [12], receiveBinId: 12, pickingTypeId: 3, sourceLocationId: 5,
                storefrontLocationId: 'odoo-quarantine', resolveReturnLines },
});
```

Nothing reads `process.env`; every value is passed in, so two tenants in one process share nothing. `MemorySeenEventStore` and `MemoryPublishedStockStore` are refused unless `testMode: true`: use stores marked `durable: true` (Redis, a database) so a restart cannot replay events or forget which stock pairs this install owns.

Call `bridge.declareQuarantineLocation()` once to create the non-fulfillable Storefront location that mirrors the Odoo bin, then run `syncStock()` on a schedule.

## Hosting and DNS (Workers and other runtimes)

Node can pin a connection to a checked IP; Cloudflare Workers and similar runtimes cannot. Pick one:

- **Node / containers:** supply `dns.resolve(hostname)` returning addresses and `dns.fetchPinned(url, init, { address, family, hostname })` that connects to that address (an `undici` `Agent` with a custom `connect.lookup`, keeping the original `Host`/SNI).
- **Workers / platform egress filtering:** set `dns: { mode: 'platform-egress-filtered' }` **only** when the platform itself blocks private ranges (for example an egress allowlist). The literal-IP and hostname checks still run; you accept that the runtime owns resolution.

There is deliberately no default: an unpinned connection to a resolved hostname is a DNS-rebinding hole.

## Run Offline Verification (Zero Live Credentials)

```bash
node self-test.mjs --self-test
npm test
```

Both run entirely offline against an in-memory Odoo simulator that speaks **both** protocols, enforces credentials and unique keys, and injects failures before and after commit, plus a Storefront gateway simulator and an ephemeral Ed25519 key.

## Vendored connector-kit (ADR 0028)

`vendor/connector-kit/` is a byte-identical vendored copy of [`packages/connector-kit/src`](../../../../packages/connector-kit/). Do not edit it directly; refresh with `npm run vendor` at the repository root and verify with `npm run vendor:check`.
