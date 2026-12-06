// Credential redaction for every string or object that can leave the bridge (logs, thrown errors).
//
// Two layers: (1) exact-value replacement of every configured secret (Odoo API key, database,
// login password, Storefront private key material) in plain, JSON-escaped and URL-encoded form;
// (2) structural patterns that remove credentials even when their value is not known here, notably
// the JSON-RPC `execute_kw` request body `{"params":{"service":"object","args":[db, uid, password, ...]}}`
// that Odoo or an intermediary may echo back inside an error.
import { BridgeError } from './errors.mjs';

const MASK = '[REDACTED]';
const SENSITIVE_KEY = /^(?:password|passwd|pwd|api[_-]?key|apikey|access[_-]?token|token|secret|private[_-]?key|privatekey|db|database|uid|login|authorization|d)$/i;

const STRUCTURAL = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, MASK],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, `Bearer ${MASK}`],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, MASK],
  // execute_kw: args begin with database, user id, password (in any serialisation of the call).
  [/("args"\s*:\s*\[\s*)"(?:[^"\\]|\\.)*"\s*,\s*-?\d+\s*,\s*"(?:[^"\\]|\\.)*"/g, `$1"${MASK}","${MASK}","${MASK}"`],
  [/("(?:password|passwd|pwd|api[_-]?key|apikey|access[_-]?token|token|secret|private[_-]?key|privateKey|db|database|uid|login)"\s*:\s*)(?:"(?:[^"\\]|\\.)*"|-?\d+)/gi, `$1"${MASK}"`],
  [/(\b(?:password|passwd|pwd|api[_-]?key|access[_-]?token|token|secret|db|uid|login)=)[^&\s"']+/gi, `$1${MASK}`],
];

function secretStrings(secrets) {
  const out = new Set();
  for (const s of secrets) {
    if (typeof s !== 'string' || s.length < 3) continue; // very short values would shred unrelated text
    out.add(s);
    out.add(JSON.stringify(s).slice(1, -1));
    out.add(encodeURIComponent(s));
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/**
 * @param {Array<string|undefined|null>} secrets exact secret values to mask wherever they appear
 */
export function createRedactor(secrets = []) {
  const exact = secretStrings(secrets);

  function text(input) {
    let out = String(input);
    for (const s of exact) out = out.split(s).join(MASK);
    for (const [pattern, replacement] of STRUCTURAL) out = out.replace(pattern, replacement);
    return out;
  }

  function value(input, depth = 0) {
    if (typeof input === 'string') return text(input);
    if (input === null || typeof input !== 'object' || depth > 8) return input;
    if (Array.isArray(input)) return input.map((v) => value(v, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(input)) out[k] = SENSITIVE_KEY.test(k) ? MASK : value(v, depth + 1);
    return out;
  }

  /**
   * A fresh error with a stable local diagnostic: no `cause`, no upstream stack or body. A BridgeError's
   * own (locally authored) message is kept, redacted. Anything else is reduced to its class name, because
   * foreign messages can quote request bodies or upstream record data.
   */
  function error(err, fallbackCode = 'upstream_error') {
    if (err instanceof BridgeError) return new BridgeError(err.code, text(err.message.slice(err.code.length + 2)));
    const name = typeof err?.name === 'string' && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
    return new BridgeError(fallbackCode, `unexpected ${name}`);
  }

  return { text, value, error, MASK };
}

/** Secret values to mask for one bridge config (never logged; used only as redaction inputs). */
export function collectSecrets({ odooCredentials = {}, storefrontClientAuth = {} } = {}) {
  const out = [];
  for (const key of ['apiKey', 'password', 'db', 'login']) {
    if (typeof odooCredentials[key] === 'string') out.push(odooCredentials[key]);
  }
  if (odooCredentials.uid !== undefined) out.push(String(odooCredentials.uid).length >= 3 ? String(odooCredentials.uid) : null);
  const pk = storefrontClientAuth.privateKey;
  if (typeof pk === 'string') out.push(pk);
  else if (pk && typeof pk === 'object') {
    for (const key of ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k']) if (typeof pk[key] === 'string') out.push(pk[key]);
  }
  if (typeof storefrontClientAuth.clientSecret === 'string') out.push(storefrontClientAuth.clientSecret);
  return out;
}
