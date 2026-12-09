#!/usr/bin/env node
// Standalone unmatched-SKU diff CLI for comparing a vendor SKU catalog (JSON or CSV)
// against a Storefront inventory catalog (captured JSON file or live GET /api/apps/v1/inventory).
// Never logs or prints bearer tokens.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_TIMEOUT_MS,
  diffSkus,
  fetchStorefrontInventorySkus,
  formatHumanReport,
  parseSkuSource,
  redactSecret,
} from './lib/sku-diff.mjs';

const USAGE = `Usage: node tools/sku-diff.mjs --vendor <file> (--storefront <file> | --storefront-url <url>) [options]

Compare a vendor/WMS/dropship SKU export against a Storefront inventory catalog.

Required:
  --vendor <path>           Path to vendor SKU source (JSON array/object or CSV)
  --storefront <path>       Path to Storefront inventory JSON (e.g. GET /api/apps/v1/inventory)
    OR
  --storefront-url <url>    Live Storefront origin or inventory URL (https or loopback http)

Options:
  --vendor-format <fmt>     auto | json | csv (default: auto)
  --vendor-field <name>     JSON field/dot-path or CSV column holding the SKU
  --storefront-format <fmt> auto | json | csv (default: json)
  --storefront-field <name> JSON field/dot-path or CSV column holding the Storefront SKU
  --token <bearer>          Bearer token for --storefront-url (or set TOT_ACCESS_TOKEN; never logged)
  --tenant <slug>           Optional tenant slug for shared preview host URLs
  --location-id <id>        Optional locationId query param for live inventory reads
  --timeout-ms <ms>         Live HTTP request + body timeout in ms (default: ${DEFAULT_TIMEOUT_MS})
  --allow-partial           Permit a captured --storefront JSON file with a non-null nextCursor
  --case-insensitive        Compare SKUs case-insensitively (alias: --ignore-case)
  --no-trim                 Preserve leading/trailing whitespace instead of trimming
  --json                    Print machine-readable JSON output
  --help, -h                Show this help text
`;

function collectSensitiveValues(argv, env) {
  const secrets = [];
  if (typeof env?.TOT_ACCESS_TOKEN === 'string' && env.TOT_ACCESS_TOKEN.length > 0) {
    secrets.push(env.TOT_ACCESS_TOKEN);
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] ?? '');
    if (arg === '--token' && i + 1 < argv.length) {
      secrets.push(String(argv[i + 1]));
    } else if (/^--[a-z0-9-]*token=/i.test(arg)) {
      const value = arg.slice(arg.indexOf('=') + 1);
      if (value) secrets.push(value);
    }
  }
  return secrets;
}

function sanitizeArgLabel(arg) {
  const str = String(arg ?? '');
  const eq = str.indexOf('=');
  if (eq > 0 && /^--[a-z0-9-]*(?:token|secret|key|password)/i.test(str.slice(0, eq))) {
    return `${str.slice(0, eq)}=[REDACTED]`;
  }
  return str;
}

export function parseArgs(argv) {
  const opts = {
    vendor: null,
    vendorFormat: 'auto',
    vendorField: null,
    storefront: null,
    storefrontFormat: 'json',
    storefrontField: null,
    storefrontUrl: null,
    token: null,
    tenant: null,
    locationId: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    allowPartial: false,
    caseInsensitive: false,
    trim: true,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const eq = raw.startsWith('--') ? raw.indexOf('=') : -1;
    const arg = eq > 0 ? raw.slice(0, eq) : raw;
    const inlineVal = eq > 0 ? raw.slice(eq + 1) : null;
    const next = () => {
      if (inlineVal !== null) return inlineVal;
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };

    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--vendor') opts.vendor = next();
    else if (arg === '--vendor-format') opts.vendorFormat = next();
    else if (arg === '--vendor-field') opts.vendorField = next();
    else if (arg === '--storefront') opts.storefront = next();
    else if (arg === '--storefront-format') opts.storefrontFormat = next();
    else if (arg === '--storefront-field') opts.storefrontField = next();
    else if (arg === '--storefront-url') opts.storefrontUrl = next();
    else if (arg === '--token') opts.token = next();
    else if (arg === '--tenant') opts.tenant = next();
    else if (arg === '--location-id') opts.locationId = next();
    else if (arg === '--timeout-ms') {
      const parsed = Number(next());
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error('Invalid --timeout-ms: expected a positive integer');
      }
      opts.timeoutMs = parsed;
    } else if (arg === '--allow-partial') opts.allowPartial = true;
    else if (arg === '--case-insensitive' || arg === '--ignore-case') opts.caseInsensitive = true;
    else if (arg === '--no-trim') opts.trim = false;
    else if (arg === '--json') opts.json = true;
    else throw new Error(`Unknown argument: ${sanitizeArgLabel(raw)}`);
  }

  return opts;
}

export async function runCli(argv, { env = process.env, fetchImpl = fetch, stdout = process.stdout, stderr = process.stderr } = {}) {
  const secrets = collectSensitiveValues(argv, env);
  try {
    const opts = parseArgs(argv);
    if (opts.help) {
      stdout.write(USAGE);
      return 0;
    }
    const token = opts.token ?? env.TOT_ACCESS_TOKEN ?? null;
    if (token && !secrets.includes(token)) secrets.push(token);

    if (!opts.vendor) {
      throw new Error('Missing required --vendor <path>');
    }
    if (Boolean(opts.storefront) === Boolean(opts.storefrontUrl)) {
      throw new Error('Specify exactly one of --storefront <path> or --storefront-url <url>');
    }

    const vendorText = readFileSync(opts.vendor, 'utf8');
    const vendorSkus = parseSkuSource(vendorText, {
      format: opts.vendorFormat,
      field: opts.vendorField ?? undefined,
      filename: opts.vendor,
    });

    let storefrontSkus;
    if (opts.storefront) {
      const storefrontText = readFileSync(opts.storefront, 'utf8');
      storefrontSkus = parseSkuSource(storefrontText, {
        format: opts.storefrontFormat,
        field: opts.storefrontField ?? undefined,
        filename: opts.storefront,
        allowPartial: opts.allowPartial,
      });
    } else {
      storefrontSkus = await fetchStorefrontInventorySkus({
        storefrontUrl: opts.storefrontUrl,
        token,
        tenant: opts.tenant ?? undefined,
        locationId: opts.locationId ?? undefined,
        timeoutMs: opts.timeoutMs,
        fetchImpl,
      });
    }

    const result = diffSkus(vendorSkus, storefrontSkus, {
      trim: opts.trim,
      caseInsensitive: opts.caseInsensitive,
    });

    const rendered = opts.json ? `${JSON.stringify(result, null, 2)}\n` : formatHumanReport(result);
    stdout.write(redactSecret(rendered, secrets));
    return 0;
  } catch (err) {
    const safeMsg = redactSecret(err?.message ?? String(err), secrets);
    stderr.write(`sku-diff error: ${safeMsg}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
