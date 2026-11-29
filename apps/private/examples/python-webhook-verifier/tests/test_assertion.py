import json
import sys
import unittest
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from tot_connector import create_client_assertion, token_request_body, verify_client_assertion  # noqa: E402
from tot_connector.assertion import CLIENT_ASSERTION_TYPE  # noqa: E402

FX = json.loads((HERE.parent / "fixtures" / "deliveries.json").read_text())
TOKEN_URL = "https://acme.tokenoftrust.store/api/apps/oauth/token"


class ClientAssertion(unittest.TestCase):
    def test_round_trip_for_rs256_and_es256(self):
        for name, alg in (("rsa", "RS256"), ("ec", "ES256")):
            with self.subTest(name):
                keys = FX["clientKeys"][name]
                jwt = create_client_assertion(
                    client_id="client_1", token_endpoint=TOKEN_URL, private_jwk=keys["private"], now=1_800_000_000, jti="jti-1"
                )
                claims = verify_client_assertion(jwt, keys["public"])
                self.assertEqual(claims, {"iss": "client_1", "sub": "client_1", "aud": TOKEN_URL, "iat": 1_800_000_000, "exp": 1_800_000_060, "jti": "jti-1"})
                header = json.loads(__import__("base64").urlsafe_b64decode(jwt.split(".")[0] + "=="))
                self.assertEqual((header["alg"], header["typ"], header["kid"]), (alg, "JWT", keys["private"]["kid"]))

    def test_tampered_assertion_fails(self):
        keys = FX["clientKeys"]["ec"]
        head, body, sig = create_client_assertion(client_id="c", token_endpoint=TOKEN_URL, private_jwk=keys["private"]).split(".")
        with self.assertRaises(ValueError):
            verify_client_assertion(f"{head}.{body}x.{sig}", keys["public"])

    def test_lifetime_is_capped_at_300_seconds(self):
        keys = FX["clientKeys"]["rsa"]
        for bad in (0, 301):
            with self.assertRaises(ValueError):
                create_client_assertion(client_id="c", token_endpoint=TOKEN_URL, private_jwk=keys["private"], lifetime_seconds=bad)
        create_client_assertion(client_id="c", token_endpoint=TOKEN_URL, private_jwk=keys["private"], lifetime_seconds=300)

    def test_requires_a_private_key(self):
        with self.assertRaises(ValueError):
            create_client_assertion(client_id="c", token_endpoint=TOKEN_URL, private_jwk=FX["clientKeys"]["ec"]["public"])

    def test_token_request_body(self):
        form = urllib.parse.parse_qs(token_request_body("client_1", "a.b.c"))
        self.assertEqual(form["grant_type"], ["client_credentials"])
        self.assertEqual(form["client_assertion_type"], [CLIENT_ASSERTION_TYPE])
        self.assertEqual(form["client_assertion"], ["a.b.c"])
        self.assertEqual(form["client_id"], ["client_1"])


if __name__ == "__main__":
    unittest.main()
