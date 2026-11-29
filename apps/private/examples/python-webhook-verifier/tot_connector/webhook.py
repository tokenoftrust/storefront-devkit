"""Verify a Storefront Private Apps webhook delivery. Python 3.11+, stdlib only.

Order matches apps/private/webhooks-and-api.md and the Node connector-kit:
raw body size, RFC 9530 Content-Digest (sha-256), RFC 9421 `sig1` signature
(`@method`, `@target-uri`, `content-digest`; alg `rsa-v1_5-sha256` or
`ed25519`; created/keyid/alg params), CloudEvents envelope, tenant check, and a
replay guard on the event id. Only an event that passed every step is returned.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
import secrets
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol
from urllib.parse import urlsplit

from . import purecrypto

SIGNATURE_LABEL = "sig1"
REQUIRED_COMPONENTS = ("@method", "@target-uri", "content-digest")
SIGNATURE_ALGORITHMS = ("rsa-v1_5-sha256", "ed25519")
EVENT_TYPE_PREFIX = "com.tokenoftrust.storefront."
DEFAULT_MAX_BODY_BYTES = 1024 * 1024
SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60
_ENVELOPE_REQUIRED = (
    "specversion", "id", "source", "type", "time", "datacontenttype",
    "tenantid", "appinstallid", "dataschemaversion", "data",
)

# HTTP status for each refusal code (identical to the Node kit's WEBHOOK_REFUSALS).
WEBHOOK_REFUSALS: dict[str, int] = {
    "method_not_allowed": 405, "body_too_large": 413,
    "digest_missing": 400, "digest_malformed": 400, "digest_unsupported": 400, "digest_mismatch": 400,
    "signature_missing": 401, "signature_malformed": 401, "signature_coverage": 401,
    "unsupported_alg": 401, "signature_expired": 401, "unknown_key": 401, "signature_invalid": 401,
    "body_not_json": 400, "envelope_invalid": 400, "tenant_mismatch": 403,
    "replayed_event": 200,
}


class SeenEvents(Protocol):
    def claim(self, key: str, ttl_seconds: int) -> bool: ...
    def release(self, key: str) -> None: ...


class MemorySeenEvents:
    """In-process replay store. Production receivers use durable storage with a unique-key insert."""

    def __init__(self, max_entries: int = 100_000, now: Callable[[], float] = time.time) -> None:
        self.max_entries = max_entries
        self.now = now
        self._entries: dict[str, float] = {}

    def claim(self, key: str, ttl_seconds: int) -> bool:
        at = self.now()
        expires = self._entries.get(key)
        if expires is not None and expires > at:
            return False
        self._entries.pop(key, None)
        self._entries[key] = at + ttl_seconds
        while len(self._entries) > self.max_entries:
            self._entries.pop(next(iter(self._entries)))
        return True

    def release(self, key: str) -> None:
        self._entries.pop(key, None)


@dataclass(frozen=True)
class Verdict:
    ok: bool
    status: int
    code: str | None = None
    event: dict[str, Any] | None = None
    keyid: str | None = None
    created: int | None = None
    replay_key: str | None = None


# ------------------------------------------------------- RFC 8941 (the subset on the wire)

class _FieldError(ValueError):
    pass


_TOKEN = re.compile(r"[A-Za-z*][A-Za-z0-9!#$%&'*+\-.^_`|~:/]*")
_KEY = re.compile(r"[a-z*][a-z0-9_\-.*]*")


def _skip_ows(s: str, i: int) -> int:
    while i < len(s) and s[i] in " \t":
        i += 1
    return i


def _parse_string(s: str, i: int) -> tuple[str, int]:
    out, i = [], i + 1
    while i < len(s):
        c = s[i]
        if c == "\\":
            i += 1
            if i >= len(s) or s[i] not in '"\\':
                raise _FieldError("bad escape")
            out.append(s[i])
        elif c == '"':
            return "".join(out), i + 1
        elif not 0x20 <= ord(c) <= 0x7E:
            raise _FieldError("bad string character")
        else:
            out.append(c)
        i += 1
    raise _FieldError("unterminated string")


def _parse_bare_item(s: str, i: int) -> tuple[Any, int]:
    if i >= len(s):
        raise _FieldError("expected item")
    c = s[i]
    if c == '"':
        return _parse_string(s, i)
    if c == ":":
        end = s.find(":", i + 1)
        if end < 0:
            raise _FieldError("unterminated byte sequence")
        try:
            return base64.b64decode(s[i + 1:end], validate=True), end + 1
        except binascii.Error as exc:
            raise _FieldError("bad base64") from exc
    if c == "?":
        if s[i + 1:i + 2] not in ("0", "1"):
            raise _FieldError("bad boolean")
        return s[i + 1] == "1", i + 2
    m = re.compile(r"-?[0-9]+(\.[0-9]+)?").match(s, i)
    if m:
        text = m.group(0)
        return (float(text) if m.group(1) else int(text)), m.end()
    m = _TOKEN.match(s, i)
    if m:
        return ("token", m.group(0)), m.end()
    raise _FieldError("bad item")


def _parse_params(s: str, i: int) -> tuple[dict[str, Any], int]:
    params: dict[str, Any] = {}
    while i < len(s) and s[i] == ";":
        i = _skip_ows(s, i + 1)
        m = _KEY.match(s, i)
        if not m:
            raise _FieldError("bad parameter name")
        i = m.end()
        value: Any = True
        if i < len(s) and s[i] == "=":
            value, i = _parse_bare_item(s, i + 1)
        params[m.group(0)] = value
    return params, i


def parse_dictionary(text: str) -> dict[str, dict[str, Any]]:
    """Parse an RFC 8941 dictionary into {key: {"inner": bool, "value": ..., "params": {...}, "raw": str}}."""
    out: dict[str, dict[str, Any]] = {}
    i = _skip_ows(text, 0)
    while i < len(text):
        m = _KEY.match(text, i)
        if not m:
            raise _FieldError("bad dictionary key")
        key, i = m.group(0), m.end()
        start = i + 1
        if i < len(text) and text[i] == "=":
            if text[i + 1:i + 2] == "(":
                i += 2
                items: list[dict[str, Any]] = []
                while True:
                    i = _skip_ows(text, i)
                    if i >= len(text):
                        raise _FieldError("unterminated inner list")
                    if text[i] == ")":
                        i += 1
                        break
                    value, i = _parse_bare_item(text, i)
                    params, i = _parse_params(text, i)
                    items.append({"value": value, "params": params})
                params, i = _parse_params(text, i)
                out[key] = {"inner": True, "value": items, "params": params, "raw": text[start:i]}
            else:
                value, i = _parse_bare_item(text, i + 1)
                params, i = _parse_params(text, i)
                out[key] = {"inner": False, "value": value, "params": params, "raw": text[start:i]}
        else:
            params, i = _parse_params(text, i)
            out[key] = {"inner": False, "value": True, "params": params, "raw": ""}
        i = _skip_ows(text, i)
        if i < len(text):
            if text[i] != ",":
                raise _FieldError("expected comma")
            i = _skip_ows(text, i + 1)
            if i >= len(text):
                raise _FieldError("trailing comma")
    return out


# ------------------------------------------------------- headers, digest, signature

def normalize_headers(headers: Mapping[str, Any] | list[tuple[str, Any]]) -> dict[str, str]:
    items = headers.items() if isinstance(headers, Mapping) else headers
    out: dict[str, str] = {}
    for name, value in items:
        if value is None:
            continue
        out[str(name).lower()] = ", ".join(map(str, value)) if isinstance(value, (list, tuple)) else str(value)
    return out


def content_digest_for(body: bytes) -> str:
    return f"sha-256=:{base64.b64encode(hashlib.sha256(body).digest()).decode()}:"


def verify_content_digest(header: str | None, body: bytes) -> str | None:
    """None when the sha-256 Content-Digest matches the raw body, else a refusal code."""
    if not header:
        return "digest_missing"
    try:
        member = parse_dictionary(header).get("sha-256")
    except _FieldError:
        return "digest_malformed"
    if member is None:
        return "digest_unsupported"
    if member["inner"] or not isinstance(member["value"], bytes):
        return "digest_malformed"
    if not secrets.compare_digest(member["value"], hashlib.sha256(body).digest()):
        return "digest_mismatch"
    return None


def _b64url_int(value: str) -> int:
    return int.from_bytes(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)), "big")


def _b64url_bytes(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def verify_jwk_signature(jwk: Mapping[str, Any], alg: str, message: bytes, signature: bytes) -> bool:
    """Verify with a published JWK. RSA keys serve rsa-v1_5-sha256, OKP Ed25519 keys serve ed25519."""
    try:
        if alg == "rsa-v1_5-sha256" and jwk.get("kty") == "RSA":
            return purecrypto.rsa_verify_pkcs1_sha256(_b64url_int(jwk["n"]), _b64url_int(jwk["e"]), message, signature)
        if alg == "ed25519" and jwk.get("kty") == "OKP" and jwk.get("crv") == "Ed25519":
            return purecrypto.ed25519_verify(_b64url_bytes(jwk["x"]), message, signature)
    except (KeyError, ValueError, binascii.Error):
        return False
    return False


KeyResolver = Callable[[str], "Mapping[str, Any] | None"]


def verify_message_signature(
    *, method: str, target_uri: str, headers: Mapping[str, str], resolve_key: KeyResolver,
    now: float | None = None, max_age_seconds: int = 300, max_clock_skew_seconds: int = 60,
) -> tuple[str | None, dict[str, Any]]:
    """Return (refusal code or None, {"keyid", "created", "alg"})."""
    now = time.time() if now is None else now
    input_header, signature_header = headers.get("signature-input"), headers.get("signature")
    if not input_header or not signature_header:
        return "signature_missing", {}
    try:
        inputs, signatures = parse_dictionary(input_header), parse_dictionary(signature_header)
    except _FieldError:
        return "signature_malformed", {}
    entry, sig = inputs.get(SIGNATURE_LABEL), signatures.get(SIGNATURE_LABEL)
    if entry is None or sig is None:
        return "signature_missing", {}
    if not entry["inner"] or sig["inner"] or not isinstance(sig["value"], bytes):
        return "signature_malformed", {}

    names: list[str] = []
    for item in entry["value"]:
        if not isinstance(item["value"], str) or item["params"]:
            return "signature_malformed", {}
        names.append(item["value"])
    if len(set(names)) != len(names):
        return "signature_malformed", {}
    if not all(c in names for c in REQUIRED_COMPONENTS):
        return "signature_coverage", {}

    created, keyid, alg, expires = (entry["params"].get(k) for k in ("created", "keyid", "alg", "expires"))
    if not isinstance(created, int) or isinstance(created, bool):
        return "signature_malformed", {}
    if not isinstance(keyid, str) or not keyid:
        return "signature_malformed", {}
    if alg not in SIGNATURE_ALGORITHMS:
        return "unsupported_alg", {}
    if now - created > max_age_seconds or created - now > max_clock_skew_seconds:
        return "signature_expired", {}
    if expires is not None and (not isinstance(expires, int) or expires <= now):
        return "signature_expired", {}

    jwk = resolve_key(keyid)
    if jwk is None:
        return "unknown_key", {}

    lines: list[str] = []
    for name in names:
        if name == "@method":
            value: str | None = method.upper()
        elif name == "@target-uri":
            value = target_uri
        elif name.startswith("@"):
            value = None
        else:
            value = headers.get(name)
            value = value.strip() if value is not None else None
        if value is None:
            return "signature_malformed", {}
        lines.append(f'"{name}": {value}')
    lines.append(f'"@signature-params": {entry["raw"]}')
    if not verify_jwk_signature(jwk, alg, "\n".join(lines).encode(), sig["value"]):
        return "signature_invalid", {}
    return None, {"keyid": keyid, "created": created, "alg": alg}


# ------------------------------------------------------- receiver

def _envelope_problem(event: Any) -> str | None:
    if not isinstance(event, dict):
        return "not an object"
    for key in _ENVELOPE_REQUIRED:
        if key not in event:
            return f"missing {key}"
    if event["specversion"] != "1.0":
        return "specversion"
    if event["dataschemaversion"] != "1":
        return "dataschemaversion"
    if event["datacontenttype"] != "application/json":
        return "datacontenttype"
    for key in ("id", "source", "type", "time", "tenantid", "appinstallid"):
        if not isinstance(event[key], str) or not event[key]:
            return key
    if not event["type"].startswith(EVENT_TYPE_PREFIX):
        return "type"
    if not isinstance(event["data"], dict):
        return "data"
    return None


_SOURCE_TENANT = re.compile(r"^/tenants/([^/]+)(?:/|$)")


@dataclass
class WebhookVerifier:
    """Verify deliveries for one registered endpoint.

    endpoint: the webhook URL exactly as registered in tot-app.json (the signed `@target-uri`).
    keys: published `webhook_signing_keys` as {keyid: JWK} (RSA or OKP Ed25519), or a callable keyid -> JWK | None.
    """

    endpoint: str
    keys: Mapping[str, Mapping[str, Any]] | KeyResolver
    tenant: str | None = None
    app_install_id: str | None = None
    seen_events: SeenEvents = field(default_factory=MemorySeenEvents)
    max_age_seconds: int = 300
    max_clock_skew_seconds: int = 60
    replay_ttl_seconds: int = SEVEN_DAYS_SECONDS
    max_body_bytes: int = DEFAULT_MAX_BODY_BYTES
    now: Callable[[], float] = time.time

    def __post_init__(self) -> None:
        parts = urlsplit(self.endpoint)
        if not parts.scheme or not parts.netloc:
            raise ValueError("endpoint must be the absolute webhook URL registered in tot-app.json")

    def _resolve(self, keyid: str) -> Mapping[str, Any] | None:
        return self.keys(keyid) if callable(self.keys) else self.keys.get(keyid)

    def verify(self, method: str, headers: Mapping[str, Any] | list[tuple[str, Any]], body: bytes) -> Verdict:
        def refuse(code: str) -> Verdict:
            return Verdict(ok=False, status=WEBHOOK_REFUSALS[code], code=code)

        if method.upper() != "POST":
            return refuse("method_not_allowed")
        if len(body) > self.max_body_bytes:
            return refuse("body_too_large")
        h = normalize_headers(headers)
        problem = verify_content_digest(h.get("content-digest"), body)
        if problem:
            return refuse(problem)
        problem, meta = verify_message_signature(
            method="POST", target_uri=self.endpoint, headers=h, resolve_key=self._resolve, now=self.now(),
            max_age_seconds=self.max_age_seconds, max_clock_skew_seconds=self.max_clock_skew_seconds,
        )
        if problem:
            return refuse(problem)
        try:
            event = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return refuse("body_not_json")
        if _envelope_problem(event):
            return refuse("envelope_invalid")
        source = _SOURCE_TENANT.match(event["source"])
        if (
            (source and source.group(1) != event["tenantid"])
            or (self.tenant is not None and event["tenantid"] != self.tenant)
            or (self.app_install_id is not None and event["appinstallid"] != self.app_install_id)
        ):
            return refuse("tenant_mismatch")
        replay_key = f'{event["tenantid"]}/{event["id"]}'
        if not self.seen_events.claim(replay_key, self.replay_ttl_seconds):
            return refuse("replayed_event")
        return Verdict(ok=True, status=202, event=event, keyid=meta["keyid"], created=meta["created"], replay_key=replay_key)

    def release(self, replay_key: str) -> None:
        """Forget a claimed event id so the sender's retry is processed (call when your handler failed)."""
        self.seen_events.release(replay_key)
