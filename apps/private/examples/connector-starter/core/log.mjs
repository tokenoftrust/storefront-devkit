// One JSON line per event. Recipient fields are redacted by key, so a ship-to
// address can never reach the console or a log file by accident.
import { safeCode } from '../vendor/connector-kit/index.js';

const PII_KEYS = new Set(['name', 'company', 'line1', 'line2', 'city', 'region', 'postalcode', 'country', 'email', 'phone', 'shipto', 'recipient', 'address', 'identifier']);
const SECRET_KEYS = /secret|token|authorization|password|apikey|api_key/i;

function scrub(value, depth = 0) {
  // Stop traversal without returning unsanitized descendants (also bounds cycles).
  if (depth > 6) return '[truncated]';
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  const out = Object.create(null);
  for (const [k, v] of Object.entries(value)) {
    if (PII_KEYS.has(k.toLowerCase())) out[k] = '[redacted]';
    else if (SECRET_KEYS.test(k)) out[k] = '[secret]';
    else out[k] = scrub(v, depth + 1);
  }
  return out;
}

export function log(event, fields = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...scrub(fields) }));
}

export function logError(event, err, fields = {}) {
  // Remote exception prose, causes and stacks can contain recipient data or secrets.
  log(event, { ...fields, error: { code: safeCode(err?.code ?? 'error'), status: err?.status, requestId: err?.requestId } });
}
