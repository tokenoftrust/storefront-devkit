# Python webhook verifier and `private_key_jwt` (Python 3.11+, stdlib only)

Reference code for Python connectors. Copy `tot_connector/` into your project. It is **not** a
published package (no PyPI, no `pyproject.toml`), and has no dependencies.

| Need | Use |
|---|---|
| Verify a webhook delivery | `WebhookVerifier(endpoint, keys).verify(method, headers, raw_body)` |
| Authenticate to `POST /api/apps/oauth/token` with `private_key_jwt` | `create_client_assertion(...)` + `token_request_body(...)` |

```python
from tot_connector import WebhookVerifier

verifier = WebhookVerifier(
    endpoint="https://connector.example.com/webhooks/tot",  # exactly as registered in tot-app.json
    keys=published_webhook_signing_keys,                     # {keyid: JWK}, RSA or OKP Ed25519
    tenant="acme", app_install_id="inst_123",
)
verdict = verifier.verify("POST", request_headers, raw_body_bytes)   # raw bytes, never re-serialized JSON
if not verdict.ok:
    respond(verdict.status, {"accepted": False, "code": verdict.code})
else:
    try:
        handle(verdict.event)
    except Exception:
        verifier.release(verdict.replay_key)   # let the sender's retry through
        raise
    respond(202, {"accepted": True})
```

Checks, in order (same refusal codes and HTTP statuses as `packages/connector-kit`): method, body
size, RFC 9530 `Content-Digest` (sha-256), RFC 9421 `sig1` over `"@method" "@target-uri"
"content-digest"` (alg `rsa-v1_5-sha256` or `ed25519`, `created` window, `keyid`), CloudEvents
envelope, tenant / install match, replay guard. `@target-uri` is the registered endpoint, never a value
read from the request. `MemorySeenEvents` is in-process only: use a durable unique-key store in production.

## Crypto note

Python's standard library has no RSA, Ed25519 or ECDSA, so `tot_connector/purecrypto.py` implements
them in pure Python to stay dependency-free. Verification touches only public data. **Signing code is
not constant-time**; for production signing use your platform's crypto library and keep this module for
verification, tests and local tooling.

## Tests

```sh
python3 -I -m unittest discover -s tests      # from this directory
npm run check                                  # from the repo root; also runs these via test/*.test.mjs
node scripts/make-fixtures.mjs                 # regenerate fixtures/deliveries.json (test keys only)
```

`fixtures/deliveries.json` is signed by Node Web Crypto, so the verifier is checked against an
independent implementation, and `test/python-verifier.test.mjs` has Node verify Python-signed assertions.
Python 3.11+ must be on `PATH` (`PYTHON=python3.12` to override); a missing interpreter fails the check.
