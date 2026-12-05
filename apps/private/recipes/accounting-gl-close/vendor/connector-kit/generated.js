// Generated from apps/private/contract/openapi.yaml (1.8.1). Do not edit.
// Source SHA-256: 817b0db6749de22f748b411bc7e05c552264de32e7a25a84a8843e68e80c8bfd
// Regenerate: npm run generate

const definitions = [
  {
    "id": "getAppInstall",
    "group": "apps",
    "path": "/app",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "getInstallHealth",
    "group": "apps",
    "path": "/health",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listCatalogProducts",
    "group": "catalog",
    "path": "/catalog/products",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "getCatalogProduct",
    "group": "catalog",
    "path": "/catalog/products/{handle}",
    "method": "GET",
    "pathParams": [
      "handle"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listOrders",
    "group": "commerce",
    "path": "/orders",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listOrderHolds",
    "group": "commerce",
    "path": "/orders/holds",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "getOrder",
    "group": "commerce",
    "path": "/orders/{id}",
    "method": "GET",
    "pathParams": [
      "id"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "writeOrderAccountingRef",
    "group": "commerce",
    "path": "/orders/{id}/accounting-ref",
    "method": "POST",
    "pathParams": [
      "id"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "getOrderAttributionContext",
    "group": "attribution",
    "path": "/orders/{id}/attribution-context",
    "method": "GET",
    "pathParams": [
      "id"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "getOrderFinancialBreakdown",
    "group": "commerce",
    "path": "/orders/{id}/financial-breakdown",
    "method": "GET",
    "pathParams": [
      "id"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listAccountingEntries",
    "group": "commerce",
    "path": "/accounting/entries",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "writeAccountingEntryExternalRef",
    "group": "commerce",
    "path": "/accounting/entries/{entryId}/external-ref",
    "method": "POST",
    "pathParams": [
      "entryId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listAccountingSettlements",
    "group": "commerce",
    "path": "/accounting/settlements",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "writeAccountingSettlementExternalRef",
    "group": "commerce",
    "path": "/accounting/settlements/{settlementId}/external-ref",
    "method": "POST",
    "pathParams": [
      "settlementId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listInventory",
    "group": "commerce",
    "path": "/inventory",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "recordInventoryMovement",
    "group": "commerce",
    "path": "/inventory/movements",
    "method": "POST",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listReports",
    "group": "commerce",
    "path": "/reports",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "getReport",
    "group": "commerce",
    "path": "/reports/{reportId}",
    "method": "GET",
    "pathParams": [
      "reportId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "createExport",
    "group": "exports",
    "path": "/exports",
    "method": "POST",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listExports",
    "group": "exports",
    "path": "/exports",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "getExport",
    "group": "exports",
    "path": "/exports/{exportId}",
    "method": "GET",
    "pathParams": [
      "exportId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "downloadExport",
    "group": "exports",
    "path": "/exports/{exportId}/download",
    "method": "GET",
    "pathParams": [
      "exportId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listAttributions",
    "group": "attribution",
    "path": "/attribution",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "writeAttribution",
    "group": "attribution",
    "path": "/attribution",
    "method": "POST",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "suspendAttributionCode",
    "group": "attribution",
    "path": "/attribution/codes/{code}/suspend",
    "method": "POST",
    "pathParams": [
      "code"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listWebhookDeliveries",
    "group": "apps",
    "path": "/webhooks/deliveries",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "replayWebhookDelivery",
    "group": "apps",
    "path": "/webhooks/deliveries/{deliveryId}/replay",
    "method": "POST",
    "pathParams": [
      "deliveryId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listFulfillmentAssignments",
    "group": "commerce",
    "path": "/fulfillment/assignments",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listFulfillmentCarriers",
    "group": "commerce",
    "path": "/fulfillment/carriers",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "readFulfillmentRecipient",
    "group": "commerce",
    "path": "/fulfillment/orders/{orderId}/recipient",
    "method": "GET",
    "pathParams": [
      "orderId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "recordFulfillmentShipmentEvidence",
    "group": "commerce",
    "path": "/fulfillment/orders/{orderId}/shipment-evidence",
    "method": "POST",
    "pathParams": [
      "orderId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "readCustomerMarketingConsent",
    "group": "commerce",
    "path": "/customers/{customerHash}/consent",
    "method": "GET",
    "pathParams": [
      "customerHash"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "readCustomerMarketingContact",
    "group": "commerce",
    "path": "/customers/{customerHash}/marketing-contact",
    "method": "GET",
    "pathParams": [
      "customerHash"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "writeCustomerMarketingOptOut",
    "group": "commerce",
    "path": "/customers/{customerHash}/marketing-opt-out",
    "method": "POST",
    "pathParams": [
      "customerHash"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listInventoryLocations",
    "group": "commerce",
    "path": "/inventory/locations",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "putInventoryLocation",
    "group": "commerce",
    "path": "/inventory/locations/{locationId}",
    "method": "PUT",
    "pathParams": [
      "locationId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listInventoryStocktakes",
    "group": "commerce",
    "path": "/inventory/stocktakes",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "getInventoryStocktake",
    "group": "commerce",
    "path": "/inventory/stocktakes/{sessionId}",
    "method": "GET",
    "pathParams": [
      "sessionId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "setInventoryLevels",
    "group": "commerce",
    "path": "/inventory/levels",
    "method": "PUT",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listSuppliers",
    "group": "commerce",
    "path": "/purchasing/suppliers",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "createSupplier",
    "group": "commerce",
    "path": "/purchasing/suppliers",
    "method": "POST",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "getSupplier",
    "group": "commerce",
    "path": "/purchasing/suppliers/{supplierId}",
    "method": "GET",
    "pathParams": [
      "supplierId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "updateSupplier",
    "group": "commerce",
    "path": "/purchasing/suppliers/{supplierId}",
    "method": "PATCH",
    "pathParams": [
      "supplierId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "listSupplierCosts",
    "group": "commerce",
    "path": "/purchasing/suppliers/{supplierId}/costs",
    "method": "GET",
    "pathParams": [
      "supplierId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "listPurchaseOrders",
    "group": "commerce",
    "path": "/purchasing/purchase-orders",
    "method": "GET",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "createPurchaseOrder",
    "group": "commerce",
    "path": "/purchasing/purchase-orders",
    "method": "POST",
    "pathParams": [],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "getPurchaseOrder",
    "group": "commerce",
    "path": "/purchasing/purchase-orders/{poId}",
    "method": "GET",
    "pathParams": [
      "poId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "updatePurchaseOrder",
    "group": "commerce",
    "path": "/purchasing/purchase-orders/{poId}",
    "method": "PATCH",
    "pathParams": [
      "poId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "sendPurchaseOrder",
    "group": "commerce",
    "path": "/purchasing/purchase-orders/{poId}/send",
    "method": "POST",
    "pathParams": [
      "poId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "closePurchaseOrder",
    "group": "commerce",
    "path": "/purchasing/purchase-orders/{poId}/close",
    "method": "POST",
    "pathParams": [
      "poId"
    ],
    "queryRequired": [],
    "bodyRequired": false
  },
  {
    "id": "receivePurchaseOrder",
    "group": "commerce",
    "path": "/purchasing/purchase-orders/{poId}/receipts",
    "method": "POST",
    "pathParams": [
      "poId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "createAssignmentShipment",
    "group": "commerce",
    "path": "/fulfillment/assignments/{assignmentId}/shipments",
    "method": "POST",
    "pathParams": [
      "assignmentId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  },
  {
    "id": "createAssignmentException",
    "group": "commerce",
    "path": "/fulfillment/assignments/{assignmentId}/exceptions",
    "method": "POST",
    "pathParams": [
      "assignmentId"
    ],
    "queryRequired": [],
    "bodyRequired": true
  }
];

/** Bind the contract operations to the client's existing auth/retry/error transport. */
export function createNamespaces(api) {
  if (!api || typeof api.request !== 'function') throw new TypeError('api must provide request()');
  const namespaces = Object.fromEntries(["commerce","catalog","apps","exports","attribution"].map((name) => [name, {}]));
  for (const operation of definitions) {
    namespaces[operation.group][operation.id] = (input = {}) => {
      let path = operation.path;
      for (const name of operation.pathParams) {
        const value = input.path?.[name];
        if (typeof value !== 'string' || !value || value === '.' || value === '..') throw new TypeError('A required path argument is invalid');
        path = path.replace('{' + name + '}', encodeURIComponent(value));
      }
      if (operation.bodyRequired && input.body === undefined) throw new TypeError('A request body is required');
      for (const name of operation.queryRequired) {
        if (input.query?.[name] === undefined) throw new TypeError('A required query argument is missing');
      }
      const request = { method: operation.method, path };
      for (const key of ['query', 'body', 'idempotencyKey', 'traceparent', 'headers', 'signal']) {
        if (input[key] !== undefined) request[key] = input[key];
      }
      return api.request(request);
    };
  }
  for (const namespace of Object.values(namespaces)) Object.freeze(namespace);
  return Object.freeze(namespaces);
}
