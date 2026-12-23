"use strict";
/* Ghosted: every string goes into the page as text, never as markup. */
const $ = q => document.querySelector(q);
function h(tag, attrs, ...kids) {
  // h("div", child, ...) works too: anything that isn't a plain object is a child, not attributes
  if (attrs != null && (attrs instanceof Node || Array.isArray(attrs) || typeof attrs !== "object")) { kids.unshift(attrs); attrs = null; }
  const [name, ...cls] = tag.split(".");
  const e = document.createElement(name);
  if (cls.length) e.className = cls.join(" ");
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className += (e.className ? " " : "") + v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));
const SVG = "http://www.w3.org/2000/svg";
function s(tag, attrs, ...kids) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}
const MARK = "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";

const STAGES = ["read", "detect", "diagnose", "draft", "verify", "approve", "send"];
let st, token = 0, tab = "pipeline", es = null, filter = "all";
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

function reset(id) {
  token++;
  st = {id, cfg: null, stage: null, done: new Set(), log: [], me: null, as_of: "", offer: "", leads: [], det: {}, diag: {}, drafts: {},
        verify: [], waiting: false, queue: [], pick: {}, decisions: {}, result: null, summary: null, failed: null, retry: true,
        cur: 0, editing: false, editText: "", replay: false, t0: null, sent: false};
}
reset(null);
const wait = (ms, t) => new Promise((ok, no) => setTimeout(() => t === token ? ok() : no("stale"), calm ? 0 : ms));
const LEAD = id => st.leads.find(l => l.id === id) || {name: id, first: id, company: "", messages: [], notes: []};
const rounds = id => (st.drafts[id] || {}).rounds || [];
const finalRound = id => { const r = rounds(id); return r[r.length - 1] || null; };
const isBlocked = id => { const f = finalRound(id); return !!(f && f.problems && f.problems.length && (rounds(id).length > 1 || st.done.has("verify"))); };
const initials = n => (n || "?").split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase();
const nice = k => (k || "").replace(/_/g, " ");
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const decided = () => st.waiting ? st.pick : st.decisions;
const STATUS = {dead: "dead lead", active: "active", won: "won", lost: "lost", opt_out: "opted out", bounced: "bounced", away: "out of office", no_thread: "no emails"};
const stamp = ev => {
  if (!st.t0) st.t0 = ev.t || Date.now() / 1000;
  const s = Math.max(0, (ev.t || st.t0) - st.t0);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

/* ---------- tabs ---------- */
function go(t) {
  tab = t;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === t));
  paint();
}
for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => go(b.dataset.tab));

function paint() {
  const main = $("#main");
  const dead = Object.values(st.det).filter(r => r.status === "dead").length;
  $("#dead-count").hidden = !dead;
  $("#dead-count").textContent = dead;
  const pending = st.waiting ? st.queue.filter(i => !st.pick[i]).length : 0;
  $("#queue-count").hidden = !pending;
  $("#queue-count").textContent = pending;
  $("#again").hidden = !st.result;
  if (!st.id) return fill(main, empty());
  fill(main, tab === "pipeline" ? pipeline() : tab === "leads" ? leadsView() : tab === "approve" ? approveView() : outboxView());
  if (tab === "approve" && st.editing) { const ta = main.querySelector("textarea"); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
}

function empty() {
  return h("div.empty",
    h("h1", null, "Find the leads that ghosted you. ", h("i", null, "Email none without your OK.")),
    h("p", null, "Code finds every lead that went quiet and skips the ones you shouldn't touch. Claude works out why each one went cold, quotes the proof, and drafts a reply. Code checks every number and every claim. You approve, edit or skip each one from your phone."),
    h("button.primary", {onclick: ask}, "Try it on the sample inbox"));
}

/* ---------- pipeline: a live workflow canvas ---------- */
const ICONS = {
  mail: [["rect", {x: 3, y: 5, width: 18, height: 14, rx: 2}], ["path", {d: "M3 7l9 6 9-6"}]],
  bounce: [["path", {d: "M21 12V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h8"}], ["path", {d: "M3 7l9 6 9-6M16 16l5 5M21 16l-5 5"}]],
  table: [["rect", {x: 3, y: 4, width: 18, height: 16, rx: 2}], ["path", {d: "M3 9h18M3 14h18M9 4v16M15 4v16"}]],
  note: [["path", {d: "M5 4h10l4 4v12H5z"}], ["path", {d: "M14 4v5h5M8 13h8M8 17h5"}]],
  merge: [["circle", {cx: 6, cy: 6, r: 2.4}], ["circle", {cx: 6, cy: 18, r: 2.4}], ["circle", {cx: 18, cy: 12, r: 2.4}], ["path", {d: "M8.4 6c5 0 4 6 7.2 6M8.4 18c5 0 4-6 7.2-6"}]],
  agg: [["path", {d: "M4 6h7M4 12h7M4 18h7M11 6l5 6-5 6M16 12h4"}]],
  pause: [["circle", {cx: 12, cy: 12, r: 9}], ["path", {d: "M10 9v6M14 9v6"}]],
  branch: [["path", {d: "M12 3v18M12 6h6l2 2.5-2 2.5h-6M12 13H6l-2 2.5 2 2.5h6"}]],
  globe: [["circle", {cx: 12, cy: 12, r: 9}], ["path", {d: "M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"}]],
  shield: [["path", {d: "M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"}], ["path", {d: "M8.5 12l2.5 2.5 4.5-5"}]],
  loop: [["path", {d: "M20 11a8 8 0 00-14-4.5L4 9M4 4v5h5M4 13a8 8 0 0014 4.5l2-2.5M20 20v-5h-5"}]],
  user: [["circle", {cx: 12, cy: 8, r: 4}], ["path", {d: "M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"}]],
  clock: [["circle", {cx: 12, cy: 12, r: 9}], ["path", {d: "M12 7v5l3 2"}]],
  ban: [["circle", {cx: 12, cy: 12, r: 9}], ["path", {d: "M5.6 5.6l12.8 12.8"}]],
  calendar: [["rect", {x: 3, y: 5, width: 18, height: 16, rx: 2}], ["path", {d: "M3 10h18M8 3v4M16 3v4"}]],
  phone: [["rect", {x: 7, y: 2.5, width: 10, height: 19, rx: 2.5}], ["path", {d: "M11 18.5h2"}]],
  skip: [["path", {d: "M5 5l7 7-7 7M13 5l7 7-7 7"}]],
  trophy: [["path", {d: "M8 4h8v5a4 4 0 01-8 0z"}], ["path", {d: "M8 6H5a3 3 0 003 4M16 6h3a3 3 0 01-3 4M12 13v4M8 21h8"}]],
  link: [["path", {d: "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"}], ["path", {d: "M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"}]],
};
const icon = k => s("svg", {class: "ic", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round"},
  ICONS[k].map(([t, a]) => s(t, a)));
const claudeMark = () => s("svg", {class: "ic cm", viewBox: "0 0 24 24"}, s("path", {d: MARK, fill: "#D97757"}));
const ghostMark = () => s("svg", {viewBox: "0 0 32 32"}, s("path", {d: "M16 4.5c-5.6 0-9.5 4.2-9.5 9.8V27l3.2-2.3 3.1 2.3 3.2-2.3 3.2 2.3 3.1-2.3 3.2 2.3V14.3c0-5.6-3.9-9.8-9.5-9.8z",
  fill: "rgba(167,139,250,.14)", stroke: "#a78bfa", "stroke-width": 1.8, "stroke-linejoin": "round"}), s("circle", {cx: 12.6, cy: 14, r: 1.7, fill: "#efeaff"}), s("circle", {cx: 19.4, cy: 14, r: 1.7, fill: "#efeaff"}));

const LANES = [
  {id: "l1", h: 290, title: "1. Inbox + CRM Sync → Dead-Lead Detector", sub: "Plain code decides who's dead. No AI runs in this lane."},
  {id: "l2", h: 300, title: "2. Claude Diagnosis + Claims-Checked Drafts", sub: "Every reason quotes the thread. Every claim in a draft needs a source."},
  {id: "l3", h: 250, title: "3. Phone Approval Gate + Outbox", sub: "Nothing leaves without your OK. Approved replies become .eml files."},
];
let FH = 0;
for (const L of LANES) { L.top = FH; FH += L.h; }
const FW = 1440;
const RULES = [["Won · Lost", "CRM stage", "trophy", ["won", "lost"]], ["Opt-outs · Do-not-contact", "regex + flag", "ban", ["opt_out"]],
  ["Bounces · Out-of-Office", "auto-replies", "bounce", ["bounced", "away"]], ["Silent ≥14 d · Unanswered ≥5 d", "dead rule", "clock", ["dead", "active", "no_thread"]]];
const NODES = [
  {id: "gm", lane: 0, x: 126, y: 96, w: 212, h: 38, icon: "mail", label: "Gmail Inbox", sub: "inbox.json", stage: "read", who: "code", noin: 1,
    about: "Every email thread with every lead. The sample is a made-up inbox, so nothing real is read or sent."},
  {id: "cr", lane: 0, x: 126, y: 144, w: 212, h: 38, icon: "table", label: "CRM Sheet", sub: "crm.csv", stage: "read", who: "code", noin: 1,
    about: "Stage, deal value, last contact and the do-not-contact flag for each lead."},
  {id: "cn", lane: 0, x: 126, y: 192, w: 212, h: 38, icon: "note", label: "Call Notes", sub: "call_notes.json", stage: "read", who: "code", noin: 1,
    about: "What each lead said on calls: pains, objections, who decides."},
  {id: "mg0", lane: 0, x: 290, y: 144, icon: "merge", label: "Merge by Email", sub: "lead_id · email", stage: "read", who: "code", about: "Joins each CRM row to its thread and its call notes."},
  {id: "tp", lane: 0, x: 410, y: 144, py: 1, label: "Thread Parser", sub: "last touch · who spoke", stage: "detect", who: "code",
    about: "Works out who wrote last, how many days ago, and whether the CRM's last-contact date matches the inbox."},
  ...RULES.map(([label, sub, ic], k) => ({id: "r" + k, lane: 0, x: 655, y: 90 + k * 46, w: 300, h: 38, icon: ic, label, sub, stage: "detect", who: "code",
    about: "Deterministic rules in plain Python. No AI runs here, so a lead who asked you to stop can never reach Claude."})),
  {id: "mg1", lane: 0, x: 890, y: 159, icon: "merge", label: "Merge", sub: "one status each", stage: "detect", who: "code", about: "Every lead gets exactly one status."},
  {id: "dl", lane: 0, x: 1030, y: 118, icon: "agg", label: "Dead Leads", sub: "go to Claude", stage: "detect", who: "code", about: "Open deals where you wrote last 14+ days ago, or they wrote last and you never answered within 5 days."},
  {id: "cd", lane: 0, x: 1030, y: 214, icon: "link", label: "CRM Drift", sub: "inbox vs CRM", stage: "detect", who: "code", about: "CRM rows whose last-contact date is out of date compared with the inbox."},
  {id: "dg", lane: 1, x: 212, y: 140, w: 250, h: 60, claude: 1, label: "Claude Diagnoser", sub: "why it went cold", stage: "diagnose", who: "Claude",
    about: "Claude reads one dead thread at a time, with its call notes, and says why it went cold, what to do, and quotes the proof."},
  {id: "m1", lane: 1, x: 150, y: 224, round: 1, claude: 1, label: "Claude Sonnet", stage: "diagnose", who: "Claude", noin: 1, noout: 1, small: 1,
    about: "The model, called through your own Claude Code login with no tools."},
  {id: "j1", lane: 1, x: 272, y: 224, icon: "note", label: "JSON Schema", sub: "10 categories", stage: "diagnose", who: "code", noin: 1, noout: 1, small: 1,
    about: "Claude must answer in this exact shape, or the answer is rejected."},
  {id: "vq", lane: 1, x: 470, y: 140, icon: "shield", label: "Verify Quotes", sub: "word for word", stage: "diagnose", who: "code",
    about: "Every quote Claude gives as proof must appear word for word in the thread or the call notes. Anything else is thrown out."},
  {id: "if1", lane: 1, x: 620, y: 140, icon: "branch", label: "Email Now?", sub: "If", stage: "diagnose", who: "code", about: "Leads to email go to the writer. The rest wait or are left alone."},
  {id: "sn", lane: 1, x: 790, y: 226, icon: "clock", label: "Hold Off", sub: "wait · don't email", stage: "diagnose", who: "Claude",
    about: "Leads who asked to hear back later get a reminder. Leads who said no get left alone."},
  {id: "wr", lane: 1, x: 866, y: 110, w: 236, h: 58, claude: 1, label: "Claude Writer", sub: "your voice · offer only", stage: "draft", who: "Claude",
    about: "Claude drafts one reply per lead, in the thread, using only facts from the thread, the call notes and the offer sheet."},
  {id: "cc", lane: 1, x: 1080, y: 110, py: 1, label: "Code Checks", sub: "numbers · promises", stage: "verify", who: "code",
    about: "Every number must exist in the sources. No 'attached', no 'already sent', no discounts, no clichés, no other client's name, under 120 words."},
  {id: "cl", lane: 1, x: 1200, y: 110, claude: 1, label: "Claims Checker", sub: "claim → source", stage: "verify", who: "Claude",
    about: "A second Claude lists every claim in the draft and the line that backs it. Code checks that each line really exists."},
  {id: "if2", lane: 1, x: 1318, y: 110, icon: "branch", label: "All Pass?", sub: "If", stage: "verify", who: "code", about: "Drafts with any problem go back once. If they fail again, they never reach your phone."},
  {id: "rp", lane: 1, x: 1200, y: 226, icon: "loop", label: "Rewrite Once", sub: "then block", stage: "verify", who: "Claude",
    about: "Claude gets the exact reasons and rewrites. The new draft is checked again from scratch."},
  {id: "qu", lane: 2, x: 90, y: 128, icon: "agg", label: "Approval Queue", sub: "ranked by revive", stage: "approve", who: "code", about: "Drafts that passed, best chance first. Leads waiting on you come first."},
  {id: "ph", lane: 2, x: 230, y: 128, icon: "phone", label: "Your Phone", sub: "approve · edit · skip", stage: "approve", who: "you", gate: 1,
    about: "One card per lead: why it went cold, the proof, the draft. Nothing moves until you choose."},
  {id: "ss", lane: 2, x: 370, y: 128, icon: "globe", label: "Stream to UI", sub: "SSE · events.jsonl", stage: "approve", who: "code",
    about: "Every step streams to this page as it happens and is saved, so the run can be replayed."},
  {id: "dc", lane: 2, x: 510, y: 128, icon: "user", label: "Your Decisions", sub: "per lead", stage: "approve", who: "you", gate: 1, about: "What you approved, edited or skipped."},
  {id: "if3", lane: 2, x: 640, y: 128, icon: "branch", label: "Approved?", sub: "If", stage: "send", who: "code", about: "Approved and edited replies go to the outbox. Skipped ones are logged."},
  {id: "ob", lane: 2, x: 800, y: 84, icon: "mail", label: "Outbox", sub: ".eml · never auto-sent", stage: "send", who: "code", about: "Each approved reply is saved as an .eml file. Open it in Mail to send it yourself."},
  {id: "sk", lane: 2, x: 800, y: 192, icon: "skip", label: "Skipped", sub: "logged", stage: "send", who: "code", about: "Leads you chose not to email."},
  {id: "cu", lane: 2, x: 960, y: 84, icon: "table", label: "CRM Updates", sub: "crm_updates.csv", stage: "send", who: "code",
    about: "Suggested CRM fixes: stale dates, do-not-contact flags, lost deals, follow-up dates."},
  {id: "rm", lane: 2, x: 1100, y: 84, icon: "calendar", label: "Reminders", sub: "snoozed leads", stage: "send", who: "code", about: "Leads to contact later, with the date they asked for."},
].map(n => ({w: n.round ? 52 : 56, h: n.round ? 52 : 56, ...n, Y: LANES[n.lane].top + n.y}));
const NODE = Object.fromEntries(NODES.map(n => [n.id, n]));
const NOTES = [
  {left: 830, top: 14, title: "Code decides who's dead", text: "Claude never sees a skipped lead."},
  {left: 1110, top: LANES[2].top + 160, title: "Sent automatically: 0", text: "Every reply waits in the outbox for you."},
];

function nstate(n) {
  if (st.failed && st.stage === n.stage) return "fail";
  const v1 = st.verify[0];
  if (n.id === "rp") {
    if (st.verify.length > 1) return "done";
    if (v1 && !Object.keys(v1.failed).length) return "skip";
    if (v1) return st.done.has("verify") ? "done" : "on";
    return st.done.has("verify") ? "skip" : "";
  }
  if (n.id === "sn" && st.done.has("diagnose") && !Object.values(st.diag).some(d => d.action !== "email_now")) return "skip";
  if (n.id === "sk" && st.result && !st.result.summary.skipped) return "skip";
  if (st.result || st.done.has(n.stage)) return "done";
  if (st.stage !== n.stage) return "";
  if (st.waiting) return n.gate ? "wait" : "done";
  if (n.stage === "diagnose" && !["dg", "m1", "j1"].includes(n.id)) return Object.keys(st.diag).length ? "on" : "";
  if (n.stage === "verify") { if (n.id === "if2") return v1 ? "on" : ""; return v1 ? "done" : "on"; }
  if (n.stage === "approve" && n.id === "dc") return "";
  return "on";
}
function laneState(L) {
  const ns = NODES.filter(n => n.lane === LANES.indexOf(L)).map(nstate);
  return ns.includes("fail") ? "failed" : ns.includes("wait") ? "waiting for you" : ns.includes("on") ? "running" : ns.every(x => x === "done" || x === "skip") ? "done" : "idle";
}
function edgeLabels() {
  const det = Object.values(st.det), dead = det.filter(r => r.status === "dead"), diag = Object.values(st.diag);
  const quotes = diag.reduce((a, d) => a + d.evidence.length, 0), dropped = diag.reduce((a, d) => a + d.dropped.length, 0);
  const now = diag.filter(d => d.action === "email_now").length, ids = Object.keys(st.drafts);
  const v1 = st.verify[0], passed = st.done.has("verify") ? ids.filter(i => !isBlocked(i)).length : null;
  const claims = ids.reduce((a, i) => a + ((finalRound(i) || {}).claims || []).filter(c => c.kind !== "self").length, 0);
  const acts = Object.values(st.decisions).map(d => d.action), c = k => acts.filter(a => a === k).length;
  const emails = st.leads.reduce((a, l) => a + l.messages.length, 0);
  return {
    "mg0>tp": st.leads.length ? `${st.leads.length} leads · ${emails} emails` : null,
    "mg1>dl": det.length ? `${dead.length} dead` : null, "mg1>cd": det.length ? `${det.filter(r => r.drift).length} stale` : null,
    w1: det.length ? `${dead.length} dead leads · ${dead.filter(r => r.kind === "on_you").length} waiting on you` : null,
    "dg>vq": diag.length ? `${diag.length} reasons` : null, "vq>if1": diag.length ? `${quotes} ✓ · ${dropped} ✗` : null,
    "if1>wr": st.done.has("diagnose") ? `${now} email now` : null, "if1>sn": st.done.has("diagnose") ? `${diag.length - now} hold off` : null,
    "wr>cc": ids.length ? `${ids.length} drafts` : null, "cl>if2": claims ? `${claims} claims` : null,
    rp: v1 && Object.keys(v1.failed).length ? `${Object.keys(v1.failed).length} rejected → rewrite` : null,
    w2: passed != null ? `${passed} passed · ${ids.length - passed} blocked` : null,
    "qu>ph": st.queue.length ? `${st.queue.length} drafts` : null,
    "dc>if3": acts.length ? `${c("approve")} ✓ · ${c("edit")} ✎ · ${c("skip")} ✕` : null,
    "if3>ob": st.result ? `${st.result.emails.length} .eml` : null, "ob>cu": st.result ? `${st.result.updates.length} updates` : null,
    "cu>rm": st.result ? `${st.result.reminders.length} reminders` : null,
  };
}

function flowView() {
  const labels = edgeLabels(), edges = s("g", {class: "edges"}), chips = [];
  const R = n => [n.x + n.w / 2 + 5, n.Y], L = n => [n.x - n.w / 2 - 5, n.Y];
  const cls = (to, from) => { if (from && ["", "skip"].includes(nstate(NODE[from]))) return nstate(NODE[from]) === "skip" ? "skip" : ""; const x = nstate(NODE[to]); return x === "on" || x === "wait" ? "flow" : x === "done" ? "done" : x === "skip" ? "skip" : ""; };
  const chip = (x, y, key) => { const t = labels[key]; if (t) chips.push(h("div.chip", {style: `left:${x}px;top:${y}px`}, t)); };
  const draw = (d, c, end, dir = [1, 0]) => {
    edges.append(s("path", {d, class: "wire " + c}));
    if (c === "flow") edges.append(s("path", {d, class: "wire pulse"}));
    else if (c === "done") edges.append(s("path", {d, class: "wire stream"}));    // finished wires keep a slow stream of data
    const [x, y] = end, [ux, uy] = dir, bx = x - ux * 7, by = y - uy * 7;
    edges.append(s("path", {d: `M${bx - uy * 4.5} ${by + ux * 4.5}L${x} ${y}L${bx + uy * 4.5} ${by - ux * 4.5}`, class: "wire head " + c}));
  };
  const curve = (a, b, key, o = {}) => {
    const [x1, y1] = o.from || R(NODE[a]), [x2, y2] = o.to || L(NODE[b]), dx = Math.max(40, (x2 - x1) * .5);
    draw(`M${x1} ${y1}C${x1 + dx} ${y1},${x2 - dx} ${y2},${x2} ${y2}`, cls(b, a), [x2, y2]);
    const f = o.at || .5;
    if (key) chip(x1 + (x2 - x1) * f, y1 + (y2 - y1) * f - (o.above ? 46 : Math.abs(y2 - y1) < 6 ? 11 : 0), key);
  };
  const poly = (pts, to, key, at, from) => {
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const [px, py] = pts[i - 1], [x, y] = pts[i], [nx, ny] = pts[i + 1], a = [Math.sign(x - px), Math.sign(y - py)], b = [Math.sign(nx - x), Math.sign(ny - y)];
      d += ` L${x - a[0] * 14} ${y - a[1] * 14} Q${x} ${y} ${x + b[0] * 14} ${y + b[1] * 14}`;
    }
    const l = pts[pts.length - 1], q = pts[pts.length - 2]; d += ` L${l[0]} ${l[1]}`;
    draw(d, cls(to, from), l, [Math.sign(l[0] - q[0]), Math.sign(l[1] - q[1])]);
    if (key) chip(at[0], at[1], key);
  };
  const br = (x, y, t) => chips.push(h("div.chip.br", {style: `left:${x}px;top:${y}px`}, t));
  const tether = (a, b) => {
    const A = NODE[a], B = NODE[b];
    const d = `M${A.x} ${A.Y - A.h / 2 - 2}C${A.x} ${A.Y - A.h / 2 - 26},${B.x} ${B.Y + B.h / 2 + 26},${B.x} ${B.Y + B.h / 2 + 2}`, c = cls(b, a);
    edges.append(s("path", {d, class: "wire tether " + c}));
    if (c === "done" || c === "flow") edges.append(s("path", {d, class: "wire stream warm"}));
  };
  const M0 = NODE.mg0;
  ["gm", "cr", "cn"].forEach((k, i) => curve(k, "mg0", null, {to: [M0.x - M0.w / 2 - 5, M0.Y - 10 + i * 10]}));
  curve("mg0", "tp", null); chip(352, NODE.tp.Y + 76, "mg0>tp");
  RULES.forEach((_, k) => { curve("tp", "r" + k); const M = NODE.mg1; curve("r" + k, "mg1", null, {to: [M.x - M.w / 2 - 5, M.Y - 15 + k * 10]}); });
  curve("mg1", "dl", "mg1>dl", {at: .62}); curve("mg1", "cd", "mg1>cd", {at: .62});
  const y1 = LANES[1].top - 12, y2 = LANES[2].top - 12, DG = NODE.dg, QU = NODE.qu;
  poly([R(NODE.dl), [FW - 16, NODE.dl.Y], [FW - 16, y1], [16, y1], [16, DG.Y], L(DG)], "dg", "w1", [720, y1]);
  tether("m1", "dg"); tether("j1", "dg");
  curve("dg", "vq", "dg>vq"); curve("vq", "if1", "vq>if1");
  const I1 = NODE.if1;
  curve("if1", "wr", "if1>wr", {from: [I1.x + 33, I1.Y - 9], at: .5, above: 1}); curve("if1", "sn", "if1>sn", {from: [I1.x + 33, I1.Y + 9], at: .6});
  br(I1.x + 46, I1.Y - 19, "true"); br(I1.x + 46, I1.Y + 19, "false");
  curve("wr", "cc", "wr>cc", {above: 1}); curve("cc", "cl"); curve("cl", "if2", "cl>if2", {above: 1});
  const I2 = NODE.if2, RP = NODE.rp, W = NODE.wr;
  br(I2.x + 46, I2.Y - 19, "true"); br(I2.x + 46, I2.Y + 19, "false");
  poly([[I2.x + 33, I2.Y - 9], [FW - 16, I2.Y - 9], [FW - 16, y2], [16, y2], [16, QU.Y], L(QU)], "qu", "w2", [520, y2], "if2");
  poly([[I2.x + 33, I2.Y + 9], [I2.x + 62, I2.Y + 9], [I2.x + 62, RP.Y], [RP.x + RP.w / 2 + 5, RP.Y]], "rp", null, null, "if2");
  poly([L(RP), [W.x + 50, RP.Y], [W.x + 50, W.Y + W.h / 2 + 5]], "wr", "rp", [(RP.x - RP.w / 2 + W.x + 50) / 2 + 10, RP.Y], "rp");
  curve("qu", "ph", "qu>ph"); curve("ph", "ss"); curve("ss", "dc"); curve("dc", "if3", "dc>if3");
  const I3 = NODE.if3;
  curve("if3", "ob", "if3>ob", {from: [I3.x + 33, I3.Y - 9], at: .62}); curve("if3", "sk", null, {from: [I3.x + 33, I3.Y + 9]});
  br(I3.x + 46, I3.Y - 19, "true"); br(I3.x + 46, I3.Y + 19, "false");
  curve("ob", "cu", "ob>cu"); curve("cu", "rm", "cu>rm");

  const lanes = LANES.map(L => h("div.lane", {class: L.id, style: `top:${L.top}px;height:${L.h}px`},
    h("h2", null, L.title), h("h3", null, L.sub), h("span", {class: "lstate " + laneState(L).split(" ")[0]}, laneState(L))));
  const notes = NOTES.map(n => h("div.sticky", {style: `left:${n.left}px;top:${n.top}px`}, h("b", null, n.title), h("span", null, n.text)));
  const nodes = NODES.map(n => {
    const state = nstate(n), wide = n.w > 100;
    const glyph = n.py ? h("span.py", null, "PY") : n.claude ? claudeMark() : icon(n.icon);
    const text = h("div", {class: wide ? "tx" : "lb"}, n.label, n.sub ? h("small", null, n.sub) : null);
    return h("button.fn", {class: [state, wide ? "wide" : "", n.round ? "round" : "", n.claude ? "ai" : "", n.gate ? "gate" : "", n.small ? "small" : "", n.h < 45 ? "slim" : ""].join(" "),
      style: `left:${n.x - n.w / 2}px;top:${n.Y - n.h / 2}px;width:${n.w}px;height:${n.h}px`, "data-node": n.id, title: n.about,
      onclick: () => inspect(n.id)},
      glyph, text, n.noin ? null : h("i.pin"), n.noout || n.icon === "branch" ? null : h("i.port"), n.icon === "branch" ? [h("i.port.t"), h("i.port.f")] : null,
      state === "done" ? h("i.ok", null, "✓") : null, state === "wait" ? h("i.hold", null, "waiting") : null);
  });
  const inner = h("div.flow-in", {style: `width:${FW}px;height:${FH}px`}, lanes, notes,
    s("svg", {class: "wires", width: FW, height: FH, viewBox: `0 0 ${FW} ${FH}`}, edges), nodes, chips);
  const wrap = h("div.flow", {style: `--ph:-${(performance.now() % 12000) / 1000}s`}, inner);
  fit(wrap, flowK);
  requestAnimationFrame(() => fit(wrap));
  return wrap;
}
let flowK = 1;
function fit(wrap, k) {
  if (k == null) { if (!wrap.isConnected) return; k = flowK = Math.min(1.1, Math.max(.56, wrap.clientWidth / FW)); }
  wrap.firstChild.style.transform = `scale(${k})`;
  wrap.style.height = FH * k + "px";
}
addEventListener("resize", () => { const w = document.querySelector(".flow"); if (w) fit(w); });

/* the node inspector: what a node does, its log lines and its real output */
function jsonView(v) {
  const text = JSON.stringify(v, null, 2) || "null", out = [], re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    out.push(text.slice(last, m.index));
    out.push(m[1] ? h("span", {class: m[2] ? "jk" : "js"}, m[1]) : h("span", {class: m[3] ? "jb" : "jn"}, m[0]));
    if (m[2]) out.push(m[2]);
    last = re.lastIndex;
  }
  out.push(text.slice(last));
  return h("pre.json", null, out);
}
const few = (a, n = 6) => a.length > n ? [...a.slice(0, n), `… ${a.length - n} more`] : a;
function nodeOutput(id) {
  const det = Object.values(st.det), diag = Object.values(st.diag), res = st.result;
  const brief = d => ({lead: LEAD(d.id).name, category: d.category, action: d.action, revive: d.revive, why: d.why, evidence: d.evidence.map(e => `${e.quote} (${e.source})`)});
  if (id === "gm") return st.leads.length ? {threads: st.leads.filter(l => l.messages.length).length, emails: st.leads.reduce((a, l) => a + l.messages.length, 0), as_of: st.as_of, me: st.me} : null;
  if (id === "cr") return st.leads.length ? few(st.leads.map(l => ({lead_id: l.id, name: l.name, stage: l.stage, deal: l.value, last_contact: l.crm_last, do_not_contact: l.dnc})), 4) : null;
  if (id === "cn") return st.leads.length ? few(st.leads.filter(l => l.notes.length).map(l => ({lead: l.name, note: l.notes[0].text})), 3) : null;
  if (id === "mg0" || id === "tp") return det.length ? few(det.map(r => ({lead: LEAD(r.id).name, last_from: r.last_from, days: r.days}))) : null;
  if (/^r\d$/.test(id)) return det.length ? few(det.filter(r => RULES[+id.slice(1)][3].includes(r.status)).map(r => ({lead: LEAD(r.id).name, status: r.status, why: r.why, ...(r.quote ? {quote: r.quote} : {})})), 8) : null;
  if (id === "mg1") return det.length ? Object.fromEntries(Object.keys(STATUS).map(k => [k, det.filter(r => r.status === k).length]).filter(x => x[1])) : null;
  if (id === "dl") return det.length ? det.filter(r => r.status === "dead").map(r => `${LEAD(r.id).name}: ${r.why}`) : null;
  if (id === "cd") return det.length ? det.filter(r => r.drift).map(r => ({lead: LEAD(r.id).name, crm_says: r.drift.crm, inbox_says: r.drift.inbox})) : null;
  if (id === "m1") return {model: "Claude Sonnet", called_with: "claude -p --model sonnet --tools \"\"", output: "JSON schema", login: "your Claude Code"};
  if (id === "j1") return {category: "we_dropped_ball | unanswered_question | price | timing | decision_maker | trust | went_quiet | lost_to_competitor | said_no | never_engaged",
    why: "string", evidence: ["word-for-word quote"], action: "email_now | wait | do_not_email", wait_until: "YYYY-MM-DD or empty", revive: "1-5", angle: "string"};
  if (["dg", "if1"].includes(id)) return diag.length ? few(diag.map(brief), 4) : null;
  if (id === "vq") return diag.length ? {kept: diag.reduce((a, d) => a + d.evidence.length, 0), thrown_out: diag.flatMap(d => d.dropped)} : null;
  if (id === "sn") return diag.length ? diag.filter(d => d.action !== "email_now").map(brief) : null;
  if (id === "wr") { const ids = Object.keys(st.drafts); return ids.length ? few(ids.map(i => ({lead: LEAD(i).name, draft: rounds(i)[0].body})), 3) : null; }
  if (["cc", "cl", "if2", "rp"].includes(id)) {
    if (!st.verify.length) return null;
    if (id === "cl") return few(Object.keys(st.drafts).map(i => ({lead: LEAD(i).name, claims: ((finalRound(i) || {}).claims || []).map(c => `${c.source ? "✓" : "✗"} ${c.claim}`)})), 3);
    return st.verify.map(v => ({round: v.round, drafts: v.total, rejected: Object.fromEntries(Object.entries(v.failed).map(([i, p]) => [LEAD(i).name, p]))}));
  }
  if (id === "qu") return st.queue.length ? st.queue.map(i => `${LEAD(i).name} · revive ${st.diag[i].revive}/5`) : null;
  if (["ph", "dc"].includes(id)) { const d = decided(); return Object.keys(d).length ? Object.fromEntries(Object.entries(d).map(([i, v]) => [LEAD(i).name, v.action])) : null; }
  if (id === "ss") return {transport: "Server-Sent Events", saved_to: `runs/${st.id}/events.jsonl`, log_lines: st.log.length};
  if (["if3", "ob"].includes(id)) return res ? few(res.emails.map(e => ({file: e.file, to: e.to, subject: e.subject, edited: e.edited})), 5) : null;
  if (id === "sk") return res ? Object.entries(st.decisions).filter(([, v]) => v.action === "skip").map(([i]) => LEAD(i).name) : null;
  if (id === "cu") return res ? few(res.updates.map(u => ({lead: u.name, field: u.field, from: u.from, to: u.to})), 6) : null;
  if (id === "rm") return res ? res.reminders : null;
  return null;
}
function inspect(id) {
  const n = NODE[id], state = nstate(n) || "idle", out = nodeOutput(id), lines = st.log.filter(l => l.step === n.stage);
  fill($("#drawer"),
    h("button.x", {"aria-label": "Close", onclick: closeDrawer}, "×"),
    h("small", null, `Node · ${n.who === "Claude" ? "Claude" : n.who === "you" ? "you" : "code"} · stage ${n.stage}`),
    h("h3", null, n.label), h("span", {class: "nstate " + state}, state === "on" ? "running" : state === "wait" ? "waiting for you" : state),
    h("p.how", null, n.about),
    lines.length ? [h("div.ihead", null, "Log"), h("div.ilog", null, lines.map(l => h("div", null, h("span", null, l.t), l.text)))] : null,
    h("div.ihead", null, "Output"), out == null ? h("p.fine", null, "Nothing yet. It appears when this step has run.") : jsonView(out));
  $("#drawer").hidden = false;
}
function closeDrawer() { $("#drawer").hidden = true; }
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#drawer").hidden) closeDrawer(); });

function pipeline() {
  const log = h("div.log", {id: "log"}, st.log.map(l => h("div", null,
    h("span.t", null, l.t), h("span", {class: "s" + (["diagnose", "draft"].includes(l.step) ? " ai" : "")}, l.step), h("span", null, l.text))));
  if (st.failed) log.append(h("div", null, h("span.t", null, ""), h("span.s", null, "failed"), h("span", null, st.failed)));
  return h("div", null, flowView(), h("div.split",
    h("div.card.term", null, h("h3", null, "Execution log"), log,
      st.failed ? h("p", null, st.retry ? h("button.primary", {onclick: resume}, "Try again from where it stopped") : h("button.primary", {onclick: ask}, "Start a new run")) : null),
    stats()));
}

function stats() {
  const det = Object.values(st.det), dead = det.filter(r => r.status === "dead"), ids = Object.keys(st.drafts), sum = st.summary;
  const acts = Object.values(st.decisions);
  const card = h("div.card", null, h("h3", null, st.me ? `${st.me.company || st.me.name} · as of ${st.as_of}` : "This run"),
    h("div.stats",
      h("div.stat", null, h("b", null, det.length ? dead.length : "–"), h("span", null, det.length ? `dead leads out of ${det.length} · ${dead.filter(r => r.kind === "on_you").length} waiting on you` : "dead leads")),
      h("div.stat", null, h("b", null, ids.length || "–"), h("span", null, `drafts written · ${ids.filter(i => rounds(i).length > 1).length} rewritten after the checks`)),
      h("div.stat", null, h("b", null, acts.length ? acts.filter(a => a.action !== "skip").length : "–"), h("span", null, "replies you approved")),
      h("div.stat", null, h("b", {style: "color:var(--green)"}, "0"), h("span", null, "emails sent without your OK"))));
  const sc = st.result && st.result.score;
  if (sc) {
    const got = sc.traps.filter(t => t.ok).length;
    card.append(h("div.stat.wide", {style: "margin-top:10px"}, h("b", null, `${got} / ${sc.traps.length}`), h("span", null, `traps in the sample handled right · ${sc.status_right}/${sc.status_total} statuses right`)),
      h("div.planted", null, sc.traps.map(t => h("div", null, h("span", {class: t.ok ? "ok" : "no"}, t.ok ? "✓" : "✗"), h("em", null, t.lead), h("span", null, t.title),
        h("em", null, t.by)))));
  }
  if (sum) card.append(h("p.fine", null, `Finished ${sum.finished}. ${plural(sum.quotes, "quote", "quotes")} checked word for word${sum.quotes_dropped ? `, ${sum.quotes_dropped} thrown out` : ""}. ${sum.blocked ? plural(sum.blocked, "draft was", "drafts were") + " blocked from your phone." : "No draft had to be blocked."}`));
  return card;
}

/* ---------- leads ---------- */
function leadsView() {
  if (!st.leads.length) return h("div.card", null, h("p.fine", null, "Leads appear here once the inbox is read."));
  const det = st.det, groups = {all: () => true, dead: l => (det[l.id] || {}).status === "dead", skipped: l => det[l.id] && !["dead", "active"].includes(det[l.id].status),
    active: l => (det[l.id] || {}).status === "active"};
  const rows = st.leads.filter(groups[filter]).map(l => {
    const r = det[l.id] || {}, d = st.diag[l.id];
    return h("tr", {class: r.status && r.status !== "dead" ? "skip" : null, onclick: () => openLead(l.id)},
      h("td", null, h("b", null, l.name), h("small", null, l.company)),
      h("td", null, h("small", null, l.stage), l.value && l.value !== "0" ? h("div.num", null, "$" + Number(l.value).toLocaleString()) : null),
      h("td.num", null, r.days != null ? `${r.days} d` : "–", h("small", {style: "display:block"}, r.last_from ? `last: ${r.last_from}` : "")),
      h("td", null, r.status ? h("span", {class: "st " + r.status}, r.kind === "on_you" ? "waiting on you" : STATUS[r.status]) : "…"),
      h("td.why", null, d ? [h("span", {class: "cat " + d.category}, nice(d.category)), " ", d.why] : r.why || "",
        r.drift ? h("span.drift", null, `CRM says ${r.drift.crm} · inbox says ${r.drift.inbox}`) : null),
      h("td", null, d ? h("span", {class: "act " + d.action}, nice(d.action === "wait" ? `wait → ${d.wait_until}` : d.action)) : r.status === "dead" ? h("small", null, "reading…") : h("small", null, "skipped by rules")));
  });
  const n = k => st.leads.filter(groups[k]).length;
  return h("div", null,
    h("div.filters", null, [["all", "All"], ["dead", "Dead leads"], ["skipped", "Skipped by rules"], ["active", "Active"]].map(([k, t]) =>
      h("button", {"aria-pressed": String(filter === k), onclick: () => { filter = k; paint(); }}, `${t} · ${n(k)}`)),
      h("p", null, "Click a lead to read the thread, with Claude's quotes highlighted.")),
    h("table.ltable", null, h("thead", null, h("tr", null, ["Lead", "Stage", "Silent", "Status", "Why", "Next step"].map(t => h("th", null, t)))), h("tbody", null, rows)));
}

function marked(text, quotes) {
  const out = [], qs = quotes.map(q => q.replace(/^["']|["']$/g, "").trim()).filter(q => q.length > 3);
  let rest = text;
  for (;;) {
    let best = null;
    for (const q of qs) { const i = rest.toLowerCase().indexOf(q.toLowerCase()); if (i >= 0 && (!best || i < best[0])) best = [i, q.length]; }
    if (!best) break;
    out.push(rest.slice(0, best[0]), h("mark", null, rest.slice(best[0], best[0] + best[1])));
    rest = rest.slice(best[0] + best[1]);
  }
  out.push(rest);
  return out;
}
const human = d => new Date(d.slice(0, 10) + "T12:00").toLocaleDateString("en-GB", {day: "numeric", month: "short"});
function openLead(id) {
  const L = LEAD(id), r = st.det[id] || {}, d = st.diag[id], me = (st.me || {}).email || "";
  const qs = [...(d ? d.evidence.map(e => e.quote) : []), ...(r.quote ? [r.quote] : [])];
  const fr = finalRound(id);
  fill($("#drawer"),
    h("button.x", {"aria-label": "Close", onclick: closeDrawer}, "×"),
    h("small", null, `${L.company} · ${L.stage}${L.value && L.value !== "0" ? " · $" + Number(L.value).toLocaleString() : ""}`),
    h("h3", null, L.name),
    r.status ? h("span", {class: "st " + r.status}, r.kind === "on_you" ? "waiting on you" : STATUS[r.status]) : null,
    h("p.how", {style: "margin-top:8px"}, h("b", null, "Code: "), r.why || ""),
    r.drift ? h("p.how", {style: "color:var(--amber)"}, `The CRM says the last contact was ${r.drift.crm}. The inbox says ${r.drift.inbox}.`) : null,
    d ? [h("div.ihead", null, "Claude's diagnosis"), h("p", null, h("span", {class: "cat " + d.category}, nice(d.category)), " ", h("span", {class: "act " + d.action}, nice(d.action)),
      d.wait_until ? ` until ${d.wait_until}` : "", " ", h("span.dots", null, [1, 2, 3, 4, 5].map(k => h("i", {class: k <= d.revive ? "on" : null})))),
      h("p.how", null, d.why), d.evidence.map(e => h("div.q", null, `“${e.quote}”`, h("small", null, e.source))),
      d.dropped.length ? h("p.fine", null, `${plural(d.dropped.length, "quote", "quotes")} thrown out for not being word for word.`) : null] : null,
    h("div.ihead", null, `Thread · ${L.subject}`),
    h("div.thread", null, L.messages.map(m => {
      const who = m.from === me ? "you" : m.from === L.email ? "them" : "system";
      return h("div", {class: "bub " + who}, h("small", null, `${who === "you" ? (st.me || {}).name : who === "them" ? L.name : m.from} · ${human(m.date)}`), marked(m.body, qs));
    })),
    L.notes.length ? [h("div.ihead", null, "Call notes"), h("div.thread", null, L.notes.map(n => h("div.bub.note", null, h("small", null, human(n.date)), marked(n.text, qs))))] : null,
    fr ? [h("div.ihead", null, "Draft reply"), h("div.mail", null, fr.body)] : null);
  $("#drawer").hidden = false;
}

/* ---------- approve: the phone ---------- */
function approveView() {
  const q = st.queue, d = decided();
  const blocked = Object.keys(st.drafts).filter(isBlocked), held = Object.values(st.diag).filter(x => x.action !== "email_now");
  if (st.cur >= q.length) st.cur = Math.max(0, q.length - 1);
  const qi = (i, k) => h("button.qi", {class: k === st.cur ? "cur" : null, onclick: () => { st.cur = k; st.editing = false; paint(); }},
    h("span.av", null, initials(LEAD(i).name)), h("span", null, h("b", null, LEAD(i).name), h("small", null, nice(st.diag[i].category))),
    h("span", {class: "mk " + (d[i] ? d[i].action : "pending")}, d[i] ? (d[i].action === "approve" ? "approved" : d[i].action === "edit" ? "edited" : "skipped") : "pending"));
  const list = h("div.queue", null,
    h("h3", null, `On your phone · ${q.length}`), q.length ? q.map(qi) : h("p.fine", null, st.done.has("verify") ? "No drafts passed the checks." : "Drafts land here after the checks."),
    blocked.length ? [h("h3", {style: "margin-top:12px"}, `Blocked by the checks · ${blocked.length}`), blocked.map(i => h("div.qi", {style: "cursor:default"}, h("span.av", null, initials(LEAD(i).name)),
      h("span", null, h("b", null, LEAD(i).name), h("small", null, finalRound(i).problems[0])), h("span.mk.blocked", null, "blocked")))] : null,
    held.length ? [h("h3", {style: "margin-top:12px"}, `Held back by Claude · ${held.length}`), held.map(x => h("button.qi", {onclick: () => openLead(x.id)}, h("span.av", {style: "background:#2c3042"}, initials(LEAD(x.id).name)),
      h("span", null, h("b", null, LEAD(x.id).name), h("small", null, x.action === "wait" ? `wait until ${x.wait_until}` : nice(x.action))), h("span", {class: "act " + x.action}, x.action === "wait" ? "wait" : "no email")))] : null);
  return h("div.appr", null, list, phone(), side(q[st.cur]));
}

function phone() {
  const q = st.queue, d = decided();
  const screen = [h("div.notch"), h("div.sbar", null, h("span", null, "9:41"), h("i", null, "●●● ▮"))];
  const head = n => h("div.apphead", null, ghostMark(), h("b", null, "Ghosted"), h("span", null, n));
  if (!q.length) return h("div.phone", null, h("div.screen", null, screen, head(""), h("div.pempty", null, st.done.has("verify") ? "Nothing to approve." : "Drafts land here after the checks.")));
  const all = q.every(i => d[i]);
  if (st.waiting && all) {
    const c = k => q.filter(i => st.pick[i].action === k).length, n = c("approve") + c("edit");
    return h("div.phone", null, h("div.screen", null, screen, head("done"), h("div.pbody", null, h("div.pdone", null,
      h("div.big", null, n), h("p", null, `${n === 1 ? "reply" : "replies"} ready for your outbox`),
      h("div.row3", null, h("span.mk.approve", null, `${c("approve")} approved`), h("span.mk.edit", null, `${c("edit")} edited`), h("span.mk.skip", null, `${c("skip")} skipped`)),
      h("button.primary", {id: "submit", onclick: submit, disabled: st.sent}, st.sent ? "Saving…" : `Save ${n} to the outbox`),
      h("p", {style: "margin-top:12px"}, "Nothing is emailed. Each reply becomes an .eml file you send yourself."),
      h("button.ghost", {style: "margin-top:4px", onclick: () => { st.pick = {}; st.cur = 0; paint(); }}, "Start over")))));
  }
  const id = q[st.cur], L = LEAD(id), dg = st.diag[id], r = st.det[id] || {}, fr = finalRound(id) || {body: ""}, dec = d[id];
  const body = dec && dec.action === "edit" ? dec.body : fr.body;
  const live = st.waiting && !dec;
  const content = h("div.pbody", null,
    dec ? h("div", {class: "stamp " + dec.action}, dec.action === "approve" ? "APPROVED" : dec.action === "edit" ? "EDITED" : "SKIPPED") : null,
    h("div.pnotif", null, ghostMark(), h("span", null, r.kind === "on_you" ? `${L.first} has waited ${r.days} days for your reply.` : `${L.first} went quiet ${r.days} days ago.`)),
    h("div.who", null, h("span.av", null, initials(L.name)), h("div", null, h("b", null, L.name), h("small", null, `${L.company} · ${L.stage}${L.value && L.value !== "0" ? " · $" + Number(L.value).toLocaleString() : ""}`))),
    h("div.tags", null, h("span", {class: "cat " + dg.category}, nice(dg.category)), h("span.st", null, `revive ${dg.revive}/5`)),
    h("div.plabel", null, "Why it went cold"), h("p.pwhy", null, dg.why),
    dg.evidence[0] ? h("div.q", null, `“${dg.evidence[0].quote}”`, h("small", null, dg.evidence[0].source)) : null,
    h("div.plabel", null, st.editing ? "Edit the reply" : "Draft reply"),
    st.editing ? h("textarea.mail", {oninput: e => { st.editText = e.target.value; }}, st.editText)
      : h("div.mail", null, h("span.subj", null, `To ${L.email} · Re: ${L.subject}`), body),
    !st.editing && fr.problems ? h("div", {class: "passed" + (fr.problems.length ? " warn" : "")},
      fr.problems.length ? `⚠ ${fr.problems.length} check failing` : `✓ ${plural((fr.claims || []).filter(c => c.kind !== "self").length, "claim", "claims")} sourced · every number checked${rounds(id).length > 1 ? " · rewritten once" : ""}`) : null);
  let btns;
  if (st.editing) btns = h("div.pbtns.two", null, h("button.skip", {onclick: () => { st.editing = false; paint(); }}, "Cancel"),
    h("button.ok", {onclick: () => pick(id, "edit", st.editText)}, "Save + approve"));
  else if (live) btns = h("div.pbtns", null, h("button.skip", {onclick: () => pick(id, "skip")}, "Skip"),
    h("button.edit", {onclick: () => { st.editing = true; st.editText = body; paint(); }}, "Edit"), h("button.ok", {onclick: () => pick(id, "approve")}, "Approve"));
  else btns = h("div.nav", null, h("button", {disabled: st.cur === 0, onclick: () => { st.cur--; paint(); }}, "‹ prev"),
    h("span.fine", {style: "font-size:11px;margin:4px 0"}, st.waiting ? "decided · tap the list to change" : dec ? "" : "not decided"),
    h("button", {disabled: st.cur >= q.length - 1, onclick: () => { st.cur++; paint(); }}, "next ›"));
  return h("div.pwrap", null, h("div.phone", null, h("div.screen", null, screen, head(`${st.cur + 1} of ${q.length}`), content, btns)),
    st.waiting ? h("p.keys", null, h("kbd", null, "A"), " approve · ", h("kbd", null, "E"), " edit · ", h("kbd", null, "S"), " skip · ", h("kbd", null, "← →"), " move") : null);
}

function pick(id, action, body) {
  if (action === "edit" && !(body || "").trim()) return;
  st.pick[id] = action === "edit" ? {action, body: body.trim()} : {action};
  st.editing = false;
  const next = st.queue.findIndex(i => !st.pick[i]);
  st.cur = next === -1 ? st.queue.length - 1 : next;
  paint();
}
async function submit() {
  if (st.sent) return;
  st.sent = true; paint();
  try { await post(`/api/approve/${st.id}`, {decisions: st.pick}); }
  catch (e) { st.sent = false; alert(e.message); paint(); }
}
document.addEventListener("keydown", e => {
  if (tab !== "approve" || st.editing || e.metaKey || e.ctrlKey || e.target.matches("textarea,input,select")) return;
  const id = st.queue[st.cur];
  if (e.key === "ArrowRight" && st.cur < st.queue.length - 1) { st.cur++; paint(); }
  else if (e.key === "ArrowLeft" && st.cur > 0) { st.cur--; paint(); }
  else if (!st.waiting || !id || st.pick[id]) return;
  else if (e.key === "a") pick(id, "approve");
  else if (e.key === "s") pick(id, "skip");
  else if (e.key === "e") { st.editing = true; st.editText = finalRound(id).body; paint(); }
});

function side(id) {
  if (!id) return h("div.side", null, h("div.card", null, h("h3", null, "Receipts"), h("p.fine", null, "Pick a draft to see where every claim comes from.")));
  const dg = st.diag[id], rs = rounds(id), fr = rs[rs.length - 1] || {}, L = LEAD(id);
  const CHECKS = ["Every number is in the thread, notes, CRM or offer sheet", "Every claim has a word-for-word source", "Nothing 'attached' or 'already sent'",
    "No discount the offer sheet forbids", "No clichés: 'just checking in', 'circling back'…", "No other client's name", "Under 120 words, no dashes"];
  return h("div.side", null,
    h("div.card", null, h("h3", null, `Why ${L.first} went cold · the proof`), h("p", {style: "margin:0 0 6px;font-size:13px"}, dg.why),
      dg.evidence.map(e => h("div.q", null, `“${e.quote}”`, h("small", null, e.source))),
      h("button.ghost", {style: "margin-top:6px;font-size:12px", onclick: () => openLead(id)}, "Read the whole thread")),
    h("div.card", null, h("h3", null, "Every claim in this draft, with its source"),
      (fr.claims || []).length ? h("div.claims", null, fr.claims.map(c => c.kind === "self"
        ? h("div.cl", null, h("span", {style: "color:var(--faint)"}, "•"), h("div", {style: "color:var(--dim)"}, c.claim, h("q", null, "your own words · no source needed")))
        : h("div.cl", null, h("span", {class: c.source ? "y" : "n"}, c.source ? "✓" : "✗"),
          h("div", null, c.claim, c.support ? h("q", null, `“${c.support}”`, h("small", null, c.source || "not found word for word")) : h("q", null, "no source given"))))) : h("p.fine", null, "No factual claims.")),
    h("div.card", null, h("h3", null, "Code checks"), h("div.checks2", null,
      fr.problems && fr.problems.length ? fr.problems.map(p => h("div", null, h("span.n", null, "✗"), p)) : CHECKS.map(c => h("div", null, h("span.y", null, "✓"), c)))),
    rs.length > 1 ? h("div.round1", null, h("h3", {style: "margin:0;font:700 11px var(--mono);letter-spacing:.08em;text-transform:uppercase;color:#ff9aa4"}, "Round 1 was sent back"),
      h("ul", null, rs[0].problems.map(p => h("li", null, p))), h("pre", null, rs[0].body)) : null);
}

/* ---------- outbox ---------- */
function outboxView() {
  const res = st.result;
  if (!res) return h("div.card", null, h("p.fine", null, st.waiting ? "Waiting for your decisions on the Approve tab." : "Approved replies land here as .eml files. Nothing is ever sent for you."));
  return h("div", null,
    h("div.banner", null, h("b", null, "0"), h("p", null, h("b", {style: "font-size:14px;color:var(--text)"}, "emails sent automatically. "),
      `${plural(res.emails.length, "approved reply is", "approved replies are")} saved as .eml files. Open one in Mail to send it yourself.`),
      h("a.ghost", {href: `/files/${st.id}/crm_updates.csv`}, "Download CRM updates (.csv)")),
    h("div.outbox", null,
      h("div.emails", null, res.emails.length ? res.emails.map(e => h("div.eml", null,
        h("header", null, h("b", null, e.to), h("span", null, e.subject), e.edited ? h("span.mk.edit", null, "edited by you") : h("span.mk.approve", null, "approved by you"),
          h("a", {href: `/files/${st.id}/${e.file}`}, e.file)),
        h("pre", null, e.body), e.warnings && e.warnings.length ? h("p.fine", {style: "color:var(--amber);margin:6px 0 0"}, "Your edit: " + e.warnings.join(" ")) : null)) : h("p.fine", null, "You skipped every draft.")),
      h("div.side", null,
        h("div.card", null, h("h3", null, `Suggested CRM updates · ${res.updates.length}`), h("table.utable", null,
          h("thead", null, h("tr", null, ["Lead", "Field", "New value", "Why"].map(t => h("th", null, t)))),
          h("tbody", null, res.updates.map(u => h("tr", null, h("td", null, u.name), h("td", null, h("code", null, u.field)), h("td.to", null, u.to), h("td", {style: "color:var(--dim)"}, u.why)))))),
        h("div.card", null, h("h3", null, `Reminders · ${res.reminders.length}`), res.reminders.length ? res.reminders.map(r => h("div.rem", null, h("b", null, r.on), h("span", null, h("b", {style: "color:var(--text);font:600 12.5px -apple-system,system-ui"}, r.name + ". "), r.why))) : h("p.fine", null, "None.")))));
}

/* ---------- events ---------- */
function handlers(t, fast) {
  const pause = ms => fast ? Promise.resolve() : wait(ms, t);
  const p = () => { if (!fast) paint(); };
  return {
    queued: async () => {},
    stage: async e => { if (st.stage) st.done.add(st.stage); st.stage = e.name; p(); await pause(350); },
    log: async e => { st.log.push({t: stamp(e), step: e.step, text: e.text}); if (!fast) { paint(); const l = $("#log"); if (l) l.scrollTop = l.scrollHeight; } await pause(120); },
    data: async e => { Object.assign(st, {me: e.me, as_of: e.as_of, offer: e.offer, leads: e.leads}); },
    detect: async e => { st.det = Object.fromEntries(e.results.map(r => [r.id, r])); p(); await pause(400); },
    diagnosis: async e => { st.diag[e.diagnosis.id] = e.diagnosis; p(); await pause(150); },
    draft: async e => { const d = st.drafts[e.id] || (st.drafts[e.id] = {rounds: []}); d.rounds[e.round - 1] = {body: e.body}; p(); await pause(150); },
    checked: async e => { const r = (st.drafts[e.id] || {rounds: []}).rounds[e.round - 1]; if (r) Object.assign(r, {problems: e.problems, claims: e.claims}); p(); await pause(100); },
    verify: async e => { st.verify.push(e); p(); await pause(300); },
    waiting: async e => { st.queue = e.queue; st.waiting = !st.replay; st.done.add("verify"); st.cur = 0; if (!fast) { go("approve"); await pause(900); } },
    decisions: async e => {
      if (!fast && st.replay) {        // a replay shows each decision landing on the phone
        go("approve");
        for (let k = 0; k < st.queue.length; k++) { st.cur = k; paint(); await pause(window.__decA || 800); st.decisions[st.queue[k]] = e.decisions[st.queue[k]]; paint(); await pause(window.__decB || 700); }
      }
      st.decisions = e.decisions; st.waiting = false; st.pick = {}; st.editing = false; st.done.add("approve"); p();
    },
    outbox: async e => { st.result = e; },
    done: async e => { st.summary = e.summary; st.stage = null; for (const x of STAGES) st.done.add(x); if (!fast) { await pause(700); go("outbox"); } },
    failed: async e => { st.failed = e.text; st.retry = e.can_resume !== false; st.waiting = false; paint(); },
  };
}

async function show(id, play) {
  if (es) { es.close(); es = null; }
  closeDrawer();
  const r = await get("/api/run/" + id);
  reset(id);
  const t = token;
  st.cfg = r.config;
  st.replay = true;
  $("#runs").value = id;
  const act = handlers(t, !play);
  if (play) go("pipeline");
  try {
    for (const e of r.events) { if (t !== token) return; if (window.__film) await window.__film(e); await act[e.type]?.(e); }
  } catch (err) { if (err !== "stale") throw err; return; }
  if (!play) go(st.result ? "outbox" : tab);
}

function live(id) {
  if (es) es.close();
  closeDrawer();
  reset(id);
  const t = token, q = [];
  let busy = false;
  go("pipeline");
  es = new EventSource(`/api/events/${id}`);
  const act = handlers(t, false), quick = handlers(t, true);
  es.onmessage = async m => {
    q.push(JSON.parse(m.data));
    if (busy) return;
    busy = true;
    while (q.length && t === token) {
      const e = q.shift();
      // events from before this page opened are caught up at once; new ones animate
      const old = e.t && Date.now() / 1000 - e.t > 3 && q.length;
      try { await (old ? quick : act)[e.type]?.(e); if (old && !q.length) paint(); } catch (err) { if (err !== "stale") console.error(err); }
      if (e.type === "done" || e.type === "failed") { es.close(); es = null; await runs(); $("#runs").value = id; }
    }
    busy = false;
  };
  es.onerror = () => { if (t !== token && es) es.close(); };
}

async function resume() { await post(`/api/resume/${st.id}`, {}); live(st.id); }

/* ---------- saved runs and the dialog ---------- */
async function get(u) { const r = await fetch(u); const j = await r.json(); if (!r.ok) throw new Error(j.error || "Something went wrong"); return j; }
async function post(u, body) {
  const r = await fetch(u, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
  const j = await r.json(); if (!r.ok) throw new Error(j.error || "Something went wrong"); return j;
}
async function runs() {
  const r = await get("/api/runs");
  fill($("#runs"), h("option", {value: ""}, "Saved runs"), r.runs.map(x => h("option", {value: x.id}, `${x.name} · ${x.finished} · ${x.dead} dead · ${x.saved} saved`)));
  return r;
}
$("#runs").addEventListener("change", e => { if (e.target.value) show(e.target.value, false); });
$("#again").addEventListener("click", () => st.id && show(st.id, true));
$("#new").addEventListener("click", ask);
function ask() { $("#ask-err").textContent = ""; $("#ask").showModal(); }
$("#cancel").addEventListener("click", () => $("#ask").close());
$("#form").addEventListener("submit", async e => {
  e.preventDefault();
  $("#go").disabled = true;
  try { const r = await post("/api/run", {source: $("input[name=src]:checked").value}); $("#ask").close(); live(r.id); }
  catch (err) { $("#ask-err").textContent = err.message; }
  finally { $("#go").disabled = false; }
});

window.ghosted = {show, go, inspect, openLead, get state() { return st; }};
(async () => {
  try {
    const r = await runs();
    if (r.active) live(r.active);
    else if (r.runs.length) show(r.runs[0].id, false);
    else paint();
  } catch { paint(); }
})();
