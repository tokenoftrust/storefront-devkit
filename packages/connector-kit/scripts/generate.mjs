// Build-time only. Vendored src/ has no dependency on this script or YAML.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const contractUrl = new URL('../../../apps/private/contract/openapi.yaml', import.meta.url);
const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const groups = ['commerce', 'catalog', 'apps', 'exports', 'attribution'];
const quote = JSON.stringify;
const union = (values) => [...new Set(values)].join(' | ') || 'never';

/** Deterministic, contract-only generation; exported so drift and schema handling can be tested. */
export function generate(source) {
  const doc = parse(source);
  const referenced = new Set();
  const resolve = (value) => {
    if (!value?.$ref) return value;
    const parts = value.$ref.split('/');
    if (parts.shift() !== '#') throw new Error('Only local contract references are supported');
    let found = doc;
    for (const part of parts) found = found?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    if (!found) throw new Error(`Unresolved contract reference: ${value.$ref}`);
    return found;
  };

  function type(schema = {}) {
    if (schema === true) return 'unknown';
    if (schema === false) return 'never';
    if (schema.$ref) {
      resolve(schema);
      if (!schema.$ref.startsWith('#/components/schemas/')) throw new Error('Expected a schema reference');
      const name = schema.$ref.slice('#/components/schemas/'.length).replace(/~1/g, '/').replace(/~0/g, '~');
      referenced.add(name);
      return `ContractSchemas[${quote(name)}]`;
    }
    if ('const' in schema) return quote(schema.const);
    if (schema.enum) return union(schema.enum.filter((value) => !schema.not || value !== schema.not.const).map(quote));
    if (schema.oneOf) {
      const branches = schema.oneOf.map(resolve);
      const keys = [...new Set(branches.flatMap((branch) => Object.keys(branch.properties ?? {})))];
      return `(${union(schema.oneOf.map((branch, index) => {
        const object = branches[index];
        const rendered = type(branch);
        if (object.additionalProperties !== false || !(object.type === 'object' || object.properties)) return rendered;
        // A plain TS union accepts a literal mixing properties from multiple branches.
        // For closed objects, explicitly forbid keys owned only by sibling branches.
        const excluded = keys.filter((key) => !Object.hasOwn(object.properties ?? {}, key));
        return excluded.length ? `(${rendered} & { ${excluded.map((key) => `${quote(key)}?: never;`).join(' ')} })` : rendered;
      }))})`;
    }
    if (schema.anyOf) return `(${union(schema.anyOf.map(type))})`;
    if (schema.allOf) {
      const { allOf, ...base } = schema;
      // The contract's purchased-label branch conditionally requires its label evidence.
      // Expand the finite discriminator into branches, so missing purchased evidence is a type error.
      const conditions = allOf.filter((entry) => entry.if);
      if (conditions.length) {
        if (allOf.length !== 1) throw new Error('Unsupported combined schema condition');
        const condition = conditions[0];
        const entries = Object.entries(condition.if.properties ?? {});
        if (entries.length !== 1 || !('const' in entries[0][1]) || !condition.then?.required || condition.else) {
          throw new Error('Unsupported schema condition');
        }
        const [name, { const: match }] = entries[0];
        const values = base.properties?.[name]?.enum;
        if (!values?.includes(match)) throw new Error('Conditional discriminator must have a finite enum');
        return `(${union(values.map((value) => type({
          ...base,
          required: [...(base.required ?? []), ...(value === match ? condition.then.required : [])],
          properties: { ...base.properties, [name]: { const: value } },
        })))})`;
      }
      return `(${[...(Object.keys(base).length ? [type(base)] : []), ...allOf.map(type)].join(' & ')})`;
    }
    if (Array.isArray(schema.type)) return `(${union(schema.type.map((item) => type({ ...schema, type: item })))})`;
    if (schema.nullable) return `(${type({ ...schema, nullable: false })} | null)`;
    if (schema.type === 'string') return 'string';
    if (schema.type === 'number' || schema.type === 'integer') return 'number';
    if (schema.type === 'boolean') return 'boolean';
    if (schema.type === 'null') return 'null';
    if (schema.type === 'array') return `Array<${type(schema.items)}>`;
    if (schema.type === 'object' || schema.properties || schema.additionalProperties) {
      const properties = Object.entries(schema.properties ?? {}).map(([name, value]) =>
        `${quote(name)}${schema.required?.includes(name) ? '' : '?'}: ${type(value)};`);
      if (schema.additionalProperties === true) properties.push('[key: string]: unknown;');
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        properties.push(`[key: string]: ${type(schema.additionalProperties)};`);
      }
      if (!properties.length) return schema.additionalProperties === false ? 'Record<string, never>' : 'Record<string, unknown>';
      return `{ ${properties.join(' ')} }`;
    }
    return 'unknown';
  }

  const operations = [];
  const ids = new Set();
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!methods.has(method)) continue;
      const security = operation.security ?? doc.security ?? [];
      const servers = operation.servers ?? item.servers ?? doc.servers ?? [];
      if (security.length !== 1 || Object.keys(security[0]).length !== 1 || !('appJwt' in security[0])) continue;
      if (!servers.length || !servers.every(({ url }) => url.endsWith('/api/apps/v1'))) continue;
      if (!path.startsWith('/') || /^\/(admin|oauth)(\/|$)/.test(path)) throw new Error('Bearer operation outside the app API');
      const id = operation.operationId;
      if (!id || ids.has(id)) throw new Error('Every generated operation needs a unique operationId');
      ids.add(id);
      const tags = operation.tags ?? [];
      const group = tags.includes('catalog') ? 'catalog' : tags.includes('exports') ? 'exports'
        : tags.includes('attribution') ? 'attribution' : tags.some((tag) => ['metadata', 'webhooks'].includes(tag)) ? 'apps' : 'commerce';
      // Operation parameters override path-item parameters by name and location.
      const parameters = [...new Map([...(item.parameters ?? []), ...(operation.parameters ?? [])]
        .map(resolve).map((parameter) => [`${parameter.in}:${parameter.name}`, parameter])).values()];
      const pathParams = parameters.filter((p) => p.in === 'path');
      const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
      if (placeholders.length !== pathParams.length || placeholders.some((name) => !pathParams.some((p) => p.name === name && p.required))) {
        throw new Error(`Missing required path schema: ${id}`);
      }
      const queryParams = parameters.filter((p) => p.in === 'query');
      const parameterType = (params) => type({ type: 'object', properties: Object.fromEntries(params.map((p) => [p.name, p.schema])), required: params.filter((p) => p.required).map((p) => p.name) });
      const body = resolve(operation.requestBody);
      const bodySchemas = Object.values(body?.content ?? {}).map((entry) => entry.schema);
      const pathType = pathParams.length ? parameterType(pathParams) : 'never';
      const queryType = queryParams.length ? parameterType(queryParams) : 'never';
      const bodyType = bodySchemas.length ? union(bodySchemas.map(type)) : 'never';
      const responses = Object.entries(operation.responses ?? {}).filter(([status]) => /^2\d\d$/.test(status))
        .flatMap(([, response]) => {
          const entries = Object.values(resolve(response).content ?? {});
          return entries.length ? entries.map((entry) => type(entry.schema)) : ['null'];
        });
      if (!responses.length) throw new Error(`Missing success response: ${id}`);
      const queryRequired = queryParams.some((p) => p.required);
      const fields = [`path${pathParams.length ? '' : '?'}: ${pathType}`, `query${queryRequired ? '' : '?'}: ${queryType}`, `body${body?.required ? '' : '?'}: ${bodyType}`];
      const write = !['get', 'head', 'options'].includes(method);
      const input = `Omit<${write ? 'ApiWriteOptions' : 'ApiReadOptions'}, 'query'> & { ${fields.join('; ')} }`;
      const projection = operation['x-tot-field-projection'];
      const unprojectedResponse = projection ? type({ $ref: projection.defaultResponse }) : null;
      operations.push({ unprojectedResponse, id, group, path, method: method.toUpperCase(), pathParams: pathParams.map((p) => p.name), queryRequired: queryParams.filter((p) => p.required).map((p) => p.name), bodyRequired: !!body?.required, input, response: union(responses), required: pathParams.length > 0 || queryRequired || !!body?.required, scope: operation['x-requiredScope'] ?? null, maturity: operation['x-tot-maturity'] });
    }
  }

  const schemaTypes = new Map();
  // Rendering references grows the set, traversing only the public operations' reachable graph.
  for (const name of referenced) schemaTypes.set(name, type(doc.components.schemas[name]));
  const header = `// Generated from apps/private/contract/openapi.yaml (${doc.info.version}). Do not edit.\n// Source SHA-256: ${createHash('sha256').update(source).digest('hex')}\n// Regenerate: npm run generate\n`;
  const signature = (op) => {
    const input = `ContractOperations[${quote(op.id)}]['input']`;
    const response = `ContractOperations[${quote(op.id)}]['response']`;
    const optional = op.required ? '' : '?';
    if (!op.unprojectedResponse) return `(input${optional}: ${input}) => Promise<ApiResponse<${response}>>`;
    // The no-fields overload preserves existing required properties. An optional/dynamic
    // fields value uses the conservative union, so selected leaves are never promised.
    return `{ (input${optional}: WithoutFields<${input}>): Promise<ApiResponse<${op.unprojectedResponse}>>; (input${optional}: ${input}): Promise<ApiResponse<${response}>>; }`;
  };
  const dts = `${header}import type { ApiClient, ApiReadOptions, ApiWriteOptions, ApiResponse } from './index.js';\n\n/** Wire schemas. String formats and numeric bounds remain server-validated. */\nexport interface ContractSchemas {\n${[...schemaTypes].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([name, value]) => `  ${quote(name)}: ${value};`).join('\n')}\n}\n\nexport interface ContractOperations {\n${operations.map((op) => `  ${quote(op.id)}: { input: ${op.input}; response: ${op.response} };`).join('\n')}\n}\n\n/** Internal no-projection overload input. */\ntype WithoutFields<T extends { query?: unknown }> = T & { query?: { fields?: never } };\n\nexport interface ApiNamespaces {\n${groups.map((group) => `  readonly ${group}: {\n${operations.filter((op) => op.group === group).map((op) => `    /** ${op.method} ${op.path}; ${op.maturity}; scope: ${op.scope ?? 'app token'}. */\n    readonly ${op.id}: ${signature(op)};`).join('\n')}\n  };`).join('\n')}\n}\n\nexport function createNamespaces(api: Pick<ApiClient, 'request'>): ApiNamespaces;\n`;
  const definitions = operations.map(({ id, group, path, method, pathParams, queryRequired, bodyRequired }) => ({ id, group, path, method, pathParams, queryRequired, bodyRequired }));
  const js = `${header}\nconst definitions = ${JSON.stringify(definitions, null, 2)};\n\n/** Bind the contract operations to the client's existing auth/retry/error transport. */\nexport function createNamespaces(api) {\n  if (!api || typeof api.request !== 'function') throw new TypeError('api must provide request()');\n  const namespaces = Object.fromEntries(${JSON.stringify(groups)}.map((name) => [name, {}]));\n  for (const operation of definitions) {\n    namespaces[operation.group][operation.id] = (input = {}) => {\n      let path = operation.path;\n      for (const name of operation.pathParams) {\n        const value = input.path?.[name];\n        if (typeof value !== 'string' || !value || value === '.' || value === '..') throw new TypeError('A required path argument is invalid');\n        path = path.replace('{' + name + '}', encodeURIComponent(value));\n      }\n      if (operation.bodyRequired && input.body === undefined) throw new TypeError('A request body is required');\n      for (const name of operation.queryRequired) {\n        if (input.query?.[name] === undefined) throw new TypeError('A required query argument is missing');\n      }\n      const request = { method: operation.method, path };\n      for (const key of ['query', 'body', 'idempotencyKey', 'traceparent', 'headers', 'signal']) {\n        if (input[key] !== undefined) request[key] = input[key];\n      }\n      return api.request(request);\n    };\n  }\n  for (const namespace of Object.values(namespaces)) Object.freeze(namespace);\n  return Object.freeze(namespaces);\n}\n`;
  return { 'generated.js': js, 'generated.d.ts': dts };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const source = await readFile(contractUrl, 'utf8');
  const outputs = generate(source);
  for (const [name, content] of Object.entries(outputs)) {
    const target = new URL(`../src/${name}`, import.meta.url);
    if (process.argv.includes('--check')) {
      const existing = await readFile(target, 'utf8').catch(() => null);
      if (existing !== content) {
        console.error(`Generated file is stale: packages/connector-kit/src/${name}; run npm run generate`);
        process.exitCode = 1;
      }
    } else await writeFile(target, content);
  }
}
