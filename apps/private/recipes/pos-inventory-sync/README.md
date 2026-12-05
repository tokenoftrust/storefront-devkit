# Recipe: POS Inventory Sync Connector (`pos-inventory-sync`)

**Target systems:** Brick-and-mortar retail Point of Sale (POS) platforms — **Lightspeed Retail** (R-Series / X-Series), **KORONA POS**, and **Clover** — synchronizing in-store sales, returns, and stock adjustments to Token of Trust Storefront.

**Scopes required (`tot-app.json`):** `catalog:read`, `inventory:read`, `inventory:write`

**Target API endpoint:** `POST /api/apps/v1/inventory/pos-sync`

---

## What This Recipe Demonstrates

1. **Pure provider payload mappers (`src/mappers/`):**
   - `lightspeed.mjs`: Normalizes Lightspeed Retail register sale, return/refund, and inventory adjustment webhooks and batch exports (`SaleLines.SaleLine`, `register_sale_products`, `{ sales }`).
   - `korona.mjs`: Normalizes KORONA POS `RECEIPT_BOOKED`, `RECEIPT_RETURN`, and `STOCK_ADJUSTMENT` webhooks and batch payloads (`{ receipts }`, `{ results }`).
   - `clover.mjs`: Supports Clover's real app webhook notification envelope (`{ appId, merchants: { [merchantId]: [{ objectId, type, ts }] } }`) via the bounded `parseCloverWebhookNotification` / `mapCloverNotification(..., { resolveOrder })` adapter (accepting documented single- and multi-letter entity tokens such as `IC:`, `IG:`, `C:`, `P:` and skipping non-inventory entries, suppressing non-finalized `open`/`OPEN` orders, and scoping `externalTxId` to merchant + movement kind + refund id so `open -> paid -> refund` transitions never collide while duplicates replay idempotently), as well as hydrated Clover order/refund/adjustment payloads and batch exports (`{ elements }`, `{ orders }`), converting Unix epoch millisecond timestamps to strict UTC ISO-8601.
2. **Strict shopper & cashier PII stripping:**
   - Every mapper constructs a closed-schema object containing ONLY `{ posProvider, externalTxId, registerId?, locationId, occurredAt, items: [{ sku, quantityDelta, kind }] }`.
   - Customer names, emails, phone numbers, addresses, birth dates, cashier/employee identities, payment/card metadata, and receipt notes are structurally dropped before any outbound HTTP call.
   - Server-derived fields (`asOf`, `source`, `sourceEventId`, `actorId`) and email/phone-shaped identifiers are rejected fail-closed.
3. **Register-to-location mapping:**
   - Maps each POS register or store identifier (`registerID`, `pointOfSale.number`, `device.id`, `shopID`, `organizationalUnit.number`, `merchant.id`) onto an active declared Storefront retail `locationId` (`kind: "retail"`).
4. **Deterministic idempotency, retry & 409 conflict handling:**
   - Uses vendored `connector-kit` (`ApiClient`, `ConnectorAuthClient`, `WebhookReceiver`, `deriveIdempotencyKey`) — zero public npm SDK publish per ADR 0028.
   - Derives a deterministic `Idempotency-Key` from `(tenant, posProvider, externalTxId)` so retries after transient `429`/`5xx` failures or process restarts replay idempotently (`200`) without double-decrementing stock, while mutated payloads under an existing transaction id fail closed (`409 idempotency-conflict`).
5. **Inbound `inventory.changed` webhook verification:**
   - Verifies Storefront `inventory.changed` CloudEvents via vendored `WebhookReceiver` (body digest, RFC 9421 message signatures, tenant isolation, and replay guard) so retail POS caches can reflect online stock updates.

---

## Contract Shape (`POST /api/apps/v1/inventory/pos-sync`)

```bash
curl -sS -X POST "https://store.example.com/api/apps/v1/inventory/pos-sync" \
  -H "Authorization: Bearer ${TOT_APP_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: pos-sync-example-key-0001" \
  -d '{
    "posProvider": "lightspeed",
    "externalTxId": "ls-900142",
    "registerId": "reg-LS-REG-01",
    "locationId": "retail-flagship-mn",
    "occurredAt": "2026-12-04T18:00:00.000Z",
    "items": [
      { "sku": "VAPE-POD-MINT-4PK", "quantityDelta": -2, "kind": "sale" },
      { "sku": "VAPE-MOD-PRO-200", "quantityDelta": -1, "kind": "sale" }
    ]
  }'
```

- `items`: 1..250 items per request (batches with >250 items are split deterministically into bounded `chk:<prefix>:<sha256-32>:p<n>` chunk transaction ids derived from the full original `externalTxId` and part index by `mapPosBatch`).
- Sign invariants: `sale` requires `quantityDelta < 0`, `return` requires `quantityDelta > 0`, `adjustment` requires non-zero integer `quantityDelta`.
- `locationId` must reference an active declared location (`PUT /api/apps/v1/inventory/locations/{locationId}`).

---

## Run Offline Verification (Zero Live Credentials)

```bash
node index.mjs --self-test
npm test
```

Both `--self-test` and `node --test` execute completely offline against in-memory fixtures and an ephemeral Ed25519 keypair with zero live POS or Storefront credentials.

---

## Vendored connector-kit (ADR 0028)

`vendor/connector-kit/` is a byte-identical vendored copy of [`packages/connector-kit/src`](../../../../packages/connector-kit/).
`index.mjs` delegates OAuth (`ConnectorAuthClient`), HTTP retries and `Idempotency-Key` reuse (`ApiClient`, `deriveIdempotencyKey`), and inbound CloudEvent verification (`WebhookReceiver`) exclusively to the vendored kit. Do not edit files in `vendor/connector-kit/` directly; refresh copies with `npm run vendor` at the repository root and verify parity with `npm run vendor:check`.
