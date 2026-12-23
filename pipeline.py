"""Ghosted pipeline: find the leads that went cold, work out why, draft one reply each, check every draft in code,
and wait for a person to approve, edit or skip each one. Approved emails are saved to an outbox. Nothing is sent.

Code decides who counts as a dead lead and checks every claim. Claude only does what needs judgment:
why a lead went quiet, whether to email at all, and the words of the reply.

Every stage saves to runs/<id>/, so a finished run can be replayed for free.
"""
import csv, datetime as dt, json, os, re, shutil, subprocess, tempfile
from concurrent.futures import ThreadPoolExecutor
from email.message import EmailMessage
from email.utils import format_datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNS = HERE / "runs"
SAMPLE = HERE / "sample"
MODEL = os.environ.get("GHOSTED_MODEL", "sonnet")
COLD_DAYS = 14          # we wrote last and heard nothing for this long
UNANSWERED_DAYS = 5     # they wrote last and we never answered for this long
DRIFT_DAYS = 7          # CRM "last contact" this far from the inbox is out of date
WORKERS = 4             # Claude calls at once


class PipelineError(Exception):
    """A problem to show on the page. retry=False when running again can't help, such as a broken data file."""
    def __init__(self, text, retry=True):
        super().__init__(text)
        self.retry = retry


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1, default=str))
    tmp.replace(path)


def load(path):
    return json.loads(path.read_text()) if path.exists() else None


# ---------- Claude ----------

def ask_claude(system, prompt, schema, timeout=240):
    exe = shutil.which("claude") or str(Path.home() / ".local/bin/claude")
    if not Path(exe).exists():
        raise PipelineError("Claude Code is not installed. Install it and sign in once, then try again.")
    env = {k: v for k, v in os.environ.items() if not k.startswith("CLAUDE")}
    env["MAX_THINKING_TOKENS"] = "0"
    # Claude gets no tools, no settings and an empty folder: it can only answer.
    with tempfile.TemporaryDirectory() as empty:
        try:
            p = subprocess.run([exe, "-p", "--model", MODEL, "--tools", "", "--strict-mcp-config", "--setting-sources", "",
                                "--no-session-persistence", "--system-prompt", system, "--output-format", "json",
                                "--json-schema", json.dumps(schema)],
                               input=prompt, capture_output=True, text=True, timeout=timeout, cwd=empty, env=env)
        except subprocess.TimeoutExpired:
            raise PipelineError("Claude took too long to answer.")
    try:
        out = json.loads(p.stdout)
    except ValueError:
        raise PipelineError(f"Claude did not answer: {(p.stderr or p.stdout)[:200]}")
    if out.get("is_error") or not out.get("structured_output"):
        raise PipelineError(f"Claude could not finish: {str(out.get('result'))[:200]}")
    return out["structured_output"]


CATEGORIES = ["we_dropped_ball", "unanswered_question", "price", "timing", "decision_maker", "trust",
              "went_quiet", "lost_to_competitor", "said_no", "never_engaged"]

DIAGNOSER = """You are a sales assistant for {me}, who runs {company}. One lead has gone quiet.
Read the email thread, the call notes and the CRM row. Work out why it went cold and what {first} should do next.

Categories:
- we_dropped_ball: {first} promised something and didn't deliver, or the lead asked for a next step and {first} never gave it.
- unanswered_question: the lead asked a question that {first} never answered.
- price, timing, decision_maker (someone else decides), trust (doubts it will work).
- went_quiet: no reason in the data. never_engaged: they never replied at all.
- lost_to_competitor, said_no.

Rules:
- Look hard at {first}'s own emails first. A broken promise, an ignored question or a missed next step comes before any other reason.
- evidence: 1 to 3 short quotes copied word for word from the thread or the call notes. Code checks each one, and a quote
  that is not word for word is thrown out. Don't add or drop words, and don't quote {first}'s sign-off.
- action: email_now if a short, useful email could restart the conversation today. wait if they asked to hear back later:
  set wait_until to the first date they would welcome it, as YYYY-MM-DD. do_not_email if they said no, chose someone else,
  asked not to be contacted or kept posted, or another email would be unwelcome. Otherwise wait_until is "".
- revive: 1 to 5, how likely a good email gets a reply.
- The angle can't rely on attachments: the email will say what {first} will send, never attach it.
- why: one plain sentence under 25 words. angle: what the next email should do, under 20 words, or "" if no email.
- Use only what's in the data. Today is {as_of}."""

DIAGNOSE_SCHEMA = {"type": "object", "additionalProperties": False,
                   "required": ["category", "why", "evidence", "action", "wait_until", "revive", "angle"],
                   "properties": {"category": {"type": "string", "enum": CATEGORIES},
                                  "why": {"type": "string"},
                                  "evidence": {"type": "array", "minItems": 1, "maxItems": 3, "items": {"type": "string"}},
                                  "action": {"type": "string", "enum": ["email_now", "wait", "do_not_email"]},
                                  "wait_until": {"type": "string"},
                                  "revive": {"type": "integer", "minimum": 1, "maximum": 5},
                                  "angle": {"type": "string"}}}

WRITER = """You write the next email from {me} ({company}) in an existing thread with a lead who went quiet.
{first} reads and approves every email before it goes anywhere.

Write like {first}: short, warm, plain, no hype. 40 to 110 words. No exclamation marks and no dashes as punctuation.
Start with "Hi {lead_first}," on its own line and end with "{first}" on its own line.

Rules. Code checks every one, and a draft that breaks one is sent back:
- Do what the angle says. Open with something useful for them: the answer, the fix, or the thing {first} owes them.
  If {first} dropped the ball, own it in one plain sentence, without grovelling.
- Every number must appear exactly as written in the thread, the call notes, the CRM row or the offer sheet.
  No arithmetic, no estimates, no new results. If you can't find the number, write without it.
- State every fact in the same words the thread, the call notes or the offer sheet use, so it can be checked.
  Describe the product only as the offer sheet or {first}'s earlier emails describe it. No opinions dressed up as facts.
- Offer only what's on the offer sheet. No discounts.
- Never say something is attached, enclosed or already sent. Say what {first} will do ("I'll send it over today").
- Don't propose specific days or times. Ask what works for them.
- Never write: just checking in, circling back, touching base, following up, hope this finds you well, bumping this.
- Mention no other client or lead except the case studies on the offer sheet.
- End with one easy question."""

WRITE_SCHEMA = {"type": "object", "additionalProperties": False, "required": ["body"],
                "properties": {"body": {"type": "string"}}}


# ---------- read ----------

def read_source(folder):
    folder = Path(folder)
    try:
        inbox = json.loads((folder / "inbox.json").read_text())
        rows = list(csv.DictReader((folder / "crm.csv").read_text().splitlines()))
        notes = json.loads((folder / "call_notes.json").read_text()) if (folder / "call_notes.json").exists() else {}
        offer = (folder / "offer.md").read_text() if (folder / "offer.md").exists() else ""
    except FileNotFoundError as e:
        raise PipelineError(f"Missing {Path(e.filename).name}. Ghosted needs inbox.json and crm.csv.", retry=False)
    except (ValueError, UnicodeDecodeError) as e:
        raise PipelineError(f"A data file could not be read: {e}", retry=False)
    me = inbox.get("me") or {}
    if not me.get("email") or not isinstance(inbox.get("threads"), list):
        raise PipelineError("inbox.json needs \"me\" with your email, and a list of \"threads\".", retry=False)
    as_of = inbox.get("as_of") or dt.date.today().isoformat()
    by_email = {}
    for t in inbox["threads"]:
        key = t.get("lead") or next((m["from"].lower() for m in t.get("messages", []) if m.get("from", "").lower() != me["email"].lower()), "")
        by_email.setdefault(key, t)
    leads = []
    for r in rows:
        lid = (r.get("lead_id") or "").strip()
        email = (r.get("email") or "").strip().lower()
        if not lid or not email:
            continue
        thread = by_email.get(lid) or by_email.get(email) or {"subject": "", "messages": []}
        msgs = sorted(({"from": m["from"].lower(), "date": m["date"], "body": m.get("body", "")} for m in thread.get("messages", [])),
                      key=lambda m: m["date"])
        name = r.get("name", "").strip()
        leads.append({"id": lid, "name": name, "first": name.split(" ")[0] if name else "there", "company": r.get("company", "").strip(),
                      "email": email, "stage": r.get("stage", "").strip(), "value": r.get("deal_value", "").strip(),
                      "crm_last": r.get("last_contact", "").strip(), "dnc": r.get("do_not_contact", "").strip().lower() in ("yes", "true", "1"),
                      "note": r.get("owner_note", "").strip(), "subject": thread.get("subject", ""), "messages": msgs,
                      "notes": notes.get(lid, [])})
    if not leads:
        raise PipelineError("crm.csv has no leads with a lead_id and an email.", retry=False)
    return {"me": me, "as_of": as_of, "offer": offer, "leads": leads}


def day(s):
    return dt.date.fromisoformat(s[:10])


# ---------- detect: plain code, no AI ----------

OPT_OUT = re.compile(r"\b(stop (emailing|contacting|messaging)|unsubscribe|remove me|take me off|do not (contact|email)|"
                     r"don'?t (contact|email) me|not interested)\b", re.I)
BOUNCE = re.compile(r"^(mailer-daemon|postmaster)@|delivery status notification|address not found|undeliverable", re.I)
AWAY = re.compile(r"automatic reply|auto-?reply|out of (the )?office", re.I)
UNTIL = re.compile(r"until (january|february|march|april|may|june|july|august|september|october|november|december) (\d{1,2})", re.I)
MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]


def detect(src):
    me, today = src["me"]["email"].lower(), day(src["as_of"])
    out = []
    for L in src["leads"]:
        msgs, r = L["messages"], {"id": L["id"], "crm_updates": []}
        theirs = [m for m in msgs if m["from"] == L["email"]]
        last = msgs[-1] if msgs else None
        if last:
            r["last_date"], r["days"] = last["date"][:10], (today - day(last["date"])).days
            r["last_from"] = "you" if last["from"] == me else "them" if last["from"] == L["email"] else "system"
        # the CRM is often out of date: the inbox is the truth about the last contact
        real_last = max((m["date"][:10] for m in msgs if not BOUNCE.search(m["from"] + " " + m["body"][:80])), default=None)
        if real_last and L["crm_last"] and abs((day(real_last) - day(L["crm_last"])).days) > DRIFT_DAYS:
            r["drift"] = {"crm": L["crm_last"], "inbox": real_last}
            r["crm_updates"].append({"field": "last_contact", "from": L["crm_last"], "to": real_last,
                                     "why": "The CRM is out of date. The inbox shows a later message."})
        opt = next((m for m in theirs if OPT_OUT.search(m["body"])), None)
        bounce = next((m for m in msgs if BOUNCE.search(m["from"] + " " + m["body"][:80])), None)
        stage = L["stage"].lower()
        if stage == "won":
            r.update(status="won", why="Already a customer.")
        elif stage == "lost":
            r.update(status="lost", why=f"Marked lost in the CRM{': ' + L['note'].split(':', 1)[-1].strip().lower() if 'lost' in L['note'].lower() else ''}.")
        elif L["dnc"]:
            r.update(status="opt_out", why="Marked do-not-contact in the CRM.")
        elif opt:
            q = OPT_OUT.search(opt["body"])
            r.update(status="opt_out", why=f"Asked to stop on {opt['date'][:10]}.", quote=sentence_with(opt["body"], q.start()))
            r["crm_updates"].append({"field": "do_not_contact", "from": "no", "to": "yes", "why": "They asked not to be emailed."})
        elif bounce and bounce is last:
            r.update(status="bounced", why="The last email bounced. The address no longer works.")
            r["crm_updates"].append({"field": "email", "from": L["email"], "to": "(find a new address)", "why": "Address not found."})
        elif last and last["from"] == L["email"] and AWAY.search(last["body"]):
            m = UNTIL.search(last["body"])
            until = ""
            if m:
                d = dt.date(today.year, MONTHS.index(m[1].lower()) + 1, int(m[2]))
                d = d if d >= today else d.replace(year=d.year + 1)
                until = (d + dt.timedelta(days=1)).isoformat()
            r.update(status="away", why=f"Out-of-office reply{' until ' + m[1] + ' ' + m[2] if m else ''}.", until=until,
                     quote=sentence_with(last["body"], AWAY.search(last["body"]).start()))
            if until:
                r["crm_updates"].append({"field": "follow_up_on", "from": "", "to": until, "why": "Back from out of office."})
        elif not last:
            r.update(status="no_thread", why="No emails with this lead in the inbox.")
        elif r["last_from"] == "you" and r["days"] >= COLD_DAYS:
            r.update(status="dead", kind="no_reply",
                     why=f"You wrote last, {r['days']} days ago. No reply." if theirs else f"Never replied. Last email {r['days']} days ago.")
        elif r["last_from"] == "them" and r["days"] >= UNANSWERED_DAYS:
            r.update(status="dead", kind="on_you", why=f"They wrote last, {r['days']} days ago. You never answered.")
        else:
            needs = r.get("last_from") == "them"
            r.update(status="active", why=f"They wrote {r['days']} days ago. Reply soon." if needs else f"Last touch {r['days']} days ago.",
                     needs_reply=needs)
        out.append(r)
    return out


def sentence_with(text, pos):
    start = max(text.rfind(".", 0, pos), text.rfind("\n", 0, pos)) + 1
    ends = [i for i in (text.find(".", pos), text.find("\n", pos)) if i != -1]
    return text[start:(min(ends) + 1 if ends else len(text))].strip()


# ---------- diagnose: Claude, checked by code ----------

def norm(t):
    t = t.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"').replace("\u2014", "-")
    t = re.sub(r"\s+", " ", t).strip()
    t = re.sub(r"^-?\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2} [A-Z][a-z]{2})[:,]?\s*", "", t)   # a date label copied from the prompt
    return t.strip('"\'').strip().lower()


def human_date(s):
    d = day(s)
    return f"{d.day} {d.strftime('%b')}"


def lead_text(src, L, det):
    me = src["me"]
    lines = [f"CRM: {L['name']}, {L['company']}, stage {L['stage']}, deal ${L['value'] or 0}, CRM last contact {L['crm_last']}"
             + (f", note: {L['note']}" if L["note"] else ""),
             f"Code says: {det['why']}", "", f"EMAIL THREAD, subject \"{L['subject']}\":"]
    for m in L["messages"]:
        who = me["name"] if m["from"] == me["email"].lower() else L["name"] if m["from"] == L["email"] else m["from"]
        lines += [f"--- {m['date'][:10]}, from {who}:", m["body"]]
    lines += ["", "CALL NOTES:"] + ([f"- {n['date']}: {n['text']}" for n in L["notes"]] or ["(none)"])
    return "\n".join(lines)


def sources(src, L):
    """Every place a quote or a number may come from, with a label for the page."""
    me = src["me"]["email"].lower()
    out = [(f"{'your email' if m['from'] == me else 'their email' if m['from'] == L['email'] else 'system'} · {human_date(m['date'])}",
            m["body"], f"m{i}") for i, m in enumerate(L["messages"])]
    out += [(f"call notes · {human_date(n['date'])}", n["text"], f"n{i}") for i, n in enumerate(L["notes"])]
    return out


def check_diagnosis(src, L, d):
    good, bad, problems = [], [], []
    srcs = sources(src, L)
    for q in d["evidence"]:
        nq = norm(q)
        hit = next(((label, ref) for label, text, ref in srcs if len(nq.split()) >= 3 and nq in norm(text)), None)
        (good if hit else bad).append({"quote": q.strip().strip('"'), "source": hit[0], "ref": hit[1]} if hit else q)
    if bad:
        problems += [f"Not word for word in the thread or notes: \"{q}\"" for q in bad]
    if d["action"] == "wait":
        try:
            w = day(d["wait_until"])
            if not day(src["as_of"]) < w <= day(src["as_of"]) + dt.timedelta(days=366):
                problems.append(f"wait_until {d['wait_until']} must be after today and within a year.")
        except ValueError:
            problems.append(f"wait_until \"{d['wait_until']}\" is not a date like 2027-01-31.")
    return good, bad, problems


def diagnose_one(src, L, det):
    me = src["me"]
    system = DIAGNOSER.format(me=me["name"], first=me["name"].split()[0], company=me.get("company", "the business"), as_of=src["as_of"])
    prompt = lead_text(src, L, det)
    d = ask_claude(system, prompt, DIAGNOSE_SCHEMA)
    good, bad, problems = check_diagnosis(src, L, d)
    rounds = 1
    if problems and (not good or d["action"] == "wait"):
        rounds = 2
        d = ask_claude(system, prompt + "\n\nYour last answer was rejected:\n- " + "\n- ".join(problems) +
                       "\nCopy quotes exactly, character for character.", DIAGNOSE_SCHEMA)
        good, bad, problems = check_diagnosis(src, L, d)
    if d["action"] != "wait":
        d["wait_until"] = ""
    d.update(id=L["id"], evidence=good, dropped=bad, rounds=rounds, verified=bool(good) and not [p for p in problems if "wait_until" in p])
    if not d["verified"]:
        d["action_claude"], d["action"] = d["action"], "needs_you"
    return d


# ---------- draft checks: plain code ----------

NUM = re.compile(r"\$?\d[\d,]*(?:\.\d+)?")
CLICHES = ["just checking in", "checking in", "circling back", "circle back", "touching base", "touch base", "following up",
           "follow up on my", "hope this finds you", "hope you're well", "hope you are well", "bumping this", "any update"]
ATTACH = re.compile(r"\b(attached|attaching|attachment|enclosed)\b", re.I)
SENT = re.compile(r"\bI(?:'ve| have)? (?:just |already )?(?:sent|emailed|shared|forwarded)\b", re.I)
DISCOUNT = re.compile(r"\b(discount\w*|waive\w*|\d+ ?% off|percent off|free (?:trial|month|setup))\b", re.I)
WEEKDAY = re.compile(r"\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)\b", re.I)


def num_key(n):
    n = n.replace("$", "").replace(",", "").rstrip(".")
    return str(int(n)) if n.isdigit() else n


def nums(text):
    return {num_key(n) for n in NUM.findall(text)}


def check_draft(src, L, body, others):
    problems = []
    allowed = nums(" ".join(t for _, t, _ in sources(src, L)) + " " + src["offer"] + " " +
                   " ".join([L["subject"], L["company"], L["value"], L["note"]] + [m["date"] for m in L["messages"]] + [n["date"] for n in L["notes"]]))
    for raw in NUM.findall(body):
        if num_key(raw) not in allowed:
            problems.append(f"\"{raw}\" isn't in the thread, the call notes, the CRM or the offer sheet.")
    low = body.lower()
    problems += [f"Uses the cliché \"{c}\"." for c in CLICHES if c in low and not (c == "checking in" and "just checking in" in low)]
    for rx, what in ((ATTACH, "says something is attached"), (SENT, "claims something was already sent"),
                     (DISCOUNT, "offers a discount, which the offer sheet forbids")):
        m = rx.search(body)
        if m:
            problems.append(f"It {what}: \"{m[0]}\".")
    m = WEEKDAY.search(body)
    if m and m[0].lower() not in " ".join(t for _, t, _ in sources(src, L)).lower():
        problems.append(f"It proposes a specific day (\"{m[0]}\"). Ask what works instead.")
    for o in others:
        for name in (o["name"], o["company"]):
            if name and name.lower() in low:
                problems.append(f"It mentions another lead: {name}.")
    first_line = body.strip().splitlines()[0] if body.strip() else ""
    if L["first"].lower() not in first_line.lower():
        problems.append(f"It should open with \"Hi {L['first']},\".")
    sign = src["me"]["name"].split()[0]
    if not body.strip().endswith(sign):
        problems.append(f"It should end with \"{sign}\".")
    words = len(body.split())
    if words > 120:
        problems.append(f"It is {words} words. Keep it under 120.")
    if "!" in body:
        problems.append("It uses an exclamation mark.")
    if "\u2014" in body or " - " in body:
        problems.append("It uses a dash as punctuation. Use a full stop or a comma: dashes read as AI-written.")
    return problems


CLAIMS = """You check one sales email from {first} ({company}) before a person approves it.
List every factual claim in it, with one of these kinds:
- offer: what {company} sells, costs, includes, works with, how fast it goes live, how it works, or results it got.
  Calculations, estimates and payback maths count as offer claims too.
- history: what the lead said, asked or did, or facts about the lead's business.
- self: what {first} admits he didn't do, or says he will do next. These need no support.
For offer and history claims, "support" is one quote copied word for word from the offer sheet, the CRM line, the thread
or the call notes (an earlier email from {first} that describes the offer counts). Copy only the quoted words: no dates,
names, labels or quote marks around them. If nothing backs the claim, support is "". Be strict: a claim about how the
product behaves needs a line that says exactly that. Don't stretch a line to cover more than it says.
Skip greetings, questions, opinions and apologies."""

CLAIMS_SCHEMA = {"type": "object", "additionalProperties": False, "required": ["claims"], "properties": {"claims": {
    "type": "array", "maxItems": 12, "items": {"type": "object", "additionalProperties": False, "required": ["claim", "kind", "support"],
                                               "properties": {"claim": {"type": "string"},
                                                              "kind": {"type": "string", "enum": ["offer", "history", "self"]},
                                                              "support": {"type": "string"}}}}}}


def fragments(q):
    """The quote itself, plus the parts inside quote marks, without a leading 'date, from X:' label or a trailing '— X' credit."""
    q = q.replace("\u201c", '"').replace("\u201d", '"').strip()
    out = {q} | set(re.findall(r'"([^"]{6,})"', q)) | set(re.findall(r"(?<![a-z])'([^']{6,})'(?![a-z])", q))
    for f in list(out):
        f = re.sub(r"^[^:]{0,70}?\b(?:from [A-Z][\w ]+|notes?|email|sheet|thread|CRM)[^:]{0,30}:\s*", "", f)
        f = re.split(r"\s+[\u2014\u2013-]{1,2}\s*[A-Z]", f)[0]
        out.add(f)
    return [x for x in {norm(x).strip('"').strip() for x in out} if len(x.split()) >= 2]


def claims_check(src, L, body):
    """Claude lists the claims and the line behind each. Code checks that every line really exists."""
    me = src["me"]
    system = CLAIMS.format(first=me["name"].split()[0], company=me.get("company", "the business"))
    prompt = f"EMAIL TO CHECK:\n{body}\n\nOFFER SHEET:\n{src['offer']}\n\n" + lead_text(src, L, {"why": ""})
    out = ask_claude(system, prompt, CLAIMS_SCHEMA)["claims"]
    crm = f"{L['name']}, {L['company']}, stage {L['stage']}, deal ${L['value'] or 0}, note: {L['note']}"
    places = [("offer sheet", src["offer"]), ("CRM", crm)] + [(label, text) for label, text, _ in sources(src, L)]
    claims, problems = [], []
    for c in out:
        if c["kind"] == "self":
            claims.append({"claim": c["claim"], "kind": "self", "support": "", "source": "your promise"})
            continue
        frags = fragments(c["support"])
        hit = next((label for f in frags for label, text in places if f in norm(text)), None)
        claims.append({"claim": c["claim"], "kind": c["kind"], "support": c["support"].strip().strip('"'), "source": hit})
        if not hit:
            problems.append(f"No source for the claim \"{c['claim'].rstrip('.')}\"" + (" (its quote isn't word for word)" if frags else "") + ".")
    return claims, problems


def draft_one(src, L, det, d, previous=None):
    me = src["me"]
    system = WRITER.format(me=me["name"], first=me["name"].split()[0], company=me.get("company", "the business"), lead_first=L["first"])
    prompt = (lead_text(src, L, det) + f"\n\nWHY IT WENT COLD: {d['why']}\nANGLE FOR THIS EMAIL: {d['angle']}\n\nOFFER SHEET:\n{src['offer']}")
    if previous:
        prompt += ("\n\nYOUR LAST DRAFT:\n" + previous["body"] + "\n\nCode rejected it:\n- " + "\n- ".join(previous["problems"]) +
                   "\nFix every problem and keep what was good.")
    return ask_claude(system, prompt, WRITE_SCHEMA)["body"].strip()


# ---------- the run ----------

def run_cfg(run):
    return load(run / "config.json")


def execute(run, emit, wait_for_decisions):
    cfg = run_cfg(run)
    emit("stage", name="read")
    src = read_source(cfg["folder"])
    emit("log", step="read", text=f"Inbox: {sum(len(L['messages']) for L in src['leads'])} emails in {sum(1 for L in src['leads'] if L['messages'])} threads")
    emit("log", step="read", text=f"CRM: {len(src['leads'])} leads · call notes for {sum(1 for L in src['leads'] if L['notes'])}")
    emit("log", step="read", text=f"Offer sheet: {len([l for l in src['offer'].splitlines() if l.startswith('- ')])} lines Claude may promise from")
    emit("data", me=src["me"], as_of=src["as_of"], offer=src["offer"], leads=src["leads"])

    emit("stage", name="detect")
    det = detect(src)
    D = {r["id"]: r for r in det}
    count = lambda s: sum(1 for r in det if r["status"] == s)
    for s, text in (("won", "already customers"), ("lost", "marked lost"), ("opt_out", "asked not to be contacted"),
                    ("bounced", "bounced"), ("away", "out of office"), ("active", "still active")):
        if count(s):
            emit("log", step="detect", text=f"{count(s)} {text} → skipped")
    drift = [r for r in det if r.get("drift")]
    if drift:
        emit("log", step="detect", text=f"{len(drift)} CRM rows out of date (the inbox shows a later message)")
    dead = [r for r in det if r["status"] == "dead"]
    on_you = sum(1 for r in dead if r.get("kind") == "on_you")
    emit("log", step="detect", text=f"{len(dead)} dead leads found · {on_you} of them waiting on you")
    emit("detect", results=det)
    if not dead:
        return finish(run, emit, src, det, {}, {}, {})

    emit("stage", name="diagnose")
    L_by = {L["id"]: L for L in src["leads"]}
    diag = load(run / "diagnoses.json") or {}
    todo = [r for r in dead if r["id"] not in diag]
    emit("log", step="diagnose", text=f"Claude reads {len(todo)} threads, {WORKERS} at a time" if todo else "Diagnoses loaded from the saved run")

    for r in dead:            # a resumed run shows what was already saved
        if r["id"] in diag:
            emit("diagnosis", diagnosis=diag[r["id"]])

    def one(r):
        return diagnose_one(src, L_by[r["id"]], r)
    with ThreadPoolExecutor(WORKERS) as pool:
        for d in pool.map(one, todo):
            diag[d["id"]] = d
            save(run / "diagnoses.json", diag)
            L = L_by[d["id"]]
            emit("diagnosis", diagnosis=d)
            emit("log", step="diagnose", text=f"{L['name']}: {d['category'].replace('_', ' ')} → {d['action'].replace('_', ' ')}"
                 + (f" ({len(d['dropped'])} quote thrown out)" if d["dropped"] else ""))

    dropped = sum(len(d["dropped"]) for d in diag.values())
    emit("log", step="diagnose", text=f"Quotes checked word for word: {sum(len(d['evidence']) for d in diag.values())} kept, {dropped} thrown out")

    emit("stage", name="draft")
    drafts = load(run / "drafts.json") or {}
    want = [r["id"] for r in dead if diag[r["id"]]["action"] == "email_now"]
    others_of = lambda i: [x for x in src["leads"] if x["id"] != i]
    to_write = [i for i in want if i not in drafts]
    emit("log", step="draft", text=f"Claude writes {len(to_write)} replies in your voice, using only the offer sheet" if to_write else "Drafts loaded from the saved run")
    for i in want:
        if i in drafts:
            emit("draft", id=i, round=1, body=drafts[i]["rounds"][0]["body"])

    def write(i):
        return i, draft_one(src, L_by[i], D[i], diag[i])
    with ThreadPoolExecutor(WORKERS) as pool:
        for i, body in pool.map(write, to_write):
            drafts[i] = {"rounds": [{"body": body}]}
            save(run / "drafts.json", drafts)
            emit("draft", id=i, round=1, body=body)

    emit("stage", name="verify")

    def check(i):
        rd = drafts[i]["rounds"][-1]
        if "problems" not in rd:
            claims, unbacked = claims_check(src, L_by[i], rd["body"])
            rd.update(claims=claims, problems=check_draft(src, L_by[i], rd["body"], others_of(i)) + unbacked)
        return i

    def check_all(ids, rnd):
        with ThreadPoolExecutor(WORKERS) as pool:
            for i in pool.map(check, ids):
                rd = drafts[i]["rounds"][-1]
                save(run / "drafts.json", drafts)
                emit("checked", id=i, round=rnd, problems=rd["problems"], claims=rd["claims"])
                if rd["problems"]:
                    emit("log", step="verify", text=f"{L_by[i]['name']}: {rd['problems'][0]}")
        failed = {i: drafts[i]["rounds"][-1]["problems"] for i in ids if drafts[i]["rounds"][-1]["problems"]}
        emit("verify", round=rnd, total=len(ids), failed=failed)
        return failed

    emit("log", step="verify", text=f"Checking {len(want)} drafts: every number, every claim, promises, clichés, names")
    if any(len(drafts[i]["rounds"]) > 1 for i in want):      # resumed after a rewrite: replay round 1 as it was
        for i in want:
            emit("checked", id=i, round=1, problems=drafts[i]["rounds"][0]["problems"], claims=drafts[i]["rounds"][0]["claims"])
        emit("verify", round=1, total=len(want), failed={i: drafts[i]["rounds"][0]["problems"] for i in want if drafts[i]["rounds"][0]["problems"]})
        bad = [i for i in want if len(drafts[i]["rounds"]) > 1]
    else:
        bad = list(check_all(want, 1))
    if bad:
        emit("log", step="verify", text=f"{len(bad)} sent back to Claude once, with the reasons")
        todo = [i for i in bad if len(drafts[i]["rounds"]) == 1]
        for i in bad:
            if i not in todo:
                emit("draft", id=i, round=2, body=drafts[i]["rounds"][1]["body"])

        def rewrite(i):
            return i, draft_one(src, L_by[i], D[i], diag[i], previous=drafts[i]["rounds"][0])
        with ThreadPoolExecutor(WORKERS) as pool:
            for i, body in pool.map(rewrite, todo):
                drafts[i]["rounds"].append({"body": body})
                save(run / "drafts.json", drafts)
                emit("draft", id=i, round=2, body=body)
        check_all(bad, 2)
    blocked = [i for i in want if drafts[i]["rounds"][-1]["problems"]]
    emit("log", step="verify", text=f"{len(want) - len(blocked)} drafts passed · {len(blocked)} blocked from your phone"
         if blocked else f"All {len(want)} drafts passed")

    emit("stage", name="approve")
    decisions = load(run / "decisions.json")
    queue = sorted([i for i in drafts if i not in blocked], key=lambda i: (-diag[i]["revive"], D[i].get("kind") != "on_you", i))
    if decisions is None:
        emit("waiting", queue=queue)
        emit("log", step="approve", text=f"{len(queue)} drafts on your phone. Nothing goes out without your OK.")
        decisions = clean_decisions(wait_for_decisions(), queue, src, L_by, others_of)
        save(run / "decisions.json", decisions)
    emit("decisions", decisions=decisions)
    acts = [v["action"] for v in decisions.values()]
    emit("log", step="approve", text=f"You approved {acts.count('approve')}, edited {acts.count('edit')}, skipped {acts.count('skip')}")
    return finish(run, emit, src, det, diag, drafts, decisions)


def clean_decisions(raw, queue, src, L_by, others_of):
    out = {}
    for i in queue:
        d = (raw or {}).get(i) or {}
        action = d.get("action") if d.get("action") in ("approve", "edit", "skip") else "skip"
        item = {"action": action}
        if action == "edit":
            body = str(d.get("body") or "").strip()[:4000]
            if not body:
                item = {"action": "skip"}
            else:
                item.update(body=body, warnings=check_draft(src, L_by[i], body, others_of(i)))
        out[i] = item
    return out


def finish(run, emit, src, det, diag, drafts, decisions):
    emit("stage", name="send")
    me, L_by = src["me"], {L["id"]: L for L in src["leads"]}
    outbox = run / "outbox"
    if outbox.exists():
        shutil.rmtree(outbox)
    outbox.mkdir()
    emails, updates, reminders = [], [], []
    when = dt.datetime.combine(day(src["as_of"]), dt.time(9, 0)).astimezone()
    for i, dec in decisions.items():
        if dec["action"] == "skip":
            continue
        L = L_by[i]
        body = dec["body"] if dec["action"] == "edit" else drafts[i]["rounds"][-1]["body"]
        msg = EmailMessage()
        msg["From"] = f"{me['name']} <{me['email']}>"
        msg["To"] = f"{L['name']} <{L['email']}>"
        msg["Subject"] = ("Re: " + L["subject"]) if L["subject"] else "Following our conversation"
        msg["Date"] = format_datetime(when)
        msg["X-Ghosted"] = "approved by a person" if dec["action"] == "approve" else "edited and approved by a person"
        msg.set_content(body + "\n")
        name = f"{i}-{re.sub(r'[^a-z0-9]+', '-', L['name'].lower()).strip('-')}.eml"
        (outbox / name).write_bytes(bytes(msg))
        emails.append({"id": i, "file": name, "to": msg["To"], "subject": msg["Subject"], "body": body, "edited": dec["action"] == "edit",
                       "warnings": dec.get("warnings", [])})
        updates.append({"id": i, "name": L["name"], "field": "last_contact", "from": L["crm_last"], "to": src["as_of"],
                        "why": "Reply approved and saved to the outbox."})
    for r in det:
        for u in r["crm_updates"]:
            updates.append(dict(u, id=r["id"], name=L_by[r["id"]]["name"]))
        if r["status"] == "away" and r.get("until"):
            reminders.append({"id": r["id"], "name": L_by[r["id"]]["name"], "on": r["until"], "why": r["why"]})
    for i, d in diag.items():
        L = L_by[i]
        if d["action"] == "wait":
            reminders.append({"id": i, "name": L["name"], "on": d["wait_until"], "why": d["why"]})
            updates.append({"id": i, "name": L["name"], "field": "follow_up_on", "from": "", "to": d["wait_until"], "why": d["why"]})
        if d["action"] == "do_not_email" and d["category"] in ("lost_to_competitor", "said_no"):
            updates.append({"id": i, "name": L["name"], "field": "stage", "from": L["stage"], "to": "Lost",
                            "why": d["why"]})
    with (run / "crm_updates.csv").open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["id", "name", "field", "from", "to", "why"])
        w.writeheader()
        w.writerows(updates)
    emit("log", step="send", text=f"{len(emails)} emails saved to the outbox as .eml files. 0 sent automatically.")
    emit("log", step="send", text=f"{len(updates)} CRM updates suggested · {len(reminders)} reminders set")
    blocked = [i for i, dr in drafts.items() if dr["rounds"][-1]["problems"]]
    summary = {"scanned": len(det), "dead": sum(1 for r in det if r["status"] == "dead"),
               "on_you": sum(1 for r in det if r.get("kind") == "on_you"),
               "diagnosed": len(diag), "quotes": sum(len(d["evidence"]) for d in diag.values()),
               "quotes_dropped": sum(len(d["dropped"]) for d in diag.values()),
               "drafts": len(drafts), "rewritten": sum(1 for dr in drafts.values() if len(dr["rounds"]) > 1),
               "blocked": len(blocked), "approved": sum(1 for v in decisions.values() if v["action"] == "approve"),
               "edited": sum(1 for v in decisions.values() if v["action"] == "edit"),
               "skipped": sum(1 for v in decisions.values() if v["action"] == "skip"),
               "saved": len(emails), "sent_automatically": 0, "crm_updates": len(updates), "reminders": len(reminders),
               "finished": dt.datetime.now().strftime("%Y-%m-%d %H:%M")}
    result = {"emails": emails, "updates": updates, "reminders": sorted(reminders, key=lambda r: r["on"]), "summary": summary,
              "score": score(run, det, diag)}
    save(run / "result.json", result)
    emit("outbox", **result)
    emit("done", summary=summary)


def score(run, det, diag):
    cfg = run_cfg(run)
    if not cfg.get("sample"):
        return None
    key = load(SAMPLE / "answer_key.json")
    D = {r["id"]: r for r in det}
    out = []
    for t in key["traps"]:
        i, exp = t["lead"], t["expect"]
        if "status" in exp:
            got, ok = D[i]["status"], D[i]["status"] == exp["status"]
        elif "action" in exp:
            got = diag.get(i, {}).get("action")
            ok = got == exp["action"]
        else:
            got = diag.get(i, {}).get("category")
            want = exp["category"] if isinstance(exp["category"], list) else [exp["category"]]
            ok = got in want
        out.append({"lead": i, "title": t["title"], "ok": ok, "got": got, "by": "code" if "status" in exp else "Claude"})
    statuses = sum(1 for i, s in key["status"].items() if D.get(i, {}).get("status") == s)
    return {"traps": out, "status_right": statuses, "status_total": len(key["status"])}
