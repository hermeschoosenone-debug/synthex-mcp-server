"""Unit tests for autopublish.recent_paid_proof (no network, no payment)."""
import json
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import autopublish as ap  # noqa: E402

PAYTO = "0x0c121d7857eaa264A3E7D883D1496658f6E74647"
NEW_BY = {"POST /v1/email/verify": {"remotePath": "/v1/email/verify", "pricing": {"amountAtomic": "2000"}}}
NOW = 1_800_000_000.0


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def row(age, amount=2000, route="/v1/email/verify", tx="0xabc", state="settled"):
    return {"state": state, "at": iso(NOW - age), "route": route, "amount": amount, "tx": tx}


def good_receipt(amount=2000, status="0x1", payer=ap.PAYER, payto=PAYTO, n=1):
    log = {"address": ap.USDC_BASE, "topics": [ap.TRANSFER_TOPIC, ap._topic_addr(payer), ap._topic_addr(payto)],
           "data": hex(amount)}
    return {"status": status, "logs": [log] * n}


class Proof(unittest.TestCase):
    def run_case(self, rows, receipt):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "ledger.jsonl"
            f.write_text("\n".join(json.dumps(r) for r in rows))
            return ap.recent_paid_proof(NEW_BY, PAYTO, now=NOW, receipt=lambda tx: receipt, ledger=f)

    def test_accepts_recent_verified(self):
        self.assertEqual(self.run_case([row(600)], good_receipt()), ("/v1/email/verify", "0xabc"))

    def test_refuses_older_than_2h(self):
        self.assertIsNone(self.run_case([row(7201)], good_receipt()))

    def test_refuses_wrong_amount_in_ledger(self):
        self.assertIsNone(self.run_case([row(600, amount=1000)], good_receipt()))

    def test_refuses_route_not_in_manifest(self):
        self.assertIsNone(self.run_case([row(600, route="/v1/other")], good_receipt()))

    def test_refuses_unsettled_row(self):
        self.assertIsNone(self.run_case([row(600, state="signing")], good_receipt()))

    def test_refuses_failed_receipt(self):
        self.assertIsNone(self.run_case([row(600)], good_receipt(status="0x0")))

    def test_refuses_wrong_chain_amount(self):
        self.assertIsNone(self.run_case([row(600)], good_receipt(amount=1999)))

    def test_refuses_other_payer(self):
        self.assertIsNone(self.run_case([row(600)], good_receipt(payer="0x" + "11" * 20)))

    def test_refuses_other_payee(self):
        self.assertIsNone(self.run_case([row(600)], good_receipt(payto="0x" + "22" * 20)))

    def test_refuses_two_transfers(self):
        self.assertIsNone(self.run_case([row(600)], good_receipt(n=2)))

    def test_refuses_when_rpc_fails(self):
        def boom(tx):
            raise OSError("down")
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "l.jsonl"
            f.write_text(json.dumps(row(600)))
            self.assertIsNone(ap.recent_paid_proof(NEW_BY, PAYTO, now=NOW, receipt=boom, ledger=f))


class ProbeSourceDown(unittest.TestCase):
    def test_503_unavailable_is_skipped(self):
        r = {"tool": "t", "ok": False, "reason": "no payment_required in result", "isError": True,
             "excerpt": '{\n  "status": 503,\n  "tool": "t"'}
        self.assertTrue(ap.probe_source_down(r))

    def test_temporarily_unavailable_text_is_skipped(self):
        self.assertTrue(ap.probe_source_down({"ok": False, "excerpt": "error: temporarily_unavailable"}))

    def test_other_failures_still_fail(self):
        self.assertFalse(ap.probe_source_down({"ok": False, "excerpt": '{"status": 500}'}))
        self.assertFalse(ap.probe_source_down({"ok": False, "excerpt": '{"status": 200, "stubbed": true}'}))

    def test_ok_probe_is_not_skipped(self):
        self.assertFalse(ap.probe_source_down({"ok": True, "excerpt": '"status": 503'}))


if __name__ == "__main__":
    unittest.main()
