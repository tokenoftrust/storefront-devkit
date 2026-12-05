import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { parse } from 'yaml';

const read = (name) => readFileSync(new URL(`../../../apps/private/contract/${name}`, import.meta.url), 'utf8');
const contract = parse(read('openapi.yaml'));
const manifest = JSON.parse(read('tot-app.schema.json'));
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
const operations = Object.values(contract.paths).flatMap((item) => Object.values(item))
  .filter((operation) => operation && typeof operation === 'object' && operation.operationId);
const requiredFields = (value, expected) => Object.fromEntries(Object.keys(expected).map((key) => [key, value?.[key]]));
const resolve = (schema) => schema?.$ref ? schema.$ref.slice(2).split('/').reduce((value, key) => value[key], contract) : schema;
const compileComponent = (name, schemas = contract.components.schemas) => ajv.compile({
  $ref: `#/components/schemas/${name}`, components: { schemas },
});

test('fields query schema accepts bounded positive leaf selectors only', () => {
  const schema = contract.components.schemas.FieldsQuery;
  assert.ok(schema, 'FieldsQuery must exist in the canonical contract');
  const validate = ajv.compile(schema);
  for (const value of ['id', 'id,status', 'lineItems.sku', 'one.two.three']) {
    assert.equal(validate(value), true, `${value}: ${ajv.errorsText(validate.errors)}`);
  }
  for (const value of ['', '*', 'lineItems.*', '+id', '-id', 'id,', ',id', 'id,,status',
    'id, status', ' id', 'id ', 'lineItems..sku', '.id', 'id.', 'one.two.three.four',
    '__proto__', 'prototype', 'constructor', 'lineItems.constructor',
    Array.from({ length: 65 }, (_, index) => `field${index}`).join(','), 'x'.repeat(2049)]) {
    assert.equal(validate(value), false, `invalid selector accepted: ${value.slice(0, 80)}`);
  }
  assert.equal(schema.maxLength, 2048);
});

test('projection has explicit bounds and an unconditional Contact Vault exclusion', () => {
  const expected = {
    maturity: 'concept', maxFields: 64, maxLength: 2048,
    maxRelationDepth: 2, contactVaultProjectable: false,
  };
  assert.deepEqual(requiredFields(contract['x-tot-field-projection'], expected), expected);
  const parameter = contract.components.parameters.Fields;
  assert.ok(parameter, 'Fields parameter must exist');
  assert.equal(parameter.name, 'fields');
  assert.equal(parameter.in, 'query');
  assert.equal(parameter.schema.$ref, '#/components/schemas/FieldsQuery');
});

test('every allowed field resolves to an existing entity leaf, with additional_data opaque', () => {
  const entities = {
    getCatalogProduct: 'Product', listCatalogProducts: 'Product',
    getOrder: 'Order', listOrders: 'Order', listFulfillmentAssignments: 'FulfillmentAssignment',
  };
  for (const [id, entity] of Object.entries(entities)) {
    const operation = operations.find((item) => item.operationId === id);
    const allowed = operation['x-tot-field-projection']?.allowedFields;
    assert.ok(allowed?.length, `${id}: missing explicit allowlist`);
    for (const path of allowed) {
      let schema = contract.components.schemas[entity];
      for (const segment of path.split('.')) {
        schema = resolve(schema);
        if (schema.type === 'array') schema = resolve(schema.items);
        schema = schema.properties?.[segment];
        assert.ok(schema, `${id}: ${path} does not resolve in ${entity}`);
      }
      schema = resolve(schema);
      if (path === 'additional_data') {
        assert.deepEqual(schema, contract.components.schemas.AdditionalData);
        continue;
      }
      if (schema.type === 'array') schema = resolve(schema.items);
      assert.ok(schema.type !== 'object' && !schema.properties && schema.type !== 'array', `${id}: ${path} implicitly selects a relation`);
    }
  }
});

test('projection is explicitly opted into and excludes sensitive contact operations', () => {
  const selected = operations.filter((operation) => operation['x-tot-field-projection']);
  assert.deepEqual(selected.map((operation) => operation.operationId).sort(), [
    'getCatalogProduct', 'getOrder', 'listCatalogProducts', 'listFulfillmentAssignments', 'listOrders',
  ].sort());
  for (const operation of selected) {
    assert.equal(operation['x-tot-maturity'], 'alpha', operation.operationId);
    assert.ok(operation.parameters.some((parameter) => parameter.$ref === '#/components/parameters/Fields'), operation.operationId);
    const policy = operation['x-tot-field-projection'];
    assert.equal(policy.maxRelationDepth, 2, operation.operationId);
    assert.ok(Array.isArray(policy.allowedFields) && policy.allowedFields.length > 0, operation.operationId);
    assert.equal(new Set(policy.allowedFields).size, policy.allowedFields.length, operation.operationId);
    for (const field of policy.allowedFields) {
      assert.ok(!field.includes('*'), `${operation.operationId}: wildcard allowlist entry`);
      assert.ok(field.split('.').length <= 3, `${operation.operationId}: depth overflow`);
      assert.ok(!field.split('.').some((part) => /^(?:email|phone|address|recipient|contact|contactVault|__proto__|prototype|constructor)$/i.test(part)), `${operation.operationId}: prohibited field path`);
    }
  }
  for (const operation of operations.filter((item) => /recipient|marketingcontact/i.test(item.operationId))) {
    assert.ok(!operation['x-tot-field-projection'], `${operation.operationId}: sensitive operation opted in`);
    assert.ok(!(operation.parameters ?? []).some((parameter) => parameter.$ref === '#/components/parameters/Fields'), operation.operationId);
  }
});

const declaration = () => ({
  type: 'object', additionalProperties: false, maxProperties: 32,
  properties: {
    warehouse: { type: 'string', maxLength: 128 },
    priority: { type: 'boolean' },
    score: { type: 'number', minimum: -1000000000000, maximum: 1000000000000 },
  },
});
const sampleManifest = JSON.parse(readFileSync(new URL('../../../apps/private/samples/fulfillment-connector/tot-app.json', import.meta.url), 'utf8'));
const withDeclaration = (value = declaration()) => ({ ...sampleManifest, additional_data: { orders: value } });

test('manifest validates bounded declarations for each supported resource', () => {
  assert.ok(manifest.properties.additional_data, 'manifest must declare additional_data');
  const validate = ajv.compile(manifest);
  assert.equal(validate(sampleManifest), true, 'existing manifests remain valid');
  for (const resource of ['orders', 'fulfillment', 'catalog']) {
    const value = { ...sampleManifest, additional_data: { [resource]: declaration() } };
    assert.equal(validate(value), true, `${resource}: ${ajv.errorsText(validate.errors)}`);
  }
  assert.equal(validate({ ...sampleManifest, additional_data: { orders: declaration(), fulfillment: declaration(), catalog: declaration() } }), true);
});

test('manifest refuses unbounded, nested, foreign-namespace and executable schema declarations', () => {
  assert.ok(manifest.properties.additional_data, 'manifest must declare additional_data');
  const validate = ajv.compile(manifest);
  const invalidDeclarations = [
    { ...declaration(), additionalProperties: true },
    { ...declaration(), maxProperties: 33 },
    { ...declaration(), namespace: 'com.example.other' },
    { ...declaration(), required: ['warehouse'] },
    { ...declaration(), $ref: 'https://example.invalid/schema' },
    { ...declaration(), properties: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`field${index}`, { type: 'boolean' }])) },
    ...['__proto__', 'prototype', 'constructor', 'x'.repeat(65), 'with.dot', 'with-dash'].map((key) => ({ ...declaration(), properties: Object.fromEntries([[key, { type: 'boolean' }]]) })),
    ...[
      { type: 'string' }, { type: 'string', maxLength: 0 }, { type: 'string', maxLength: 1025 },
      { type: 'string', maxLength: 128, pattern: '.*' },
      { type: 'number' }, { type: 'number', minimum: -1000000000001, maximum: 1000000000000 },
      { type: 'number', minimum: -1000000000000, maximum: 1000000000001 },
      { type: 'object', properties: {} }, { type: 'array', items: { type: 'boolean' } },
      { $ref: '#/$defs/anything' }, { type: 'boolean', default: true },
    ].map((field) => ({ ...declaration(), properties: { value: field } })),
  ];
  for (const value of invalidDeclarations) {
    assert.equal(validate(withDeclaration(value)), false, `invalid declaration accepted: ${JSON.stringify(value)}`);
  }
  for (const value of [{}, { other: declaration() }, { 'com.example.other': declaration() }]) {
    assert.equal(validate({ ...sampleManifest, additional_data: value }), false, 'invalid resource or namespace accepted');
  }
});

test('additional_data declares identical runtime bounds in OpenAPI and manifest', () => {
  const expected = { maturity: 'concept', maxProperties: 32, maxKeyLength: 64, maxStringLength: 1024, maxBytes: 16384, maxDepth: 1 };
  assert.deepEqual(requiredFields(contract['x-tot-additional-data'], expected), expected);
  assert.deepEqual(requiredFields(manifest.properties.additional_data?.['x-tot-additional-data'], expected), expected);
});

test('additional_data values enforce scalar bounds and a single valid namespace', () => {
  const validate = compileComponent('AdditionalData');
  for (const value of [{}, { 'com.example.connector': {} },
    { 'com.example.connector': { warehouse: 'sample', priority: true, score: 1000000000000 } }]) {
    assert.equal(validate(value), true, ajv.errorsText(validate.errors));
  }
  const badValues = [
    { 'not-a-namespace': {} }, { ['a.'.repeat(64) + 'a']: {} },
    { 'com.example.one': {}, 'com.example.two': {} },
    ...[null, [], { nested: {} }, { value: [] }, { value: null }, { value: 'x'.repeat(1025) },
      { value: -1000000000001 }, { value: 1000000000001 },
      Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`field${index}`, true])),
      ...['constructor', 'prototype', '__proto__', 'x'.repeat(65)].map((key) => Object.fromEntries([[key, true]])),
    ].map((value) => ({ 'com.example.connector': value })),
  ];
  for (const value of badValues) assert.equal(validate(value), false, `invalid additional_data accepted: ${JSON.stringify(value)}`);
});

test('projection preserves the complete opaque additional_data schema', () => {
  for (const entity of ['Product', 'Order', 'FulfillmentAssignment']) {
    const original = resolve(contract.components.schemas[entity].properties.additional_data);
    const projected = resolve(contract.components.schemas[`Projected${entity}`].properties.additional_data);
    assert.deepEqual(projected, original, `${entity}: opaque namespace restrictions changed under projection`);
  }
});

test('negative fixtures detect removal of string bounds and prototype protection', () => {
  const original = compileComponent('AdditionalDataValue');
  const tooLong = { value: 'x'.repeat(1025) };
  const reserved = JSON.parse('{"constructor":true}');
  assert.equal(original(tooLong), false);
  assert.ok(original.errors.some((error) => error.keyword === 'maxLength'), 'specific string bound finding');
  assert.equal(original(reserved), false);
  assert.ok(original.errors.some((error) => error.keyword === 'propertyNames'), 'specific reserved-name finding');

  const withoutLength = structuredClone(contract.components.schemas);
  delete withoutLength.AdditionalDataValue.additionalProperties.oneOf.find((branch) => branch.type === 'string').maxLength;
  assert.equal(compileComponent('AdditionalDataValue', withoutLength)(tooLong), true, 'tamper must expose missing string bound');
  const withoutReservedNames = structuredClone(contract.components.schemas);
  delete withoutReservedNames.AdditionalDataValue.propertyNames;
  assert.equal(compileComponent('AdditionalDataValue', withoutReservedNames)(reserved), true, 'tamper must expose missing reserved-name guard');
});

test('projection and additional_data refusals have deterministic status codes and documentation', () => {
  const catalog = JSON.parse(read('error-codes.json'));
  const docs = readFileSync(new URL('../../../apps/private/error-codes.md', import.meta.url), 'utf8');
  for (const [code, status] of Object.entries({ fields_invalid: 400,
    fields_not_allowed: 403, additional_data_invalid: 400, additional_data_namespace_denied: 403 })) {
    const entry = catalog.codes.find((candidate) => candidate.code === code);
    assert.ok(entry, `missing refusal: ${code}`);
    assert.deepEqual(entry.statuses, [status], code);
    assert.equal(entry.retryable, false, code);
    assert.ok(docs.includes(`\`${code}\``), `missing documented refusal: ${code}`);
  }
});

test('all schema-level query failures including depth use the same deterministic code', () => {
  const validate = new Ajv2020({ strict: false }).compile(contract.components.schemas.FieldsQuery);
  assert.equal(validate('a.b.c.d'), false);
  assert.equal(contract['x-tot-field-projection'].validationErrorCode, 'fields_invalid');
  assert.ok(!JSON.parse(read("error-codes.json")).codes.some(({ code }) => code === 'fields_depth_exceeded'));
});
