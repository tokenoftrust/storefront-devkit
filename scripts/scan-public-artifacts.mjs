#!/usr/bin/env node
/** Public export boundary. Only path, line and closed reason codes leave this scanner.
 * No broad domain allowlist: protocol exceptions require a specific document and AST path.
 * YAML is deliberately restricted to the data-only subset used by the canonical contracts;
 * unsupported syntax (including arbitrary aliases/tags) refuses the scan instead of bypassing it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTRACT = 'apps/private/contract/';
const RECIPES = ['marketing-esp-sync', 'accounting-gl-close', 'affiliate-s2s-postback', 'bi-warehouse-export'];
const CONNECTOR_RECIPES = ['dropship-multi-supplier', 'fulfillment-label-station', 'inventory-sync-wms'];
const EXTRA_VENDORED_RECIPES = ['accounting-erp-sync', 'odoo-erp-bridge', 'pos-inventory-sync'];
const VENDORED_EXAMPLES = ['connector-starter', 'inventory-fulfillment-e2e'];
const HOSTING = 'apps/private/hosting';
const EXAMPLES = 'apps/private/examples';
const CONNECTOR_KIT_SRC = 'packages/connector-kit/src';
const VENDORED_APP_ROOTS = [
  ...RECIPES.map(n => `apps/private/recipes/${n}`),
  ...CONNECTOR_RECIPES.map(n => `apps/private/recipes/${n}`),
  ...EXTRA_VENDORED_RECIPES.map(n => `apps/private/recipes/${n}`),
  ...VENDORED_EXAMPLES.map(n => `${EXAMPLES}/${n}`),
];
export const REQUIRED_DIRECTORIES = [
  CONTRACT.slice(0, -1),
  HOSTING,
  EXAMPLES,
  CONNECTOR_KIT_SRC,
  ...RECIPES.map(n => `apps/private/recipes/${n}`),
  ...CONNECTOR_RECIPES.map(n => `apps/private/recipes/${n}`),
  ...EXTRA_VENDORED_RECIPES.map(n => `apps/private/recipes/${n}/vendor/connector-kit`),
];
export const REQUIRED_FILES = [
  'manifest.json', 'llms.txt', 'apps/private/README.md', 'tools/sku-diff.mjs', 'tools/lib/sku-diff.mjs',
  `${HOSTING}/README.md`, `${HOSTING}/index.json`,
  `${CONNECTOR_KIT_SRC}/index.js`, `${CONNECTOR_KIT_SRC}/hosted-worker/index.js`,
  ...EXTRA_VENDORED_RECIPES.map(n => `apps/private/recipes/${n}/vendor/connector-kit/hosted-worker/index.js`),
  `${EXAMPLES}/inventory-fulfillment-e2e/index.mjs`,
  `${EXAMPLES}/inventory-fulfillment-e2e/test/inventory-fulfillment-e2e.test.mjs`,
  ...CONNECTOR_RECIPES.flatMap(n => ['README.md', 'tot-app.json', 'meta.json', 'PIN.json', 'index.mjs'].map(f => `apps/private/recipes/${n}/${f}`)),
  ...['tot-app.schema.json', 'scopes.json', 'forbidden-scopes.json', 'error-codes.json', 'openapi.yaml', 'asyncapi.yaml'].map(n => CONTRACT + n),
  ...['attributions', 'catalog_products', 'compliance_audit_events', 'inventory_movements', 'order_lines', 'orders_financial', 'purchase_orders', 'refunds', 'settlements', 'stocktakes'].map(n => `${CONTRACT}export-schemas/${n}.schema.json`),
  ...RECIPES.flatMap(n => ['README.md', 'package.json', 'tot-app.json', 'meta.json', 'index.mjs', 'runtime.mjs', 'demo.mjs', 'fixtures/scenario.json', 'test/support/demo.mjs', 'test/flow.test.mjs', 'test/security.test.mjs', ...['api.js', 'auth.js', 'encoding.js', 'errors.js', 'http-signature.js', 'index.d.ts', 'index.js', 'metadata.js', 'rate-limit.js', 'retry.js', 'structured-fields.js', 'webhook.js'].map(f => `vendor/connector-kit/${f}`)].map(f => `apps/private/recipes/${n}/${f}`)),
];
const fail = () => { throw new Error('PARSE_FAILURE'); };

// Retain source offsets for exact diagnostics and to ensure a same-line allowed value
// never exempts an adjacent example, key, comment, or credential.
class Flow {
  constructor(text, base, json, leaves) { Object.assign(this, { text, base, json, leaves, i: 0 }); }
  ws() { while (/\s/.test(this.text[this.i] || '') && this.i < this.text.length) this.i++; }
  quoted() {
    const start = this.i, quote = this.text[this.i++]; let out = '';
    while (this.i < this.text.length) {
      const c = this.text[this.i++];
      if (c === quote) {
        if (!this.json && quote === "'" && this.text[this.i] === "'") { this.i++; out += "'"; continue; }
        return quote === '"' ? JSON.parse(this.text.slice(start, this.i)) : out;
      }
      if (c === '\\' && quote === '"') { out += c + this.text[this.i++]; } else out += c;
    }
    fail();
  }
  value(keys) {
    this.ws(); const start = this.i, c = this.text[this.i];
    if (c === '{' || c === '[') {
      this.i++; this.ws(); const object = c === '{', end = object ? '}' : ']', seen = new Set(); let index = 0;
      while (this.text[this.i] !== end) {
        if (this.i >= this.text.length) fail();
        let key = index++;
        if (object) {
          this.ws(); const kstart = this.i;
          if (this.text[this.i] === '"' || (!this.json && this.text[this.i] === "'")) key = this.quoted();
          else { if (this.json) fail(); const m = /^[^:{},\[\]]+/.exec(this.text.slice(this.i)); if (!m) fail(); key = m[0].trim(); this.i += m[0].length; }
          if (seen.has(key)) fail(); seen.add(key);
          this.leaves.push({ value: key, keys: [...keys, '$key'], start: this.base + kstart, end: this.base + this.i, key: true });
          this.ws(); if (!this.json && /[,}]/.test(this.text[this.i] || '')) { if (this.text[this.i] === ',') { this.i++; this.ws(); } continue; } if (this.text[this.i++] !== ':') fail();
        }
        this.value([...keys, key]); this.ws();
        if (this.text[this.i] === end) break;
        if (this.text[this.i++] !== ',') fail(); this.ws();
        if (this.json && this.text[this.i] === end) fail();
      }
      if (this.text[this.i++] !== end) fail(); return;
    }
    let value;
    if (c === '"' || (!this.json && c === "'")) value = this.quoted();
    else {
      const m = (this.json ? /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/ : /^[^,\]}]+/).exec(this.text.slice(this.i));
      if (!m) fail(); value = m[0].trim(); this.i += m[0].length;
      if (!this.json && /^[&*!]|^<<\s*:/.test(value)) fail();
    }
    this.leaves.push({ value: String(value), keys, start: this.base + start, end: this.base + this.i });
  }
  parse(keys) { this.value(keys); this.ws(); if (this.i !== this.text.length) fail(); }
}

function parseYaml(text) {
  const leaves = [], lines = [], anchors = new Set(); let offset = 0;
  for (const raw of text.split('\n')) { lines.push({ raw, offset, indent: raw.search(/\S|$/) }); offset += raw.length + 1; }
  let cursor = 0;
  const skip = () => { while (cursor < lines.length && /^\s*(?:#.*)?$/.test(lines[cursor].raw)) cursor++; };
  function scalar(raw, base, keys) {
    // Find YAML comments outside quoted strings; comments remain scanned separately.
    let quote = null, end = raw.length;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (quote) { if (c === '\\' && quote === '"') i++; else if (c === quote) { if (quote === "'" && raw[i + 1] === "'") i++; else quote = null; } }
      else if ((c === '"' || c === "'") && (i === 0 || /[\s:[,{]/.test(raw[i - 1]))) quote = c;
      else if (c === '#' && (i === 0 || /\s/.test(raw[i - 1]))) { end = i; break; }
    }
    raw = raw.slice(0, end).trimEnd();
    if (/^[\[{"']/.test(raw)) new Flow(raw, base, false, leaves).parse(keys);
    else {
      if (!raw || /^[&*!]|^<<\s*:/.test(raw) || /:\s/.test(raw)) fail();
      leaves.push({ value: raw, keys, start: base, end: base + raw.length });
    }
  }
  function block(indent, keys, inheritedSeen = new Set()) {
    skip();
    if (/^[\[{]/.test(lines[cursor]?.raw.slice(indent) || '')) { const line = lines[cursor++]; scalar(line.raw.slice(indent), line.offset + indent, keys); return; }
    const sequence = lines[cursor]?.raw.slice(indent).startsWith('- '), seen = inheritedSeen; let index = 0;
    while (cursor < lines.length) {
      skip(); if (cursor >= lines.length || lines[cursor].indent < indent) return;
      const line = lines[cursor]; if (line.indent !== indent || line.raw.includes('\t')) fail();
      let body = line.raw.slice(indent), base = line.offset + indent, itemKeys = keys;
      if (sequence) {
        if (!body.startsWith('- ')) fail(); body = body.slice(2); base += 2; itemKeys = [...keys, index++];
      } else if (body.startsWith('- ')) fail();
      const match = /^[\[{]/.test(body) ? null : /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^:]+?):(?:\s+|$)(.*)$/.exec(body);
      cursor++;
      if (match) {
        const keyRaw = match[1].trim(), key = keyRaw.startsWith('"') ? JSON.parse(keyRaw) : keyRaw.startsWith("'") ? keyRaw.slice(1, -1).replaceAll("''", "'") : keyRaw;
        if (key === '<<' || /^[&*!]/.test(key) || (!sequence && seen.has(key))) fail(); seen.add(key);
        leaves.push({ value: key, keys: [...itemKeys, '$key'], start: base, end: base + match[1].length, key: true });
        const nextKeys = [...itemKeys, key], rest = match[2], restBase = base + body.length - rest.length;
        if (/^[>|][+-]?[1-9]?(?:\s+#.*)?$/.test(rest)) {
          const startLine = cursor; let end = restBase + rest.length;
          while (cursor < lines.length && (!lines[cursor].raw.trim() || lines[cursor].indent > indent + (sequence ? 2 : 0))) { end = lines[cursor].offset + lines[cursor].raw.length; cursor++; }
          const start = lines[startLine]?.offset ?? end;
          leaves.push({ value: text.slice(start, end), keys: nextKeys, start, end });
        } else if (rest === '&adminServers' && nextKeys[0] === 'paths' && nextKeys.at(-1) === 'servers' && nextKeys.length === 3) {
          if (anchors.has(rest)) fail(); anchors.add(rest); skip();
          if (cursor >= lines.length || lines[cursor].indent <= indent) fail(); block(lines[cursor].indent, nextKeys);
        } else if (rest === '*adminServers' && anchors.has('&adminServers') && nextKeys[0] === 'paths' && nextKeys.at(-1) === 'servers' && nextKeys.length === 3) {
          // The original anchor's full server values were parsed and scanned above.
        } else if (!rest || rest.startsWith('#')) {
          skip(); if (cursor < lines.length && lines[cursor].indent > indent + (sequence ? 2 : 0)) block(lines[cursor].indent, nextKeys);
        } else scalar(rest, restBase, nextKeys);
        // A sequence mapping may continue with sibling fields at indent + 2.
        skip(); if (sequence && cursor < lines.length && lines[cursor].indent === indent + 2) block(indent + 2, itemKeys, new Set([key]));
      } else {
        if (!sequence) fail(); scalar(body, base, itemKeys);
      }
    }
  }
  try { skip(); if (cursor < lines.length) block(0, []); return leaves; } catch (error) { error.offset = lines[Math.max(0, cursor - 1)]?.offset || 0; throw error; }
}

function parse(text, name) {
  if (name.endsWith('.json')) { JSON.parse(text); const leaves = []; new Flow(text, 0, true, leaves).parse([]); return leaves; }
  if (/\.ya?ml$/.test(name)) return parseYaml(text);
  return [];
}
const reserved = host => /(?:^|\.)(?:example\.(?:com|net|org)|example|invalid|test|localhost)$/.test(host);
const schemaFile = name => name.startsWith(CONTRACT) && !/\/(?:examples|fixtures)\//.test(name) && name.endsWith('.json');
const isHosting = name => name.startsWith(`${HOSTING}/`);
const isCloudflareHosting = name => name.startsWith(`${HOSTING}/cloudflare-workers/`);
const isHostedWorkerKit = name =>
  name.startsWith(`${CONNECTOR_KIT_SRC}/hosted-worker/`) ||
  VENDORED_APP_ROOTS.some(root => name.startsWith(`${root}/vendor/connector-kit/hosted-worker/`));
const isConnectorKitSrc = name =>
  name.startsWith(`${CONNECTOR_KIT_SRC}/`) ||
  VENDORED_APP_ROOTS.some(root => name.startsWith(`${root}/vendor/connector-kit/`));
const isExample = name => name.startsWith(`${EXAMPLES}/`);
const isConnectorRecipe = name => CONNECTOR_RECIPES.some(r => name.startsWith(`apps/private/recipes/${r}/`));
const isToolOrPrivateReadme = name => name === 'apps/private/README.md' || name === 'tools/sku-diff.mjs' || name === 'tools/lib/sku-diff.mjs';
const isExtendedDocOrExample = name => isHosting(name) || isExample(name) || isConnectorRecipe(name) || isConnectorKitSrc(name) || isHostedWorkerKit(name) || isToolOrPrivateReadme(name);
const CARRIER_TRACKING_HOSTS = new Set([
  'www.ups.com', 'www.fedex.com', 'tools.usps.com', 'www.dhl.com', 'www.ontrac.com',
  'www.gls-us.com', 'www.lso.com', 'www.speedeedelivery.com', 'www.statovernight.com', 'www.bettertrucks.com',
]);
// Exact documented placeholder templates in hosting guides only — never wildcard cloud suffixes.
const HOSTING_PLACEHOLDER_HOSTS = new Set([
  'tot-private-app-connector.<subd>.workers.dev',
  'tot-private-app-connector-<hash>-uc.a.run.app',
  'tot-private-app-connector.<env>.eastus.azurecontainerapps.io',
  '<app>.azurewebsites.net',
  '<random-words>.trycloudflare.com',
  '<id>-8787.<region>.devtunnels.ms',
  '<id>.ngrok-free.app',
  'fly.io',
]);
const HOSTING_PLACEHOLDER_EMAILS = new Set([
  'tot-reconciler@<project-id>.iam.gserviceaccount.com',
]);
const EXAMPLE_CODE_MEMBERS = new Set(['deps.store', 'cfg.app', 'body.app', 'wms.local', 'stamps.com']);
const pathIs = (actual, ...expected) => actual.length === expected.length && actual.every((part, i) => part === expected[i]);
function allowedOrigin(name, leaf, host, url) {
  if (isExtendedDocOrExample(name)) {
    if (host === 'storefront.tokenoftrust.store' || host === 'storefront.tokenoftrust.com' || host === 'tokenoftrust.store') return true;
    if (/^(?:\{tenant\}|<tenant>|acme|tot-preview)\.tokenoftrust\.store$/.test(host)) return true;
    if (host === '127.0.0.1' || host === '[::1]' || host === '…') return true;
    if (CARRIER_TRACKING_HOSTS.has(host)) return true;
    if (isHosting(name) && HOSTING_PLACEHOLDER_HOSTS.has(host)) return true;
    if (isExample(name) && !url.includes('://') && EXAMPLE_CODE_MEMBERS.has(host)) return true;
    if (isExample(name) && host === 'wms.local' && url === 'http://wms.local') return true;
    return false;
  }
  if (!leaf || leaf.key) return false;
  const p = leaf.keys;
  if (schemaFile(name) && p.length === 1 && p[0] === '$schema' && host === 'json-schema.org') return /^https:\/\/json-schema\.org\/(?:draft\/[^?#\s]+|schema)#?$/.test(url);
  if (schemaFile(name) && p.length === 1 && p[0] === '$id' && host === 'storefront.tokenoftrust.com') return /^https:\/\/storefront\.tokenoftrust\.com\/(?:private-apps\/contract|schemas\/private-apps)\/[\w./-]+\.schema\.json$/.test(url);
  if (![`${CONTRACT}openapi.yaml`, `${CONTRACT}asyncapi.yaml`].includes(name)) return false;
  if (pathIs(p, 'externalDocs', 'url') && host === 'storefront.tokenoftrust.com') return url === 'https://storefront.tokenoftrust.com';
  const openapi = name.endsWith('/openapi.yaml');
  // Official origins are accepted only in these public protocol metadata fields.
  if (openapi && pathIs(p, 'info', 'contact', 'url') && host === 'storefront.tokenoftrust.com') return url === 'https://storefront.tokenoftrust.com';
  if (!openapi && p.length === 3 && p[0] === 'servers' && typeof p[1] === 'string' && p[2] === 'url') return /^(?:https:\/\/)?(?:\{tenant\}|tot-preview)\.tokenoftrust\.store$/.test(url);
  const serverPath = p.length === 3 && p[0] === 'servers' && typeof p[1] === 'number' && p[2] === 'url';
  const operationServer = p[0] === 'paths' && typeof p[1] === 'string' && p[1].startsWith('/') &&
    ((p.length === 5 && p[2] === 'servers' && typeof p[3] === 'number' && p[4] === 'url') ||
     (p.length === 6 && /^(get|post|put|patch|delete|head|options|trace)$/.test(p[2]) && p[3] === 'servers' && typeof p[4] === 'number' && p[5] === 'url'));
  if (openapi && (serverPath || operationServer)) return /^https:\/\/(?:\{tenant\}|tot-preview)\.tokenoftrust\.store\/api\/apps(?:\/v1)?$/.test(url);
  const metadataDescription = pathIs(p, 'info', 'description');
  const routingDescription = openapi && p[0] === 'paths' && p[1] === '/admin/test-orders' && p[2] === 'post' && p[3] === 'description' && p.length === 4;
  if (host === 'storefront.tokenoftrust.store' && (metadataDescription || routingDescription)) return /^https:\/\/storefront\.tokenoftrust\.store\/(?:\.well-known\/tot-app-authorization-metadata|<tenant>)$/.test(url);
  return false;
}

const PATTERNS = [
  ['INTERNAL_ROUTE', /\/api\/apps\/(?:internal|admin)(?:\/|\b)/gi],
  ['INTERNAL_RESOURCE', /\b(?:TENANT_CACHE|STOREFRONT_DB|[A-Z][A-Z0-9_]*_DB|APPS_ADMIN_TENANT|APPS_ADMIN_SECRET|APP_CONTACT_READS_PER_HOUR|INTERNAL_[A-Z_]+|[A-Z_]+_D1_BINDING)\b|\b(?:arn:aws:ssm:[^\s"'`]+|tot[-_]storefront[-_](?:prod|production|qa|internal)[\w-]*|app_install_credentials|app_install_secrets|tenant_secrets|storefront_internal_[a-z_]+)\b|\/(?:tot|storefront)\/(?:production|prod|qa|internal)\/|\baccount_id\s*=\s*["'][0-9a-fA-F]{32}["']|(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/)/g],
  ['TRACKING_ID', /\b(?:GTM-[A-Z0-9]{4,}|G-[A-Z0-9]{6,}|UA-\d{4,}-\d+|AW-\d{6,}|1Z[A-Z0-9]{16})\b/g],
  ['CREDENTIAL', /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:AIza[A-Za-z0-9_-]{30,}|npm_[A-Za-z0-9]{30,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g],
];
const safeSynthetic = value => /^(?:EXAMPLE(?:[_ -][A-Z0-9_ -]*)?|example(?:[_ -].*)?|test(?:[_ -].*)?|placeholder|REPLACE_ME|<[^>]+>|\$\{[^}]+\}|\*{3,})$/.test(value);
const safeExampleStub = value => safeSynthetic(value) || /^(?:sim-[a-z0-9-]+|secret-value|[a-z])$/.test(value);

export function scanText(name, text) {
  const findings = [], dedupe = new Set();
  function add(reason, start = 0) { const line = text.slice(0, Math.max(0, start)).split('\n').length, key = `${line}:${reason}`; if (!dedupe.has(key)) { dedupe.add(key); findings.push({ path: name, line, reason }); } }
  let leaves = [];
  try { leaves = parse(text, name); } catch (error) { add('PARSE_FAILURE', error.offset || 0); }
  const sourceLeaf = offset => leaves.find(l => offset >= l.start && offset < l.end);
  function inspect(value, base, leaf) {
    for (const [code, re] of PATTERNS) {
      re.lastIndex = 0;
      for (const m of value.matchAll(re)) {
        if (code === 'INTERNAL_ROUTE' && isExtendedDocOrExample(name) && /^\/api\/apps\/admin\/(?:test-orders|candidates(?:\/decide)?)(?:\/|\b)/i.test(value.slice(m.index))) continue;
        if (
          code === 'INTERNAL_ROUTE' &&
          (isHostedWorkerKit(name) || isCloudflareHosting(name)) &&
          /^\/api\/apps\/internal\/provider-credentials(?=[?"'`\s,)\]};]|$)/i.test(value.slice(m.index))
        ) continue;
        add(code, base + m.index);
      }
    }
    const spans = [];
    for (const m of value.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`\[\])\\]+/gi)) {
      const url = m[0].replace(/[;,.]+$/, ''); const authority = url.replace(/^(?:[a-z][a-z0-9+.-]*:)?\/\//i, '').split('/')[0];
      const host = authority.split('@').at(-1).replace(/:(?:\d+|\$\{[^/\s]*)$/, '').toLowerCase();
      if (!host.includes('.') && !/^(?:https?|wss?|ftp):/i.test(url) && !authority.includes('@')) continue;
      spans.push([m.index, m.index + m[0].length]);
      if (authority.includes('@')) add('CREDENTIAL', base + m.index);
      if (host.startsWith('<') && host.endsWith('>')) continue;
      if (!reserved(host) && !allowedOrigin(name, leaf || sourceLeaf(base + m.index), host, url)) add('NON_EXAMPLE_DOMAIN', base + m.index);
    }
    for (const m of value.matchAll(/\b[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@([A-Z0-9<>-]+(?:\.[A-Z0-9<>-]+)*\.[A-Z]{2,})\b/gi)) {
      const email = m[0].toLowerCase();
      const emailHost = m[1].toLowerCase();
      if (!reserved(emailHost) && !(isHosting(name) && HOSTING_PLACEHOLDER_EMAILS.has(email))) add('PII', base + m.index);
    }
    for (const m of value.matchAll(/(?:\+\d[\d ()-]{8,}\d|(?:\(\d{3}\)|\b\d{3})[- .]\d{3}[- .]\d{4}\b)/g)) {
      const digits = m[0].replace(/\D/g, ''); if (!/^1\d{3}55501\d{2}$/.test(digits) && !/^\d{3}55501\d{2}$/.test(digits)) add('PII', base + m.index);
    }
    // Bare hostnames: known public/private DNS suffixes, excluding code members and filenames.
    for (const m of value.matchAll(/(?:\{tenant\}\.)?(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|app|store|cloud|co|uk|us|ca|de|fr|ai|xyz|biz|info|edu|gov|internal|local|corp|onion|tech|site|online|shop|email|pro|me|tv|live|agency)(?![\w.-])/gi)) {
      if (spans.some(([a,b]) => m.index >= a && m.index < b)) continue;
      const host = m[0].toLowerCase();
      if (isHosting(name) && value.slice(Math.max(0, m.index - 20), m.index).endsWith('<project-id>.') && host === 'iam.gserviceaccount.com') continue;
      if (!reserved(host) && !allowedOrigin(name, leaf || sourceLeaf(base + m.index), host, m[0])) add('NON_EXAMPLE_DOMAIN', base + m.index);
    }
    for (const m of value.matchAll(/(?:\b(?:SSM parameter|D1 binding|service binding|internal table)\s*[=:]?\s*["'`]?)([A-Z][A-Z0-9_]{3,}|\/[a-z][\w/.-]+)/g)) if (!safeSynthetic(m[1])) add('INTERNAL_RESOURCE', base + m.index);
    for (const m of value.matchAll(/\b(?:ssm_parameter(?:_name)?|d1_binding|database_name|service_binding|table_name)\s*[=:]\s*["'`]?([\w/.-]+)/gi)) if (!safeSynthetic(m[1]) && !(isExtendedDocOrExample(name) && m[1].startsWith('process.env.'))) add('INTERNAL_RESOURCE', base + m.index);
    for (const m of value.matchAll(/^\s*(?:CLIENT_SECRET|API_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PASSWORD|SECRET)\s*=\s*([^\s#]+)/gm)) if (!safeSynthetic(m[1])) add('CREDENTIAL', base + m.index);
    for (const m of value.matchAll(/\bAuthorization["'`]?\s*[:=]\s*["'`]?Bearer\s+([A-Za-z0-9._~-]{8,})/gi)) if (!safeSynthetic(m[1])) add('CREDENTIAL', base + m.index);
    // Literal assignments in source and .env files; references and runtime-generated keys stay valid.
    for (const m of value.matchAll(/\b(?:client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[=:]\s*["']([^"'\n]+)["']/gi)) {
      const checkSafe = (isExample(name) || isConnectorRecipe(name)) ? safeExampleStub : safeSynthetic;
      if (!checkSafe(m[1])) add('CREDENTIAL', base + m.index);
    }
  }
  inspect(text, 0, null);
  for (const leaf of leaves) {
    inspect(leaf.value, leaf.start, leaf);
    if (leaf.key) continue;
    const key = String(leaf.keys.at(-1));
    if (/^(?:domain|hostname|host|origin)$/i.test(key) && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(leaf.value) && !reserved(leaf.value.toLowerCase()) && !allowedOrigin(name, leaf, leaf.value.toLowerCase(), leaf.value)) add('NON_EXAMPLE_DOMAIN', leaf.start);
    if (/^(?:client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)$/i.test(key) && !safeSynthetic(leaf.value) && leaf.value !== 'null') add('CREDENTIAL', leaf.start);
    if (/^(?:trackingNumber|trackingId|measurementId|pixelId)$/i.test(key) && !/^(?:EXAMPLE|example|test)[A-Za-z0-9_-]*$/.test(leaf.value) && leaf.value !== 'null') add('TRACKING_ID', leaf.start);
    if (/^(?:ssm_parameter(?:_name)?|d1_binding|database_name|service_binding|table_name)$/i.test(key) && !safeSynthetic(leaf.value)) add('INTERNAL_RESOURCE', leaf.start);
    const fixture = name.startsWith(`${CONTRACT}examples/`) || /\/fixtures\//.test(name);
    if (fixture && !name.endsWith('tot-app.json') && /^(?:name|firstName|lastName|fullName|line1|line2|address|street|phoneE164|phone|identifier|dateOfBirth|birthDate|ssn)$/i.test(key) && leaf.value !== 'null') {
      if (!/example|placeholder|^Suite 0$|^\+120255501\d\d$/i.test(leaf.value) && !safeSynthetic(leaf.value)) add('PII', leaf.start);
    }
  }
  return findings.sort((a,b) => a.line - b.line || a.reason.localeCompare(b.reason));
}

export function scanPublicArtifacts(root = process.cwd()) {
  const failures = [], files = new Set(), seen = new Set();
  const add = (name, reason) => { const id = `${name}:${reason}`; if (!seen.has(id)) { seen.add(id); failures.push({ path: name, line: 1, reason }); } };
  function visit(name, required = false, expected) {
    const absolute = path.join(root, name); let stat;
    // Required-file checks must never follow a symlinked ancestor already rejected by recursion.
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      try { if (fs.lstatSync(path.join(root, parent)).isSymbolicLink()) { add(parent, 'SYMLINK_ARTIFACT'); return; } } catch { add(name, 'MISSING_ARTIFACT'); return; }
    }
    try { stat = fs.lstatSync(absolute); } catch { add(name, required ? 'MISSING_ARTIFACT' : 'UNREADABLE_ARTIFACT'); return; }
    if (stat.isSymbolicLink()) { add(name, 'SYMLINK_ARTIFACT'); return; }
    if ((expected === 'file' && !stat.isFile()) || (expected === 'directory' && !stat.isDirectory())) { add(name, 'INVALID_ARTIFACT_TYPE'); return; }
    if (stat.isFile() && stat.size === 0) { add(name, 'EMPTY_ARTIFACT'); return; }
    if ((stat.mode & 0o444) === 0) { add(name, 'UNREADABLE_ARTIFACT'); return; }
    if (stat.isDirectory()) {
      let entries; try { entries = fs.readdirSync(absolute); } catch { add(name, 'UNREADABLE_ARTIFACT'); return; }
      if (!entries.length) add(name, 'MISSING_ARTIFACT');
      for (const entry of entries.sort()) {
        if (entry === '__pycache__') continue;
        visit(`${name}/${entry}`);
      }
    } else if (stat.isFile()) files.add(name);
    else add(name, 'UNREADABLE_ARTIFACT');
  }
  try { if (fs.lstatSync(root).isSymbolicLink()) return [{ path: '.', line: 1, reason: 'SYMLINK_ARTIFACT' }]; } catch { return [{ path: '.', line: 1, reason: 'MISSING_ARTIFACT' }]; }
  for (const dir of REQUIRED_DIRECTORIES) visit(dir, true, 'directory');
  for (const name of REQUIRED_FILES) visit(name, true, 'file');
  for (const name of [...files].sort()) {
    try {
      const bytes = fs.readFileSync(path.join(root, name)); const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.includes('\0')) add(name, 'UNREADABLE_ARTIFACT'); else failures.push(...scanText(name, text));
    } catch { add(name, 'UNREADABLE_ARTIFACT'); }
  }
  return failures.sort((a,b) => a.path.localeCompare(b.path) || a.line - b.line || a.reason.localeCompare(b.reason));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--root')) { process.stdout.write(JSON.stringify([{ path: '.', line: 1, reason: 'INVALID_ARGUMENT' }]) + '\n'); process.exitCode = 1; }
  else { const findings = scanPublicArtifacts(args[1]); process.stdout.write(JSON.stringify(findings, null, 2) + '\n'); process.exitCode = findings.length ? 1 : 0; }
}
