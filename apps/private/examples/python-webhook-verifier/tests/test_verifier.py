import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from tot_connector import MemorySeenEvents, WebhookVerifier, content_digest_for  # noqa: E402
from tot_connector import purecrypto  # noqa: E402
from tot_connector.webhook import WEBHOOK_REFUSALS  # noqa: E402

FX = json.loads((HERE.parent / "fixtures" / "deliveries.json").read_text())
BODY = FX["body"].encode()


def verifier(**kw):
    kw.setdefault("now", lambda: float(FX["created"]))
    return WebhookVerifier(endpoint=FX["endpoint"], keys=FX["webhookSigningKeys"], **kw)


def headers(name="ed25519", **override):
    h = dict(FX["deliveries"][name]["headers"])
    h.update(override)
    return h


class Ed25519Vector(unittest.TestCase):
    def test_rfc8032_test1(self):
        pk = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        sig = bytes.fromhex(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
        )
        self.assertTrue(purecrypto.ed25519_verify(pk, b"", sig))
        self.assertFalse(purecrypto.ed25519_verify(pk, b"x", sig))
        bad = bytes([sig[0] ^ 1]) + sig[1:]
        self.assertFalse(purecrypto.ed25519_verify(pk, b"", bad))


class VerifyDelivery(unittest.TestCase):
    def test_accepts_ed25519_and_rsa_signed_by_node(self):
        for name in ("ed25519", "rsa"):
            with self.subTest(name):
                v = verifier().verify("POST", headers(name), BODY)
                self.assertTrue(v.ok, v.code)
                self.assertEqual(v.status, 202)
                self.assertEqual(v.event["id"], "evt_fixture_0001")
                self.assertEqual(v.created, FX["created"])

    def test_digest_matches_node(self):
        self.assertEqual(content_digest_for(BODY), FX["deliveries"]["rsa"]["headers"]["content-digest"])

    def test_tampered_body_is_digest_mismatch(self):
        v = verifier().verify("POST", headers(), BODY + b" ")
        self.assertEqual((v.ok, v.code, v.status), (False, "digest_mismatch", 400))

    def test_tampered_signature_is_invalid(self):
        h = headers()
        sig = h["signature"]
        h["signature"] = sig[:-4] + ("A" if sig[-4] != "A" else "B") + sig[-3:]
        self.assertEqual(verifier().verify("POST", h, BODY).code, "signature_invalid")

    def test_wrong_target_uri_is_invalid(self):
        v = WebhookVerifier(endpoint="https://evil.example.com/hook", keys=FX["webhookSigningKeys"], now=lambda: float(FX["created"]))
        self.assertEqual(v.verify("POST", headers(), BODY).code, "signature_invalid")

    def test_missing_headers(self):
        h = headers()
        del h["content-digest"]
        self.assertEqual(verifier().verify("POST", h, BODY).code, "digest_missing")
        h = headers()
        del h["signature"]
        self.assertEqual(verifier().verify("POST", h, BODY).code, "signature_missing")

    def test_expired_and_future(self):
        self.assertEqual(verifier(now=lambda: FX["created"] + 301).verify("POST", headers(), BODY).code, "signature_expired")
        self.assertEqual(verifier(now=lambda: FX["created"] - 61).verify("POST", headers(), BODY).code, "signature_expired")

    def test_unknown_key_and_algorithm(self):
        self.assertEqual(
            WebhookVerifier(endpoint=FX["endpoint"], keys={}, now=lambda: float(FX["created"])).verify("POST", headers(), BODY).code,
            "unknown_key",
        )
        h = headers(**{"signature-input": headers()["signature-input"].replace('alg="ed25519"', 'alg="hmac-sha256"')})
        self.assertEqual(verifier().verify("POST", h, BODY).code, "unsupported_alg")

    def test_key_type_must_match_alg(self):
        keys = {"ed-key-1": FX["webhookSigningKeys"]["rsa-key-1"]}
        v = WebhookVerifier(endpoint=FX["endpoint"], keys=keys, now=lambda: float(FX["created"]))
        self.assertEqual(v.verify("POST", headers(), BODY).code, "signature_invalid")

    def test_coverage_must_include_required_components(self):
        h = headers(**{"signature-input": headers()["signature-input"].replace(' "content-digest"', "")})
        self.assertEqual(verifier().verify("POST", h, BODY).code, "signature_coverage")

    def test_method_and_size(self):
        self.assertEqual(verifier().verify("GET", headers(), BODY).status, 405)
        self.assertEqual(verifier(max_body_bytes=10).verify("POST", headers(), BODY).status, 413)

    def test_replay_then_release(self):
        v = verifier(seen_events=MemorySeenEvents(now=lambda: float(FX["created"])))
        first = v.verify("POST", headers(), BODY)
        self.assertTrue(first.ok)
        again = v.verify("POST", headers(), BODY)
        self.assertEqual((again.ok, again.code, again.status), (False, "replayed_event", 200))
        v.release(first.replay_key)
        self.assertTrue(v.verify("POST", headers(), BODY).ok)

    def test_tenant_and_install_guards(self):
        self.assertEqual(verifier(tenant="other").verify("POST", headers(), BODY).code, "tenant_mismatch")
        self.assertEqual(verifier(app_install_id="other").verify("POST", headers(), BODY).code, "tenant_mismatch")
        self.assertTrue(verifier(tenant="acme", app_install_id="inst_fixture").verify("POST", headers(), BODY).ok)

    def test_every_refusal_has_a_status(self):
        self.assertEqual(WEBHOOK_REFUSALS["tenant_mismatch"], 403)
        self.assertEqual(WEBHOOK_REFUSALS["replayed_event"], 200)


if __name__ == "__main__":
    unittest.main()
