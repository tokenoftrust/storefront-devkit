// Odoo transport with ONE explicitly pinned protocol per install:
//   json2    Odoo 19  POST {base}/json/2/{model}/{method}  (Authorization: bearer <API key>)
//   jsonrpc  Odoo 18  POST {base}/jsonrpc  (service "object", method "execute_kw": db, uid, password)
// There is no automatic downgrade: a failure on the pinned protocol is an error, never a retry on the
// other one (a silent downgrade would send a different credential shape to a different endpoint).
//
// Every request: https only (config guard), redirect:"manual" with any 3xx refused, hostname resolved
// through the injected DNS adapter to public addresses only, connection made to the checked address.
// Every error that leaves this module has passed through the redactor and carries no request body.
import { BridgeError } from './errors.mjs';
import { resolvePinned } from './ssrf.mjs';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const UNIQUE_VIOLATION = /duplicate key|unique constraint|uniqueviolation|already exists/i;

/** True when an error from the client means "a record with this unique key already exists". */
export const isUniqueViolation = (err) => err instanceof BridgeError && err.code === 'odoo_unique_violation';

/**
 * @param {object} options
 * @param {string} options.baseUrl normalised, SSRF-checked Odoo base URL
 * @param {'json2'|'jsonrpc'} options.protocol
 * @param {object} options.credentials json2: { apiKey, db? }  jsonrpc: { db, uid, password }
 * @param {object} options.dns `{ mode: 'platform-egress-filtered' }` or `{ resolve, fetchPinned }`
 * @param {typeof fetch} options.fetchImpl
 * @param {ReturnType<import('./redact.mjs').createRedactor>} options.redactor
 */
export function createOdooClient({ baseUrl, protocol, credentials, dns, fetchImpl, redactor, timeoutMs = 15_000 }) {
  let rpcId = 0;

  async function post(path, body, extraHeaders = {}) {
    const url = new URL(`${baseUrl}${path}`);
    const init = {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...extraHeaders },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    };
    let res;
    try {
      const bareHost = url.hostname.startsWith('[') ? null : url.hostname;
      const pin = bareHost ? await resolvePinned(bareHost, dns) : null;
      res = pin ? await dns.fetchPinned(url.href, init, { ...pin, hostname: bareHost }) : await fetchImpl(url.href, init);
    } catch (err) {
      throw redactor.error(err, 'odoo_unreachable');
    }
    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
      throw new BridgeError('redirect_refused', `status ${res.status}`);
    }
    let raw;
    try {
      raw = await res.text();
    } catch (err) {
      throw redactor.error(err, 'odoo_unreachable');
    }
    if (raw.length > MAX_RESPONSE_BYTES) throw new BridgeError('odoo_response_too_large');
    let json = null;
    try {
      json = raw === '' ? null : JSON.parse(raw);
    } catch {
      if (res.ok) throw new BridgeError('odoo_malformed_response');
    }
    return { status: res.status, ok: res.ok, json, raw };
  }

  function failure(status, json, raw) {
    // The upstream text is read ONLY to classify a unique-key violation. It never reaches the error:
    // Odoo prose can quote record data (names, contacts), so the message is a stable local diagnostic.
    const detail = json?.error?.data?.message ?? json?.error?.message ?? json?.message ?? raw ?? '';
    const unique = UNIQUE_VIOLATION.test(String(detail));
    const code = unique ? 'odoo_unique_violation' : status ? `odoo_http_${status}` : 'odoo_rpc_error';
    const rpcCode = Number.isSafeInteger(json?.error?.code) ? json.error.code : null;
    return new BridgeError(code, status ? `http ${status}` : `rpc code ${rpcCode ?? 'unknown'}`);
  }

  async function json2(model, method, body) {
    const headers = { authorization: `bearer ${credentials.apiKey}` };
    if (credentials.db) headers['x-odoo-database'] = credentials.db;
    const r = await post(`/json/2/${encodeURIComponent(model)}/${encodeURIComponent(method)}`, body, headers);
    if (!r.ok) throw failure(r.status, r.json, r.raw);
    return r.json;
  }

  async function jsonrpc(model, method, args, kwargs = {}) {
    const r = await post('/jsonrpc', {
      jsonrpc: '2.0',
      method: 'call',
      id: ++rpcId,
      params: { service: 'object', method: 'execute_kw', args: [credentials.db, credentials.uid, credentials.password, model, method, args, kwargs] },
    });
    if (!r.ok) throw failure(r.status, r.json, r.raw);
    if (r.json?.error) throw failure(0, r.json, r.raw);
    return r.json?.result;
  }

  const ops = {
    json2: {
      searchRead: (model, domain, fields, { limit, offset } = {}) =>
        json2(model, 'search_read', { domain, fields, ...(limit ? { limit } : {}), ...(offset ? { offset } : {}) }),
      create: async (model, vals) => (await json2(model, 'create', { vals_list: [vals] }))?.[0],
      write: (model, ids, vals) => json2(model, 'write', { ids, vals }),
      call: (model, method, ids) => json2(model, method, { ids }),
    },
    jsonrpc: {
      searchRead: (model, domain, fields, { limit, offset } = {}) =>
        jsonrpc(model, 'search_read', [domain], { fields, ...(limit ? { limit } : {}), ...(offset ? { offset } : {}) }),
      create: async (model, vals) => (await jsonrpc(model, 'create', [[vals]]))?.[0],
      write: (model, ids, vals) => jsonrpc(model, 'write', [ids, vals]),
      call: (model, method, ids) => jsonrpc(model, method, [ids]),
    },
  }[protocol];
  if (!ops) throw new BridgeError('config_invalid', 'odooProtocol must be "json2" or "jsonrpc"');

  return { protocol, ...ops };
}
