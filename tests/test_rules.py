"""Tests for the parts of Ghosted that are plain code: no Claude calls, no network.  Run:  python3 -m unittest"""
import json, sys, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
import pipeline as p  # noqa: E402

SRC = p.read_source(HERE / "sample")
LEADS = {L["id"]: L for L in SRC["leads"]}
KEY = json.loads((HERE / "sample" / "answer_key.json").read_text())


def others(i):
    return [x for x in SRC["leads"] if x["id"] != i]


class Detect(unittest.TestCase):
    def test_every_status_matches_the_answer_key(self):
        got = {r["id"]: r["status"] for r in p.detect(SRC)}
        self.assertEqual(got, KEY["status"])

    def test_opt_out_beats_a_stale_crm_flag(self):
        r = next(r for r in p.detect(SRC) if r["id"] == "L08")
        self.assertEqual(r["quote"], "Please stop emailing me.")
        self.assertIn({"field": "do_not_contact", "from": "no", "to": "yes", "why": "They asked not to be emailed."}, r["crm_updates"])

    def test_out_of_office_sets_a_reminder_for_the_day_after(self):
        r = next(r for r in p.detect(SRC) if r["id"] == "L11")
        self.assertEqual(r["until"], "2027-01-06")

    def test_crm_drift_is_caught(self):
        r = next(r for r in p.detect(SRC) if r["id"] == "L16")
        self.assertEqual(r["drift"], {"crm": "2026-11-02", "inbox": "2026-12-15"})

    def test_waiting_on_you_is_its_own_kind(self):
        on_you = sorted(r["id"] for r in p.detect(SRC) if r.get("kind") == "on_you")
        self.assertEqual(on_you, ["L02", "L05", "L18", "L20"])


GOOD = """Hi Jamal,

My fault for not sending the contract after you asked. I'll send it over today.

Starter plan, $1,500 setup and $300/month, live in 2 weeks. Does that still work for you?

Sam"""


class DraftChecks(unittest.TestCase):
    def check(self, body, lead="L20"):
        return p.check_draft(SRC, LEADS[lead], body, others(lead))

    def test_a_clean_draft_passes(self):
        self.assertEqual(self.check(GOOD), [])

    def test_a_number_that_is_nowhere_in_the_sources_fails(self):
        self.assertTrue(any("$4,250" in x for x in self.check(GOOD.replace("$1,500", "$4,250"))))

    def test_a_date_from_the_thread_is_allowed(self):
        self.assertEqual(self.check(GOOD.replace("after you asked", "after your December 1 message")), [])

    def test_attachments_and_already_sent_are_refused(self):
        self.assertTrue(self.check(GOOD.replace("I'll send it over today.", "The contract is attached.")))
        self.assertTrue(self.check(GOOD.replace("I'll send it over today.", "I've sent it over.")))

    def test_discounts_cliches_dashes_and_other_leads_are_refused(self):
        for bad in ("I can do a 20% off deal.", "Just checking in on this.", "Quick note \u2014 sorry.", "Maya Chen loved it."):
            with self.subTest(bad=bad):
                self.assertTrue(self.check(GOOD.replace("Does that still work for you?", bad + " Does that still work for you?")))

    def test_greeting_and_sign_off(self):
        self.assertTrue(self.check(GOOD.replace("Hi Jamal,", "Hello,")))
        self.assertTrue(self.check(GOOD.rstrip("Sam") + "Best"))


class Quotes(unittest.TestCase):
    def test_labels_around_a_quote_are_stripped(self):
        self.assertIn("is there a smaller version?", p.fragments("2026-11-28, from Derek Okafor: Is there a smaller version?"))
        self.assertIn("looks good. send over the contract and i'll sign this week.",
                      p.fragments('Looks good. Send over the contract and I\'ll sign this week." \u2014 Jamal Carter, email'))

    def test_diagnosis_quotes_must_be_word_for_word(self):
        d = {"evidence": ["Is there a smaller version?", "Is there a cheaper version?"], "action": "email_now", "wait_until": ""}
        good, bad, _ = p.check_diagnosis(SRC, LEADS["L02"], d)
        self.assertEqual([g["quote"] for g in good], ["Is there a smaller version?"])
        self.assertEqual(bad, ["Is there a cheaper version?"])

    def test_wait_date_must_be_in_the_future(self):
        d = {"evidence": ["Not before the 12th, please."], "action": "wait", "wait_until": "2026-12-01"}
        self.assertTrue(p.check_diagnosis(SRC, LEADS["L03"], d)[2])


if __name__ == "__main__":
    unittest.main()
