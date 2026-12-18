// Web-Crypto-only Storefront Private App client, dual-kid JWKS derivation,
// and Storefront KMS vault provider credential hydration for Cloudflare Workers.
import { ApiClient } from '../api.js';
import { ConnectorAuthClient } from '../auth.js';
import { ApiError } from '../errors.js';
import { AuthorizationMetadata, resolveStoreBase } from '../metadata.js';
import { WebhookReceiver } from '../webhook.js';
import { lookupOwn, safeFetch } from './security.js';

export const DEFAULT_PROVIDER_CREDENTIALS_PATH = '/api/apps/internal/provider-credentials';

// Strict public-field allowlist: never rely on a denylist to strip private JWK fields.
const PUBLIC_JWK_ALLOWLIST = ['kty', 'crv', 'x', 'y', 'n', 'e', 'kid', 'use', 'alg'];

/**
 * Derive a strictly public JWK suitable for `GET /.well-known/jwks.json`.
 * Copies ONLY allowlisted public JWK members so private key material (`d`, `p`,
 * `q`, `dp`, `dq`, `qi`, `oth`, `k`, etc.) can never leak, even on explicit
 * public-key overrides.
 */
export function derivePublicJwk(jwk, fallbackKid) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) {
    throw new TypeError('signing JWK must be a JSON object');
  }
  const kty = lookupOwn(jwk, 'kty');
  if (typeof kty !== 'string' || kty === '') {
    throw new TypeError('signing JWK must declare kty');
  }

  const pub = {};
  for (const field of PUBLIC_JWK_ALLOWLIST) {
    const val = lookupOwn(jwk, field);
    if (typeof val === 'string' && val.trim() !== '') {
      pub[field] = val.trim();
    }
  }

  if (pub.kty === 'EC') {
    if (!pub.crv || !pub.x || !pub.y) throw new TypeError('EC JWK requires crv, x, and y');
    if (!pub.alg && pub.crv === 'P-256') pub.alg = 'ES256';
  } else if (pub.kty === 'RSA') {
    if (!pub.n || !pub.e) throw new TypeError('RSA JWK requires n and e');
    if (!pub.alg) pub.alg = 'RS256';
  } else if (pub.kty === 'OKP') {
    if (!pub.crv || !pub.x) throw new TypeError('OKP JWK requires crv and x');
    if (!pub.alg && pub.crv === 'Ed25519') pub.alg = 'EdDSA';
  } else {
    throw new TypeError(`unsupported JWK kty: ${pub.kty}`);
  }

  if (!pub.kid && typeof fallbackKid === 'string' && fallbackKid.trim() !== '') {
    pub.kid = fallbackKid.trim();
  }
  pub.use = 'sig';
  return pub;
}

function signingAlgorithmForJwk(jwk) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return null;
  const d = lookupOwn(jwk, 'd');
  if (typeof d !== 'string' || !d.trim()) return null;
  const kty = lookupOwn(jwk, 'kty');
  if (kty === 'EC' && lookupOwn(jwk, 'crv') === 'P-256') {
    const x = lookupOwn(jwk, 'x');
    const y = lookupOwn(jwk, 'y');
    if (typeof x !== 'string' || !x.trim() || typeof y !== 'string' || !y.trim()) return null;
    return { name: 'ECDSA', namedCurve: 'P-256' };
  }
  if (kty === 'RSA') {
    const n = lookupOwn(jwk, 'n');
    const e = lookupOwn(jwk, 'e');
    if (typeof n !== 'string' || !n.trim() || typeof e !== 'string' || !e.trim()) return null;
    return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  }
  return null;
}

/**
 * Verify that a configured signing key can actually be imported by WebCrypto
 * for `private_key_jwt` signing (EC P-256 / ES256 or RSA / RS256).
 */
export async function verifySigningKeyReady(privateKey) {
  const algorithm = signingAlgorithmForJwk(privateKey);
  if (!algorithm) return false;
  try {
    const { alg: _alg, key_ops: _ops, use: _use, ...material } = privateKey;
    const imported = await crypto.subtle.importKey('jwk', material, algorithm, false, ['sign']);
    return Boolean(imported && imported.type === 'private');
  } catch {
    return false;
  }
}

/**
 * Parse the Worker's configured signing key + public JWKS (supports dual-kid rotation).
 *
 * Env bindings:
 *   - `APP_PRIVATE_JWK` (canonical secret; falls back to `TOT_APP_PRIVATE_KEY_JWK`)
 *   - `APP_KEY_ID` / `TOT_APP_KEY_ID` (optional kid override if not embedded in JWK)
 *   - `TOT_APP_PREVIOUS_PUBLIC_JWK_JSON` (optional previous public JWK during rotation)
 *   - `TOT_APP_PUBLIC_JWKS_JSON` (optional explicit `{ keys: [...] }` override; still
 *     sanitized through `derivePublicJwk` allowlist)
 */
export function resolveWorkerSigningConfig(env = {}) {
  const rawPrivate =
    (typeof env.APP_PRIVATE_JWK === 'string' && env.APP_PRIVATE_JWK.trim()) ||
    (typeof env.TOT_APP_PRIVATE_KEY_JWK === 'string' && env.TOT_APP_PRIVATE_KEY_JWK.trim()) ||
    '';

  let privateKey = null;
  let keyId =
    (typeof env.APP_KEY_ID === 'string' && env.APP_KEY_ID.trim()) ||
    (typeof env.TOT_APP_KEY_ID === 'string' && env.TOT_APP_KEY_ID.trim()) ||
    undefined;

  if (rawPrivate) {
    privateKey = JSON.parse(rawPrivate);
    if (!privateKey || typeof privateKey !== 'object' || Array.isArray(privateKey)) {
      throw new TypeError('APP_PRIVATE_JWK must be a JWK JSON object');
    }
    if (!signingAlgorithmForJwk(privateKey)) {
      throw new TypeError('APP_PRIVATE_JWK must be a private EC P-256 or RSA JWK');
    }
    const embeddedKid = lookupOwn(privateKey, 'kid');
    if (!keyId && typeof embeddedKid === 'string' && embeddedKid.trim()) {
      keyId = embeddedKid.trim();
    }
  }

  const publicKeys = [];
  if (typeof env.TOT_APP_PUBLIC_JWKS_JSON === 'string' && env.TOT_APP_PUBLIC_JWKS_JSON.trim()) {
    const parsed = JSON.parse(env.TOT_APP_PUBLIC_JWKS_JSON);
    if (Array.isArray(parsed?.keys)) {
      for (const candidate of parsed.keys) {
        publicKeys.push(derivePublicJwk(candidate, lookupOwn(candidate, 'kid')));
      }
    }
  } else if (privateKey) {
    publicKeys.push(derivePublicJwk(privateKey, keyId));
    if (typeof env.TOT_APP_PREVIOUS_PUBLIC_JWK_JSON === 'string' && env.TOT_APP_PREVIOUS_PUBLIC_JWK_JSON.trim()) {
      const prev = JSON.parse(env.TOT_APP_PREVIOUS_PUBLIC_JWK_JSON);
      if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
        publicKeys.push(derivePublicJwk(prev, lookupOwn(prev, 'kid')));
      }
    }
  }

  return { privateKey, keyId, publicJwks: { keys: publicKeys } };
}

/** Refusal fields safe to log and branch on (never echoes bodies or credentials). */
export function refusalBody(err) {
  const body = { code: err.code };
  for (const key of ['holds', 'field', 'index', 'reasons']) {
    if (err[key] !== undefined) body[key] = err[key];
  }
  return body;
}

/**
 * Build a Storefront client (`auth`, `api`, `call`, `keys`, `receiver`) for one install
 * using shared `private_key_jwt` ES256/RS256 authentication.
 */
export function createWorkerTot({
  origin,
  metadataOrigin,
  tenant,
  clientId,
  privateKey,
  keyId,
  webhookEndpoint,
  installId,
  seenEvents,
  fetchImpl,
}) {
  if (!origin || !tenant || !clientId) {
    throw new Error('createWorkerTot requires origin, tenant, and clientId');
  }
  if (!privateKey) {
    throw new Error('APP_PRIVATE_JWK is not configured');
  }
  const io = fetchImpl ? { fetch: fetchImpl } : {};
  const auth = new ConnectorAuthClient({
    origin,
    tenant,
    clientId,
    method: 'private_key_jwt',
    privateKey,
    ...(keyId ? { keyId } : {}),
    ...io,
  });
  const api = new ApiClient({ origin, tenant, auth, ...io });
  const keys = new AuthorizationMetadata({ origin: metadataOrigin ?? origin, ...io });

  async function call(method, path, { query, body, idempotencyKey } = {}) {
    try {
      const res = await api.request({ method, path, query, body, idempotencyKey });
      return { ok: true, status: res.status, body: res.body, requestId: res.requestId };
    } catch (err) {
      if (err instanceof ApiError) {
        return {
          ok: false,
          status: err.status,
          body: refusalBody(err),
          requestId: err.requestId,
          retryAfterMs: err.retryAfterMs,
        };
      }
      throw err;
    }
  }

  function receiver() {
    if (!webhookEndpoint || !installId) {
      throw new Error('webhookEndpoint and installId are required for webhook verification');
    }
    return new WebhookReceiver({
      endpoint: webhookEndpoint,
      keys,
      tenant,
      appInstallId: installId,
      seenEvents,
    });
  }

  return { auth, api, call, keys, receiver };
}

/**
 * Pull decrypted per-(tenant, env, install) provider credentials and config from
 * Storefront's KMS-backed vault (`GET /api/apps/internal/provider-credentials`).
 * Keeps secrets strictly in memory and refuses redirects fail-closed.
 */
export async function fetchProviderCredentials({
  origin,
  tenant,
  auth,
  provider,
  credentialsPath = DEFAULT_PROVIDER_CREDENTIALS_PATH,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
  allowLoopbackHttp = false,
}) {
  if (typeof provider !== 'string' || !provider.trim()) {
    return { loaded: false, reason: 'provider_required', credentials: {}, config: {} };
  }
  const { base, bareOrigin } = resolveStoreBase(origin, tenant || undefined);
  const endpoint = `${base}${credentialsPath}?provider=${encodeURIComponent(provider.trim())}`;
  const token = await auth.getToken();
  const accessToken = token?.accessToken;
  if (typeof accessToken !== 'string' || !accessToken) {
    return { loaded: false, reason: 'token_unavailable', credentials: {}, config: {} };
  }

  let res;
  try {
    res = await safeFetch(
      endpoint,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
        },
      },
      {
        fetchImpl,
        allowedOrigins: [bareOrigin],
        allowLoopbackHttp,
        timeoutMs,
      },
    );
  } catch (err) {
    if (err?.code === 'redirect_refused') {
      return { loaded: false, reason: 'redirect_refused', status: err.status, credentials: {}, config: {} };
    }
    return { loaded: false, reason: err?.code ?? 'network_error', credentials: {}, config: {} };
  }

  if (!res.ok) {
    await res.body?.cancel?.().catch?.(() => {});
    return { loaded: false, reason: `http_${res.status}`, status: res.status, credentials: {}, config: {} };
  }
  let body;
  try {
    body = await res.json();
  } catch {
    return { loaded: false, reason: 'malformed_credentials_response', status: res.status, credentials: {}, config: {} };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.providers)) {
    return { loaded: false, reason: 'malformed_credentials_response', status: res.status, credentials: {}, config: {} };
  }
  const match = body.providers.find((p) => p && typeof p === 'object' && p.provider === provider.trim()) ?? null;
  if (!match) {
    return { loaded: false, reason: 'not_configured', credentials: {}, config: {} };
  }
  return {
    loaded: true,
    provider: match.provider,
    credentialSource: match.credentialSource ?? 'tenant',
    schemaVersion: typeof match.schemaVersion === 'number' ? match.schemaVersion : 1,
    keyVersion: typeof match.keyVersion === 'number' ? match.keyVersion : 1,
    sharedTestProvisioned: match.sharedTestProvisioned,
    credentials: match.credentials && typeof match.credentials === 'object' ? match.credentials : {},
    config: match.config && typeof match.config === 'object' ? match.config : {},
    updatedAt: match.updatedAt ?? null,
  };
}
