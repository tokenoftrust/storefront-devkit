import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { ApiClient, ConnectorAuthClient, ConnectorError } from '../src/index.js';

const origin = 'https://live.example.com';
const previewOrigin = 'https://preview.example.com';
const diagnosticRef = 'TOT-P261204-K7M4QX';
const authOptions = { origin, tenant: 'sample-store', clientId: 'fixture-client', clientSecret: 'test_secret' };

test('preview routing uses only app credentials on the selected tenant surface', async () => {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init });
    return init.method === 'POST'
      ? Response.json({ access_token: 'test_preview_token', expires_in: 600 })
      : Response.json({ items: [] });
  };
  const options = { ...authOptions, stage: 'preview', previewOrigin, fetch };
  const auth = new ConnectorAuthClient(options);
  const api = new ApiClient({ ...options, auth });
  await api.get('/orders');
  assert.deepEqual(requests.map(r => r.url), [
    `${previewOrigin}/sample-store/api/apps/oauth/token`,
    `${previewOrigin}/sample-store/api/apps/v1/orders`,
  ]);
  assert.equal(requests[1].init.headers.authorization, 'Bearer test_preview_token');
  assert.ok(requests.every(r => r.init.redirect === 'manual'));
  assert.ok(requests.every(r => !r.url.includes('__preview')));
  assert.throws(() => { auth.tokenEndpoint = `${origin}/api/apps/oauth/token`; }, TypeError);
  assert.throws(() => { auth.stage = 'publication'; }, TypeError);
  assert.throws(() => { api.origin = origin; }, TypeError);
  assert.throws(() => { api.auth = {}; }, TypeError);
});

test('stage configuration and auth/API routing conflicts fail before any fetch', () => {
  const fetch = () => assert.fail('no network on invalid configuration');
  const auth = new ConnectorAuthClient({ ...authOptions, stage: 'preview', previewOrigin, fetch });
  for (const options of [
    { stage: 'test' }, { stage: null }, { stage: 'preview\n' },
    { previewOrigin }, { stage: 'publication', previewOrigin },
    { stage: 'preview', previewOrigin: 'https://preview.example.com/other' },
    { stage: 'preview', tenant: 'sample/../other' },
  ]) assert.throws(() => new ConnectorAuthClient({ ...authOptions, ...options, fetch }), TypeError);
  assert.throws(() => new ApiClient({ origin, tenant: 'sample-store', stage: 'publication', auth, fetch }), TypeError);
  assert.throws(() => new ApiClient({ origin: previewOrigin, tenant: 'other-store', stage: 'preview', auth, fetch }), TypeError);
  assert.throws(() => new ApiClient({ origin: previewOrigin, tenant: 'sample-store', stage: 'publication', auth, fetch }), TypeError);
});

test('separate preview and publication clients never reuse tokens across surfaces', async () => {
  const sent = [];
  const fetch = async (url, init) => {
    const host = new URL(url).hostname;
    if (init.method === 'POST') return Response.json({ access_token: `fixture-${host}`, expires_in: 600 });
    sent.push({ host, token: init.headers.authorization });
    return Response.json({ items: [] });
  };
  for (const stage of ['preview', 'publication']) {
    const options = { ...authOptions, stage, ...(stage === 'preview' ? { previewOrigin } : {}), fetch };
    const auth = new ConnectorAuthClient(options);
    const api = new ApiClient({ ...options, auth });
    await api.get('/orders');
    await api.get('/orders');
    assert.ok(!JSON.stringify({ auth, api }).includes(`fixture-${new URL(api.origin).hostname}`));
  }
  assert.equal(sent.length, 4);
  assert.deepEqual(sent.map(({ host }) => host), ['preview.example.com', 'preview.example.com', 'live.example.com', 'live.example.com']);
  assert.ok(sent.every(({ host, token }) => token === `Bearer fixture-${host}`));
});

test('successful report CSV is preserved while error prose is never promoted to an error', async () => {
  const api = new ApiClient({ origin, auth: { getAccessToken: async () => 'fixture' }, fetch: async () => new Response('sku,quantity\nfixture,1\n', { headers: { 'content-type': 'text/csv; charset=utf-8' } }) });
  assert.equal((await api.get('/reports/fixture')).body, 'sku,quantity\nfixture,1\n');
});

test('API and OAuth refusals extract only valid diagnostic references', async () => {
  for (const [headers, body] of [
    [{ 'x-tot-diagnostic-ref': diagnosticRef }, {}],
    [{ 'x-diagnostic-ref': diagnosticRef }, {}],
    [{}, { diagnosticRef }],
    [{}, { diagnostic_ref: diagnosticRef }],
    [{ 'x-tot-diagnostic-ref': 'invalid' }, { diagnosticRef }],
  ]) {
    const fetch = async () => Response.json({ code: 'scope_denied', error: 'invalid_client', message: 'remote-fixture-prose', ...body }, { status: 403, headers });
    const api = new ApiClient({ origin, auth: { getAccessToken: async () => 'fixture' }, fetch });
    const auth = new ConnectorAuthClient({ ...authOptions, fetch });
    for (const call of [() => api.get('/orders'), () => auth.getAccessToken()]) {
      await assert.rejects(call, err => {
        assert.equal(err.diagnosticRef, diagnosticRef);
        assert.equal(err.toJSON().diagnosticRef, diagnosticRef);
        assert.doesNotMatch(`${inspect(err)} ${JSON.stringify(err)}`, /remote-fixture-prose/);
        return true;
      });
    }
  }
});

test('diagnostic references reject prefixes, suffixes, wrong stages and excluded alphabet characters', () => {
  for (const value of [diagnosticRef + '\n', 'prefix' + diagnosticRef, diagnosticRef + '-extra', 'TOT-X261204-K7M4QX', 'TOT-P261204-IIIIII', { diagnosticRef }, 42]) {
    const err = new ConnectorError({ kind: 'api', code: 'fixture', diagnosticRef: value });
    assert.equal(err.diagnosticRef, undefined);
    assert.ok(!Object.hasOwn(err.toJSON(), 'diagnosticRef'));
  }
  assert.equal(new ConnectorError({ kind: 'api', code: 'fixture', diagnosticRef }).diagnosticRef, diagnosticRef);
});
