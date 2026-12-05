// Generated from apps/private/contract/openapi.yaml (1.8.1). Do not edit.
// Source SHA-256: e1247e04ea9334253126441658107847c1f3bd4a469123eccfe606852d315ddd
// Regenerate: npm run generate
import type { ApiClient, ApiReadOptions, ApiWriteOptions, ApiResponse } from './index.js';

/** Wire schemas. String formats and numeric bounds remain server-validated. */
export interface ContractSchemas {
  "AccountingAmountLine": { "code": string; "amountMinor": number; };
  "AccountingEntry": { "entryId": string; "entryKind": "sale" | "refund" | "dispute" | "dispute_reversal"; "orderId": string; "refundId"?: string; "disputeId"?: string; "currency": string; "netMerchandiseMinor": number; "shippingMinor": number; "complianceFeesMinor": number; "salesTaxMinor": number; "exciseTaxMinor": number; "totalMinor": number; "complianceFees": Array<ContractSchemas["AccountingAmountLine"]>; "salesTaxLines": Array<ContractSchemas["AccountingSalesTaxLine"]>; "exciseTaxLines": Array<ContractSchemas["AccountingExciseTaxLine"]>; "balancingCheckPassed": boolean; "disputeStatus"?: "opened" | "won" | "lost"; "returnDisposition"?: "none" | "restocked" | "quarantined" | "damaged"; "occurredAt": string; "recordedAt": string; "postedStatus": "posted" | "unposted"; "externalAccountingRef": (string | null); "targetSystem": "qbo" | "xero" | "netsuite" | "other" | null; };
  "AccountingEntryList": { "entries": Array<ContractSchemas["AccountingEntry"]>; "page": ContractSchemas["AccountingFeedPage"]; };
  "AccountingExciseTaxLine": { "code": string; "amountMinor": number; "stateCode"?: string; "exciseCategory"?: string; "calculationBasis"?: string; "taxableUnits"?: number; "includedInSalesTaxBase"?: boolean; };
  "AccountingExternalRefReceipt": { "entryId": string; "externalAccountingRef": string; "targetSystem": "qbo" | "xero" | "netsuite" | "other"; "recordedAt": string; };
  "AccountingExternalRefWrite": { "externalAccountingRef": string; "targetSystem": "qbo" | "xero" | "netsuite" | "other"; };
  "AccountingFeedPage": { "limit": number; "nextCursor": (string | null); };
  "AccountingSalesTaxLine": { "code": string; "amountMinor": number; "stateCode"?: string; };
  "AccountingSettlement": { "settlementId": string; "currency": string; "grossMinor": number; "feeMinor": number; "netMinor": number; "entryCount": number; "settledAt": string; "updatedAt": string; "processorCode"?: (string | null); "payoutDate"?: (string | null); "rollingReserveWithheldMinor"?: number; "rollingReserveReleasedMinor"?: number; "chargebackDebitsMinor"?: number; "chargebackCreditsMinor"?: number; "orderIds"?: Array<string>; "refundIds"?: Array<string>; "balancingCheckPassed"?: boolean; "postedStatus"?: "posted" | "unposted"; "externalAccountingRef"?: (string | null); "targetSystem"?: "qbo" | "xero" | "netsuite" | "other" | null; };
  "AccountingSettlementExternalRefReceipt": { "settlementId": string; "externalAccountingRef": string; "targetSystem": "qbo" | "xero" | "netsuite" | "other"; "recordedAt": string; };
  "AccountingSettlementList": { "settlements": Array<ContractSchemas["AccountingSettlement"]>; "page": ContractSchemas["AccountingFeedPage"]; };
  "AdditionalData": { [key: string]: ContractSchemas["AdditionalDataValue"]; };
  "AdditionalDataValue": { [key: string]: (string | number | boolean); };
  "AppInstall": { "appId": string; "appVersion": string; "installId": string; "tenant": string; "env": "development" | "test" | "sandbox" | "production"; "status": "active" | "suspended"; "scopes": Array<"catalog:read" | "orders:read-minimal" | "orders:read-holds" | "orders:webhook" | "orders:write-accounting-ref" | "customers:read-minimal" | "inventory:read" | "inventory:write" | "purchasing:read" | "purchasing:write" | "proposal-events:read" | "reports:read" | "attribution:write" | "widgets:launch" | "fulfillment:process" | "orders:read-recipient" | "accounting:read-ledger" | "accounting:write-ref" | "attribution:manage-codes" | "attribution:read" | "customers:read-marketing-contact" | "customers:write-marketing-consent" | "exports:create" | "exports:read">; "widgetPlacements"?: Array<{ "placement": "product.aside" | "home.section" | "global.footer"; "endpoint": string; "title"?: string; }>; };
  "AppShipmentView": { "orderId": string; "version": number; "label": "none" | "intent" | "purchased" | "printed" | "UNKNOWN" | "void_requested" | "voided"; "handoff": "none" | "handed_off" | "unknown"; "purchaseId": string; "carrier"?: ContractSchemas["CarrierCode"]; "tracking"?: { "number": string; "url": string; }; };
  "AssignmentExceptionView": { "assignmentId": string; "exceptionId": string; "code": string; };
  "AssignmentExceptionWrite": { "lines": Array<ContractSchemas["AssignmentLine"]>; "code": "vendor_rejected" | "backordered" | "out_of_stock" | "damaged" | "address_undeliverable" | "carrier_refused" | "other"; "note"?: string; };
  "AssignmentLine": { "sku": string; "quantity": number; };
  "AssignmentReadLine": { "lineId": string; "sku": string; "handle"?: string; "locationId": string; "quantity": number; "shipped": number; "cancelled": number; "remaining": number; };
  "AssignmentShipmentView": { "assignmentId": string; "shipmentId": string; "candidateStatus"?: ContractSchemas["ShipmentCandidateStatus"]; "fulfilledLines": Array<ContractSchemas["AssignmentLine"]>; "complete": boolean; };
  "AssignmentShipmentWrite": { "lines": Array<ContractSchemas["AssignmentLine"]>; "carrier": string; "service"?: string; "trackingNumber": string; "trackingUrl"?: string; "adultSignature"?: "accepted" | "refused" | "absent"; };
  "AttributionCodeSuspend": { "reason": "fda_claim_violation" | "youth_targeting" | "missing_warning" | "fraud_suspected" | "partner_terminated"; "evidenceUrl"?: string; "note"?: string; };
  "AttributionCodeSuspension": { "code": string; "reason": "fda_claim_violation" | "youth_targeting" | "missing_warning" | "fraud_suspected" | "partner_terminated"; "suspendedAt": string; };
  "AttributionList": { "attributions": Array<ContractSchemas["AttributionRecord"]>; "nextCursor"?: string; };
  "AttributionRecord": { "attributionId": string; "orderId": string; "campaign"?: string; "referralCode"?: string; "commission"?: { "amount"?: number; "currency"?: string; }; "recordedAt": string; };
  "AttributionWrite": { "attributionId": string; "orderId": string; "campaign"?: string; "referralCode"?: string; "customerHash"?: string; "commission"?: { "amount"?: number; "currency"?: string; }; };
  "CarrierCatalog": { "carriers": Array<ContractSchemas["CarrierProfile"]>; "allowedCarriers": Array<ContractSchemas["CarrierCode"]>; "pactEnabled": boolean; "adultSignatureRequired": boolean; };
  "CarrierCode": "UPS" | "FEDEX" | "USPS" | "DHL" | "ONTRAC" | "LSO" | "BETTER_TRUCKS" | "GLS_US" | "SPEE_DEE" | "STAT_OVERNIGHT";
  "CarrierProfile": { "code": ContractSchemas["CarrierCode"]; "name": string; "region": "US"; "pactEligible": boolean; "adultSignature": "required" | "supported" | "unsupported"; "trackingHosts": Array<string>; };
  "CustomerMarketingConsent": { "customerHash": string; "emailConsent": ContractSchemas["MarketingConsentState"]; "smsConsent": ContractSchemas["MarketingConsentState"]; "updatedAt"?: string; };
  "Delivery": { "deliveryId": string; "eventId": string; "topic": "app.installed" | "app.uninstalled" | "catalog.product.updated" | "inventory.changed" | "inventory.stocktake.completed" | "purchase_order.created" | "purchase_order.updated" | "purchase_order.received" | "order.created" | "order.paid" | "order.fulfilled" | "order.partially_fulfilled" | "order.cancelled" | "order.updated" | "order.refunded" | "order.disputed" | "order.invoiced" | "invoice.settled" | "settlement.recorded" | "customer.marketing_consent.updated" | "attribution.finalized" | "checkout.abandoned" | "export.completed" | "export.failed" | "fulfillment.assignment.created" | "fulfillment.assignment.updated" | "fulfillment.label.voided" | "proposal.filed" | "proposal.applied" | "proposal.rejected" | "proposal.expired"; "state": "delivered" | "retrying" | "dead-lettered"; "attempts"?: number; "lastStatus"?: number; "lastTraceId"?: string; "updatedAt"?: string; };
  "DeliveryList": { "deliveries": Array<ContractSchemas["Delivery"]>; };
  "ExportDataset": "orders_financial" | "order_lines" | "refunds" | "settlements" | "catalog_products" | "inventory_movements" | "stocktakes" | "purchase_orders" | "attributions" | "compliance_audit_events";
  "ExportDownload": { "url": string; "expiresAt": string; "sha256Digest": string; };
  "ExportJob": { "exportId": string; "dataset": ContractSchemas["ExportDataset"]; "format": "ndjson" | "csv"; "compression": "gzip" | "none"; "status": "queued" | "running" | "completed" | "failed" | "expired"; "schemaVersion": "1"; "from"?: (string | null); "to"?: (string | null); "updatedSince"?: (string | null); "createdAt": string; "startedAt"?: (string | null); "completedAt"?: (string | null); "expiresAt"?: (string | null); "rowCount"?: (number | null); "byteSize"?: (number | null); "sha256Digest"?: (string | null); "watermarkMaxUpdatedAt"?: (string | null); "errorCode"?: "timeout" | "source_unavailable" | "row_limit_exceeded" | null; "parts": Array<{ "part": number; "byteSize": number; "sha256Digest": string; }>; };
  "ExportJobAccepted": { "exportId": string; "dataset": ContractSchemas["ExportDataset"]; "format": "ndjson" | "csv"; "status": "queued"; "schemaVersion": "1"; "createdAt": string; };
  "ExportJobCreate": { "dataset": ContractSchemas["ExportDataset"]; "format": "ndjson" | "csv"; "compression"?: "gzip" | "none"; "from"?: string; "to"?: string; "updatedSince"?: string; };
  "ExportJobList": { "exports": Array<ContractSchemas["ExportJob"]>; };
  "FieldsQuery": string;
  "FulfillmentAssignment": { "additional_data"?: ContractSchemas["AdditionalData"]; "assignmentId": string; "orderId": string; "stage": "preview" | "publication"; "eventVersion": number; "assignedAt": string; "purchaseId": string; "lineItems": Array<{ "sku": string; "handle"?: string; "quantity": number; }>; "locationId": string; "allowedCarriers": Array<ContractSchemas["CarrierCode"]>; "adultSignatureRequired": boolean; "lines": Array<ContractSchemas["AssignmentReadLine"]>; };
  "FulfillmentAssignmentList": { "assignments": Array<ContractSchemas["FulfillmentAssignment"]>; "nextCursor"?: string; };
  "FulfillmentRecipient": { "orderId": string; "name"?: string; "company"?: string; "line1": string; "line2"?: string; "city": string; "region"?: string; "postalCode"?: string; "country": string; };
  "HandoffEvidence": { "kind": "handoff"; "assignmentId": string; "purchaseId": string; "carrier": ContractSchemas["CarrierCode"]; "expectedVersion"?: number; };
  "InstallHealth": { "status"?: "healthy" | "degraded" | "unhealthy"; "lastSuccessAt"?: string; "failureStreak"?: number; "dlqCount"?: number; "p95DeliveryMs"?: number; "lastStatus"?: number; "lastErrorClass"?: string; "recentTraceIds"?: Array<string>; };
  "InventoryBatchReceipt": { "receiptId": string; "asOf": string; "items": Array<{ "sku": string; "locationId": string; "quantityDelta": number; "reason": ContractSchemas["InventoryMovementReason"]; "balance": number; }>; };
  "InventoryLevelsReceipt": { "receiptId": string; "asOf": string; "items": Array<{ "sku": string; "locationId": string; "onHand": number; "observedAt": string; "quantityDelta": number; "balance": number; }>; };
  "InventoryLevelsWrite": { "items": Array<{ "sku": string; "locationId"?: string; "onHand": number; "observedAt": string; }>; };
  "InventoryList": { "items": Array<{ "sku": string; "available": boolean; "quantity"?: number; "policy"?: "deny" | "continue"; "mirror"?: { "locationId": string; "balance": number; "asOf": string; }; }>; "pageSize": number; "total": number; "nextCursor"?: (string | null); };
  "InventoryLocation": { "locationId": string; "name": string; "kind": ContractSchemas["InventoryLocationKind"]; "isFulfillable": boolean; "status": "active" | "archived"; "updatedAt": string; };
  "InventoryLocationKind": "warehouse" | "3pl" | "dropship_vendor" | "retail";
  "InventoryLocationList": { "items": Array<ContractSchemas["InventoryLocation"]>; };
  "InventoryLocationWrite": { "name": string; "kind": ContractSchemas["InventoryLocationKind"]; "isFulfillable"?: boolean; "status"?: "active" | "archived"; };
  "InventoryMovementBatchWrite": { "items": Array<{ "sku": string; "locationId"?: string; "quantityDelta": number; "reason": ContractSchemas["InventoryMovementReason"]; }>; };
  "InventoryMovementReason": "received" | "picked" | "restock" | "cycle_count" | "damaged" | "transfer" | "adjustment";
  "InventoryMovementWrite": { "sku": string; "locationId"?: string; "quantityDelta": number; "reason"?: ContractSchemas["InventoryMovementReason"]; };
  "InventoryReceipt": { "receiptId": string; "sku": string; "locationId": string; "quantityDelta": number; "asOf": string; "balance": number; };
  "LabelOutcomeEvidence": ({ "kind": "label-outcome"; "assignmentId": string; "purchaseId": string; "outcome": "purchased"; "carrier": ContractSchemas["CarrierCode"]; "service": string; "trackingNumber": string; "trackingUrl": string; "adultSignature": "accepted" | "refused" | "absent"; "expectedVersion"?: number; } | { "kind": "label-outcome"; "assignmentId": string; "purchaseId": string; "outcome": "unknown"; "carrier"?: ContractSchemas["CarrierCode"]; "service"?: string; "trackingNumber"?: string; "trackingUrl"?: string; "adultSignature"?: "accepted" | "refused" | "absent"; "expectedVersion"?: number; } | { "kind": "label-outcome"; "assignmentId": string; "purchaseId": string; "outcome": "voided"; "carrier"?: ContractSchemas["CarrierCode"]; "service"?: string; "trackingNumber"?: string; "trackingUrl"?: string; "adultSignature"?: "accepted" | "refused" | "absent"; "expectedVersion"?: number; });
  "LabelVoidedEvidence": { "kind": "label-voided"; "assignmentId": string; "purchaseId": string; "expectedVersion"?: number; };
  "MarketingConsentState": "subscribed" | "unsubscribed" | "none";
  "MarketingContact": { "customerHash": string; "email"?: string; "phoneE164"?: string; "emailConsent": ContractSchemas["MarketingConsentState"]; "smsConsent": ContractSchemas["MarketingConsentState"]; "emailOptInAt"?: string; "smsOptInAt"?: string; "verifiedAdultAttested": boolean; "shippingStateCode"?: string; "consentSource"?: "checkout" | "account" | "storefront-form" | "import"; "updatedAt"?: string; };
  "MarketingOptOutWrite": { "channel": "email" | "sms" | "all"; "reason": "unsubscribe" | "hard_bounce" | "spam_complaint" | "carrier_stop"; "occurredAt": string; };
  "Order": { "additional_data"?: ContractSchemas["AdditionalData"]; "id": string; "status": "created" | "fulfilled" | "cancelled"; "currency": string; "customerHash": string; "subtotal"?: number; "total"?: number; "lineItems"?: Array<{ "sku": string; "handle"?: string; "quantity": number; "lineTotal"?: number; }>; "createdAt": string; "fulfilledAt"?: string; "shippingStateCode"?: string; "verifiedAdultAttested"?: boolean; "invoice"?: { "invoiceNumber": string; "quoteId"?: string; "settlementMode": "net_terms" | "offline_transfer" | "foxy_pay_link"; "settlementStatus": "issued" | "paid" | "voided"; "netTermsDays"?: number; "dueAt"?: string; "settledAt"?: string; "externalAccountingRef"?: string; }; };
  "OrderAccountingRefReceipt": { "orderId": string; "invoiceNumber": string; "externalAccountingRef": string; };
  "OrderAccountingRefWrite": { "externalAccountingRef": string; };
  "OrderAttributionContext": { "orderId": string; "status": "paid" | "cancelled" | "refunded"; "currency": string; "customerHash": string; "isFirstOrderForInstall": boolean; "commissionableSubtotalMinor": number; "excludedExciseMinor": number; "excludedSalesTaxMinor": number; "excludedShippingAndFeesMinor": number; "lineItems": Array<{ "sku": string; "handle"?: string; "quantity": number; "commissionableLineMinor": number; }>; "click": ({ "clickId": (string | null); "affiliateRef": (string | null); "sub1": (string | null); "sub2": (string | null); } | null); "paidAt": string; };
  "OrderFinancialBreakdown": { "orderId": string; "currency": (string | null); "netMerchandiseMinor": (number | null); "shippingMinor": (number | null); "complianceFeesMinor": (number | null); "salesTaxMinor": (number | null); "exciseTaxMinor": (number | null); "totalMinor": (number | null); "refundedMinor": (number | null); "balancingCheckPassed": boolean; "entries": Array<ContractSchemas["AccountingEntry"]>; };
  "OrderHold": { "ref": string; "placedAt": (string | null); "currency": string; "itemCount": (number | null); "lineCount": (number | null); "discountCount": number; "payment": "authorized" | "captured" | "refunded" | "unknown"; "fulfillment": "unfulfilled" | "ready_to_ship" | "hold_review_required" | "completed" | "unknown"; "held": true; "holdReason": "payment_capture" | "evidence_review" | "ship_to_address" | "manual_review" | "age_verification_hold" | "verification_unknown" | "contact_retention_expired" | "contact_erased" | "other"; "amounts": { "total": null; "subtotal": null; "shipping": null; "estimatedTax": null; "taxesAndFees": null; "discount": null; }; };
  "OrderHoldList": { "state": "complete" | "partial"; "asOf": (string | null); "stage": "preview" | "publication" | null; "coverage": { "pagesRead": number; "pagesAvailable": (number | null); }; "unreadableOrders": number; "orders": Array<ContractSchemas["OrderHold"]>; "page": { "limit": number; "nextCursor": (string | null); }; };
  "OrderList": { "orders": Array<ContractSchemas["Order"]>; "page": number; "pageSize": number; "total": (number | null); "truncated"?: boolean; "nextCursor"?: (string | null); };
  "Product": { "additional_data"?: ContractSchemas["AdditionalData"]; "id": string; "handle": string; "title": string; "status": "active" | "draft" | "archived"; "vendor"?: string; "productType"?: string; "tags"?: Array<string>; "priceRange": { "min": number; "max": number; "currency": string; }; "updatedAt"?: string; "regulatedCategory": "ends" | "e-liquid" | "other-nicotine" | "accessory" | "none" | null; "ageThreshold": (number | null); "restrictedStates": Array<string>; "inStock": boolean; };
  "ProductList": { "products": Array<ContractSchemas["Product"]>; "page": number; "pageSize": number; "total": number; "nextCursor"?: (string | null); };
  "ProjectedFulfillmentAssignment": { "assignmentId"?: string; "orderId"?: string; "stage"?: "preview" | "publication"; "eventVersion"?: number; "assignedAt"?: string; "purchaseId"?: string; "lineItems"?: Array<{ "sku"?: string; "handle"?: string; "quantity"?: number; }>; "locationId"?: string; "allowedCarriers"?: Array<"UPS" | "FEDEX" | "USPS" | "DHL" | "ONTRAC" | "LSO" | "BETTER_TRUCKS" | "GLS_US" | "SPEE_DEE" | "STAT_OVERNIGHT">; "adultSignatureRequired"?: boolean; "lines"?: Array<{ "lineId"?: string; "sku"?: string; "handle"?: string; "locationId"?: string; "quantity"?: number; "shipped"?: number; "cancelled"?: number; "remaining"?: number; }>; "additional_data"?: ContractSchemas["AdditionalData"]; };
  "ProjectedFulfillmentAssignmentList": { "assignments": Array<ContractSchemas["ProjectedFulfillmentAssignment"]>; "nextCursor"?: string; };
  "ProjectedOrder": { "id"?: string; "status"?: "created" | "fulfilled" | "cancelled"; "currency"?: string; "customerHash"?: string; "subtotal"?: number; "total"?: number; "lineItems"?: Array<{ "sku"?: string; "handle"?: string; "quantity"?: number; "lineTotal"?: number; }>; "createdAt"?: string; "fulfilledAt"?: string; "shippingStateCode"?: string; "verifiedAdultAttested"?: boolean; "invoice"?: { "invoiceNumber"?: string; "quoteId"?: string; "settlementMode"?: "net_terms" | "offline_transfer" | "foxy_pay_link"; "settlementStatus"?: "issued" | "paid" | "voided"; "netTermsDays"?: number; "dueAt"?: string; "settledAt"?: string; "externalAccountingRef"?: string; }; "additional_data"?: ContractSchemas["AdditionalData"]; };
  "ProjectedOrderList": { "orders": Array<ContractSchemas["ProjectedOrder"]>; "page": number; "pageSize": number; "total": (number | null); "truncated"?: boolean; "nextCursor"?: (string | null); };
  "ProjectedProduct": { "id"?: string; "handle"?: string; "title"?: string; "status"?: "active" | "draft" | "archived"; "vendor"?: string; "productType"?: string; "tags"?: Array<string>; "priceRange"?: { "min"?: number; "max"?: number; "currency"?: string; }; "updatedAt"?: string; "regulatedCategory"?: "ends" | "e-liquid" | "other-nicotine" | "accessory" | "none" | null; "ageThreshold"?: (number | null); "restrictedStates"?: Array<string>; "inStock"?: boolean; "additional_data"?: ContractSchemas["AdditionalData"]; };
  "ProjectedProductList": { "products": Array<ContractSchemas["ProjectedProduct"]>; "page": number; "pageSize": number; "total": number; "nextCursor"?: (string | null); };
  "PurchaseOrder": { "poId": string; "poNumber": number; "supplierId": string; "status": ContractSchemas["PurchaseOrderStatus"]; "locationId": string; "currency": string; "expectedAt": (string | null); "note": (string | null); "version": number; "createdAt": string; "updatedAt": string; "closedAt": (string | null); "lines": Array<ContractSchemas["PurchaseOrderLine"]>; };
  "PurchaseOrderCreate": { "supplierId": string; "locationId": string; "expectedAt"?: (string | null); "note"?: (string | null); "lines": Array<ContractSchemas["PurchaseOrderLineWrite"]>; };
  "PurchaseOrderLine": { "lineNo": number; "sku": string; "orderedQty": number; "receivedQty": number; "unitCostMinor": number; };
  "PurchaseOrderLineWrite": { "sku": string; "orderedQty": number; "unitCostMinor": number; };
  "PurchaseOrderList": { "purchaseOrders": Array<ContractSchemas["PurchaseOrder"]>; "nextCursor": (string | null); };
  "PurchaseOrderPatch": { "locationId"?: string; "expectedAt"?: (string | null); "note"?: (string | null); "lines"?: Array<ContractSchemas["PurchaseOrderLineWrite"]>; "expectedVersion"?: number; };
  "PurchaseOrderReceipt": { "receiptKey": string; "replayed": boolean; "purchaseOrder": ContractSchemas["PurchaseOrder"]; "movements": Array<{ "sku": string; "locationId": string; "quantityDelta": number; }>; };
  "PurchaseOrderReceiptWrite": { "locationId"?: string; "lines": Array<{ "lineNo": number; "quantity": number; "unitCostMinor"?: number; }>; };
  "PurchaseOrderStatus": "draft" | "sent" | "partially_received" | "received" | "closed";
  "PurchaseOrderTransition": { "expectedVersion"?: number; };
  "Report": { "id": string; "title": string; "generatedAt": string; "format": "json"; "window": { "days": number; "from": string; "to": string; }; "skus"?: Array<Record<string, unknown>>; "summary"?: { "totalOrders": number; "verifiedAdultCount": number; "stepUpCount": number; "holdsByReason": { [key: string]: number; }; "restrictedStateBlocksByState": { [key: string]: number; }; "pactEligibleShipments": number; "adultSignatureConfirmedCount": number; "disputeCount": number; "disputeRateBps": number; }; "rows"?: Array<{ [key: string]: (string | number | null); }>; };
  "ReportList": { "availableReports": Array<{ "id": string; "title": string; "requiredScopes": Array<string>; "formats": Array<"json" | "csv">; }>; "reports": Array<{ "id": string; "title"?: string; "generatedAt": string; "format"?: "json" | "csv"; "downloadUrl"?: string; "window"?: { "days": number; "from": string; "to": string; }; "skus"?: Array<{ "sku": string; "soldUnits": number; "unsoldUnits": number; "velocityPerDay": number; "daysOfCover": (number | null); }>; }>; };
  "ShipmentCandidateStatus": "pending_approval" | "approved" | "rejected";
  "ShipmentEvidence": (ContractSchemas["LabelOutcomeEvidence"] | (ContractSchemas["LabelVoidedEvidence"] & { "outcome"?: never; "carrier"?: never; "service"?: never; "trackingNumber"?: never; "trackingUrl"?: never; "adultSignature"?: never; }) | (ContractSchemas["HandoffEvidence"] & { "outcome"?: never; "service"?: never; "trackingNumber"?: never; "trackingUrl"?: never; "adultSignature"?: never; }));
  "Stocktake": { "sessionId": string; "kind": "full" | "cycle"; "locationId": string; "name": string; "status": "open" | "completed" | "abandoned"; "createdAt": string; "createdBy": ContractSchemas["StocktakeActor"]; "snapshotAt": string; "completedAt": (string | null); "completedBy": (ContractSchemas["StocktakeActor"] | null); "abandonedAt": (string | null); "lineCount": number; "varianceCount": (number | null); "netDelta": (number | null); };
  "StocktakeActor": { "kind": "owner" | "app" | "agent" | "system"; };
  "StocktakeLine": { "sku": string; "expected": number; "counted": (number | null); "variance": (number | null); "varianceReason": "miscount" | "damaged" | "expired" | "theft" | "receiving_error" | "other" | null; "unlisted": boolean; "countedAt": (string | null); };
  "StocktakeList": { "stocktakes": Array<ContractSchemas["Stocktake"]>; "nextCursor": (string | null); };
  "StocktakeRead": { "stocktake": ContractSchemas["Stocktake"]; "lines": Array<ContractSchemas["StocktakeLine"]>; "next": (string | null); "totals": ContractSchemas["StocktakeTotals"]; };
  "StocktakeTotals": { "counted": number; "uncounted": number; "varianceUnits": number; };
  "Supplier": { "supplierId": string; "name": string; "leadTimeDays": number; "moq": number; "currency": string; "status": "active" | "archived"; "note": (string | null); "createdAt": string; "updatedAt": string; };
  "SupplierCost": { "supplierId": string; "sku": string; "unitCostMinor": number; "currency": string; "asOf": string; "poId": string; "receiptKey": string; };
  "SupplierCostList": { "costs": Array<ContractSchemas["SupplierCost"]>; };
  "SupplierCreate": { "name": string; "leadTimeDays": number; "moq": number; "currency": string; "note"?: (string | null); };
  "SupplierList": { "suppliers": Array<ContractSchemas["Supplier"]>; "nextCursor": (string | null); };
  "SupplierPatch": { "name"?: string; "leadTimeDays"?: number; "moq"?: number; "note"?: (string | null); "status"?: "active" | "archived"; };
}

export interface ContractOperations {
  "getAppInstall": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: never; body?: never }; response: ContractSchemas["AppInstall"] };
  "getInstallHealth": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: never; body?: never }; response: ContractSchemas["InstallHealth"] };
  "listCatalogProducts": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "fields"?: ContractSchemas["FieldsQuery"]; "collection"?: string; "q"?: string; "cursor"?: string; "updatedSince"?: string; "limit"?: number; "page"?: number; "pageSize"?: number; }; body?: never }; response: (ContractSchemas["ProductList"] | ContractSchemas["ProjectedProductList"]) };
  "getCatalogProduct": { input: Omit<ApiReadOptions, 'query'> & { path: { "handle": string; }; query?: { "fields"?: ContractSchemas["FieldsQuery"]; }; body?: never }; response: (ContractSchemas["Product"] | ContractSchemas["ProjectedProduct"]) };
  "listOrders": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "fields"?: ContractSchemas["FieldsQuery"]; "status"?: "created" | "fulfilled" | "cancelled"; "cursor"?: string; "updatedSince"?: string; "limit"?: number; "page"?: number; "pageSize"?: number; }; body?: never }; response: (ContractSchemas["OrderList"] | ContractSchemas["ProjectedOrderList"]) };
  "listOrderHolds": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "limit"?: number; "cursor"?: string; }; body?: never }; response: ContractSchemas["OrderHoldList"] };
  "getOrder": { input: Omit<ApiReadOptions, 'query'> & { path: { "id": string; }; query?: { "fields"?: ContractSchemas["FieldsQuery"]; }; body?: never }; response: (ContractSchemas["Order"] | ContractSchemas["ProjectedOrder"]) };
  "writeOrderAccountingRef": { input: Omit<ApiWriteOptions, 'query'> & { path: { "id": string; }; query?: never; body: ContractSchemas["OrderAccountingRefWrite"] }; response: ContractSchemas["OrderAccountingRefReceipt"] };
  "getOrderAttributionContext": { input: Omit<ApiReadOptions, 'query'> & { path: { "id": string; }; query?: never; body?: never }; response: ContractSchemas["OrderAttributionContext"] };
  "getOrderFinancialBreakdown": { input: Omit<ApiReadOptions, 'query'> & { path: { "id": string; }; query?: never; body?: never }; response: ContractSchemas["OrderFinancialBreakdown"] };
  "listAccountingEntries": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "cursor"?: string; "updatedSince"?: string; "entryType"?: "order" | "refund" | "dispute"; "postedStatus"?: "posted" | "unposted"; "limit"?: number; }; body?: never }; response: ContractSchemas["AccountingEntryList"] };
  "writeAccountingEntryExternalRef": { input: Omit<ApiWriteOptions, 'query'> & { path: { "entryId": string; }; query?: never; body: ContractSchemas["AccountingExternalRefWrite"] }; response: ContractSchemas["AccountingExternalRefReceipt"] };
  "listAccountingSettlements": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "cursor"?: string; "updatedSince"?: string; "limit"?: number; }; body?: never }; response: ContractSchemas["AccountingSettlementList"] };
  "writeAccountingSettlementExternalRef": { input: Omit<ApiWriteOptions, 'query'> & { path: { "settlementId": string; }; query?: never; body: ContractSchemas["AccountingExternalRefWrite"] }; response: ContractSchemas["AccountingSettlementExternalRefReceipt"] };
  "listInventory": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "sku"?: string; "locationId"?: string; "cursor"?: string; "updatedSince"?: string; "limit"?: number; "pageSize"?: number; }; body?: never }; response: ContractSchemas["InventoryList"] };
  "recordInventoryMovement": { input: Omit<ApiWriteOptions, 'query'> & { path?: never; query?: never; body: ((ContractSchemas["InventoryMovementWrite"] & { "items"?: never; }) | (ContractSchemas["InventoryMovementBatchWrite"] & { "sku"?: never; "locationId"?: never; "quantityDelta"?: never; "reason"?: never; })) }; response: ((ContractSchemas["InventoryReceipt"] & { "items"?: never; }) | (ContractSchemas["InventoryBatchReceipt"] & { "sku"?: never; "locationId"?: never; "quantityDelta"?: never; "balance"?: never; })) };
  "listReports": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "windowDays"?: number; }; body?: never }; response: ContractSchemas["ReportList"] };
  "getReport": { input: Omit<ApiReadOptions, 'query'> & { path: { "reportId": "sales-velocity" | "excise-by-state" | "sales-tax-summary" | "compliance-audit-summary" | "margin-and-refunds-by-sku" | "attribution-roi"; }; query?: { "from"?: string; "to"?: string; "windowDays"?: number; "format"?: "json" | "csv"; }; body?: never }; response: ContractSchemas["Report"] | string };
  "createExport": { input: Omit<ApiWriteOptions, 'query'> & { path?: never; query?: never; body: ContractSchemas["ExportJobCreate"] }; response: ContractSchemas["ExportJobAccepted"] };
  "listExports": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "limit"?: number; }; body?: never }; response: ContractSchemas["ExportJobList"] };
  "getExport": { input: Omit<ApiReadOptions, 'query'> & { path: { "exportId": string; }; query?: never; body?: never }; response: ContractSchemas["ExportJob"] };
  "downloadExport": { input: Omit<ApiReadOptions, 'query'> & { path: { "exportId": string; }; query?: { "part"?: number; }; body?: never }; response: ContractSchemas["ExportDownload"] };
  "listAttributions": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "limit"?: number; "cursor"?: string; }; body?: never }; response: ContractSchemas["AttributionList"] };
  "writeAttribution": { input: Omit<ApiWriteOptions, 'query'> & { path?: never; query?: never; body: ContractSchemas["AttributionWrite"] }; response: ContractSchemas["AttributionRecord"] };
  "suspendAttributionCode": { input: Omit<ApiWriteOptions, 'query'> & { path: { "code": string; }; query?: never; body: ContractSchemas["AttributionCodeSuspend"] }; response: ContractSchemas["AttributionCodeSuspension"] };
  "listWebhookDeliveries": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "state"?: "delivered" | "retrying" | "dead-lettered"; }; body?: never }; response: ContractSchemas["DeliveryList"] };
  "replayWebhookDelivery": { input: Omit<ApiWriteOptions, 'query'> & { path: { "deliveryId": string; }; query?: never; body?: never }; response: ContractSchemas["Delivery"] };
  "listFulfillmentAssignments": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "fields"?: ContractSchemas["FieldsQuery"]; "cursor"?: string; "limit"?: number; }; body?: never }; response: (ContractSchemas["FulfillmentAssignmentList"] | ContractSchemas["ProjectedFulfillmentAssignmentList"]) };
  "listFulfillmentCarriers": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: never; body?: never }; response: ContractSchemas["CarrierCatalog"] };
  "readFulfillmentRecipient": { input: Omit<ApiReadOptions, 'query'> & { path: { "orderId": string; }; query?: never; body?: never }; response: ContractSchemas["FulfillmentRecipient"] };
  "recordFulfillmentShipmentEvidence": { input: Omit<ApiWriteOptions, 'query'> & { path: { "orderId": string; }; query?: never; body: ContractSchemas["ShipmentEvidence"] }; response: ContractSchemas["AppShipmentView"] };
  "readCustomerMarketingConsent": { input: Omit<ApiReadOptions, 'query'> & { path: { "customerHash": string; }; query?: never; body?: never }; response: ContractSchemas["CustomerMarketingConsent"] };
  "readCustomerMarketingContact": { input: Omit<ApiReadOptions, 'query'> & { path: { "customerHash": string; }; query?: never; body?: never }; response: ContractSchemas["MarketingContact"] };
  "writeCustomerMarketingOptOut": { input: Omit<ApiWriteOptions, 'query'> & { path: { "customerHash": string; }; query?: never; body: ContractSchemas["MarketingOptOutWrite"] }; response: ContractSchemas["CustomerMarketingConsent"] };
  "listInventoryLocations": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: never; body?: never }; response: ContractSchemas["InventoryLocationList"] };
  "putInventoryLocation": { input: Omit<ApiWriteOptions, 'query'> & { path: { "locationId": string; }; query?: never; body: ContractSchemas["InventoryLocationWrite"] }; response: ContractSchemas["InventoryLocation"] };
  "listInventoryStocktakes": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "status"?: "open" | "completed" | "abandoned"; "limit"?: number; "cursor"?: string; }; body?: never }; response: ContractSchemas["StocktakeList"] };
  "getInventoryStocktake": { input: Omit<ApiReadOptions, 'query'> & { path: { "sessionId": string; }; query?: { "limit"?: number; "after"?: string; }; body?: never }; response: ContractSchemas["StocktakeRead"] };
  "setInventoryLevels": { input: Omit<ApiWriteOptions, 'query'> & { path?: never; query?: never; body: ContractSchemas["InventoryLevelsWrite"] }; response: ContractSchemas["InventoryLevelsReceipt"] };
  "listSuppliers": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "status"?: "active" | "archived"; "limit"?: number; "cursor"?: string; }; body?: never }; response: ContractSchemas["SupplierList"] };
  "createSupplier": { input: Omit<ApiWriteOptions, 'query'> & { path?: never; query?: never; body: ContractSchemas["SupplierCreate"] }; response: ContractSchemas["Supplier"] };
  "getSupplier": { input: Omit<ApiReadOptions, 'query'> & { path: { "supplierId": string; }; query?: never; body?: never }; response: ContractSchemas["Supplier"] };
  "updateSupplier": { input: Omit<ApiWriteOptions, 'query'> & { path: { "supplierId": string; }; query?: never; body: ContractSchemas["SupplierPatch"] }; response: ContractSchemas["Supplier"] };
  "listSupplierCosts": { input: Omit<ApiReadOptions, 'query'> & { path: { "supplierId": string; }; query?: { "sku"?: string; "limit"?: number; }; body?: never }; response: ContractSchemas["SupplierCostList"] };
  "listPurchaseOrders": { input: Omit<ApiReadOptions, 'query'> & { path?: never; query?: { "status"?: ContractSchemas["PurchaseOrderStatus"]; "supplierId"?: string; "sku"?: string; "limit"?: number; "cursor"?: string; }; body?: never }; response: ContractSchemas["PurchaseOrderList"] };
  "createPurchaseOrder": { input: Omit<ApiWriteOptions, 'query'> & { path?: never; query?: never; body: ContractSchemas["PurchaseOrderCreate"] }; response: ContractSchemas["PurchaseOrder"] };
  "getPurchaseOrder": { input: Omit<ApiReadOptions, 'query'> & { path: { "poId": string; }; query?: never; body?: never }; response: ContractSchemas["PurchaseOrder"] };
  "updatePurchaseOrder": { input: Omit<ApiWriteOptions, 'query'> & { path: { "poId": string; }; query?: never; body: ContractSchemas["PurchaseOrderPatch"] }; response: ContractSchemas["PurchaseOrder"] };
  "sendPurchaseOrder": { input: Omit<ApiWriteOptions, 'query'> & { path: { "poId": string; }; query?: never; body?: ContractSchemas["PurchaseOrderTransition"] }; response: ContractSchemas["PurchaseOrder"] };
  "closePurchaseOrder": { input: Omit<ApiWriteOptions, 'query'> & { path: { "poId": string; }; query?: never; body?: ContractSchemas["PurchaseOrderTransition"] }; response: ContractSchemas["PurchaseOrder"] };
  "receivePurchaseOrder": { input: Omit<ApiWriteOptions, 'query'> & { path: { "poId": string; }; query?: never; body: ContractSchemas["PurchaseOrderReceiptWrite"] }; response: ContractSchemas["PurchaseOrderReceipt"] };
  "createAssignmentShipment": { input: Omit<ApiWriteOptions, 'query'> & { path: { "assignmentId": string; }; query?: never; body: ContractSchemas["AssignmentShipmentWrite"] }; response: ContractSchemas["AssignmentShipmentView"] };
  "createAssignmentException": { input: Omit<ApiWriteOptions, 'query'> & { path: { "assignmentId": string; }; query?: never; body: ContractSchemas["AssignmentExceptionWrite"] }; response: ContractSchemas["AssignmentExceptionView"] };
}

/** Internal no-projection overload input. */
type WithoutFields<T extends { query?: unknown }> = T & { query?: { fields?: never } };

export interface ApiNamespaces {
  readonly commerce: {
    /** GET /orders; alpha; scope: orders:read-minimal. */
    readonly listOrders: { (input?: WithoutFields<ContractOperations["listOrders"]['input']>): Promise<ApiResponse<ContractSchemas["OrderList"]>>; (input?: ContractOperations["listOrders"]['input']): Promise<ApiResponse<ContractOperations["listOrders"]['response']>>; };
    /** GET /orders/holds; alpha; scope: orders:read-holds. */
    readonly listOrderHolds: (input?: ContractOperations["listOrderHolds"]['input']) => Promise<ApiResponse<ContractOperations["listOrderHolds"]['response']>>;
    /** GET /orders/{id}; alpha; scope: orders:read-minimal. */
    readonly getOrder: { (input: WithoutFields<ContractOperations["getOrder"]['input']>): Promise<ApiResponse<ContractSchemas["Order"]>>; (input: ContractOperations["getOrder"]['input']): Promise<ApiResponse<ContractOperations["getOrder"]['response']>>; };
    /** POST /orders/{id}/accounting-ref; alpha; scope: orders:write-accounting-ref. */
    readonly writeOrderAccountingRef: (input: ContractOperations["writeOrderAccountingRef"]['input']) => Promise<ApiResponse<ContractOperations["writeOrderAccountingRef"]['response']>>;
    /** GET /orders/{id}/financial-breakdown; alpha; scope: accounting:read-ledger. */
    readonly getOrderFinancialBreakdown: (input: ContractOperations["getOrderFinancialBreakdown"]['input']) => Promise<ApiResponse<ContractOperations["getOrderFinancialBreakdown"]['response']>>;
    /** GET /accounting/entries; alpha; scope: accounting:read-ledger. */
    readonly listAccountingEntries: (input?: ContractOperations["listAccountingEntries"]['input']) => Promise<ApiResponse<ContractOperations["listAccountingEntries"]['response']>>;
    /** POST /accounting/entries/{entryId}/external-ref; alpha; scope: accounting:write-ref. */
    readonly writeAccountingEntryExternalRef: (input: ContractOperations["writeAccountingEntryExternalRef"]['input']) => Promise<ApiResponse<ContractOperations["writeAccountingEntryExternalRef"]['response']>>;
    /** GET /accounting/settlements; alpha; scope: accounting:read-ledger. */
    readonly listAccountingSettlements: (input?: ContractOperations["listAccountingSettlements"]['input']) => Promise<ApiResponse<ContractOperations["listAccountingSettlements"]['response']>>;
    /** POST /accounting/settlements/{settlementId}/external-ref; alpha; scope: accounting:write-ref. */
    readonly writeAccountingSettlementExternalRef: (input: ContractOperations["writeAccountingSettlementExternalRef"]['input']) => Promise<ApiResponse<ContractOperations["writeAccountingSettlementExternalRef"]['response']>>;
    /** GET /inventory; alpha; scope: inventory:read. */
    readonly listInventory: (input?: ContractOperations["listInventory"]['input']) => Promise<ApiResponse<ContractOperations["listInventory"]['response']>>;
    /** POST /inventory/movements; alpha; scope: inventory:write. */
    readonly recordInventoryMovement: (input: ContractOperations["recordInventoryMovement"]['input']) => Promise<ApiResponse<ContractOperations["recordInventoryMovement"]['response']>>;
    /** GET /reports; alpha; scope: reports:read. */
    readonly listReports: (input?: ContractOperations["listReports"]['input']) => Promise<ApiResponse<ContractOperations["listReports"]['response']>>;
    /** GET /reports/{reportId}; alpha; scope: reports:read. */
    readonly getReport: (input: ContractOperations["getReport"]['input']) => Promise<ApiResponse<ContractOperations["getReport"]['response']>>;
    /** GET /fulfillment/assignments; alpha; scope: fulfillment:process. */
    readonly listFulfillmentAssignments: { (input?: WithoutFields<ContractOperations["listFulfillmentAssignments"]['input']>): Promise<ApiResponse<ContractSchemas["FulfillmentAssignmentList"]>>; (input?: ContractOperations["listFulfillmentAssignments"]['input']): Promise<ApiResponse<ContractOperations["listFulfillmentAssignments"]['response']>>; };
    /** GET /fulfillment/carriers; alpha; scope: fulfillment:process. */
    readonly listFulfillmentCarriers: (input?: ContractOperations["listFulfillmentCarriers"]['input']) => Promise<ApiResponse<ContractOperations["listFulfillmentCarriers"]['response']>>;
    /** GET /fulfillment/orders/{orderId}/recipient; alpha; scope: orders:read-recipient. */
    readonly readFulfillmentRecipient: (input: ContractOperations["readFulfillmentRecipient"]['input']) => Promise<ApiResponse<ContractOperations["readFulfillmentRecipient"]['response']>>;
    /** POST /fulfillment/orders/{orderId}/shipment-evidence; alpha; scope: fulfillment:process. */
    readonly recordFulfillmentShipmentEvidence: (input: ContractOperations["recordFulfillmentShipmentEvidence"]['input']) => Promise<ApiResponse<ContractOperations["recordFulfillmentShipmentEvidence"]['response']>>;
    /** GET /customers/{customerHash}/consent; alpha; scope: customers:read-minimal. */
    readonly readCustomerMarketingConsent: (input: ContractOperations["readCustomerMarketingConsent"]['input']) => Promise<ApiResponse<ContractOperations["readCustomerMarketingConsent"]['response']>>;
    /** GET /customers/{customerHash}/marketing-contact; alpha; scope: customers:read-marketing-contact. */
    readonly readCustomerMarketingContact: (input: ContractOperations["readCustomerMarketingContact"]['input']) => Promise<ApiResponse<ContractOperations["readCustomerMarketingContact"]['response']>>;
    /** POST /customers/{customerHash}/marketing-opt-out; alpha; scope: customers:write-marketing-consent. */
    readonly writeCustomerMarketingOptOut: (input: ContractOperations["writeCustomerMarketingOptOut"]['input']) => Promise<ApiResponse<ContractOperations["writeCustomerMarketingOptOut"]['response']>>;
    /** GET /inventory/locations; alpha; scope: inventory:read. */
    readonly listInventoryLocations: (input?: ContractOperations["listInventoryLocations"]['input']) => Promise<ApiResponse<ContractOperations["listInventoryLocations"]['response']>>;
    /** PUT /inventory/locations/{locationId}; alpha; scope: inventory:write. */
    readonly putInventoryLocation: (input: ContractOperations["putInventoryLocation"]['input']) => Promise<ApiResponse<ContractOperations["putInventoryLocation"]['response']>>;
    /** GET /inventory/stocktakes; alpha; scope: inventory:read. */
    readonly listInventoryStocktakes: (input?: ContractOperations["listInventoryStocktakes"]['input']) => Promise<ApiResponse<ContractOperations["listInventoryStocktakes"]['response']>>;
    /** GET /inventory/stocktakes/{sessionId}; alpha; scope: inventory:read. */
    readonly getInventoryStocktake: (input: ContractOperations["getInventoryStocktake"]['input']) => Promise<ApiResponse<ContractOperations["getInventoryStocktake"]['response']>>;
    /** PUT /inventory/levels; alpha; scope: inventory:write. */
    readonly setInventoryLevels: (input: ContractOperations["setInventoryLevels"]['input']) => Promise<ApiResponse<ContractOperations["setInventoryLevels"]['response']>>;
    /** GET /purchasing/suppliers; alpha; scope: purchasing:read. */
    readonly listSuppliers: (input?: ContractOperations["listSuppliers"]['input']) => Promise<ApiResponse<ContractOperations["listSuppliers"]['response']>>;
    /** POST /purchasing/suppliers; alpha; scope: purchasing:write. */
    readonly createSupplier: (input: ContractOperations["createSupplier"]['input']) => Promise<ApiResponse<ContractOperations["createSupplier"]['response']>>;
    /** GET /purchasing/suppliers/{supplierId}; alpha; scope: purchasing:read. */
    readonly getSupplier: (input: ContractOperations["getSupplier"]['input']) => Promise<ApiResponse<ContractOperations["getSupplier"]['response']>>;
    /** PATCH /purchasing/suppliers/{supplierId}; alpha; scope: purchasing:write. */
    readonly updateSupplier: (input: ContractOperations["updateSupplier"]['input']) => Promise<ApiResponse<ContractOperations["updateSupplier"]['response']>>;
    /** GET /purchasing/suppliers/{supplierId}/costs; alpha; scope: purchasing:read. */
    readonly listSupplierCosts: (input: ContractOperations["listSupplierCosts"]['input']) => Promise<ApiResponse<ContractOperations["listSupplierCosts"]['response']>>;
    /** GET /purchasing/purchase-orders; alpha; scope: purchasing:read. */
    readonly listPurchaseOrders: (input?: ContractOperations["listPurchaseOrders"]['input']) => Promise<ApiResponse<ContractOperations["listPurchaseOrders"]['response']>>;
    /** POST /purchasing/purchase-orders; alpha; scope: purchasing:write. */
    readonly createPurchaseOrder: (input: ContractOperations["createPurchaseOrder"]['input']) => Promise<ApiResponse<ContractOperations["createPurchaseOrder"]['response']>>;
    /** GET /purchasing/purchase-orders/{poId}; alpha; scope: purchasing:read. */
    readonly getPurchaseOrder: (input: ContractOperations["getPurchaseOrder"]['input']) => Promise<ApiResponse<ContractOperations["getPurchaseOrder"]['response']>>;
    /** PATCH /purchasing/purchase-orders/{poId}; alpha; scope: purchasing:write. */
    readonly updatePurchaseOrder: (input: ContractOperations["updatePurchaseOrder"]['input']) => Promise<ApiResponse<ContractOperations["updatePurchaseOrder"]['response']>>;
    /** POST /purchasing/purchase-orders/{poId}/send; alpha; scope: purchasing:write. */
    readonly sendPurchaseOrder: (input: ContractOperations["sendPurchaseOrder"]['input']) => Promise<ApiResponse<ContractOperations["sendPurchaseOrder"]['response']>>;
    /** POST /purchasing/purchase-orders/{poId}/close; alpha; scope: purchasing:write. */
    readonly closePurchaseOrder: (input: ContractOperations["closePurchaseOrder"]['input']) => Promise<ApiResponse<ContractOperations["closePurchaseOrder"]['response']>>;
    /** POST /purchasing/purchase-orders/{poId}/receipts; alpha; scope: purchasing:write. */
    readonly receivePurchaseOrder: (input: ContractOperations["receivePurchaseOrder"]['input']) => Promise<ApiResponse<ContractOperations["receivePurchaseOrder"]['response']>>;
    /** POST /fulfillment/assignments/{assignmentId}/shipments; alpha; scope: fulfillment:process. */
    readonly createAssignmentShipment: (input: ContractOperations["createAssignmentShipment"]['input']) => Promise<ApiResponse<ContractOperations["createAssignmentShipment"]['response']>>;
    /** POST /fulfillment/assignments/{assignmentId}/exceptions; alpha; scope: fulfillment:process. */
    readonly createAssignmentException: (input: ContractOperations["createAssignmentException"]['input']) => Promise<ApiResponse<ContractOperations["createAssignmentException"]['response']>>;
  };
  readonly catalog: {
    /** GET /catalog/products; alpha; scope: catalog:read. */
    readonly listCatalogProducts: { (input?: WithoutFields<ContractOperations["listCatalogProducts"]['input']>): Promise<ApiResponse<ContractSchemas["ProductList"]>>; (input?: ContractOperations["listCatalogProducts"]['input']): Promise<ApiResponse<ContractOperations["listCatalogProducts"]['response']>>; };
    /** GET /catalog/products/{handle}; alpha; scope: catalog:read. */
    readonly getCatalogProduct: { (input: WithoutFields<ContractOperations["getCatalogProduct"]['input']>): Promise<ApiResponse<ContractSchemas["Product"]>>; (input: ContractOperations["getCatalogProduct"]['input']): Promise<ApiResponse<ContractOperations["getCatalogProduct"]['response']>>; };
  };
  readonly apps: {
    /** GET /app; alpha; scope: app token. */
    readonly getAppInstall: (input?: ContractOperations["getAppInstall"]['input']) => Promise<ApiResponse<ContractOperations["getAppInstall"]['response']>>;
    /** GET /health; alpha; scope: app token. */
    readonly getInstallHealth: (input?: ContractOperations["getInstallHealth"]['input']) => Promise<ApiResponse<ContractOperations["getInstallHealth"]['response']>>;
    /** GET /webhooks/deliveries; alpha; scope: app token. */
    readonly listWebhookDeliveries: (input?: ContractOperations["listWebhookDeliveries"]['input']) => Promise<ApiResponse<ContractOperations["listWebhookDeliveries"]['response']>>;
    /** POST /webhooks/deliveries/{deliveryId}/replay; alpha; scope: app token. */
    readonly replayWebhookDelivery: (input: ContractOperations["replayWebhookDelivery"]['input']) => Promise<ApiResponse<ContractOperations["replayWebhookDelivery"]['response']>>;
  };
  readonly exports: {
    /** POST /exports; alpha; scope: exports:create. */
    readonly createExport: (input: ContractOperations["createExport"]['input']) => Promise<ApiResponse<ContractOperations["createExport"]['response']>>;
    /** GET /exports; alpha; scope: exports:read. */
    readonly listExports: (input?: ContractOperations["listExports"]['input']) => Promise<ApiResponse<ContractOperations["listExports"]['response']>>;
    /** GET /exports/{exportId}; alpha; scope: exports:read. */
    readonly getExport: (input: ContractOperations["getExport"]['input']) => Promise<ApiResponse<ContractOperations["getExport"]['response']>>;
    /** GET /exports/{exportId}/download; alpha; scope: exports:read. */
    readonly downloadExport: (input: ContractOperations["downloadExport"]['input']) => Promise<ApiResponse<ContractOperations["downloadExport"]['response']>>;
  };
  readonly attribution: {
    /** GET /orders/{id}/attribution-context; alpha; scope: attribution:read. */
    readonly getOrderAttributionContext: (input: ContractOperations["getOrderAttributionContext"]['input']) => Promise<ApiResponse<ContractOperations["getOrderAttributionContext"]['response']>>;
    /** GET /attribution; alpha; scope: attribution:read. */
    readonly listAttributions: (input?: ContractOperations["listAttributions"]['input']) => Promise<ApiResponse<ContractOperations["listAttributions"]['response']>>;
    /** POST /attribution; alpha; scope: attribution:write. */
    readonly writeAttribution: (input: ContractOperations["writeAttribution"]['input']) => Promise<ApiResponse<ContractOperations["writeAttribution"]['response']>>;
    /** POST /attribution/codes/{code}/suspend; alpha; scope: attribution:manage-codes. */
    readonly suspendAttributionCode: (input: ContractOperations["suspendAttributionCode"]['input']) => Promise<ApiResponse<ContractOperations["suspendAttributionCode"]['response']>>;
  };
}

export function createNamespaces(api: Pick<ApiClient, 'request'>): ApiNamespaces;
