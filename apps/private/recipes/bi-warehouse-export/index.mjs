import { createHash } from 'node:crypto';
import { runtime, ensure, segment, timestamp, deriveIdempotencyKey } from './runtime.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export function settlementRow(row) {
  const required = ['settlementId','currency','grossMinor','feeMinor','netMinor','entryCount','settledAt','updatedAt'];
  ensure(row && required.every(k => Object.hasOwn(row, k)) && Object.keys(row).every(k => [...required,'reserveHeldMinor'].includes(k)));
  ensure(typeof row.settlementId === 'string' && row.settlementId.length > 0 && row.settlementId.length <= 256 && /^[A-Z]{3}$/.test(row.currency));
  ensure(['grossMinor','feeMinor','netMinor','entryCount'].every(k => Number.isSafeInteger(row[k])));
  ensure(row.feeMinor >= 0 && row.entryCount >= 0 && (row.reserveHeldMinor === undefined || (Number.isSafeInteger(row.reserveHeldMinor) && row.reserveHeldMinor >= 0)));
  ensure(BigInt(row.grossMinor) - BigInt(row.feeMinor) === BigInt(row.netMinor));
  for (const field of ['settledAt', 'updatedAt']) timestamp(row[field]);
  return row;
}
export function createConnector(config) {
  ensure(config.checkpoint && typeof config.checkpoint.commit === 'function');
  ensure(Array.isArray(config.downloadOrigins) && config.downloadOrigins.length > 0);
  const app = runtime(config, async (event, { api, fetch, post }) => {
    if (event.type === 'com.tokenoftrust.storefront.export.failed') return; // retain prior checkpoint
    ensure(event.type === 'com.tokenoftrust.storefront.export.completed');
    const path = `/exports/${segment(event.data.exportId)}`;
    const { body: job } = await api.get(path);
    ensure(job.exportId === event.data.exportId && job.status === 'completed' && job.dataset === 'settlements' && job.format === 'ndjson' && job.compression === 'none' && job.schemaVersion === '1');
    if (job.watermarkMaxUpdatedAt !== null && job.watermarkMaxUpdatedAt !== undefined) timestamp(job.watermarkMaxUpdatedAt);
    ensure(Array.isArray(job.parts) && job.parts.length > 0 && job.parts.length <= 20);
    ensure(job.parts.every((part, index) => part.part === index && Number.isSafeInteger(part.byteSize) && part.byteSize >= 0 && part.byteSize <= 52428800 && /^[a-f0-9]{64}$/.test(part.sha256Digest)));
    ensure(job.parts.reduce((sum, part) => sum + part.byteSize, 0) <= 10 * 1024 * 1024);
    const bytes = []; const rows = [];
    for (const part of job.parts) {
      const { body: link } = await api.get(`${path}/download`, { query: { part: part.part } });
      ensure(timestamp(link.expiresAt) > (config.now?.() ?? Date.now()));
      // URLs come ONLY from the authenticated download API, and still must match
      // an explicitly configured download origin. Never use a webhook URL.
      ensure(config.downloadOrigins.includes(new URL(link.url).origin));
      const res = await fetch(link.url); ensure(res.ok);
      const data = Buffer.from(await res.arrayBuffer());
      ensure(data.length === part.byteSize && digest(data) === part.sha256Digest && digest(data) === link.sha256Digest);
      bytes.push(data);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      ensure(text === '' || text.endsWith('\n'));
      for (const line of text.split('\n').filter(Boolean)) rows.push(settlementRow(JSON.parse(line)));
    }
    ensure(rows.length === job.rowCount && bytes.reduce((sum, b) => sum + b.length, 0) === job.byteSize && digest(Buffer.concat(bytes)) === job.sha256Digest);
    // This bounded demo uploads only after ALL parts validate. For large data,
    // stage in durable storage and atomically promote after full verification.
    const key = await deriveIdempotencyKey('warehouse', event.tenantid, event.appinstallid, job.exportId);
    await post({ dataset: 'settlements', schemaVersion: '1', rows }, key);
    await config.checkpoint.commit({ exportId: job.exportId, watermarkMaxUpdatedAt: job.watermarkMaxUpdatedAt ?? null });
  });
  return { receive: app.receive, async startExport({ runKey, updatedSince } = {}) {
    try {
      if (updatedSince !== undefined) timestamp(updatedSince);
      segment(runKey); // Stable for retries of this run, new for each scheduled run.
      const body = { dataset: 'settlements', format: 'ndjson', compression: 'none', ...(updatedSince ? { updatedSince } : {}) };
      const key = await deriveIdempotencyKey('export', config.tenant, config.appInstallId, runKey, body);
      const { body: accepted } = await app.api.post('/exports', body, { idempotencyKey: key });
      ensure(accepted && /^exp_[A-Za-z0-9]{24}$/.test(accepted.exportId) && accepted.dataset === 'settlements' && accepted.format === 'ndjson' && accepted.status === 'queued' && accepted.schemaVersion === '1');
      timestamp(accepted.createdAt);
      const { exportId, dataset, format, status, schemaVersion, createdAt } = accepted;
      return { exportId, dataset, format, status, schemaVersion, createdAt };
    } catch { throw new Error('operation_failed'); }
  } };
}
