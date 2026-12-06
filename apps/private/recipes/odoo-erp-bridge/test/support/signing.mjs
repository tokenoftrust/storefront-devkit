// Offline ephemeral Ed25519 RFC 9421 delivery signer for --self-test and unit tests.
// Lives under test/ so recipe runtime sources delegate 100% of signature/digest verification
// to vendored connector-kit.
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { StaticSigningKeys } from '../../vendor/connector-kit/index.js';

export function createTestWebhookSigner({ keyid = 'odoo-conformance-ed-1' } = {}) {
  const pair = generateKeyPairSync('ed25519');
  const publicJwk = {
    ...pair.publicKey.export({ format: 'jwk' }),
    kid: keyid,
    alg: 'EdDSA',
    use: 'sig',
  };
  const keys = new StaticSigningKeys({ keys: [publicJwk] });

  function signDelivery(event, { endpoint, created = Math.floor(Date.now() / 1000), tamperBody = false } = {}) {
    const signedBody = JSON.stringify(event);
    const digest = `sha-256=:${createHash('sha256').update(signedBody).digest('base64')}:`;
    const params = `("@method" "@target-uri" "content-digest");created=${created};keyid="${keyid}";alg="ed25519"`;
    const base = `"@method": POST\n"@target-uri": ${endpoint}\n"content-digest": ${digest}\n"@signature-params": ${params}`;
    const sig = cryptoSign(null, Buffer.from(base), pair.privateKey).toString('base64');
    const wireBody = tamperBody ? JSON.stringify({ ...event, tampered: true }) : signedBody;
    return new Request(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-digest': digest,
        'signature-input': `sig1=${params}`,
        signature: `sig1=:${sig}:`,
      },
      body: wireBody,
    });
  }

  return { keys, keyid, signDelivery };
}
