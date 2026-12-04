// One JSON line per event. Recipient fields are redacted by key, so a ship-to
// address can never reach the console or a log file by accident.
import { safeCode } from '../vendor/connector-kit/index.js';

// Match normalized key families conservatively, including compound personal names.
const PII_KEYS = /email|phone|identifier|shipto|recipient|address|postal|name$|company|line[12]|city|region|country|zip|street|^dob$|birth|^ip$/i;
const SECRET_KEYS = /secret|token|authorization|password|privatekey|cookie|bearer|apikey|credential|sessionid|accesskey/i;

function scrub(value, depth = 0) {
  // Stop traversal without returning unsanitized descendants (also bounds cycles).
  if (depth > 6) return '[truncated]';
  if (typeof value === 'function' || typeof value === 'bigint') return undefined;
  if (value === null || typeof value !== 'object') return value;
  // Copy only own data properties. Accessors, toJSON and overridden array methods
  // must never execute during logging, nor may inherited hooks survive the copy.
  const out = Array.isArray(value) ? Object.setPrototypeOf([], null) : Object.create(null);
  for (const [k, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (k === 'toJSON' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) continue;
    const normalizedKey = k.replace(/[_-]/g, '');
    if (PII_KEYS.test(normalizedKey)) out[k] = '[redacted]';
    else if (SECRET_KEYS.test(normalizedKey)) out[k] = '[secret]';
    else out[k] = scrub(descriptor.value, depth + 1);
  }
  return out;
}

export function log(event, fields = {}) {
  console.log(JSON.stringify({ __proto__: null, at: new Date().toISOString(), event: scrub(event), ...scrub(fields) }));
}

const ownValue = (value, key) => value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;

export function logError(event, err, fields = {}) {
  // Remote exception prose, causes and stacks can contain recipient data or secrets.
  log(event, { ...scrub(fields), error: { code: safeCode(ownValue(err, 'code') ?? 'error'), status: ownValue(err, 'status'), requestId: ownValue(err, 'requestId') } });
}
