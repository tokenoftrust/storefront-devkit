// Closed DTO builders and validators for everything written to Odoo. Builders pick allowlisted fields
// from an event, so an unexpected field (a customer hash a future contract adds, an address someone
// forwards by mistake) can never ride along; validators re-check the finished payload before it is sent.
import { BridgeError } from './errors.mjs';

export const SALE_ORDER_KEYS = Object.freeze(['partner_id', 'client_order_ref', 'x_tot_event_id', 'x_tot_order_id', 'order_line']);
export const SALE_LINE_KEYS = Object.freeze(['product_id', 'name', 'product_uom_qty', 'price_unit']);
export const PICKING_KEYS = Object.freeze(['picking_type_id', 'location_id', 'location_dest_id', 'origin', 'x_tot_event_id', 'move_ids']);
export const MOVE_KEYS = Object.freeze(['name', 'product_id', 'product_uom_qty', 'location_id', 'location_dest_id']);
export const STATUS_KEYS = Object.freeze(['x_tot_fulfillment_status', 'x_tot_last_event_id']);

const FORBIDDEN_FIELD = /^(?:email|phone|mobile|name_?first|firstname|lastname|fullname|street\d?|address\d?|line[12]|city|zip|postal.*|region|state_id|country.*|recipient|ship.?to|customer.*|contact.*|birth.*|dob|ssn|identifier)$/i;
const EMAIL = /[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/;
const SKU = /^[\x21-\x7e]{1,128}$/; // printable ASCII, no whitespace

const fail = (code, detail) => new BridgeError(code, detail);

/** Deterministic Odoo-side external reference: stable across redeliveries and process restarts. */
export function externalRef(kind, tenant, id) {
  return `tot:${tenant}:${kind}:${id}`.slice(0, 200);
}

function line(raw) {
  if (typeof raw?.sku !== 'string' || !SKU.test(raw.sku)) throw fail('invalid_event', 'line sku');
  if (!Number.isSafeInteger(raw.quantity) || raw.quantity < 1 || raw.quantity > 1_000_000) throw fail('invalid_event', 'line quantity');
  const total = raw.lineTotal;
  if (total !== undefined && !(typeof total === 'number' && Number.isFinite(total) && total >= 0)) throw fail('invalid_event', 'line total');
  return { sku: raw.sku, quantity: raw.quantity, unitPrice: total === undefined ? 0 : Math.round((total / raw.quantity) * 1e4) / 1e4 };
}

/** The only fields of an order event the bridge reads: id and line SKU/quantity/total. */
export function pickOrderLines(data) {
  if (typeof data?.id !== 'string' || data.id === '' || data.id.length > 256) throw fail('invalid_event', 'order id');
  const items = Array.isArray(data.lineItems) ? data.lineItems : [];
  return { orderId: data.id, lines: items.map(line) };
}

export function buildSaleOrderVals({ partnerId, ref, eventId, orderId, lines, productIds }) {
  const vals = {
    partner_id: partnerId,
    client_order_ref: ref,
    x_tot_event_id: eventId,
    x_tot_order_id: orderId,
    order_line: lines.map((l) => [0, 0, { product_id: productIds.get(l.sku), name: l.sku, product_uom_qty: l.quantity, price_unit: l.unitPrice }]),
  };
  return assertClosedSaleOrder(vals);
}

export function buildQuarantinePickingVals({ ref, pickingTypeId, sourceLocationId, binId, lines, productIds }) {
  const vals = {
    picking_type_id: pickingTypeId,
    location_id: sourceLocationId,
    location_dest_id: binId,
    origin: ref,
    x_tot_event_id: ref,
    move_ids: lines.map((l) => [0, 0, { name: l.sku, product_id: productIds.get(l.sku), product_uom_qty: l.quantity, location_id: sourceLocationId, location_dest_id: binId }]),
  };
  return assertClosedPicking(vals);
}

export function buildStatusVals({ status, eventId }) {
  return assertClosed({ x_tot_fulfillment_status: status, x_tot_last_event_id: eventId }, STATUS_KEYS, 'status');
}

function assertClosed(obj, allowed, where) {
  for (const [key, value] of Object.entries(obj)) {
    if (!allowed.includes(key) || FORBIDDEN_FIELD.test(key)) throw fail('pii_or_unknown_field', `${where}.${key}`);
    if (typeof value === 'string' && EMAIL.test(value)) throw fail('pii_or_unknown_field', `${where}.${key} value`);
  }
  return obj;
}

export function assertClosedSaleOrder(vals) {
  assertClosed(vals, SALE_ORDER_KEYS, 'sale.order');
  if (!Number.isSafeInteger(vals.partner_id)) throw fail('pii_or_unknown_field', 'sale.order.partner_id');
  for (const cmd of vals.order_line) {
    if (!Array.isArray(cmd) || cmd[0] !== 0 || cmd[1] !== 0) throw fail('pii_or_unknown_field', 'sale.order.order_line command');
    assertClosed(cmd[2], SALE_LINE_KEYS, 'sale.order.line');
  }
  return vals;
}

export function assertClosedPicking(vals) {
  assertClosed(vals, PICKING_KEYS, 'stock.picking');
  for (const cmd of vals.move_ids) {
    if (!Array.isArray(cmd) || cmd[0] !== 0 || cmd[1] !== 0) throw fail('pii_or_unknown_field', 'stock.picking.move command');
    assertClosed(cmd[2], MOVE_KEYS, 'stock.move');
  }
  return vals;
}
