// Pure helpers for comparing vendor SKU catalogs against Storefront inventory catalogs.
// Dependency-free, multi-tenant, and secret-safe: bearer tokens are never included in logs or errors.

const DEFAULT_SKU_FIELDS = ['sku', 'SKU', 'vendor_sku', 'vendorSku', 'merchant_sku', 'item_sku', 'product_sku', 'code'];
const WRAPPER_KEYS = ['items', 'products', 'skus', 'variants', 'data', 'rows', 'records'];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Parse RFC 4180 CSV text (handles BOM, CRLF, quoted commas, doubled quotes) into row objects.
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

function unwrapCollection(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    for (const key of WRAPPER_KEYS) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
    if (typeof parsed.sku === 'string' || typeof parsed.SKU === 'string') return [parsed];
    // Support keyed maps like { "SKU-1": { qty: 5 }, "SKU-2": { qty: 0 } }
    const keys = Object.keys(parsed);
    if (keys.length > 0 && keys.every((k) => parsed[k] == null || typeof parsed[k] === 'object' || typeof parsed[k] === 'number')) {
      return keys;
    }
  }
  throw new Error('Unsupported JSON SKU source: expected an array, a wrapped collection (items/products/skus/data), or a SKU-keyed object');
}

/**
 * Extract raw SKU strings from JSON data (parsed object/array or JSON text).
 */
export function extractSkusFromJson(input, { field } = {}) {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  const entries = unwrapCollection(parsed);
  const skus = [];

  for (const entry of entries) {
    if (typeof entry === 'string') {
      skus.push(entry);
      continue;
    }
    if (entry && typeof entry === 'object') {
      const direct = resolveFieldName(entry, field);
      if (typeof direct === 'string' || typeof direct === 'number') {
        skus.push(String(direct));
        continue;
      }
      if (Array.isArray(entry.variants) && !field) {
        for (const variant of entry.variants) {
          const vSku = resolveFieldName(variant);
          if (typeof vSku === 'string' || typeof vSku === 'number') skus.push(String(vSku));
        }
        continue;
      }
      if (field) {
        throw new Error(`Configured field "${field}" not found in JSON record`);
      }
    }
  }
  return skus;
}

/**
 * Extract raw SKU strings from CSV text using an explicit or auto-detected column.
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
    if (!targetHeader && headers.length === 1) targetHeader = headers[0];
    if (!targetHeader) {
      throw new Error(`Could not auto-detect SKU column in CSV (available columns: ${headers.join(', ')}); pass --vendor-field <column>`);
    }
  }

  return rows.map((r) => r[targetHeader]).filter((v) => typeof v === 'string');
}

/**
 * Parse SKUs from text in `json`, `csv`, or `auto` format.
 */
export function parseSkuSource(text, { format = 'auto', field, filename = '' } = {}) {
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

  if (resolvedFormat === 'json') return extractSkusFromJson(text, { field });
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
 * Redact any accidental occurrence of a secret token from an error message.
 */
export function redactSecret(message, secret) {
  const text = String(message ?? '');
  if (!secret) return text;
  return text.split(secret).join('[REDACTED]');
}

/**
 * Fetch all SKUs from a live Storefront `GET /api/apps/v1/inventory` endpoint using cursor pagination.
 * Never logs or echoes the bearer token.
 */
export async function fetchStorefrontInventorySkus({
  storefrontUrl,
  token,
  tenant,
  locationId,
  limit = 100,
  maxPages = 1000,
  fetchImpl = fetch,
}) {
  if (!token || typeof token !== 'string' || token.trim() === '') {
    throw new Error('Live Storefront fetch requires --token or TOT_ACCESS_TOKEN');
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
  let cursor = null;
  let pages = 0;

  while (pages < maxPages) {
    pages++;
    const reqUrl = new URL(parsedBase.origin);
    reqUrl.pathname = endpointPath;
    reqUrl.searchParams.set('limit', String(limit));
    if (locationId) reqUrl.searchParams.set('locationId', locationId);
    if (cursor) reqUrl.searchParams.set('cursor', cursor);

    let res;
    try {
      res = await fetchImpl(reqUrl.toString(), {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        redirect: 'error',
      });
    } catch (err) {
      throw new Error(`Storefront inventory request failed: ${redactSecret(err?.message ?? 'network error', token)}`);
    }

    if (!res.ok) {
      throw new Error(`Storefront inventory request failed with HTTP ${res.status}`);
    }

    let body;
    try {
      body = await res.json();
    } catch {
      throw new Error('Storefront inventory response was not valid JSON');
    }

    const items = Array.isArray(body?.items) ? body.items : Array.isArray(body) ? body : [];
    for (const item of items) {
      if (typeof item === 'string') skus.push(item);
      else if (item && typeof item.sku === 'string') skus.push(item.sku);
    }

    const next = typeof body?.nextCursor === 'string' && body.nextCursor.length > 0 ? body.nextCursor : null;
    if (!next || next === cursor) break;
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
