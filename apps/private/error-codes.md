# Private Apps error code catalog (contract v1.8.0)

Every HTTP 400, 401, 403, 409 and 429 `code` the Private Apps contract defines, grouped by status. Branch on `code`, never on the human-readable `error` or `message`. Machine-readable twin: [`contract/error-codes.json`](./contract/error-codes.json) (schema `tot.private-apps.error-codes/1`). The authority is [`contract/openapi.yaml`](./contract/openapi.yaml); this catalog restates it and adds nothing. Code spellings differ by route family: `idempotency_conflict` and `idempotency-conflict` are distinct strings, as are `rate_limited` and `quota`. Codes other than 400/401/403/409/429 (404, 410, 422, 503) are out of scope except where the webhook receiver returns them.

Retryable means retrying later without changing the request can succeed (honour `Retry-After` when present).

## 400 (API routes)

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `bad_request` | 400 | createExport, downloadExport, listExports | Export request outside the closed body schema, including a key that names a destination (URL, callback, bucket), or a malformed Idempotency-Key, limit or part. | Correct the request to the documented schema; an export is written only to the platform bucket. | no |
| `invalid` | 400 | 12 v1 operations (see JSON) | A well-formed value the purchasing records refuse. | Correct the value named by field. | no |
| `invalid_cursor` | 400 | listOrderHolds | The cursor is foreign (another install or stage) or altered. | Restart paging without a cursor, and pass only the nextCursor the previous page returned. | no |
| `malformed` | 400 | 22 v1 operations (see JSON) | Body, path, query or Idempotency-Key outside the route's contract (order holds: unknown or repeated query key, or limit outside 1..100); the field names the request part where present. | Correct the named request part and resend; do not retry unchanged. | no |
| `server-derived-field` | 400 | recordInventoryMovement | The body supplied asOf, source, actorId or sourceEventId, which the platform derives. | Remove the server-derived fields from the body. | no |

## 401 (API routes)

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `invalid_token` | 401 | 52 v1 operations (see JSON) | Token missing, invalid, malformed, expired or revoked, another tenant's install, or a suspended or uninstalled install. Refusals on the typed-refusal routes are byte-identical and carry no detail. | Request a new token from the token endpoint; if that fails with invalid_client, diagnose the client id and secret or assertion, the host's tenant and env, and the install state (see invalid_client: its causes are indistinguishable) before resuming or reinstalling. | no |

## 403 (API routes)

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `consent-expired` | 403 | readFulfillmentRecipient | Recipient read only: the owner consent expired. | Have the merchant renew the fulfillment consent. | no |
| `consent-missing` | 403 | readFulfillmentRecipient | Recipient read only: no live owner consent for this install, stage and purpose. | Have the merchant grant the fulfillment consent to this install. | no |
| `consent-revoked` | 403 | readFulfillmentRecipient | Recipient read only: the owner consent was revoked. | Have the merchant grant a new fulfillment consent. | no |
| `consent_required` | 403 | readCustomerMarketingContact | No live owner consent for this install, stage and purpose marketing-communications (a fulfillment-shipping consent never satisfies it). | Have the store owner grant marketing-communications consent to this install, then retry. | no |
| `customer_not_opted_in` | 403 | readCustomerMarketingContact | No channel holds an active opt-in for the customer. | Do not contact the customer; retry only after an opt-in is recorded (email needs emailConsent subscribed, phone needs smsConsent subscribed). | no |
| `denied` | 403 | 28 v1 operations (see JSON) | Tenant mismatch, or a forbidden tenant, tenantId or stage query parameter was sent on a typed-refusal route. | Remove any tenant, tenantId or stage query parameter and call the host of the install's own tenant and stage. | no |
| `entitlement_required` | 403 | createExport | The tenant has used its monthly export allowance on its tier (included: 10 exports, 250,000 rows, 1 GiB; bulk-export add-on: 500 exports, 50,000,000 rows, 250 GiB). | Wait for the next UTC month or have the tenant add the bulk-export add-on; preview stage is metered but not capped. | no |
| `install_inactive` | 403 | downloadExport | The install is no longer active when the download link is minted. | Resume the install before requesting a download link. | no |
| `scope_denied` | 403 | 51 v1 operations (see JSON) | The token is valid but lacks the scope the operation requires (or the dataset scope, or the install grant does not hold it). | Request the missing scope in tot-app.json, have the install updated, and obtain a fresh token; a token only carries the install's granted scopes. | no |
| `stage_mismatch` | 403 | 51 v1 operations (see JSON) | The token env or the install env does not match the host stage (preview host: test; publication host: production). | Call the host that matches the token and install env, or mint a token on the intended host. | no |
| `tenant_mismatch` | 403 | 24 v1 operations (see JSON) | The tenant claim does not match the host tenant (API); on admin test-orders, the tenant does not match; on the webhook receiver, the event tenantid or source tenant differs from the expected tenant. | Use credentials and the host of the tenant the install belongs to; on a webhook receiver, check the configured tenant and appinstallid. | no |

## 409 (API routes)

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `accounting_ref_conflict` | 409 | writeAccountingEntryExternalRef, writeOrderAccountingRef | A different external accounting reference is already recorded on the invoice or entry (insert-once). | Do not overwrite; read the recorded reference, or resend the same reference (idempotent 200). | no |
| `adult-signature` | 409 | createAssignmentShipment | A missing or refused adult signature on a shipment. | Provide the required adult-signature result. | no |
| `assignment-ended` | 409 | 6 v1 operations (see JSON) | Your install's assignment was cancelled, released, switched to another processor, or the body binds a superseded assignment. | Stop work on this assignment and re-read the assignments list. | no |
| `assignment-held` | 409 | 6 v1 operations (see JSON) | Your install's assignment is held; on the recipient read also an active assignment whose order is not releasable at its current event version (no holds). | Wait for the operator to release the hold, then retry. | no |
| `balance-out-of-range` | 409 | recordInventoryMovement, setInventoryLevels | Applying the change would underflow below 0 or overflow 2^53 - 1 (never clamped; the item index is kept on batch refusals). | Send a delta or level that keeps the balance in range. | no |
| `carrier-mismatch` | 409 | 6 v1 operations (see JSON) | Shipment evidence: the handoff carrier differs from the label carrier. | Report the same carrier as the label. | no |
| `carrier-prohibited` | 409 | 6 v1 operations (see JSON) | The carrier is not allowed for the order, including USPS under a regulated profile. | Use a carrier from allowedCarriers. | no |
| `carrier-unsupported` | 409 | createAssignmentShipment | Shipment creation: the carrier is not supported. | Use a supported carrier. | no |
| `conflict` | 409 | 13 v1 operations (see JSON) | Purchasing: idempotency or version conflict (an Idempotency-Key reused with a different body). Fulfillment: a differing carrier, service, tracking number or adult result under one purchase id, or a concurrent write to the order (including a stale expectedVersion). | Re-read the current record, then resend with a fresh Idempotency-Key and current version where applicable. | no |
| `export_not_ready` | 409 | downloadExport | The export job has not completed yet. | Wait for the export.completed event or poll getExport until completed, then request the download. | yes |
| `idempotency-conflict` | 409 | 9 v1 operations (see JSON) | Idempotency-Key already used by this install with a different request body or assignment. | Use a new Idempotency-Key for a different request; resend the original body to replay. | no |
| `idempotency_conflict` | 409 | 5 v1 operations (see JSON) | Idempotency-Key reused with a different request body, order, entry, code or other bound subject. | Send a new unique Idempotency-Key for a different request; resend the identical request to replay under the old key. | no |
| `invalid-state` | 409 | 7 v1 operations (see JSON) | The purchasing record is in a state that refuses the transition. | Read the record and perform only a transition valid from its current state. | no |
| `label-regress` | 409 | 6 v1 operations (see JSON) | Shipment evidence: a disallowed label move. | Send only a forward label state transition. | no |
| `line-unknown` | 409 | createAssignmentException, createAssignmentShipment | The sku is not carried by the assignment. | Send only skus the assignment carries. | no |
| `location-protected` | 409 | putInventoryLocation | The inventory location is protected and cannot be changed this way. | Leave the protected location unchanged or use another location. | no |
| `not-receivable` | 409 | receivePurchaseOrder | The purchase order cannot be received against (draft). | Send the purchase order before receiving. | no |
| `over-receipt` | 409 | receivePurchaseOrder | The receipt would exceed the ordered quantity. | Receive no more than the open quantity. | no |
| `po-closed` | 409 | 7 v1 operations (see JSON) | The purchase order is closed. | Do not write to a closed purchase order. | no |
| `quantity-exceeded` | 409 | createAssignmentException, createAssignmentShipment | Over-ship: the quantity exceeds what the assignment allows. | Send quantities within the assignment. | no |
| `stage-unknown` | 409 | 9 v1 operations (see JSON) | The routed stage cannot be resolved (on the recipient read, the order stage is unresolvable or differs); nothing is read or written. | Call a correctly routed preview or publication host and retry. | no |
| `whole-order-label` | 409 | createAssignmentShipment | A whole-order label is in flight for the order. | Wait for the whole-order label to finish. | no |

## 429 (API routes)

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `quota` | 429 | readFulfillmentRecipient | The install used its APP_CONTACT_READS_PER_HOUR admitted recipient reads in the last hour; nothing is read or decrypted. | Wait Retry-After seconds, then retry. | yes |
| `quota_exceeded` | 429 | readCustomerMarketingContact | The install used its 300 admitted marketing-contact reads in the last hour; nothing is read or audited. | Wait Retry-After seconds (until the oldest counted read leaves the window), then retry. | yes |
| `rate_limited` | 429 | 8 v1 operations (see JSON) | Per-install fixed-window limit of 120 requests per 60 seconds exceeded; on createExport also more than 5 queued or running jobs or 30 created per rolling hour. | Wait at least the Retry-After seconds, then retry; honour the X-RateLimit-* headers. | yes |

## OAuth token endpoint (`POST /oauth/token`)

Bodies are RFC 6749 section 5.2: `{ "error": "<code>" }`.

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `invalid_client` | 401 | oauth-token | Unknown client, wrong secret, a suspended or uninstalled install, a client_secret presented for a private_key_jwt client, or an assertion failing verification (signature, iss/sub/aud, exp more than 300 seconds ahead, replayed jti, unreachable jwksUri, or install of another tenant or env). Causes are indistinguishable. | Check the client id and secret or assertion key, that the install is active, and that the host matches the install's tenant and env. | no |
| `invalid_grant` | 403 | oauth-token | Credentials are valid but the install may not obtain a token on this host (install env does not match the host stage). | Use the host whose stage matches the install env. | no |
| `invalid_request` | 400 | oauth-token | Not form-encoded; no credentials; both a Basic header and a client_secret field; a client_id conflicting with the Basic client id; client_assertion together with a client_secret or Authorization header; a client_assertion_type other than jwt-bearer or without its assertion; or a host that serves no app stage. | Send one form-encoded request with exactly one client authentication method. | no |
| `unsupported_grant_type` | 400 | oauth-token | grant_type is not client_credentials. | Send grant_type=client_credentials. | no |

## Admin routes (`/admin/*`)

Statuses are as listed on the AdminError response; the admin surface is for install management and `test-orders`.

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `already_installed` | 409 | 10 v1 operations (see JSON) | The app is already installed. | Update or resume the existing install instead. | no |
| `already_recorded` | 409 | adminTestOrders | Admin test-orders: The test-orders action was already recorded. | Do not repeat the action. | no |
| `consent_already_revoked` | 409 | adminTestOrders | Admin test-orders: The consent is already revoked. | Do not revoke again. | no |
| `dispute_not_opened` | 409 | adminTestOrders | Admin test-orders: A dispute action was requested but no dispute is open. | Open a dispute first. | no |
| `install_not_processor` | 409 | adminTestOrders | Admin test-orders: The install cannot process fulfillment; reasons lists each unmet condition (install-inactive, webhook-endpoint-missing, processor-scope-missing). | Meet every condition listed in reasons. | no |
| `invalid_attribution_context` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named attribution context. | Correct that input and resend. | no |
| `invalid_caller_capability` | 400 | 10 v1 operations (see JSON) | X-Tot-Caller-Capability is not preview-access or ship-on-behalf. | Send one of the two accepted values or omit the header. | no |
| `invalid_channel` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named channel. | Correct that input and resend. | no |
| `invalid_checkout_id` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named checkout id. | Correct that input and resend. | no |
| `invalid_consent_state` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named consent state. | Correct that input and resend. | no |
| `invalid_disposition` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named disposition. | Correct that input and resend. | no |
| `invalid_dispute_status` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named dispute status. | Correct that input and resend. | no |
| `invalid_excise_base` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named excise base. | Correct that input and resend. | no |
| `invalid_lines` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named lines. | Correct that input and resend. | no |
| `invalid_location_id` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named location id. | Correct that input and resend. | no |
| `invalid_order_ids` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named order ids. | Correct that input and resend. | no |
| `invalid_region` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named region. | Correct that input and resend. | no |
| `invalid_shopper_ref` | 400 | adminTestOrders | Admin test-orders request refused as invalid for the input named shopper ref. | Correct that input and resend. | no |
| `invalid_state` | 409 | 10 v1 operations (see JSON) | The install is not in a state that allows the action. | List the installs and perform an action valid for the current state. | no |
| `nothing_to_settle` | 409 | adminTestOrders | Admin test-orders: There is nothing to settle for the order. | Do not request settlement. | no |
| `owner_required_for_production_app` | 403 | 10 v1 operations (see JSON) | A production app action by a caller without owner authority (a caller declaring preview-access or ship-on-behalf is limited to env test). | Have a store owner perform the action, or use the test env. | no |
| `test_install_required` | 403 | adminTestOrders | test-orders was called for a non-test install. | Target an install in env test. | no |

## Webhook receiver

Refusals a receiver returns to the platform sender, in verification order (`WEBHOOK_REFUSALS` in the connector kit; see [`webhooks-and-api.md`](./webhooks-and-api.md)). Surface is `webhook-receiver`. `tenant_mismatch` (403) is listed under the API 403 section.

| Code | Status | Surfaces | Cause | Remediation | Retryable |
|---|---|---|---|---|---|
| `body_not_json` | 400 | webhook-receiver | The body is not valid UTF-8 JSON. | Reject; do not process the event. | no |
| `body_too_large` | 413 | webhook-receiver | The body exceeds the receiver cap (default 1 MiB). | Keep payloads under the cap or raise maxBodyBytes. | no |
| `digest_malformed` | 400 | webhook-receiver | Content-Digest is not a valid structured field, or its sha-256 member is not a byte sequence. | Pass the header through unmodified. | no |
| `digest_mismatch` | 400 | webhook-receiver | sha-256 does not match the raw body bytes. | Hash the exact raw body bytes before any parsing or re-serialization. | no |
| `digest_missing` | 400 | webhook-receiver | No Content-Digest header. | Verify the Content-Digest header is forwarded by your proxy. | no |
| `digest_unsupported` | 400 | webhook-receiver | Content-Digest has no sha-256 member. | The platform sends sha-256; check for a stripped or rewritten header. | no |
| `envelope_invalid` | 400 | webhook-receiver | The CloudEvents envelope is missing a required attribute or has a wrong specversion, dataschemaversion, datacontenttype, type prefix or data. | Reject; do not process the event. | no |
| `method_not_allowed` | 405 | webhook-receiver | The delivery was not a POST. | Accept only POST on the webhook endpoint. | no |
| `replayed_event` | 200 | webhook-receiver | The event id (tenantid/id) was already claimed. Acknowledged with 200 so the sender stops; never reaches application code. | No action; release the id only if your handler failed so the redelivery is processed. | no |
| `signature_coverage` | 401 | webhook-receiver | The signature does not cover @method, @target-uri and content-digest. | Reject; the platform always covers these three components. | no |
| `signature_expired` | 401 | webhook-receiver | created is older than the window (default 300 s), more than the clock skew (default 60 s) in the future, or expires has passed. | Check the receiver clock; each attempt is signed afresh, so a retry can succeed. | yes |
| `signature_invalid` | 401 | webhook-receiver | The signature does not verify, or the key algorithm does not match the signature alg. | Rebuild the signature base with @target-uri set to the endpoint registered in tot-app.json, and verify against webhook_signing_keys only. | no |
| `signature_malformed` | 401 | webhook-receiver | The signature headers are not valid: components not plain strings or duplicated, created or keyid missing, or a covered component absent. | Pass the headers through unmodified. | no |
| `signature_missing` | 401 | webhook-receiver | Signature-Input or Signature header absent, or no sig1 member. | Verify both headers are forwarded unmodified. | no |
| `unknown_key` | 401 | webhook-receiver | keyid is not in the published webhook_signing_keys. | Refetch tot-app-authorization-metadata once (keys rotate), rate-limited, then reject. | no |
| `unsupported_alg` | 401 | webhook-receiver | alg is missing or not rsa-v1_5-sha256 or ed25519. | Reject; the platform signs with rsa-v1_5-sha256 or ed25519. | no |

## Planned field projection and additional data

These codes apply to the concept capabilities declared in the OpenAPI contract. Errors never echo selectors, namespaces or values.

| Code | HTTP | Cause | Remedy |
| --- | --- | --- | --- |
| `fields_invalid` | 400 | Malformed, repeated, duplicate, reserved, oversized or unsupported fields query. | Use one bounded positive selector list on a projection-enabled operation. |
| `fields_depth_exceeded` | 400 | A fields path exceeds the maximum relation depth of two. | Use documented leaf paths no deeper than two relation edges. |
| `fields_not_allowed` | 403 | At least one selector is unknown, disallowed or non-projectable; the response does not identify which. | Use only the operation allowlist; Contact Vault data requires its dedicated consent-gated read. |
| `additional_data_invalid` | 400 | The declaration or value violates its closed installed schema, scalar types, depth or byte limits. | Declare the resource schema and submit only bounded declared scalar fields without PII. |
| `additional_data_namespace_denied` | 403 | The supplied namespace is not owned by the authenticated app; existence is not disclosed. | Use only the immutable manifest app id namespace for this tenant and stage. |
