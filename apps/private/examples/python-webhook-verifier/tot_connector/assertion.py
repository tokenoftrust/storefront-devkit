"""RFC 7523 `private_key_jwt` client assertions for POST /api/apps/oauth/token. Python 3.11+, stdlib only.

Signs RS256 (RSA JWK) or ES256 (EC P-256 JWK) with the pure-Python reference
crypto in purecrypto.py. The gateway refuses an assertion whose `exp` is more
than 300 seconds ahead. Never log an assertion or a private key.
"""
from __future__ import annotations

import base64
import json
import time
import urllib.parse
import uuid
from collections.abc import Mapping
from typing import Any

from . import purecrypto

CLIENT_ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
MAX_ASSERTION_LIFETIME_SECONDS = 300


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _int(jwk: Mapping[str, Any], name: str) -> int:
    value = jwk[name]
    return int.from_bytes(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)), "big")


def create_client_assertion(
    *, client_id: str, token_endpoint: str, private_jwk: Mapping[str, Any], key_id: str | None = None,
    lifetime_seconds: int = 60, now: float | None = None, jti: str | None = None,
) -> str:
    """A signed assertion. `token_endpoint` is the audience: the exact token URL you will POST to."""
    if not client_id:
        raise ValueError("client_id is required")
    if not 1 <= lifetime_seconds <= MAX_ASSERTION_LIFETIME_SECONDS:
        raise ValueError(f"lifetime_seconds must be in 1..{MAX_ASSERTION_LIFETIME_SECONDS}")
    kty = private_jwk.get("kty")
    if "d" not in private_jwk:
        raise ValueError("private_jwk must be a private JWK")
    if kty == "RSA":
        alg = "RS256"
    elif kty == "EC" and private_jwk.get("crv") == "P-256":
        alg = "ES256"
    else:
        raise ValueError("private_jwk must be an RSA key or an EC P-256 key")
    kid = key_id or private_jwk.get("kid")
    iat = int(time.time() if now is None else now)
    header = {"alg": alg, "typ": "JWT", **({"kid": kid} if kid else {})}
    payload = {
        "iss": client_id, "sub": client_id, "aud": token_endpoint,
        "iat": iat, "exp": iat + lifetime_seconds, "jti": jti or str(uuid.uuid4()),
    }
    signing_input = f"{_b64url(json.dumps(header, separators=(',', ':')).encode())}.{_b64url(json.dumps(payload, separators=(',', ':')).encode())}"
    if alg == "RS256":
        signature = purecrypto.rsa_sign_pkcs1_sha256(_int(private_jwk, "n"), _int(private_jwk, "d"), signing_input.encode())
    else:
        signature = purecrypto.ecdsa_p256_sign(_int(private_jwk, "d"), signing_input.encode())
    return f"{signing_input}.{_b64url(signature)}"


def token_request_body(client_id: str, assertion: str) -> str:
    """The form body for the client-credentials grant authenticated with `private_key_jwt`."""
    return urllib.parse.urlencode({
        "grant_type": "client_credentials",
        "client_id": client_id,
        "client_assertion_type": CLIENT_ASSERTION_TYPE,
        "client_assertion": assertion,
    })


def verify_client_assertion(assertion: str, public_jwk: Mapping[str, Any]) -> dict[str, Any]:
    """Check an assertion's signature against a public JWK and return its claims (for tests and diagnostics)."""
    head_b64, body_b64, sig_b64 = assertion.split(".")
    pad = lambda s: s + "=" * (-len(s) % 4)  # noqa: E731
    header = json.loads(base64.urlsafe_b64decode(pad(head_b64)))
    signature = base64.urlsafe_b64decode(pad(sig_b64))
    message = f"{head_b64}.{body_b64}".encode()
    if header["alg"] == "RS256" and public_jwk.get("kty") == "RSA":
        ok = purecrypto.rsa_verify_pkcs1_sha256(_int(public_jwk, "n"), _int(public_jwk, "e"), message, signature)
    elif header["alg"] == "ES256" and public_jwk.get("kty") == "EC":
        ok = purecrypto.ecdsa_p256_verify(_int(public_jwk, "x"), _int(public_jwk, "y"), message, signature)
    else:
        ok = False
    if not ok:
        raise ValueError("assertion signature is invalid")
    return json.loads(base64.urlsafe_b64decode(pad(body_b64)))
