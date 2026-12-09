// Pure helpers for comparing vendor SKU catalogs against Storefront inventory catalogs.
// Dependency-free, multi-tenant, and secret-safe: bearer tokens are never included in logs or errors.

const DEFAULT_SKU_FIELDS = ['sku', 'SKU', 'vendor_sku', 'vendorSku', 'merchant_sku', 'item_sku', 'product_sku', 'code'];
const WRAPPER_KEYS = ['items', 'products', 'skus', 'variants', 'data', 'rows', 'records'];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
export const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * Parse RFC 4180 CSV text (handles BOM, CRLF, quoted commas, doubled quotes) into row objects.
 * Rejects duplicate headers (case-insensitive) fail-closed.
 * Returns `{ headers, rows }`.
 */
export function parseCsv(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++;
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    throw new Error('Malformed CSV: unterminated quoted field');
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  const nonEmpty = records.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };

  const headers = nonEmpty[0].map((h) => h.trim());
  const seenHeaders = new Set();
  for (const h of headers) {
    const normalized = h.toLowerCase();
    if (seenHeaders.has(normalized)) {
      throw new Error(`Malformed CSV: duplicate column header "${h}"`);
    }
    seenHeaders.add(normalized);
  }

  const rows = nonEmpty.slice(1).map((cells) => {
    const obj = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = cells[i] ?? '';
    }
    return obj;
  });
  return { headers, rows };
}

function readFieldPath(record, fieldPath) {
  if (record == null || typeof record !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(record, fieldPath)) return record[fieldPath];
  const parts = fieldPath.split('.');
  let current = record;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

function resolveFieldName(record, explicitField) {
  if (explicitField) {
    if (record != null && typeof record === 'object') {
      const exact = readFieldPath(record, explicitField);
      if (exact !== undefined) return exact;
      const lower = explicitField.toLowerCase();
      for (const key of Object.keys(record)) {
        if (key.toLowerCase() === lower) return record[key];
      }
    }
    return undefined;
  }
  for (const candidate of DEFAULT_SKU_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(record, candidate)) return record[candidate];
  }
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === 'sku') return record[key];
  }
  return undefined;
}

function unwrapCollection(parsed, { allowPartial = false } = {}) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    if (!allowPartial && typeof parsed.nextCursor === 'string' && parsed.nextCursor.trim().length > 0) {
      throw new Error(
        'Storefront inventory snapshot is truncated (non-null nextCursor); capture all pages or pass --allow-partial',
      );
    }
    for (const key of WRAPPER_KEYS) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
  }
  throw new Error(
    'Unsupported JSON SKU source: expected an array of strings/objects or a wrapped collection (items/products/skus/variants/data/rows/records)',
  );
}

/**
 * Extract raw SKU strings from JSON data (parsed object/array or JSON text).
 * Rejects non-string SKU values fail-closed.
 */
export function extractSkusFromJson(input, { field, allowPartial = false } = {}) {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  const entries = unwrapCollection(parsed, { allowPartial });
  const skus = [];

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (typeof entry === 'string') {
      skus.push(entry);
      continue;
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const direct = resolveFieldName(entry, field);
      if (direct !== undefined) {
        if (typeof direct !== 'string') {
          throw new Error(`Invalid non-string SKU value at index ${idx}`);
        }
        skus.push(direct);
        continue;
      }
      if (Array.isArray(entry.variants) && !field) {
        for (const variant of entry.variants) {
          const vSku = resolveFieldName(variant);
          if (vSku !== undefined) {
            if (typeof vSku !== 'string') {
              throw new Error(`Invalid non-string variant SKU value at index ${idx}`);
            }
            skus.push(vSku);
          }
        }
        continue;
      }
      throw new Error(
        field
          ? `Configured field "${field}" not found in JSON record at index ${idx}`
          : `No SKU field found in JSON record at index ${idx}`,
      );
    }
    throw new Error(`Unsupported JSON entry at index ${idx}: expected a string SKU or object record`);
  }
  return skus;
}

/**
 * Extract raw SKU strings from CSV text using an explicit or standard SKU column.
 * Fails closed when no matching SKU column header is present (never guesses an arbitrary single column).
 */
export function extractSkusFromCsv(text, { field } = {}) {
  const { headers, rows } = parseCsv(text);
  if (headers.length === 0) return [];

  let targetHeader = null;
  if (field) {
    targetHeader = headers.find((h) => h === field) ?? headers.find((h) => h.toLowerCase() === field.toLowerCase()) ?? null;
    if (!targetHeader) {
      throw new Error(`CSV column "${field}" not found (available columns: ${headers.join(', ')})`);
    }
  } else {
    for (const candidate of DEFAULT_SKU_FIELDS) {
      const found = headers.find((h) => h.toLowerCase() === candidate.toLowerCase());
      if (found) {
        targetHeader = found;
        break;
      }
    }
    if (!targetHeader) {
      throw new Error(`Could not find a SKU column in CSV (available columns: ${headers.join(', ')}); pass --vendor-field <column>`);
    }
  }

  return rows.map((r) => r[targetHeader]).filter((v) => typeof v === 'string');
}

/**
 * Parse SKUs from text in `json`, `csv`, or `auto` format.
 */
export function parseSkuSource(text, { format = 'auto', field, filename = '', allowPartial = false } = {}) {
  const resolvedFormat =
    format !== 'auto'
      ? format
      : filename.toLowerCase().endsWith('.csv')
        ? 'csv'
        : filename.toLowerCase().endsWith('.json')
          ? 'json'
          : /^\s*[\[{]/.test(text)
            ? 'json'
            : 'csv';

  if (resolvedFormat === 'json') return extractSkusFromJson(text, { field, allowPartial });
  if (resolvedFormat === 'csv') return extractSkusFromCsv(text, { field });
  throw new Error(`Unsupported format "${format}": expected auto, json, or csv`);
}

function indexSkus(rawList, { trim = true, caseInsensitive = false } = {}) {
  const map = new Map(); // normalizedKey -> first display value
  const duplicates = new Set();
  let emptySkipped = 0;

  for (const raw of rawList) {
    if (raw == null) {
      emptySkipped++;
      continue;
    }
    const display = trim ? String(raw).trim() : String(raw);
    if (display.length === 0) {
      emptySkipped++;
      continue;
    }
    const key = caseInsensitive ? display.toLowerCase() : display;
    if (map.has(key)) {
      duplicates.add(map.get(key));
    } else {
      map.set(key, display);
    }
  }

  return { map, duplicates: [...duplicates].sort(), emptySkipped };
}

/**
 * Compare vendor SKUs against Storefront catalog SKUs.
 */
export function diffSkus(vendorRaw, storefrontRaw, { trim = true, caseInsensitive = false } = {}) {
  const vendor = indexSkus(vendorRaw, { trim, caseInsensitive });
  const storefront = indexSkus(storefrontRaw, { trim, caseInsensitive });

  const matched = [];
  const vendorOnly = [];
  const storefrontOnly = [];

  for (const [key, display] of vendor.map.entries()) {
    if (storefront.map.has(key)) matched.push(storefront.map.get(key));
    else vendorOnly.push(display);
  }
  for (const [key, display] of storefront.map.entries()) {
    if (!vendor.map.has(key)) storefrontOnly.push(display);
  }

  matched.sort();
  vendorOnly.sort();
  storefrontOnly.sort();

  return {
    matchedCount: matched.length,
    vendorCount: vendor.map.size,
    storefrontCount: storefront.map.size,
    vendorOnlyCount: vendorOnly.length,
    storefrontOnlyCount: storefrontOnly.length,
    vendorDuplicates: vendor.duplicates,
    storefrontDuplicates: storefront.duplicates,
    vendorOnly,
    storefrontOnly,
    normalization: { trim, caseInsensitive },
  };
}

/**
 * Validate Storefront base URL (https:// required; http:// permitted only for explicit loopback hosts).
 */
export function validateStorefrontUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid --storefront-url: must be a valid URL');
  }
  if (url.username || url.password) {
    throw new Error('Invalid --storefront-url: URL userinfo credentials are forbidden');
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(host)) {
      throw new Error('Invalid --storefront-url: https:// is required for non-loopback hosts');
    }
  } else if (url.protocol !== 'https:') {
    throw new Error('Invalid --storefront-url: protocol must be https:// (or http:// on loopback)');
  }
  return url;
}

/**
 * Redact any accidental occurrence of one or more secret strings from text.
 */
export function redactSecret(message, secrets) {
  let text = String(message ?? '');
  const list = Array.isArray(secrets) ? secrets : [secrets];
  for (const secret of list) {
    if (typeof secret === 'string' && secret.length > 0) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  return text;
}

async function readTextWithAbort(res, signal) {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Request timed out');
  }
  let onAbort;
  try {
    return await Promise.race([
      res.text(),
      new Promise((_, reject) => {
        onAbort = () => reject(signal.reason ?? new Error('Request timed out'));
        signal?.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort && signal) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Fetch all SKUs from a live Storefront `GET /api/apps/v1/inventory` endpoint using cursor pagination.
 * Enforces `AbortSignal.timeout(timeoutMs)` across both the request and body read, fails closed on
 * redirects, malformed payloads (missing `items` array), repeated cursors, or page-cap truncation,
 * and never logs or echoes the bearer token.
 */
export async function fetchStorefrontInventorySkus({
  storefrontUrl,
  token,
  tenant,
  locationId,
  limit = 100,
  maxPages = 1000,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}) {
  if (!token || typeof token !== 'string' || token.trim() === '') {
    throw new Error('Live Storefront fetch requires --token or TOT_ACCESS_TOKEN');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive safe integer');
  }
  if (!Number.isSafeInteger(maxPages) || maxPages <= 0) {
    throw new RangeError('maxPages must be a positive safe integer');
  }
  const parsedBase = validateStorefrontUrl(storefrontUrl);
  const basePath = parsedBase.pathname.replace(/\/+$/, '');
  let endpointPath;
  if (basePath.endsWith('/api/apps/v1/inventory')) {
    endpointPath = basePath;
  } else if (basePath.endsWith('/api/apps/v1')) {
    endpointPath = `${basePath}/inventory`;
  } else if (tenant) {
    endpointPath = `${basePath}/${encodeURIComponent(tenant)}/api/apps/v1/inventory`;
  } else {
    endpointPath = `${basePath}/api/apps/v1/inventory`;
  }

  const skus = [];
  const seenCursors = new Set();
  let cursor = null;
  let pages = 0;

  while (true) {
    pages++;
    const reqUrl = new URL(parsedBase.origin);
    reqUrl.pathname = endpointPath;
    reqUrl.searchParams.set('limit', String(limit));
    if (locationId) reqUrl.searchParams.set('locationId', locationId);
    if (cursor) reqUrl.searchParams.set('cursor', cursor);

    const signal = AbortSignal.timeout(timeoutMs);
    let res;
    let rawBody;
    try {
      res = await fetchImpl(reqUrl.toString(), {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        redirect: 'error',
        signal,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new Error(`Storefront inventory request refused redirect (HTTP ${res.status})`);
      }
      if (!res.ok) {
        throw new Error(`Storefront inventory request failed with HTTP ${res.status}`);
      }
      rawBody = await readTextWithAbort(res, signal);
    } catch (err) {
      if (err?.message?.startsWith('Storefront inventory request ')) throw err;
      throw new Error(`Storefront inventory request failed: ${redactSecret(err?.message ?? 'network error', token)}`);
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new Error('Storefront inventory response was not valid JSON');
    }

    if (!body || typeof body !== 'object' || !Array.isArray(body.items)) {
      throw new Error('Storefront inventory response missing required items array');
    }

    for (let idx = 0; idx < body.items.length; idx++) {
      const item = body.items[idx];
      if (!item || typeof item !== 'object' || typeof item.sku !== 'string') {
        throw new Error(`Storefront inventory response item at index ${idx} missing string sku`);
      }
      skus.push(item.sku);
    }

    const next = typeof body.nextCursor === 'string' && body.nextCursor.length > 0 ? body.nextCursor : null;
    if (!next) break;
    if (seenCursors.has(next) || next === cursor) {
      throw new Error('Storefront inventory pagination failed closed: repeated nextCursor detected');
    }
    if (pages >= maxPages) {
      throw new Error(`Storefront inventory pagination truncated at maxPages=${maxPages} with remaining nextCursor`);
    }
    seenCursors.add(next);
    cursor = next;
  }

  return skus;
}

/**
 * Format a SKU diff result for human-readable terminal output.
 */
export function formatHumanReport(result) {
  const lines = [
    'Unmatched SKU Diff Summary',
    `  Matched SKUs:         ${result.matchedCount}`,
    `  Vendor SKUs (unique): ${result.vendorCount}`,
    `  Storefront SKUs:      ${result.storefrontCount}`,
    `  Vendor-only SKUs:     ${result.vendorOnlyCount}`,
    `  Storefront-only SKUs: ${result.storefrontOnlyCount}`,
    `  Normalization:        trim=${result.normalization.trim}, caseInsensitive=${result.normalization.caseInsensitive}`,
  ];

  if (result.vendorDuplicates.length > 0) {
    lines.push(`  Vendor duplicates (${result.vendorDuplicates.length}): ${result.vendorDuplicates.join(', ')}`);
  }
  if (result.storefrontDuplicates.length > 0) {
    lines.push(`  Storefront duplicates (${result.storefrontDuplicates.length}): ${result.storefrontDuplicates.join(', ')}`);
  }

  lines.push('');
  lines.push(`Vendor-only SKUs (${result.vendorOnly.length}):`);
  if (result.vendorOnly.length === 0) lines.push('  (none)');
  else for (const sku of result.vendorOnly) lines.push(`  - ${sku}`);

  lines.push('');
  lines.push(`Storefront-only SKUs (${result.storefrontOnly.length}):`);
  if (result.storefrontOnly.length === 0) lines.push('  (none)');
  else for (const sku of result.storefrontOnly) lines.push(`  - ${sku}`);

  return `${lines.join('\n')}\n`;
}
