// Offline fixture only: fresh keys and bearer credential per process, no live network.
import { generateKeyPairSync, sign, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { StaticSigningKeys, MemorySeenEventStore, contentDigestFor } from '../../vendor/connector-kit/index.js';
import { createConnector } from '../../index.mjs';
export const FIXTURE = JSON.parse(readFileSync(new URL('../../fixtures/scenario.json', import.meta.url)));
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'ephemeral', alg: 'RS256', use: 'sig' };
export const endpoint = 'https://connector.example.com/webhooks/tot';
export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export async function harness(options = {}) {
  const fixture = structuredClone(FIXTURE); options.change?.(fixture);
  const now = Date.now(); const calls = []; const checkpoints = [];
  const rows = Buffer.from(JSON.stringify(fixture.row ?? {}) + '\n');
  const sha256Digest = createHash('sha256').update(rows).digest('hex');
  if (fixture.topic === 'export.completed') Object.assign(fixture.data, { byteSize: rows.length, sha256Digest,
    completedAt: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString() });
  let writebackFailed = false;
  const transport = async (url, init, address) => {
    const u = new URL(url); const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init.method ?? 'GET', body, headers: init.headers ?? {}, address });
    if (options.transport) { const response = await options.transport(u, init, fixture, calls); if (response) return response; }
    if (u.hostname === 'sink.example.com') return json({ accepted: true });
    if (u.hostname === 'downloads.example.com') return new Response(options.corruptDownload ? 'corrupt' : rows);
    const p = u.pathname.replace('/api/apps/v1','');
    if (p.endsWith('/marketing-contact')) return json(fixture.contact);
    if (p.endsWith('/consent')) return json({ customerHash: fixture.data.customerHash, emailConsent: 'unsubscribed', smsConsent: 'unsubscribed' });
    if (p.startsWith('/catalog/products/')) return json(fixture.product);
    if (p.endsWith('/attribution-context')) return json(fixture.context);
    if (p === '/accounting/settlements') return json({ settlements: [fixture.settlement], page: { limit: 100, nextCursor: null } });
    if (p === '/exports' && init.method === 'POST') return json({ exportId: fixture.data.exportId, dataset: 'settlements', format: 'ndjson', status: 'queued', schemaVersion: '1', createdAt: new Date(now).toISOString() }, 202);
    if (p.endsWith('/download')) return json({ url: 'https://downloads.example.com/part.ndjson', expiresAt: new Date(now + 900000).toISOString(), sha256Digest });
    if (p.startsWith('/exports/')) return json({ exportId: fixture.data.exportId, dataset: 'settlements', format: 'ndjson', compression: 'none', status: 'completed', schemaVersion: '1', createdAt: new Date(now).toISOString(), rowCount: 1, byteSize: rows.length, sha256Digest, watermarkMaxUpdatedAt: fixture.row.updatedAt, parts: [{ part: 0, byteSize: rows.length, sha256Digest }], ...options.jobPatch });
    if (init.method === 'POST') {
      if (options.failWritebackOnce && !writebackFailed) { writebackFailed = true; return json({ code: 'unavailable' }, 503); }
      return json({ recorded: true });
    }
    throw new Error('unexpected_mock_request');
  };
  const config = { storeOrigin: 'https://store.example.com', target: 'https://sink.example.com/ingest', endpoint,
    tenant: 'demo', appInstallId: 'install_demo', keys: new StaticSigningKeys({ keys: [jwk] }),
    seenEvents: new MemorySeenEventStore({ now: () => now }), now: () => now,
    auth: { getAccessToken: async () => randomUUID() },
    downloadOrigins: ['https://downloads.example.com'], checkpoint: { commit: async value => checkpoints.push(value) },
    resolve: options.resolve ?? (async () => [{ address: '93.184.216.34', family: 4 }]), transport, ...options.config };
  const connector = createConnector(config);
  const event = { specversion: '1.0', id: 'evt_demo', source: '/tenants/demo', type: 'com.tokenoftrust.storefront.' + fixture.topic,
    time: new Date(now).toISOString(), datacontenttype: 'application/json', tenantid: 'demo', appinstallid: 'install_demo', dataschemaversion: '1', data: fixture.data };
  async function signed(value = event, { age = 0, target = endpoint } = {}) {
    const body = JSON.stringify(value); const digest = await contentDigestFor(body);
    const params = `("@method" "@target-uri" "content-digest");created=${Math.floor(now/1000)-age};keyid="ephemeral";alg="rsa-v1_5-sha256"`;
    const base = `"@method": POST\n"@target-uri": ${target}\n"content-digest": ${digest}\n"@signature-params": ${params}`;
    const signature = sign('RSA-SHA256', Buffer.from(base), pair.privateKey).toString('base64');
    return { method: 'POST', body, headers: { 'content-digest': digest, 'signature-input': `sig1=${params}`, signature: `sig1=:${signature}:` } };
  }
  return { connector, config, fixture, event, calls, checkpoints, signed, delivery: await signed() };
}
