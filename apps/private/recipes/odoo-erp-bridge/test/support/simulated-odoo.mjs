// Strictly offline Odoo simulator speaking BOTH wire protocols (Odoo 19 JSON-2 and Odoo 18 JSON-RPC
// execute_kw) over an in-memory model store: sale.order, stock.picking, product.product, stock.quant.
// It enforces credentials, the unique keys the recipe documents, and can inject failures at precise
// points (before or after the commit) so partial-write-then-retry paths are exercised for real.
export const SIM_BASE = 'https://odoo.example.com';

const MANY2ONE = new Set(['product_id', 'location_id', 'location_dest_id', 'partner_id']);
const UNIQUE = { 'sale.order': 'client_order_ref', 'stock.picking': 'x_tot_event_id' };

// Strict per-version create schemas, like Odoo's ORM: an unknown field is refused and a version-required
// field is mandatory. Odoo 18 stock.move requires `name`; Odoo 19 dropped it (json2 = 19, jsonrpc = 18).
const FIELDS = (protocol) => ({
  'sale.order': { allowed: ['partner_id', 'client_order_ref', 'x_tot_event_id', 'x_tot_order_id', 'order_line'], required: ['partner_id', 'client_order_ref'] },
  'sale.order.line': { allowed: ['product_id', 'name', 'product_uom_qty', 'price_unit'], required: ['product_id', 'product_uom_qty'] },
  'stock.picking': { allowed: ['picking_type_id', 'location_id', 'location_dest_id', 'origin', 'x_tot_event_id', 'move_ids'], required: ['picking_type_id', 'location_id', 'location_dest_id'] },
  'stock.move': {
    allowed: protocol === 'json2' ? ['product_id', 'product_uom_qty', 'location_id', 'location_dest_id'] : ['name', 'product_id', 'product_uom_qty', 'location_id', 'location_dest_id'],
    required: protocol === 'json2' ? ['product_id', 'product_uom_qty', 'location_id', 'location_dest_id'] : ['name', 'product_id', 'product_uom_qty', 'location_id', 'location_dest_id'],
  },
});

export function createSimulatedOdoo({ protocol, credentials, ignoreQuantDomain = false, echoRequestInErrors = false, upstreamProse = '' } = {}) {
  const store = { 'sale.order': [], 'stock.picking': [], 'product.product': [], 'stock.quant': [] };
  const requests = [];
  const failures = [];
  let nextId = 100;
  let validateWizard = false;
  const schema = FIELDS(protocol);

  function assertFields(model, vals) {
    const { allowed, required } = schema[model];
    for (const key of Object.keys(vals)) {
      if (!allowed.includes(key)) throw Object.assign(new Error(`Invalid field '${key}' in '${model}'`), { status: 400 });
    }
    for (const key of required) {
      if (!(key in vals)) throw Object.assign(new Error(`Missing required value for the field '${key}' (${model})`), { status: 400 });
    }
  }
  function assertCreate(model, vals) {
    assertFields(model, vals);
    for (const [, , v] of vals.order_line ?? []) assertFields('sale.order.line', v);
    for (const [, , v] of vals.move_ids ?? []) assertFields('stock.move', v);
  }

  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  function match(row, [field, op, value]) {
    const have = row[field];
    if (op === '=') return have === value;
    if (op === 'in') return value.includes(have);
    if (op === 'not in') return !value.includes(have);
    throw new Error(`unsupported domain operator ${op}`);
  }

  function project(row, fields) {
    const out = { id: row.id };
    for (const f of fields ?? Object.keys(row)) {
      if (!(f in row)) continue;
      out[f] = MANY2ONE.has(f) && row[f] !== null ? [row[f], `rec ${row[f]}`] : row[f];
    }
    return out;
  }

  function flatten(model, vals) {
    const row = { id: nextId++, state: 'draft', ...vals };
    delete row.order_line;
    delete row.move_ids;
    if (model === 'sale.order') row.lines = vals.order_line.map((c) => c[2]);
    if (model === 'stock.picking') row.moves = vals.move_ids.map((c) => c[2]);
    return row;
  }

  function execute(model, method, args) {
    const rows = store[model];
    if (!rows) throw Object.assign(new Error(`unknown model ${model}`), { status: 404 });
    if (method === 'search_read') {
      let { domain, fields, limit, offset } = args;
      if (model === 'stock.quant' && ignoreQuantDomain) domain = [];
      let hit = rows.filter((r) => domain.every((t) => match(r, t)));
      hit = hit.slice(offset ?? 0, limit ? (offset ?? 0) + limit : undefined);
      return hit.map((r) => project(r, fields));
    }
    if (method === 'create') {
      const vals = args.vals;
      if (schema[model]) assertCreate(model, vals);
      const key = UNIQUE[model];
      if (key && rows.some((r) => r[key] === vals[key])) {
        throw Object.assign(new Error(`duplicate key value violates unique constraint "${model.replace('.', '_')}_${key}_uniq"`), { status: 400 });
      }
      const row = flatten(model, vals);
      rows.push(row);
      return row.id;
    }
    if (method === 'write') {
      for (const id of args.ids) Object.assign(rows.find((r) => r.id === id), args.vals);
      return true;
    }
    if (method === 'action_cancel') {
      for (const id of args.ids) rows.find((r) => r.id === id).state = 'cancel';
      return true;
    }
    if (method === 'button_validate') {
      // Odoo answers with a wizard action (backorder / immediate transfer) BEFORE _action_done: not an
      // error, and nothing is done yet.
      if (validateWizard) return { type: 'ir.actions.act_window', res_model: 'stock.backorder.confirmation', view_mode: 'form', target: 'new' };
      for (const id of args.ids) rows.find((r) => r.id === id).state = 'done';
      return true;
    }
    throw Object.assign(new Error(`unknown method ${method}`), { status: 404 });
  }

  function maybeFail(model, method) {
    const i = failures.findIndex((f) => f.model === model && f.method === method);
    return i >= 0 ? failures.splice(i, 1)[0] : null;
  }

  function run(model, method, args, bodyText) {
    const failure = maybeFail(model, method);
    if (failure?.mode === 'before-commit') throw Object.assign(new Error('injected failure'), { status: 503 });
    const result = execute(model, method, args);
    // The write committed but the caller never learns it: the partial-write case.
    if (failure?.mode === 'after-commit') throw Object.assign(new Error('injected failure after commit'), { status: 503 });
    return result;
  }

  // `upstreamProse` stands for free text Odoo may quote from its records (names, contacts) in an error.
  const errorText = (err, bodyText) => `${err.message}${upstreamProse ? ` :: ${upstreamProse}` : ''}${echoRequestInErrors ? ` while handling ${bodyText}` : ''}`;

  return {
    store,
    requests,
    seedProduct(sku) {
      const id = nextId++;
      store['product.product'].push({ id, default_code: sku });
      return id;
    },
    seedQuant(productId, locationId, quantity) {
      store['stock.quant'].push({ id: nextId++, product_id: productId, location_id: locationId, quantity });
    },
    failNext(model, method, mode = 'before-commit') {
      failures.push({ model, method, mode });
    },
    setValidateWizard(on) {
      validateWizard = Boolean(on);
    },
    count: (model) => store[model].length,

    async fetchImpl(input, init = {}) {
      const url = new URL(input);
      const bodyText = init.body ?? '';
      const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      requests.push({ method: init.method, path: url.pathname, redirect: init.redirect, headers, bodyText });
      const body = bodyText ? JSON.parse(bodyText) : {};

      const j2 = /^\/json\/2\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (j2) {
        if (protocol !== 'json2') return reply(404, { name: 'werkzeug.exceptions.NotFound', message: 'not found' });
        if (headers.authorization !== `bearer ${credentials.apiKey}`) return reply(401, { name: 'odoo.exceptions.AccessDenied', message: 'Invalid apikey' });
        const [, model, method] = j2.map(decodeURIComponent);
        try {
          const args = method === 'create' ? { vals: body.vals_list[0] } : body;
          const result = run(model, method, args, bodyText);
          return reply(200, method === 'create' ? [result] : result);
        } catch (err) {
          return reply(err.status ?? 500, { name: 'odoo.exceptions.UserError', message: errorText(err, bodyText), arguments: [], debug: '' });
        }
      }

      if (url.pathname === '/jsonrpc') {
        if (protocol !== 'jsonrpc') return reply(404, { name: 'werkzeug.exceptions.NotFound', message: 'not found' });
        const [db, uid, password, model, method, a, kw] = body.params.args;
        if (db !== credentials.db || uid !== credentials.uid || password !== credentials.password) {
          return reply(200, { jsonrpc: '2.0', id: body.id, error: { code: 100, message: 'Odoo Session Expired', data: { name: 'odoo.http.SessionExpiredException', message: errorText(new Error('Access Denied'), bodyText) } } });
        }
        try {
          const args = method === 'search_read' ? { domain: a[0], ...kw } : method === 'create' ? { vals: a[0][0] } : method === 'write' ? { ids: a[0], vals: a[1] } : { ids: a[0] };
          const result = run(model, method, args, bodyText);
          return reply(200, { jsonrpc: '2.0', id: body.id, result: method === 'create' ? [result] : result });
        } catch (err) {
          return reply(200, { jsonrpc: '2.0', id: body.id, error: { code: 200, message: 'Odoo Server Error', data: { name: 'odoo.exceptions.UserError', message: errorText(err, bodyText) } } });
        }
      }
      return reply(404, { message: 'not found' });
    },
  };
}
