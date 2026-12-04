import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createNamespaces } from '../src/generated.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));

test('generated namespaces preserve the API transport and encode named path arguments', async () => {
  const calls = [];
  const response = { status: 200, body: { handle: 'sample' }, headers: new Headers() };
  const api = { request: async (request) => { calls.push(request); return response; } };
  const ns = createNamespaces(api);
  const signal = new AbortController().signal;
  assert.equal(await ns.catalog.getCatalogProduct({ path: { handle: 'sample ?#' }, signal }), response);
  assert.deepEqual(calls[0], { method: 'GET', path: '/catalog/products/sample%20%3F%23', signal });
  const body = { dataset: 'catalog_products', format: 'ndjson' };
  await ns.exports.createExport({ body, idempotencyKey: 'export-safe-key' });
  assert.deepEqual(calls[1], { method: 'POST', path: '/exports', body, idempotencyKey: 'export-safe-key' });
  await ns.catalog.listCatalogProducts({ query: { limit: 7, cursor: 'cursor' } });
  assert.deepEqual(calls[2], { method: 'GET', path: '/catalog/products', query: { limit: 7, cursor: 'cursor' } });
  assert.deepEqual(Object.keys(ns).sort(), ['apps', 'attribution', 'catalog', 'commerce', 'exports']);
  assert.ok(Object.isFrozen(ns) && Object.values(ns).every(Object.isFrozen));
});

test('required arguments fail before transport and cannot override route or verb', async () => {
  const calls = [];
  const ns = createNamespaces({ request: async (request) => { calls.push(request); return {}; } });
  for (const args of [undefined, {}, { path: {} }, { path: { handle: '' } }, { path: { handle: '..' } }]) {
    assert.throws(() => ns.catalog.getCatalogProduct(args), TypeError);
  }
  assert.throws(() => ns.exports.createExport(), TypeError);
  assert.equal(calls.length, 0);
  await ns.catalog.getCatalogProduct({ path: { handle: 'sample' }, method: 'DELETE' });
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].path, '/catalog/products/sample');
});

test('generated files match the complete public contract and exclude other authentication surfaces', async () => {
  const { parse } = await import('yaml');
  const contract = parse(await readFile(new URL('../../../apps/private/contract/openapi.yaml', import.meta.url), 'utf8'));
  const ns = createNamespaces({ request: async () => ({}) });
  const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
  const expected = [];
  for (const [path, item] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!methods.has(method)) continue;
      const security = operation.security ?? contract.security;
      if (security.length === 1 && Object.keys(security[0]).length === 1 && 'appJwt' in security[0]) {
        const servers = operation.servers ?? item.servers ?? contract.servers;
        if (servers.every(({ url }) => url.endsWith('/api/apps/v1'))) expected.push(operation.operationId);
      }
    }
  }
  assert.deepEqual(Object.values(ns).flatMap(Object.keys).sort(), expected.sort());
  assert.ok(expected.length > 40);
  for (const name of ['issueAppToken', 'adminInstallApp', 'adminRegisterClientJwks']) {
    assert.ok(Object.values(ns).every((namespace) => !(name in namespace)));
  }
  const result = spawnSync(process.execPath, ['packages/connector-kit/scripts/generate.mjs', '--check'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('every operation delegates its exact method and encoded path to the common transport', async () => {
  const { parse } = await import('yaml');
  const contract = parse(await readFile(new URL('../../../apps/private/contract/openapi.yaml', import.meta.url), 'utf8'));
  const calls = [];
  const ns = createNamespaces({ request: async (request) => { calls.push(request); return {}; } });
  const operations = Object.values(ns).reduce((all, group) => Object.assign(all, group), {});
  for (const [path, item] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!operations[operation.operationId]) continue;
      const args = Object.fromEntries([...path.matchAll(/\{([^}]+)\}/g)].map((match) => [match[1], 'sample #?']));
      await operations[operation.operationId]({ path: args, body: {}, query: {} });
      const call = calls.at(-1);
      assert.equal(call.method, method.toUpperCase(), operation.operationId);
      assert.equal(call.path, path.replace(/\{[^}]+\}/g, 'sample%20%23%3F'), operation.operationId);
    }
  }
  assert.equal(calls.length, Object.keys(operations).length);
});

test('generator derives changed parameters, nested schemas and operation routing from source', async () => {
  const { parse, stringify } = await import('yaml');
  const { generate } = await import('../scripts/generate.mjs');
  const source = await readFile(new URL('../../../apps/private/contract/openapi.yaml', import.meta.url), 'utf8');
  const contract = parse(source);
  contract.paths['/catalog/products'].get.parameters.push({ name: 'requiredFilter', in: 'query', required: true, schema: { type: 'string', enum: ['new-filter'] } });
  contract.components.schemas.Product.required.push('generationProbe');
  contract.components.schemas.Product.properties.generationProbe = { type: 'array', items: { type: ['integer', 'null'] } };
  contract.paths['/catalog/probe'] = { get: { operationId: 'getGenerationProbe', tags: ['catalog'], responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Product' } } } } } } };
  const generated = generate(stringify(contract));
  assert.match(generated['generated.d.ts'], /"requiredFilter": "new-filter"/);
  assert.match(generated['generated.d.ts'], /"generationProbe": Array<\(number \| null\)>/);
  assert.match(generated['generated.d.ts'], /readonly listCatalogProducts: (?:\{ )?\(input:/);
  const module = await import(`data:text/javascript;base64,${Buffer.from(generated['generated.js']).toString('base64')}`);
  const calls = [];
  const ns = module.createNamespaces({ request: async (request) => { calls.push(request); return {}; } });
  assert.throws(() => ns.catalog.listCatalogProducts(), /required query argument/);
  await ns.catalog.getGenerationProbe();
  assert.equal(calls[0].path, '/catalog/probe');
});

test('generated types compile with positive and negative request/response assertions', () => {
  const result = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', 'packages/connector-kit/test/namespaces.types.ts'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('closed oneOf excludes sibling keys without narrowing open objects or anyOf', async () => {
  const { parse, stringify } = await import('yaml');
  const { generate } = await import('../scripts/generate.mjs');
  const contract = parse(await readFile(new URL('../../../apps/private/contract/openapi.yaml', import.meta.url), 'utf8'));
  const closed = (name) => ({ type: 'object', additionalProperties: false, required: [name], properties: { [name]: { type: 'number' } } });
  const left = closed('left');
  const right = closed('right');
  const schemas = {
    closedProbe: { oneOf: [left, right] },
    openProbe: { oneOf: [{ ...left, additionalProperties: true }, right] },
    anyProbe: { anyOf: [left, right] },
  };
  for (const [name, schema] of Object.entries(schemas)) {
    contract.paths[`/catalog/${name}`] = { post: { operationId: name, tags: ['catalog'], requestBody: { required: true, content: { 'application/json': { schema } } }, responses: { 204: { description: 'No content' } } } };
  }
  const declarations = generate(stringify(contract))['generated.d.ts'];
  const fixture = `import type { ContractOperations } from '../src/generated.js';
type Body<K extends keyof ContractOperations> = ContractOperations[K]['input']['body'];
const single: Body<'closedProbe'> = { left: 1 };
const other: Body<'closedProbe'> = { right: 2 };
// @ts-expect-error A closed oneOf cannot mix sibling-only properties.
const mixed: Body<'closedProbe'> = { left: 1, right: 2 };
const open: Body<'openProbe'> = { left: 1, right: 2, extra: true };
const any: Body<'anyProbe'> = { left: 1, right: 2 };
`;
  const directory = await mkdtemp(join(root, '.namespace-union-test-'));
  try {
    await mkdir(join(directory, 'test'));
    await mkdir(join(directory, 'src'));
    await writeFile(join(directory, 'test/closed-union-probe.ts'), fixture);
    await writeFile(join(directory, 'src/index.d.ts'), await readFile(join(root, 'packages/connector-kit/src/index.d.ts')));
    const compile = async (content) => {
      await writeFile(join(directory, 'src/generated.d.ts'), content);
      return spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--pretty', 'false', '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', 'test/closed-union-probe.ts'], { cwd: directory, encoding: 'utf8' });
    };
    const valid = await compile(declarations);
    assert.equal(valid.status, 0, valid.stderr || valid.stdout);
    const weakened = declarations.replace(/ & \{ (?:"[^"]+"\?: never; ?)+\}/g, '');
    assert.notEqual(weakened, declarations);
    const tampered = await compile(weakened);
    assert.equal(tampered.status, 1);
    assert.match(tampered.stdout, /closed-union-probe\.ts\(5,1\): error TS2578: Unused '@ts-expect-error' directive/);
    assert.equal(tampered.stdout.match(/error TS\d+/g)?.length, 1, 'Only the mixed-shape rejection assertion should fail after tampering');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('drift check refuses tampered runtime and declaration artifacts with exact findings', async () => {
  // Isolate the tamper from concurrent builds/vendor jobs in this checkout.
  const directory = await mkdtemp(join(root, '.namespace-generation-test-'));
  const paths = [
    'apps/private/contract/openapi.yaml',
    'packages/connector-kit/scripts/generate.mjs',
    'packages/connector-kit/src/generated.js',
    'packages/connector-kit/src/generated.d.ts',
  ];
  try {
    for (const path of paths) {
      const target = join(directory, path);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, await readFile(join(root, path)));
    }
    const run = () => spawnSync(process.execPath, ['packages/connector-kit/scripts/generate.mjs', '--check'], { cwd: directory, encoding: 'utf8' });
    assert.equal(run().status, 0);
    await writeFile(join(directory, paths[2]), '// removed runtime operation\n');
    await writeFile(join(directory, paths[3]), '// weakened declarations\n');
    const tampered = run();
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /Generated file is stale: packages\/connector-kit\/src\/generated\.js;/);
    assert.match(tampered.stderr, /Generated file is stale: packages\/connector-kit\/src\/generated\.d\.ts;/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
