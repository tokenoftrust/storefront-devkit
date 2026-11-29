"""Pure-Python asymmetric crypto for the reference verifier (stdlib only).

Python's standard library has no RSA, Ed25519 or ECDSA, so a zero-dependency
reference has to carry them. This is READABLE REFERENCE CODE, not a hardened
crypto library: it is not constant-time, so keep private keys out of any shared
or multi-tenant process. Verification handles only public data. For production
signing, prefer your platform's crypto library.

Provides: RSASSA-PKCS1-v1_5/SHA-256 verify and sign, Ed25519 verify, and
ECDSA P-256/SHA-256 sign and verify (raw r||s signatures, as JWS and RFC 9421).
"""
from __future__ import annotations

import hashlib
import secrets

# ---------------------------------------------------------------- RSA PKCS#1 v1.5

_SHA256_DIGEST_INFO = bytes.fromhex("3031300d060960864801650304020105000420")


def _emsa_pkcs1_v15(message: bytes, em_len: int) -> bytes:
    t = _SHA256_DIGEST_INFO + hashlib.sha256(message).digest()
    if em_len < len(t) + 11:
        raise ValueError("RSA modulus too short")
    return b"\x00\x01" + b"\xff" * (em_len - len(t) - 3) + b"\x00" + t


def rsa_verify_pkcs1_sha256(n: int, e: int, message: bytes, signature: bytes) -> bool:
    k = (n.bit_length() + 7) // 8
    if len(signature) != k:
        return False
    s = int.from_bytes(signature, "big")
    if s >= n:
        return False
    em = pow(s, e, n).to_bytes(k, "big")
    try:
        expected = _emsa_pkcs1_v15(message, k)
    except ValueError:
        return False
    return secrets.compare_digest(em, expected)


def rsa_sign_pkcs1_sha256(n: int, d: int, message: bytes) -> bytes:
    k = (n.bit_length() + 7) // 8
    em = int.from_bytes(_emsa_pkcs1_v15(message, k), "big")
    return pow(em, d, n).to_bytes(k, "big")


# ---------------------------------------------------------------- Ed25519 (RFC 8032)

_P = 2**255 - 19
_Q = 2**252 + 27742317777372353535851937790883648493
_D = -121665 * pow(121666, _P - 2, _P) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _recover_x(y: int, sign: int) -> int | None:
    if y >= _P:
        return None
    x2 = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (_P + 3) // 8, _P)
    if (x * x - x2) % _P != 0:
        x = x * _I % _P
    if (x * x - x2) % _P != 0:
        return None
    if (x & 1) != sign:
        x = _P - x
    return x


_GY = 4 * pow(5, _P - 2, _P) % _P
_G = (_recover_x(_GY, 0), _GY, 1, _recover_x(_GY, 0) * _GY % _P)  # extended coordinates


def _ed_add(a, b):
    a1 = (a[1] - a[0]) * (b[1] - b[0]) % _P
    b1 = (a[1] + a[0]) * (b[1] + b[0]) % _P
    c = 2 * a[3] * b[3] * _D % _P
    d = 2 * a[2] * b[2] % _P
    e, f, g, h = b1 - a1, d - c, d + c, b1 + a1
    return (e * f % _P, g * h % _P, f * g % _P, e * h % _P)


def _ed_mul(s: int, point):
    result = (0, 1, 1, 0)
    while s > 0:
        if s & 1:
            result = _ed_add(result, point)
        point = _ed_add(point, point)
        s >>= 1
    return result


def _ed_equal(a, b) -> bool:
    return (a[0] * b[2] - b[0] * a[2]) % _P == 0 and (a[1] * b[2] - b[1] * a[2]) % _P == 0


def _ed_decode(data: bytes):
    if len(data) != 32:
        return None
    y = int.from_bytes(data, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    x = _recover_x(y, sign)
    if x is None:
        return None
    return (x, y, 1, x * y % _P)


def ed25519_verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    if len(public_key) != 32 or len(signature) != 64:
        return False
    a = _ed_decode(public_key)
    r = _ed_decode(signature[:32])
    if a is None or r is None:
        return False
    s = int.from_bytes(signature[32:], "little")
    if s >= _Q:
        return False
    h = int.from_bytes(hashlib.sha512(signature[:32] + public_key + message).digest(), "little") % _Q
    left = _ed_mul(8 * s, _G)
    right = _ed_add(_ed_mul(8, r), _ed_mul(8 * h, a))
    return _ed_equal(left, right)


# ---------------------------------------------------------------- ECDSA P-256

_EC_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_EC_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_EC_A = _EC_P - 3
_EC_GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296
_EC_GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5


def _ec_add(p1, p2):
    if p1 is None:
        return p2
    if p2 is None:
        return p1
    if p1[0] == p2[0] and (p1[1] + p2[1]) % _EC_P == 0:
        return None
    if p1 == p2:
        lam = (3 * p1[0] * p1[0] + _EC_A) * pow(2 * p1[1], _EC_P - 2, _EC_P) % _EC_P
    else:
        lam = (p2[1] - p1[1]) * pow(p2[0] - p1[0], _EC_P - 2, _EC_P) % _EC_P
    x = (lam * lam - p1[0] - p2[0]) % _EC_P
    return (x, (lam * (p1[0] - x) - p1[1]) % _EC_P)


def _ec_mul(k: int, point):
    result = None
    while k > 0:
        if k & 1:
            result = _ec_add(result, point)
        point = _ec_add(point, point)
        k >>= 1
    return result


def _ec_on_curve(x: int, y: int) -> bool:
    return (y * y - (x * x * x + _EC_A * x + _EC_B)) % _EC_P == 0


_EC_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B


def _hash_to_int(message: bytes) -> int:
    return int.from_bytes(hashlib.sha256(message).digest(), "big")


def ecdsa_p256_sign(d: int, message: bytes) -> bytes:
    z = _hash_to_int(message)
    while True:
        k = secrets.randbelow(_EC_N - 1) + 1
        point = _ec_mul(k, (_EC_GX, _EC_GY))
        r = point[0] % _EC_N
        if r == 0:
            continue
        s = pow(k, -1, _EC_N) * (z + r * d) % _EC_N
        if s == 0:
            continue
        return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def ecdsa_p256_public(d: int) -> tuple[int, int]:
    return _ec_mul(d, (_EC_GX, _EC_GY))


def ecdsa_p256_verify(x: int, y: int, message: bytes, signature: bytes) -> bool:
    if len(signature) != 64 or not _ec_on_curve(x, y):
        return False
    r = int.from_bytes(signature[:32], "big")
    s = int.from_bytes(signature[32:], "big")
    if not (0 < r < _EC_N and 0 < s < _EC_N):
        return False
    w = pow(s, -1, _EC_N)
    u1 = _hash_to_int(message) * w % _EC_N
    u2 = r * w % _EC_N
    point = _ec_add(_ec_mul(u1, (_EC_GX, _EC_GY)), _ec_mul(u2, (x, y)))
    return point is not None and point[0] % _EC_N == r
