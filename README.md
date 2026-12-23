<p align="center">
<img alt="Python 3.9+" src="https://img.shields.io/badge/Python-3.9%2B-a78bfa?style=for-the-badge&labelColor=07080c">
<img alt="Nothing to install" src="https://img.shields.io/badge/pip_installs-0-3ccf91?style=for-the-badge&labelColor=07080c">
<img alt="Diagnosed and drafted by Claude" src="https://img.shields.io/badge/Diagnosed_%26_drafted_by-Claude-d97757?style=for-the-badge&labelColor=07080c">
<img alt="Emails sent without your OK: 0" src="https://img.shields.io/badge/Sent_without_your_OK-0-f5a524?style=for-the-badge&labelColor=07080c">
</p>

# This AI Sales Agent finds your dead leads. It won't email one without your OK.

Code finds every lead that went quiet. Claude works out why, quotes the proof and drafts a reply.<br>
Code checks every number and every claim. You approve, edit or skip each one on a phone screen in the app.

![Ghosted replaying a real run](docs/demo.gif)
<sub>Sped-up replay of a real run. Brightwire Automation is a made-up agency with 24 leads, their email threads, call notes and a CRM sheet. <a href="docs/demo.mp4">Watch it in full quality, with sound</a>.</sub>

---

Most AI follow-up tools look like this:

→ Connect your CRM<br>
→ It sends a 5-step sequence to everyone who went quiet<br>
→ Including the person who asked you to stop, the one whose email bounced, and the one who's on holiday

A follow-up that goes to the wrong person, or says something you never offered, costs more than the deal.

So in Ghosted, **code decides who is a dead lead, Claude only explains and drafts, and nothing leaves without you.**

## What happened on the sample

1️⃣ **13 dead leads found out of 24, and 4 of them were waiting on Sam.** Code skipped 11: two customers, one lost deal, two people who asked not to be contacted (one of them still marked OK in the CRM), a bounced address, an out-of-office until January 5, and four active threads. One of those looked 46 days silent in the CRM but had replied 3 days earlier.

2️⃣ **Claude found the reasons rules can't.** Sam promised a case study and never sent it. A client asked for the contract and nobody sent it. A question about staff training was ignored. It held back 3 leads: one asked to wait until after January 12, one chose a competitor, and one said *"No need to keep me posted"*, a soft no that no keyword rule would catch. All 35 quotes it gave as proof were found word for word.

3️⃣ **5 of the 10 first drafts were sent back.** One worked out *"$4,250"* by multiplying the lead's numbers. Others claimed *"the contract is ready"* or described features that aren't on the offer sheet. After one rewrite, 9 passed. The 10th still claimed a feature nobody offers, so it never reached the phone.

4️⃣ **Nothing was sent.** The 9 drafts went to the phone screen one at a time. In the saved run, 7 were approved, 1 was edited and 1 was skipped, and the 8 approved replies were saved as `.eml` files. The run also suggested 16 CRM updates and set 2 reminders.

The sample ships with an answer key: the run handled **11 of 11 traps** and got **24 of 24 lead statuses** right.

## How it works

```mermaid
flowchart LR
  A["1 · Read<br/>code"] --> B["2 · Detect<br/>code"] --> C["3 · Diagnose<br/>Claude"] --> D["4 · Draft<br/>Claude"] --> E["5 · Verify<br/>code + Claude"] --> F["6 · Approve<br/>you"] --> G["7 · Outbox<br/>code"]
  E -- "sent back once" --> D
  classDef code fill:#0f1118,stroke:#a78bfa,color:#e9edf3
  classDef ai fill:#0f1118,stroke:#d97757,color:#e9edf3
  classDef you fill:#0f1118,stroke:#f5a524,color:#e9edf3
  class A,B,G code
  class C,D,E ai
  class F you
```

1️⃣ **Read.** Joins each CRM row to its email thread and its call notes.

2️⃣ **Detect.** Plain rules, no AI. Won and lost deals, do-not-contact flags, opt-out replies, bounces and out-of-office replies are skipped. A lead is dead if you wrote last 14+ days ago, or they wrote last and you haven't answered in 5+ days. CRM dates that disagree with the inbox are flagged.

3️⃣ **Diagnose.** Claude reads each dead thread and picks one of 10 reasons (dropped ball, unanswered question, price, timing, decision maker, trust…). It decides email now, wait until a date, or don't email, and quotes the lines that prove it. Code throws out any quote that isn't word for word.

4️⃣ **Draft.** Claude writes one reply per lead, in the thread, from the thread, the call notes and an offer sheet that lists what you sell.

5️⃣ **Verify.** Code checks every number against the sources and refuses "attached", "already sent", discounts, clichés, dashes, other clients' names and anything over 120 words. A second Claude lists every claim in the draft with the line that backs it, and code checks that the line exists. A failing draft goes back once; if it fails again it is blocked.

6️⃣ **Approve.** One card per lead on a phone screen: why it went cold, the proof, the draft. **Approve**, **Edit** or **Skip** (keys `A`, `E`, `S`).

7️⃣ **Outbox.** Approved replies become `.eml` files you open in Mail and send yourself, plus `crm_updates.csv` and a list of reminders.

## What you get

| | |
|---|---|
| ![Approve](docs/approve.png) **Approve.** The phone card, every claim with its source, the code checks, and the first draft that was sent back | ![Lead](docs/lead.png) **Leads.** All 24 leads with their status. Click one to read the thread with Claude's quotes highlighted |
| ![Outbox](docs/outbox.png) **Outbox.** Approved replies, suggested CRM updates and reminders. Sent automatically: 0 | ![Pipeline](docs/pipeline.png) **Pipeline.** The run as a live workflow. Click any node for its log and its real output |

## Use your own data

Put these files in a folder named `data/` next to `server.py`, then press **New run** and choose **Use my own data**. `data/` is never committed.

- **`inbox.json`** (required): `{"me": {"name", "email", "company"}, "as_of": "YYYY-MM-DD", "threads": [{"lead": "L01", "subject", "messages": [{"from", "date", "body"}]}]}`. `lead` can be left out if the lead's email is the sender.
- **`crm.csv`** (required): `lead_id, name, company, email, stage, deal_value, last_contact, do_not_contact, owner_note`. Stages `Won` and `Lost` are skipped.
- **`call_notes.json`** (optional): `{"L01": [{"date", "text"}]}`.
- **`offer.md`** (optional, but drafts are only as honest as this page): what you sell, prices, what's included, case studies, and what not to promise.

Copy the files in [`sample/`](sample/) to see the format.

## Start

You need Python 3.9 or newer and [Claude Code](https://claude.com/claude-code), signed in.

```bash
git clone https://github.com/MelloHere09/ghosted.git
cd ghosted
python3 server.py          # opens http://localhost:4176
```

Or double-click `Start Ghosted.command`. Drafts reach the phone screen about 3 minutes after you start, on your Claude plan. There is nothing else to pay, and replaying a saved run is free. Tests for the rules: `python3 -m unittest discover -s tests`.

## Good to know

- **It never sends email.** There is no email account to connect and no send button. The outbox is files.
- **The checks catch invented facts, not bad judgment.** A draft can pass every check and still not be what you'd say. That's why each one waits for you.
- **Only you can reach the app.** It answers to your own computer, your data goes only to Claude through your own Claude Code, and `runs/` and `data/` are never committed.

## Inside

```
ghosted/
┣ server.py              the local web app
┣ pipeline.py            detect, diagnose, draft, verify, approve, outbox
┣ sample/                the made-up inbox, CRM, call notes, offer sheet and answer key
┣ tests/test_rules.py    tests for the code rules (no Claude calls)
┣ web/                   the interface: index.html, style.css, app.js
┗ Start Ghosted.command
```

<sub>Built with Claude Code. Not affiliated with Anthropic. Brightwire Automation, its leads and their emails are made up, and every address uses the reserved <code>.example</code> domain. The Archivo font is under the <a href="web/fonts/OFL.txt">SIL Open Font License</a>.</sub>
