// Waller Leads Worker.
// Every request passes the sign-in check before any page, data file or API answer is served.
// Team marks on leads ("Waller already knew", "Not for us", "Watching", notes) live in one Durable Object (SQLite).
import { DurableObject } from "cloudflare:workers";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { ApolloError, bareDomain, findEmail, splitName, type Found } from "./apollo";
import { DRAFT_ESTIMATE_USD, OPT_OUT, REWRITES, rewriteEmail, signed, writeOutreach, type Contact, type Draft, type RewriteHow, type Sender } from "./outreach";
import { morningText, phoneList, sendText, textsReady, type MorningCounts, type TwilioEnv } from "./texts";
import { MicrosoftError, microsoftReady, msAuthUrl, msBases, msExchangeCode, msSendMime, msThread, type MicrosoftAuth } from "./microsoft";
import { buildMime, emailOf, newPart } from "./mime";
import { ANSWER_ESTIMATE_USD, REPLY_LABEL, draftAnswer, sortReply, type ReplyKind } from "./replies";
// The outreach plans (which steps, in what order) are one list shared with the pages that show them.
import { planById as campaignById, plansFor as campaignsFor, suggestPlan, stepsFor, expectedDates, workday, planInWords, fallbackClosing } from "../public/campaigns.js";

interface Env extends TwilioEnv {
  ASSETS: Fetcher;
  BOARD: DurableObjectNamespace<Board>;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL: string;
  OWNER_NAME: string;
  MEMBERS?: string; // "email:role:Name,..." set in the dashboard. role: member or viewer.
  APOLLO_API_KEY?: string;
  APOLLO_API_BASE?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_API_BASE?: string;
  MS_CLIENT_ID?: string;
  MS_CLIENT_SECRET?: string;
  MS_TENANT?: string;
  MS_GRAPH_BASE?: string;
  MS_LOGIN_BASE?: string;
  SEND_HOLD_MINUTES?: string; // how long a sent email waits so Undo works (default 10)
}

export type Role = "owner" | "member" | "viewer";
export interface Person {
  email: string;
  name: string;
  role: Role;
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

async function signedInEmail(req: Request, env: Env): Promise<string | null> {
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token) return null; // Access isn't in front of this request: refuse.
  if (!env.ACCESS_AUD) {
    // Access is on but the AUD tag isn't set yet: trust Access's email header.
    return req.headers.get("cf-access-authenticated-user-email");
  }
  jwks ??= createRemoteJWKSet(new URL(`${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`));
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: env.ACCESS_TEAM_DOMAIN,
      audience: env.ACCESS_AUD,
    });
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

export function whoIs(email: string, env: Pick<Env, "OWNER_EMAIL" | "OWNER_NAME" | "MEMBERS">): Person | null {
  const e = email.trim().toLowerCase();
  if (e === env.OWNER_EMAIL.toLowerCase()) return { email: e, name: env.OWNER_NAME, role: "owner" };
  for (const entry of (env.MEMBERS ?? "").split(",")) {
    const [mail, role, ...rest] = entry.split(":").map((s) => s.trim());
    if (mail && mail.toLowerCase() === e) {
      return { email: e, name: rest.join(":") || mail, role: role === "member" ? "member" : "viewer" };
    }
  }
  return null;
}

// "seen": the newest public-record date someone has seen on a lead they're watching or going after (Today shows
// newer records as updates).
const MARK_KINDS = ["knew", "not_for_us", "watching", "pursue", "note", "same_as", "seen"] as const;
type MarkKind = (typeof MARK_KINDS)[number];
// Where Waller already heard about a job. Dodge was dropped (Waller stopped using it); older "Dodge" answers still count.
const KNEW_HOW = ["New to us", "ConstructConnect", "PlanHub", "Builders Exchange", "Word of mouth", "Past client", "Already bidding", "Other"];
/** How Waller heard about a lead it adds by hand (a subset of KNEW_HOW, so the Scorecard reads it the same way). */
const HEARD_FROM = ["Word of mouth", "Past client", "ConstructConnect", "PlanHub", "Builders Exchange", "Other"];
const BUILDING_USES = ["church", "school", "college", "nonprofit", "medical", "senior_living", "office", "retail", "restaurant", "industrial", "warehouse", "government", "public_safety", "multifamily", "mixed_use", "recreation", "hotel", "other"];
const WORK_TYPES = ["new_building", "addition", "renovation", "site_work", "other"];
const PERSON_ROLES = ["owner", "architect", "civil_engineer", "developer", "other"];
/** What kind of entry a log note is ("Note" is plain). */
const NOTE_KINDS = ["Note", "I called them", "They called", "We met", "I emailed from my own email"];
const NOT_FOR_US_WHY = ["Too small", "Too far", "Wrong kind of work", "Builder already picked", "Already over", "Other"];

export function cleanMark(body: unknown): { project_id: string; kind: MarkKind; value: string; detail: string; also_ids: string[]; person: string } | string {
  if (!body || typeof body !== "object") return "Send a JSON object.";
  const b = body as Record<string, unknown>;
  const project_id = typeof b.project_id === "string" ? b.project_id.trim() : "";
  if (!/^[a-z0-9]{6,40}$/i.test(project_id)) return "project_id is missing or malformed.";
  const kind = b.kind as MarkKind;
  if (!MARK_KINDS.includes(kind)) return `kind must be one of ${MARK_KINDS.join(", ")}.`;
  const value = typeof b.value === "string" ? b.value.trim().slice(0, 60) : "";
  const detail = typeof b.detail === "string" ? b.detail.trim().slice(0, 2000) : "";
  if (kind === "same_as") {
    // value is the other lead's id; it's checked below
  } else if (kind === "knew" && value && !KNEW_HOW.includes(value)) return `How Waller knew must be one of ${KNEW_HOW.join(", ")}.`;
  if (kind === "not_for_us" && value && !NOT_FOR_US_WHY.includes(value)) return `Why must be one of ${NOT_FOR_US_WHY.join(", ")}.`;
  if (kind === "note" && !detail) return "A note needs some text.";
  if (kind === "seen" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "seen needs a date.";
  if (kind === "note" && value && !NOTE_KINDS.includes(value)) return `A log entry must be one of ${NOTE_KINDS.join(", ")}.`;
  if (kind === "same_as" && (!/^[a-z0-9]{6,40}$/i.test(value) || value === project_id)) return "Pick the other lead this is the same job as.";
  const also_ids = Array.isArray(b.also_ids)
    ? b.also_ids.filter((x): x is string => typeof x === "string" && /^[a-z0-9]{6,40}$/i.test(x)).slice(0, 200)
    : [];
  const person = kind === "note" && typeof b.person === "string" ? b.person.trim().slice(0, 160) : "";
  return { project_id, kind, value, detail, also_ids, person };
}

const OUTCOMES = ["replied_interested", "replied_not_now", "wrong_person", "not_interested", "no_answer", "left_voicemail", "talked", "meeting_set", "letter_mailed", "went_to_meeting", "bid_invite", "bid_submitted", "won", "lost"];
const STOPS_FOLLOW_UP = new Set(["replied_interested", "replied_not_now", "wrong_person", "not_interested", "talked", "meeting_set", "bid_invite", "bid_submitted", "won", "lost"]);
/** Results that end the pursuit: no more steps, no more emails. */
const ENDS_PLAN = new Set(["not_interested", "wrong_person", "won", "lost"]);
/** How long a sent email waits before it really goes, so "Undo" works. */
const holdMinutes = (env: { SEND_HOLD_MINUTES?: string }) => {
  const v = Number(env.SEND_HOLD_MINUTES);
  return Number.isFinite(v) && v > 0 && v <= 120 ? v : 10;
};
const DAY = 86_400_000;
/** Today's date in Eastern time, YYYY-MM-DD. */
export function etDate(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export function addDays(date: string, n: number): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** What a tap on a step means: the event it logs, and the next step it sets up (days from today). */
export const STEP_RESULTS: Record<string, Record<string, { event: string | null; detail?: string; next?: { kind: string; days: number; why: string } }>> = {
  call: {
    interested: { event: "talked", detail: "Interested", next: { kind: "check_in", days: 2, why: "They were interested on the phone. Set up a meeting or site walk." } },
    not_now: { event: "talked", detail: "Not now", next: { kind: "call", days: 30, why: "Said \"not now\" a month ago. Try again." } },
    voicemail: { event: "left_voicemail", next: { kind: "call", days: 3, why: "Left a voicemail 3 days ago." } },
    no_answer: { event: "no_answer", next: { kind: "call", days: 2, why: "No answer 2 days ago." } },
    meeting: { event: "meeting_set", next: { kind: "check_in", days: 7, why: "How did the meeting go?" } },
    no: { event: "not_interested" },
    skip: { event: null },
  },
  letter: {
    mailed: { event: "letter_mailed", next: { kind: "call", days: 7, why: "The letter went out a week ago." } },
    skip: { event: null },
  },
  // A text is sent by the person from their own phone; the app only writes it and remembers that it went.
  text: {
    sent: { event: "text_sent" },
    skip: { event: null },
  },
  meeting: {
    went: { event: "went_to_meeting", next: { kind: "check_in", days: 3, why: "Follow up after the public meeting." } },
    skip: { event: null },
  },
  check_in: {
    meeting: { event: "meeting_set", next: { kind: "check_in", days: 7, why: "How did the meeting go?" } },
    bid_invite: { event: "bid_invite", next: { kind: "check_in", days: 14, why: "Invited to bid. Is the bid in?" } },
    bid_submitted: { event: "bid_submitted", next: { kind: "check_in", days: 21, why: "The bid is in. Heard back?" } },
    still: { event: "checked_in", detail: "Still talking", next: { kind: "check_in", days: 14, why: "Still talking two weeks ago. Check in." } },
    won: { event: "won" },
    lost: { event: "lost" },
    dead: { event: "not_interested", detail: "Went quiet or said no" },
  },
};

/** Results that mean "didn't reach them": a plan moves on to its next step. Anything else is a real answer, and a person takes it from there. */
export const PLAN_GOES_ON = new Set(["call:voicemail", "call:no_answer", "call:skip", "letter:mailed", "letter:skip", "text:sent", "text:skip"]);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-11" -> "Dec 11". */
const shortDate = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
/** One line on why a plan's step is next, written when the step opens. */
export function whyStep(kind: string, prev: { kind: string; piece?: string; on: string } | null): string {
  if (kind === "call") {
    if (!prev) return "A call is the first step.";
    if (prev.kind === "email" && prev.piece === "follow_up") return `The follow-up went out on ${shortDate(prev.on)} with no answer. One more call.`;
    if (prev.kind === "email") return `The email went out on ${shortDate(prev.on)}. A quick call helps it land.`;
    if (prev.kind === "letter") return `The letter went out on ${shortDate(prev.on)}. A call is next.`;
    return "No answer yet. One more call.";
  }
  if (kind === "text") return "No answer on the phone. A short text from your own phone says who called.";
  if (kind === "letter") return prev ? "No answer by phone, so put it in writing." : "A mailed letter is the way in.";
  return "";
}

export type Lookup = { key: string; project_id: string; asked_name: string; asked_org: string; found: Found | null; by_name: string; at: string };

export class Board extends DurableObject<Env> {
  sql: SqlStorage;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    msBases(env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS marks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      value TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      by_email TEXT NOT NULL,
      by_name TEXT NOT NULL,
      at TEXT NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0
    )`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS marks_project ON marks(project_id)`);
    try {
      // Who a log entry was with ("I called them", "We met"), so a person's page can show it.
      this.sql.exec(`ALTER TABLE marks ADD COLUMN person TEXT NOT NULL DEFAULT ''`);
    } catch {
      // already there
    }
    // Leads the team adds by hand (a referral, a past client calling). Kept here, never in data/projects.json, so the
    // daily run can't overwrite them, and marked so the Scorecard never counts them as found by the app.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      municipality TEXT NOT NULL DEFAULT '',
      county TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT '',
      building_use TEXT NOT NULL DEFAULT '',
      work_type TEXT NOT NULL DEFAULT '',
      size_text TEXT NOT NULL DEFAULT '',
      est_value_usd REAL,
      heard_from TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      by_name TEXT NOT NULL,
      at TEXT NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0
    )`);
    // People the team adds by hand: a referral, someone met at a meeting, a better contact than research found.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS people (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      organization TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      by_name TEXT NOT NULL,
      at TEXT NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0
    )`);
    // Apollo lookups: one row per person asked about, found or not, so nobody pays twice for the same person.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lookups (
      key TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      asked_name TEXT NOT NULL,
      asked_org TEXT NOT NULL DEFAULT '',
      found TEXT,
      by_name TEXT NOT NULL,
      at TEXT NOT NULL
    )`);
    // Every action that spends money: what, how much, who, when.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS spend (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      kind TEXT NOT NULL,
      what TEXT NOT NULL,
      credits REAL NOT NULL DEFAULT 0,
      usd REAL NOT NULL DEFAULT 0,
      by_name TEXT NOT NULL
    )`);
  }

  // ---------- outreach ----------

  outreachReady = false;
  ensureOutreach() {
    // Once each time the Board starts is enough: the tables don't go anywhere in between.
    if (this.outreachReady) return;
    // People who asked not to be contacted. Matched by email, or by name when no email was given.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS dnc (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      by_name TEXT NOT NULL,
      at TEXT NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      contact TEXT NOT NULL,
      draft TEXT NOT NULL,
      plays TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      approved_by TEXT,
      approved_at TEXT
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      to_email TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      due_at TEXT,
      sent_at TEXT,
      by_name TEXT
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      by_name TEXT NOT NULL,
      at TEXT NOT NULL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    for (const col of ["thread_id TEXT", "rfc822 TEXT", "error TEXT"]) {
      try {
        this.sql.exec(`ALTER TABLE messages ADD COLUMN ${col}`);
      } catch {
        // already there
      }
    }
    // Next steps: every lead being chased has one open step with a date (a call, a letter, a public meeting, a check-in).
    this.sql.exec(`CREATE TABLE IF NOT EXISTS steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      due TEXT NOT NULL,
      why TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      done_at TEXT,
      done_by TEXT,
      result TEXT
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      graph_id TEXT NOT NULL UNIQUE,
      message_id INTEGER NOT NULL,
      plan_id INTEGER NOT NULL,
      project_id TEXT NOT NULL,
      from_addr TEXT NOT NULL,
      rfc822 TEXT,
      thread_id TEXT,
      date TEXT NOT NULL,
      text TEXT NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      refer_to TEXT,
      when_text TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      answer TEXT
    )`);
    // Outreach plans: which plan a pursuit follows, and where each of its steps sits in that plan. A step that
    // hasn't come up yet is 'planned'; the one to do now is 'open'. Steps outside a plan (a public meeting, a
    // check-in) have no seq.
    for (const [table, col] of [["plans", "campaign TEXT"], ["steps", "seq INTEGER"], ["steps", "wait INTEGER"], ["steps", "piece TEXT"], ["steps", "message_id INTEGER"]]) {
      try {
        this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`);
      } catch {
        // already there
      }
    }
    this.outreachReady = true;
  }

  settings(): Record<string, string> {
    this.ensureOutreach();
    const out: Record<string, string> = {};
    for (const r of this.sql.exec(`SELECT key, value FROM settings`).toArray()) out[String(r.key)] = String(r.value);
    return out;
  }

  saveSettings(values: Record<string, string>) {
    this.ensureOutreach();
    for (const [k, v] of Object.entries(values)) this.sql.exec(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`, k, v);
    return this.settings();
  }

  outreach() {
    this.ensureOutreach();
    // A follow-up whose day has come is now waiting for a tap.
    this.sql.exec(`UPDATE messages SET status = 'waiting' WHERE status = 'scheduled' AND due_at <= ?`, new Date().toISOString());
    const plans = this.sql.exec(`SELECT * FROM plans ORDER BY id DESC`).toArray().map((r) => ({
      ...r, contact: JSON.parse(String(r.contact)), draft: JSON.parse(String(r.draft)), plays: JSON.parse(String(r.plays)),
    }));
    const messages = this.sql.exec(`SELECT * FROM messages ORDER BY id DESC`).toArray();
    const events = this.sql.exec(`SELECT * FROM events ORDER BY id DESC LIMIT 2000`).toArray();
    const replies = this.sql.exec(`SELECT * FROM replies ORDER BY date DESC LIMIT 300`).toArray();
    const steps = this.sql.exec(`SELECT * FROM steps ORDER BY due, id`).toArray();
    const dnc = this.sql.exec(`SELECT id, email, name, reason, by_name, at FROM dnc WHERE removed = 0 ORDER BY at DESC`).toArray();
    const settings = this.settings();
    const auth = this.auth();
    const { ms_auth: _a, ms_state: _s, ...shown } = settings;
    const firstSent = this.sql.exec(`SELECT MIN(sent_at) AS d FROM messages WHERE status = 'sent'`).toArray()[0]?.d as string | null;
    return {
      plans, messages, events, replies, steps, dnc, settings: shown, hold_minutes: holdMinutes(this.env),
      month_spend_usd: this.monthSpend(), monthly_cap_usd: this.cap(),
      mailbox: auth ? { email: auth.email, name: auth.name, connected_at: auth.connected_at } : null,
      auto_allowed_from: firstSent ? new Date(Date.parse(firstSent) + 14 * 86_400_000).toISOString() : null,
    };
  }

  event(plan_id: number | null, project_id: string, kind: string, detail: string, who: Person) {
    this.sql.exec(`INSERT INTO events (plan_id, project_id, kind, detail, by_name, at) VALUES (?, ?, ?, ?, ?, ?)`,
      plan_id, project_id, kind, detail.slice(0, 2000), who.name, new Date().toISOString());
  }

  addPlan(project_id: string, contact: Contact, draft: Draft, usd: number, who: Person) {
    this.ensureOutreach();
    const at = new Date().toISOString();
    const plays = [contact.email ? "email" : null, contact.phone ? "call" : null, contact.address ? "letter" : null].filter(Boolean);
    this.sql.exec(`INSERT INTO plans (project_id, contact, draft, plays, status, created_by, created_at) VALUES (?, ?, ?, ?, 'draft', ?, ?)`,
      project_id, JSON.stringify(contact), JSON.stringify(draft), JSON.stringify(plays), who.name, at);
    this.sql.exec(`INSERT INTO spend (at, kind, what, credits, usd, by_name) VALUES (?, 'claude', ?, 0, ?, ?)`, at, `Outreach draft for ${contact.name}`, usd, who.name);
    return this.outreach();
  }

  plan(id: number) {
    this.ensureOutreach();
    const r = this.sql.exec(`SELECT * FROM plans WHERE id = ?`, id).toArray()[0];
    return r
      ? { id: Number(r.id), project_id: String(r.project_id), status: String(r.status), contact: JSON.parse(String(r.contact)) as Contact, draft: JSON.parse(String(r.draft)) as Draft, plays: JSON.parse(String(r.plays)) as string[], campaign: r.campaign ? String(r.campaign) : null }
      : null;
  }

  editPlan(id: number, draft: Draft, plays: string[], contact: Contact) {
    const p = this.plan(id);
    if (!p) throw new Error("That plan is gone.");
    if (p.status !== "draft") throw new Error("This plan is already approved. Stop it and make a new one to change it.");
    this.sql.exec(`UPDATE plans SET draft = ?, plays = ?, contact = ? WHERE id = ?`, JSON.stringify(draft), JSON.stringify(plays), JSON.stringify(contact), id);
    return this.outreach();
  }

  /**
   * Start a plan. Every step of the chosen plan (public/campaigns.js) is laid out at once, so the lead's page can show
   * what's coming; only the first is opened. With no plan named, the app picks one from what it knows: email first if
   * there's an address for it, else the phone, else a letter. A public meeting coming up is added beside the plan.
   * With send=true and Outlook connected, a first email is held a few minutes (SEND_HOLD_MINUTES) so Undo works, then
   * goes on its own; without Outlook it waits for the person to send it from their own mail app.
   */
  approve(id: number, sender: Sender, who: Person, opts: { next_date?: string | null; send?: boolean; campaign?: string | null } = {}) {
    const p = this.plan(id);
    if (!p) throw new Error("That plan is gone.");
    if (p.status !== "draft") return this.outreach();
    this.checkBlocked(p.contact);
    const at = new Date().toISOString();
    const today = etDate();
    const c = p.contact;
    const offered = campaignsFor(c).map((x) => x.id);
    if (opts.campaign && !offered.includes(opts.campaign)) throw new Error(`That plan doesn't fit ${c.name}: its first step needs something we don't have (an email address, a phone number or a mailing address). Pick another plan.`);
    const campaign = opts.campaign || suggestPlan(c);
    const def = campaign ? campaignById(campaign) : null;
    const steps = def ? stepsFor(def, c) : [];
    const meeting = opts.next_date && /^\d{4}-\d{2}-\d{2}$/.test(opts.next_date) && opts.next_date >= today && opts.next_date <= addDays(today, 45) ? opts.next_date : null;
    const plays = [...new Set(steps.map((x) => x.kind)), meeting ? "meeting" : null].filter(Boolean) as string[];
    this.sql.exec(`UPDATE plans SET status = 'active', approved_by = ?, approved_at = ?, plays = ?, campaign = ? WHERE id = ?`, who.name, at, JSON.stringify(plays), campaign, id);
    const dates = expectedDates(steps, today);
    steps.forEach((x, i) => {
      this.sql.exec(`INSERT INTO steps (plan_id, project_id, kind, due, why, status, created_at, seq, wait, piece) VALUES (?, ?, ?, ?, '', 'planned', ?, ?, ?, ?)`,
        id, p.project_id, x.kind, dates[i], at, i, x.wait, x.piece);
    });
    if (meeting) this.addStep(id, p.project_id, "meeting", meeting, `The project is on a public meeting agenda. Go and introduce Waller.`);
    this.event(id, String(p.project_id), "approved", def ? `${def.name}: ${planInWords(steps)}` : `Plan for ${c.name}: nothing to do yet`, who);
    this.advance(id, who, { send: opts.send, first: true });
    return this.outreach();
  }

  /**
   * Open the next step of a plan: put its day on it and, for an email, write the message that will go out. A plan has
   * one step open at a time. The day is counted from today (the day the step before it was finished), so a step done
   * late pushes the rest back instead of piling them up. Returns false when the plan has no steps left.
   */
  advance(plan_id: number, who: Person, opts: { send?: boolean; first?: boolean } = {}): boolean {
    const p = this.plan(plan_id);
    if (!p || p.status !== "active" || !p.campaign) return false;
    if (this.sql.exec(`SELECT 1 FROM steps WHERE plan_id = ? AND seq IS NOT NULL AND status = 'open'`, plan_id).toArray().length) return true;
    const st = this.sql.exec(`SELECT * FROM steps WHERE plan_id = ? AND seq IS NOT NULL AND status = 'planned' ORDER BY seq LIMIT 1`, plan_id).toArray()[0];
    const today = etDate();
    if (!st) {
      // Every step is done and nobody has answered. Give it two weeks, then ask whether anything came back.
      if (!this.sql.exec(`SELECT 1 FROM events WHERE plan_id = ? AND kind = 'plan_finished'`, plan_id).toArray().length) {
        this.event(plan_id, p.project_id, "plan_finished", `Every step of the plan with ${p.contact.name} is done. No answer yet.`, who);
        this.addStep(plan_id, p.project_id, "check_in", workday(addDays(today, 14)), `The plan's last step was on ${shortDate(today)}. Any word back?`);
      }
      return false;
    }
    const wait = Number(st.wait ?? 0);
    // The first step, and a text right after a call, are for right now, whatever the day. Anything later lands on a workday.
    const due = opts.first || wait <= 0 ? today : workday(addDays(today, wait));
    const last = this.sql.exec(`SELECT kind, piece, done_at FROM steps WHERE plan_id = ? AND seq IS NOT NULL AND status = 'done' ORDER BY seq DESC LIMIT 1`, plan_id).toArray()[0];
    const why = whyStep(String(st.kind), last ? { kind: String(last.kind), piece: String(last.piece || ""), on: etDate(new Date(String(last.done_at))) } : null);
    let message_id: number | null = null;
    if (st.kind === "email") {
      const d = p.draft;
      const piece = String(st.piece || "email");
      const text = piece === "email" ? d.email : piece === "closing" ? (d.closing ?? { subject: d.follow_up.subject, body: fallbackClosing(firstOf(p.contact.name)) }) : d.follow_up;
      const now = due <= today;
      const held = now && !!opts.send && !!this.auth();
      const at = new Date();
      this.sql.exec(`INSERT INTO messages (plan_id, project_id, kind, to_email, subject, body, status, due_at, by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        plan_id, p.project_id, piece === "email" ? "first" : "follow_up", p.contact.email, text.subject, signed(text.body, this.senderNow()),
        held ? "queued" : now ? "waiting" : "scheduled",
        // An email for a later day comes up before the workday starts (4 or 5 in the morning, Eastern), in time for the morning text.
        held ? new Date(at.getTime() + holdMinutes(this.env) * 60_000).toISOString() : now ? at.toISOString() : `${due}T09:00:00.000Z`,
        now ? who.name : null);
      message_id = Number(this.sql.exec(`SELECT last_insert_rowid() AS id`).one().id);
      if (held) void this.wake();
    }
    this.sql.exec(`UPDATE steps SET status = 'open', due = ?, why = ?, message_id = ? WHERE id = ?`, due, why, message_id, st.id);
    return true;
  }

  /** Someone answered (or the pursuit is over): the steps a plan still had to come are dropped. An email already on its way out is left alone. */
  endCampaign(plan_id: number, result: string, who: Person): boolean {
    const left = this.sql.exec(`SELECT id, message_id FROM steps WHERE plan_id = ? AND seq IS NOT NULL AND status IN ('planned', 'open')`, plan_id).toArray();
    if (!left.length) return false;
    const at = new Date().toISOString();
    for (const x of left) {
      if (x.message_id) this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE id = ? AND status IN ('scheduled', 'waiting')`, x.message_id);
      this.sql.exec(`UPDATE steps SET status = 'skipped', done_at = ?, done_by = ?, result = ? WHERE id = ?`, at, who.name, result, x.id);
    }
    return true;
  }

  /** The address bounced: the plan's emails are dropped, and its calls and letters go on. */
  dropEmails(plan_id: number, who: Person) {
    const left = this.sql.exec(`SELECT id, status FROM steps WHERE plan_id = ? AND seq IS NOT NULL AND kind = 'email' AND status IN ('planned', 'open')`, plan_id).toArray();
    if (!left.length) return;
    const at = new Date().toISOString();
    for (const x of left) this.sql.exec(`UPDATE steps SET status = 'skipped', done_at = ?, done_by = ?, result = 'bounced' WHERE id = ?`, at, who.name, x.id);
    if (left.some((x) => x.status === "open")) this.advance(plan_id, who);
  }

  /** "Do it now" on a plan's email that's set for a later day: it's ready to look over and send today. */
  sendEarly(message_id: number) {
    this.ensureOutreach();
    const m = this.sql.exec(`SELECT * FROM messages WHERE id = ?`, message_id).toArray()[0];
    if (!m) throw new Error("That email is gone.");
    if (m.status !== "scheduled") return this.outreach();
    this.sql.exec(`UPDATE messages SET status = 'waiting', due_at = ? WHERE id = ?`, new Date().toISOString(), message_id);
    this.sql.exec(`UPDATE steps SET due = ? WHERE message_id = ? AND status = 'open'`, etDate(), message_id);
    return this.outreach();
  }

  /** Undo a send that's still in its hold: a first email puts the plan back to a draft; a follow-up goes back to waiting. */
  undo(message_id: number, who: Person) {
    this.ensureOutreach();
    const m = this.sql.exec(`SELECT * FROM messages WHERE id = ?`, message_id).toArray()[0];
    if (!m) throw new Error("That email is gone.");
    if (m.status !== "queued") throw new Error(m.status === "sent" ? "Too late: that email already went out." : "That email isn't waiting to go.");
    // The email that starts a plan: nothing else has happened yet, so the whole plan goes back to a draft.
    // (With "Call first" the first email comes after a call; undoing that one just puts the email back to waiting.)
    const step = this.sql.exec(`SELECT seq FROM steps WHERE message_id = ?`, message_id).toArray()[0];
    if (m.kind === "first" && (!step || Number(step.seq) === 0)) {
      this.sql.exec(`DELETE FROM messages WHERE id = ?`, message_id);
      this.sql.exec(`DELETE FROM steps WHERE plan_id = ? AND status IN ('open', 'planned')`, m.plan_id);
      this.sql.exec(`DELETE FROM events WHERE plan_id = ? AND kind = 'approved'`, m.plan_id);
      this.sql.exec(`UPDATE plans SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = ?`, m.plan_id);
    } else {
      this.sql.exec(`UPDATE messages SET status = 'waiting' WHERE id = ?`, message_id);
    }
    this.event(Number(m.plan_id), String(m.project_id), "undone", `Stopped the email to ${m.to_email} before it went`, who);
    return this.outreach();
  }

  /** "Send" on a waiting email (a follow-up, or a first email from before Outlook was connected): hold it, then send. */
  queue(message_id: number, who: Person) {
    this.ensureOutreach();
    if (!this.auth()) throw new Error("Outlook isn't connected yet. Send opens the email in your own mail app.");
    const m = this.sql.exec(`SELECT * FROM messages WHERE id = ?`, message_id).toArray()[0];
    if (!m) throw new Error("That email is gone.");
    if (m.status !== "waiting") return this.outreach();
    this.checkBlocked({ email: String(m.to_email) });
    this.sql.exec(`UPDATE messages SET status = 'queued', due_at = ?, by_name = ? WHERE id = ?`, new Date(Date.now() + holdMinutes(this.env) * 60_000).toISOString(), who.name, message_id);
    void this.wake();
    return this.outreach();
  }

  /** Make sure the alarm goes off when the next held email is due. */
  async wake() {
    const next = this.sql.exec(`SELECT MIN(due_at) AS d FROM messages WHERE status = 'queued'`).toArray()[0]?.d as string | null;
    if (!next) return;
    const at = Math.max(Date.parse(next), Date.now() + 1000);
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    await this.flushQueued();
    await this.wake();
  }

  /** Send every held email whose hold is over. */
  async flushQueued() {
    this.ensureOutreach();
    if (!this.auth()) return 0;
    const sender = this.senderNow();
    const due = this.sql.exec(`SELECT id, by_name FROM messages WHERE status = 'queued' AND due_at <= ? ORDER BY id LIMIT 20`, new Date().toISOString()).toArray();
    let sent = 0;
    for (const d of due) {
      try {
        await this.sendNow(Number(d.id), sender, { email: "", name: String(d.by_name || "Waller Leads"), role: "member" });
        sent++;
      } catch {
        // stays queued with its error showing; tried again on the next alarm or hourly run
      }
    }
    return sent;
  }

  senderNow(): Sender {
    const s = this.settings();
    return { name: s.sender_name ?? "", title: s.sender_title ?? "", phone: s.sender_phone ?? "", email: s.sender_email ?? "", signature: s.signature ?? "", postal: s.letter_return_address ?? "" };
  }

  // ---------- do not contact ----------

  /** The do-not-contact entry that covers this person, if any. */
  blocked(c: { email?: string | null; name?: string | null }) {
    this.ensureOutreach();
    const email = String(c.email ?? "").trim().toLowerCase();
    const name = normName(c.name);
    for (const r of this.sql.exec(`SELECT * FROM dnc WHERE removed = 0`).toArray()) {
      const re = String(r.email).toLowerCase();
      if (re && email && re === email) return r;
      if (!re && name && normName(String(r.name)) === name) return r;
    }
    return null;
  }

  checkBlocked(c: { email?: string | null; name?: string | null }) {
    const r = this.blocked(c);
    if (r) throw new Error(`${c.name || c.email} asked not to be contacted (${etDate(new Date(String(r.at)))}). If that's changed, the owner can take them off the list in Settings.`);
  }

  /** Put someone on the list and stop everything planned with them, on every lead. */
  addDnc(x: { email: string; name: string; reason: string }, who: Person) {
    this.ensureOutreach();
    const email = x.email.trim().toLowerCase();
    if (!email && !x.name.trim()) throw new Error("Give a name or an email.");
    if (!this.blocked({ email, name: x.name })) {
      this.sql.exec(`INSERT INTO dnc (email, name, reason, by_name, at) VALUES (?, ?, ?, ?, ?)`, email, x.name.trim(), x.reason.slice(0, 300), who.name, new Date().toISOString());
    }
    for (const r of this.sql.exec(`SELECT id, project_id, contact FROM plans WHERE status IN ('draft', 'active')`).toArray()) {
      if (!this.blocked(JSON.parse(String(r.contact)))) continue;
      const at = new Date().toISOString();
      this.sql.exec(`UPDATE plans SET status = 'stopped' WHERE id = ?`, r.id);
      this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE plan_id = ? AND status IN ('scheduled', 'waiting', 'queued')`, r.id);
      this.sql.exec(`UPDATE steps SET status = 'skipped', done_at = ?, done_by = ?, result = 'do_not_contact' WHERE plan_id = ? AND status IN ('open', 'planned')`, at, who.name, r.id);
      this.event(Number(r.id), String(r.project_id), "do_not_contact", `Asked not to be contacted${x.reason ? `: ${x.reason}` : ""}`, who);
    }
    return this.outreach();
  }

  removeDnc(id: number) {
    this.ensureOutreach();
    this.sql.exec(`UPDATE dnc SET removed = 1 WHERE id = ?`, id);
    return this.outreach();
  }

  // ---------- next steps ----------

  addStep(plan_id: number, project_id: string, kind: string, due: string, why: string) {
    this.sql.exec(`INSERT INTO steps (plan_id, project_id, kind, due, why, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)`,
      plan_id, project_id, kind, due, why.slice(0, 300), new Date().toISOString());
  }

  /** One tap on a step: log what happened, close the step, and set up the next one. */
  doStep(step_id: number, result: string, note: string, who: Person) {
    this.ensureOutreach();
    const st = this.sql.exec(`SELECT * FROM steps WHERE id = ?`, step_id).toArray()[0];
    if (!st) throw new Error("That step is gone.");
    if (st.status !== "open") return this.outreach();
    const rule = STEP_RESULTS[String(st.kind)]?.[result];
    if (!rule) throw new Error("Unknown result.");
    const plan_id = Number(st.plan_id);
    const p = this.plan(plan_id);
    this.sql.exec(`UPDATE steps SET status = ?, done_at = ?, done_by = ?, result = ? WHERE id = ?`, rule.event ? "done" : "skipped", new Date().toISOString(), who.name, result, step_id);
    if (rule.event) this.outcome(plan_id, rule.event, [rule.detail, note].filter(Boolean).join(": "), who);
    // A step of a plan that didn't reach anyone: the plan's own next step comes up, on the day the plan says.
    if (st.seq !== null && st.seq !== undefined && PLAN_GOES_ON.has(`${st.kind}:${result}`)) {
      this.advance(plan_id, who);
      return this.outreach();
    }
    let next = rule.next;
    // Three tries by phone without reaching anyone: stop calling and let the person decide.
    if (next && st.kind === "call" && (result === "voicemail" || result === "no_answer")) {
      const tries = Number(this.sql.exec(`SELECT COUNT(*) AS n FROM events WHERE plan_id = ? AND kind IN ('left_voicemail', 'no_answer')`, plan_id).toArray()[0]?.n ?? 0);
      if (tries >= 3) next = undefined;
    }
    // A letter with no phone to follow up on: check back later instead.
    if (next && st.kind === "letter" && !p?.contact.phone) next = { kind: "check_in", days: 21, why: "The letter went out three weeks ago. Any word back?" };
    const plan = this.plan(plan_id);
    if (next && plan && plan.status === "active" && !ENDS_PLAN.has(rule.event ?? "")) {
      this.addStep(plan_id, String(st.project_id), next.kind, workday(addDays(etDate(), next.days)), next.why);
    }
    return this.outreach();
  }

  snoozeStep(step_id: number, days: number, who: Person) {
    this.ensureOutreach();
    const st = this.sql.exec(`SELECT * FROM steps WHERE id = ?`, step_id).toArray()[0];
    if (!st) throw new Error("That step is gone.");
    const d = Math.max(1, Math.min(120, Math.round(days)));
    this.sql.exec(`UPDATE steps SET due = ? WHERE id = ?`, addDays(etDate(), d), step_id);
    this.event(Number(st.plan_id), String(st.project_id), "snoozed", `${st.kind === "check_in" ? "Check-in" : String(st.kind)[0].toUpperCase() + String(st.kind).slice(1)} moved ${d} day${d === 1 ? "" : "s"} out`, who);
    return this.outreach();
  }

  /** A lead being chased with nothing planned: check in later, call now, or close it out. */
  planNext(plan_id: number, action: string, who: Person) {
    const p = this.plan(plan_id);
    if (!p) throw new Error("That plan is gone.");
    if (action === "close") return this.stopPlan(plan_id, who);
    if (action === "call") {
      if (!p.contact.phone) throw new Error("There's no phone number for this person.");
      this.addStep(plan_id, p.project_id, "call", etDate(), "Nothing else was planned, so a call is next.");
    } else if (action === "check_in") {
      this.addStep(plan_id, p.project_id, "check_in", workday(addDays(etDate(), 14)), "Two weeks since anything happened. Check in.");
    } else if (action === "month") {
      this.addStep(plan_id, p.project_id, "check_in", workday(addDays(etDate(), 30)), "Nobody answered a month ago. Worth one more try?");
    } else throw new Error("Unknown choice.");
    return this.outreach();
  }

  // ---------- money ----------

  monthSpend(): number {
    const start = etDate().slice(0, 8) + "01";
    const r = this.sql.exec(`SELECT COALESCE(SUM(usd), 0) AS u FROM spend WHERE kind = 'claude' AND at >= ?`, start).toArray()[0];
    return Math.round(Number(r?.u ?? 0) * 100) / 100;
  }

  cap(): number {
    const v = Number(this.settings().monthly_cap_usd);
    return Number.isFinite(v) && v > 0 ? v : 40;
  }

  /** Writing that a person asks for (drafts, rewrites, answers) stops when this month's cap is used up. */
  checkCap() {
    const used = this.monthSpend();
    const cap = this.cap();
    if (used >= cap) throw new Error(`This month's $${cap} for writing is used up ($${used.toFixed(2)} so far). The owner can raise it in Settings, or it starts over on the 1st.`);
  }

  async rewrite(plan_id: number, how: RewriteHow | "both", email: { subject: string; body: string }, who: Person, instruction?: string) {
    const p = this.plan(plan_id);
    if (!p) throw new Error("That plan is gone.");
    if (p.status !== "draft") throw new Error("That email already went out.");
    this.checkCap();
    const r = await rewriteEmail(this.env.ANTHROPIC_API_KEY, instruction ?? REWRITES[how as RewriteHow], email, this.env.ANTHROPIC_API_BASE);
    const draft = { ...p.draft, email: { subject: r.subject, body: r.body }, checks: r.checks.length ? r.checks : p.draft.checks };
    this.sql.exec(`UPDATE plans SET draft = ? WHERE id = ?`, JSON.stringify(draft), plan_id);
    this.sql.exec(`INSERT INTO spend (at, kind, what, credits, usd, by_name) VALUES (?, 'claude', ?, 0, ?, ?)`, new Date().toISOString(), `Rewrote the email to ${p.contact.name} (${how === "both" ? "mentions both jobs" : how})`, r.usd, who.name);
    return this.outreach();
  }

  markSent(message_id: number, sender: Sender, who: Person) {
    this.ensureOutreach();
    const m = this.sql.exec(`SELECT * FROM messages WHERE id = ?`, message_id).toArray()[0];
    if (!m) throw new Error("That message is gone.");
    if (m.status === "sent") return this.outreach();
    const at = new Date().toISOString();
    this.sql.exec(`UPDATE messages SET status = 'sent', sent_at = ?, by_name = ? WHERE id = ?`, at, who.name, message_id);
    this.event(Number(m.plan_id), String(m.project_id), m.kind === "first" ? "email_sent" : "follow_up_sent", `To ${m.to_email}: ${m.subject}`, who);
    const p = this.plan(Number(m.plan_id));
    const step = this.sql.exec(`SELECT id FROM steps WHERE message_id = ? AND status = 'open'`, message_id).toArray()[0];
    if (step) {
      // An email that's a step of a plan: the step is done, and the plan's next step comes up.
      this.sql.exec(`UPDATE steps SET status = 'done', done_at = ?, done_by = ?, result = 'sent' WHERE id = ?`, at, who.name, step.id);
      this.advance(Number(m.plan_id), who);
    } else if (m.kind === "first" && !p?.campaign) {
      // A pursuit from before plans: one follow-up, a week later.
      if (p && p.status === "active") {
        const due = new Date(Date.now() + 7 * 86_400_000).toISOString();
        this.sql.exec(`INSERT INTO messages (plan_id, project_id, kind, to_email, subject, body, status, due_at) VALUES (?, ?, 'follow_up', ?, ?, ?, 'scheduled', ?)`,
          m.plan_id, m.project_id, m.to_email, p.draft.follow_up.subject, signed(p.draft.follow_up.body, sender), due);
      }
    }
    return this.outreach();
  }

  skipMessage(message_id: number, who: Person) {
    this.ensureOutreach();
    const m = this.sql.exec(`SELECT * FROM messages WHERE id = ?`, message_id).toArray()[0];
    if (!m) throw new Error("That message is gone.");
    this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE id = ?`, message_id);
    this.event(Number(m.plan_id), String(m.project_id), "skipped", `${m.kind === "first" ? "First email" : "Follow-up"} to ${m.to_email} skipped`, who);
    const step = this.sql.exec(`SELECT id FROM steps WHERE message_id = ? AND status = 'open'`, message_id).toArray()[0];
    if (step) {
      this.sql.exec(`UPDATE steps SET status = 'skipped', done_at = ?, done_by = ?, result = 'skip' WHERE id = ?`, new Date().toISOString(), who.name, step.id);
      this.advance(Number(m.plan_id), who);
    }
    return this.outreach();
  }

  outcome(plan_id: number, kind: string, note: string, who: Person) {
    const p = this.plan(plan_id);
    if (!p) throw new Error("That plan is gone.");
    this.event(plan_id, String(p.project_id), kind, note, who);
    // Any answer from a real person stops the automatic follow-up: a person replies from here on.
    if (STOPS_FOLLOW_UP.has(kind)) {
      this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE plan_id = ? AND status IN ('scheduled', 'waiting') AND kind = 'follow_up'`, plan_id);
      this.endCampaign(plan_id, "answered", who);
    }
    if (ENDS_PLAN.has(kind)) {
      this.sql.exec(`UPDATE plans SET status = 'done' WHERE id = ?`, plan_id);
      this.sql.exec(`UPDATE steps SET status = 'skipped', done_at = ?, done_by = ?, result = ? WHERE plan_id = ? AND status IN ('open', 'planned')`, new Date().toISOString(), who.name, kind, plan_id);
    }
    return this.outreach();
  }

  stopPlan(plan_id: number, who: Person) {
    const p = this.plan(plan_id);
    if (!p) throw new Error("That plan is gone.");
    this.sql.exec(`UPDATE plans SET status = 'stopped' WHERE id = ?`, plan_id);
    this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE plan_id = ? AND status IN ('scheduled', 'waiting', 'queued')`, plan_id);
    this.sql.exec(`UPDATE steps SET status = 'skipped', done_at = ?, done_by = ?, result = 'stopped' WHERE plan_id = ? AND status IN ('open', 'planned')`, new Date().toISOString(), who.name, plan_id);
    this.event(plan_id, String(p.project_id), "stopped", `Plan for ${p.contact.name} stopped`, who);
    return this.outreach();
  }

  // ---------- the mailbox (Microsoft 365) ----------

  auth(): MicrosoftAuth | null {
    const raw = this.settings().ms_auth;
    return raw ? (JSON.parse(raw) as MicrosoftAuth) : null;
  }

  keepAuth = (a: MicrosoftAuth) => {
    this.saveSettings({ ms_auth: JSON.stringify(a) });
  };

  startConnect(): string {
    const state = crypto.randomUUID();
    this.saveSettings({ ms_state: `${state}|${Date.now() + 15 * 60_000}` });
    return state;
  }

  async finishConnect(code: string, state: string, redirectUri: string, who: Person) {
    const [want, exp] = (this.settings().ms_state ?? "").split("|");
    if (!want || want !== state || Number(exp) < Date.now()) throw new Error("That sign-in link expired. Start again from How it works.");
    const auth = await msExchangeCode(this.env, code, redirectUri);
    this.saveSettings({ ms_auth: JSON.stringify(auth), ms_state: "" });
    this.event(null, "-", "mailbox_connected", `Outlook connected: ${auth.email}`, who);
    return auth;
  }

  disconnect(who: Person) {
    this.ensureOutreach();
    this.sql.exec(`DELETE FROM settings WHERE key IN ('ms_auth', 'auto_first_emails')`);
    this.event(null, "-", "mailbox_disconnected", "Outlook disconnected", who);
    return this.outreach();
  }

  /** Send one waiting message through Outlook, then do what "I sent it" does. */
  async sendNow(message_id: number, sender: Sender, who: Person) {
    this.ensureOutreach();
    const auth = this.auth();
    if (!auth) throw new Error("Outlook isn't connected yet. Use Send to open the email in your own mail app.");
    const m = this.sql.exec(`SELECT * FROM messages WHERE id = ?`, message_id).toArray()[0];
    if (!m) throw new Error("That message is gone.");
    if (m.status === "sent") return this.outreach();
    if (m.status !== "waiting" && m.status !== "queued") throw new Error("That message isn't waiting to go.");
    if (this.blocked({ email: String(m.to_email) })) {
      this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE id = ?`, message_id);
      throw new Error(`${m.to_email} asked not to be contacted, so this email won't go out.`);
    }
    // A follow-up goes in the same conversation as the first email.
    const first = m.kind === "follow_up"
      ? this.sql.exec(`SELECT rfc822 FROM messages WHERE plan_id = ? AND kind = 'first' AND status = 'sent'`, m.plan_id).toArray()[0]
      : null;
    const p = this.plan(Number(m.plan_id));
    const mime = buildMime({ from: auth.email, fromName: sender.name || auth.name, to: String(m.to_email), toName: p?.contact.name ?? null, subject: String(m.subject), body: String(m.body), inReplyTo: (first?.rfc822 as string) || null });
    try {
      const out = await msSendMime(this.env, auth, this.keepAuth, mime);
      this.sql.exec(`UPDATE messages SET thread_id = ?, rfc822 = ?, error = NULL WHERE id = ?`, out.threadId, out.rfc822, message_id);
    } catch (e) {
      this.sql.exec(`UPDATE messages SET error = ? WHERE id = ?`, e instanceof Error ? e.message : String(e), message_id);
      throw e;
    }
    return this.markSent(message_id, sender, who);
  }

  /** Every hour: read replies, and send what's allowed to go on its own. */
  async tick(force = false) {
    this.ensureOutreach();
    await this.morning().catch(() => null);
    const auth = this.auth();
    if (!auth) return { replies: 0, sent: 0 };
    await this.flushQueued();
    const robot: Person = { email: auth.email, name: "Waller Leads (automatic)", role: "member" };
    let found = 0;
    // 1. Replies, in every conversation a sent email started in the last 60 days.
    const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const threads = this.sql.exec(`SELECT DISTINCT thread_id, plan_id, project_id FROM messages WHERE status = 'sent' AND thread_id IS NOT NULL AND sent_at >= ?`, since).toArray();
    for (const t of threads) {
      let msgs;
      try {
        msgs = await msThread(this.env, auth, this.keepAuth, String(t.thread_id));
      } catch (e) {
        if (e instanceof MicrosoftError && e.status === 401) break;
        continue;
      }
      for (const mm of msgs) {
        const from = emailOf(mm.from);
        if (!from || from === auth.email.toLowerCase()) continue;
        if (this.sql.exec(`SELECT 1 FROM replies WHERE graph_id = ?`, mm.id).toArray().length) continue;
        const ours = this.sql.exec(`SELECT * FROM messages WHERE thread_id = ? AND status = 'sent' ORDER BY id DESC LIMIT 1`, t.thread_id).toArray()[0];
        const text = newPart(mm.text || mm.snippet);
        let kind: ReplyKind = "other";
        let summary = "";
        let refer: string | null = null;
        let when: string | null = null;
        try {
          const r = await sortReply({ key: this.env.ANTHROPIC_API_KEY, base: this.env.ANTHROPIC_API_BASE }, String(ours?.subject ?? ""), text);
          ({ kind, summary } = r);
          refer = r.refer_to;
          when = r.when;
          this.sql.exec(`INSERT INTO spend (at, kind, what, credits, usd, by_name) VALUES (?, 'claude', ?, 0, ?, ?)`, new Date().toISOString(), `Sorted a reply from ${from}`, r.usd, robot.name);
        } catch {
          summary = "Couldn't sort this one automatically. Read it.";
        }
        this.sql.exec(
          `INSERT INTO replies (graph_id, message_id, plan_id, project_id, from_addr, rfc822, thread_id, date, text, kind, summary, refer_to, when_text, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          mm.id, Number(ours?.id ?? 0), Number(t.plan_id), String(t.project_id), mm.from, mm.rfc822, mm.threadId, mm.date, text, kind, summary, refer, when,
          kind === "out_of_office" || kind === "bounce" ? "done" : "new",
        );
        found++;
        // "No thanks", "remove me", "not interested": no more email to them, on any lead.
        if (kind === "not_interested" || OPT_OUT.test(text)) {
          const pl = this.plan(Number(t.plan_id));
          this.addDnc({ email: from, name: pl?.contact.name ?? "", reason: `Replied: ${summary || text.slice(0, 120)}` }, robot);
        }
        const asOutcome: Partial<Record<ReplyKind, string>> = { interested: "replied_interested", not_now: "replied_not_now", wrong_person: "wrong_person", not_interested: "not_interested" };
        if (asOutcome[kind]) this.outcome(Number(t.plan_id), asOutcome[kind]!, `Email reply: ${summary}`, robot);
        else this.event(Number(t.plan_id), String(t.project_id), kind === "bounce" ? "bounced" : "reply", `${REPLY_LABEL[kind]}: ${summary}`, robot);
        if (kind === "bounce") {
          this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE plan_id = ? AND status IN ('scheduled', 'waiting')`, t.plan_id);
          this.dropEmails(Number(t.plan_id), robot);
        }
        if (kind === "other") {
          // They wrote something the app couldn't sort. A person reads it; the plan's canned steps stop.
          this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE plan_id = ? AND status IN ('scheduled', 'waiting') AND kind = 'follow_up'`, t.plan_id);
          this.endCampaign(Number(t.plan_id), "answered", robot);
        }
      }
    }
    // 2. Sending on its own: only when the owner turned it on, never at night or on weekends (Eastern time).
    let sent = 0;
    const s = this.settings();
    const nowEt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false, weekday: "short" }).formatToParts(new Date());
    const hour = Number(nowEt.find((x) => x.type === "hour")?.value ?? 0);
    const weekday = nowEt.find((x) => x.type === "weekday")?.value ?? "Sun";
    const open = force || (hour >= 8 && hour < 17 && !["Sat", "Sun"].includes(weekday));
    if (s.auto_first_emails === "on" && open) {
      const sender: Sender = { name: s.sender_name ?? "", title: s.sender_title ?? "", phone: s.sender_phone ?? "", email: s.sender_email ?? "", signature: s.signature ?? "" };
      const due = this.sql.exec(`SELECT id FROM messages WHERE status = 'waiting' ORDER BY id LIMIT 10`).toArray();
      for (const d of due) {
        try {
          await this.sendNow(Number(d.id), sender, robot);
          sent++;
        } catch {
          // left waiting, with the error shown on the Outreach page
        }
      }
    }
    // 3. Monday morning: the weekly summary to whoever the owner named (Mr. Waller).
    if (s.weekly_to && weekday === "Mon" && hour === 7) {
      const today = new Date().toISOString().slice(0, 10);
      if (s.weekly_last !== today) {
        try {
          await this.sendWeekly(auth, s);
          this.saveSettings({ weekly_last: today });
        } catch {
          // tried again next hour only if still 7 a.m.; otherwise next Monday
        }
      }
    }
    return { replies: found, sent };
  }

  /** Weekdays around 6:45 a.m. Eastern: the morning text, only when there's something to do. */
  async morning(force = false) {
    const s = this.settings();
    const to = phoneList(s.text_to);
    if (!textsReady(this.env) || !to.length) return { sent: 0, text: null as string | null };
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false, weekday: "short" }).formatToParts(new Date());
    const hour = Number(parts.find((x) => x.type === "hour")?.value ?? 0);
    const weekday = parts.find((x) => x.type === "weekday")?.value ?? "Sun";
    const today = etDate();
    if (!force && (hour !== 6 || ["Sat", "Sun"].includes(weekday) || s.text_last === today)) return { sent: 0, text: null };
    const text = morningText(await this.todayCounts(), s.app_url);
    if (!force) this.saveSettings({ text_last: today });
    if (!text) return { sent: 0, text: null };
    let sent = 0;
    for (const n of to) {
      try {
        await sendText(this.env, n, text);
        sent++;
      } catch (e) {
        if (force) throw e;
      }
    }
    return { sent, text };
  }

  /** What Today will show, counted on the server for the morning text. Mirrors buildQueue() in app.js. */
  async todayCounts(): Promise<MorningCounts> {
    this.ensureOutreach();
    const o = this.outreach();
    const today = etDate();
    const res = await this.env.ASSETS.fetch(new Request("https://assets.local/data/projects.json"));
    const projects = res.ok ? ((await res.json()) as { id: string; keys?: string[]; name: string; fit: string; score: number; building_use?: string; work_type?: string; next_date?: string; lane?: string; size?: { low: number; high: number } | null }[]) : [];
    const marked = new Set(this.list().filter((r) => ["pursue", "not_for_us", "watching"].includes(String(r.kind))).map((r) => String(r.project_id)));
    const triagedToday = this.list().filter((r) => (r.kind === "pursue" || r.kind === "not_for_us") && String(r.at) >= new Date(Date.now() - DAY).toISOString()).length;
    // Same order as Today in app.js (untriaged()): private work first, then a public meeting soon, then score.
    const soon = addDays(today, 21);
    const meetingSoon = (p: { next_date?: string }) => (p.next_date && p.next_date >= today && p.next_date <= soon ? 0 : 1);
    const open = projects
      .filter((p) => (p.fit === "Strong" || p.fit === "Maybe") && ![p.id, ...(p.keys ?? [])].some((k) => marked.has(k)))
      .sort((a, b) => (a.lane === "public" ? 1 : 0) - (b.lane === "public" ? 1 : 0) || meetingSoon(a) - meetingSoon(b) || b.score - a.score)
      .slice(0, Math.max(0, 3 - triagedToday));
    const money = (n?: number) => (!n ? "" : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1000)}K`);
    // An email step is counted as its email (below), not as a step.
    const steps = (o.steps as Record<string, unknown>[]).filter((x) => x.status === "open" && x.kind !== "email");
    const dueSteps = steps.filter((x) => String(x.due) <= today);
    const busy = new Set([
      ...steps.map((x) => Number(x.plan_id)),
      ...(o.messages as Record<string, unknown>[]).filter((m) => ["scheduled", "waiting", "queued"].includes(String(m.status))).map((m) => Number(m.plan_id)),
    ]);
    return {
      newLeads: open.map((p) => ({ name: p.name.length > 60 ? p.name.slice(0, 57) + "..." : p.name, what: [p.size ? money((p.size.low + p.size.high) / 2) : "", p.building_use && p.building_use !== "unknown" ? p.building_use.replace(/_/g, " ") : "", p.lane === "public" ? "public bid" : ""].filter(Boolean).join(" ") })),
      replies: (o.replies as Record<string, unknown>[]).filter((r) => r.status === "new").length,
      emails: (o.messages as Record<string, unknown>[]).filter((m) => m.status === "waiting").length + (o.plans as Record<string, unknown>[]).filter((p) => p.status === "draft").length,
      calls: dueSteps.filter((x) => x.kind === "call").length,
      texts: dueSteps.filter((x) => x.kind === "text").length,
      letters: dueSteps.filter((x) => x.kind === "letter").length,
      meetings: steps.filter((x) => x.kind === "meeting" && String(x.due) >= today && String(x.due) <= addDays(today, 7)).length,
      other: dueSteps.filter((x) => x.kind === "check_in").length + (o.plans as Record<string, unknown>[]).filter((p) => p.status === "active" && !busy.has(Number(p.id))).length,
    };
  }

  /** The week in plain words: new leads, what went out, what came back, what's coming up. */
  async weeklyText(): Promise<{ subject: string; body: string }> {
    this.ensureOutreach();
    const res = await this.env.ASSETS.fetch(new Request("https://assets.local/data/projects.json"));
    const projects = res.ok ? ((await res.json()) as { id: string; name: string; fit: string; score: number; municipality?: string; county?: string; first_seen?: string; next_date?: string }[]) : [];
    const day = 86_400_000;
    const weekAgo = new Date(Date.now() - 7 * day).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const in14 = new Date(Date.now() + 14 * day).toISOString().slice(0, 10);
    const good = projects.filter((p) => p.fit === "Strong" || p.fit === "Maybe");
    const fresh = good.filter((p) => (p.first_seen ?? "") >= weekAgo).sort((a, b) => b.score - a.score);
    const soon = good.filter((p) => p.next_date && p.next_date >= today && p.next_date <= in14).sort((a, b) => a.next_date!.localeCompare(b.next_date!));
    const ev = this.sql.exec(`SELECT kind, detail, at FROM events WHERE at >= ?`, new Date(Date.now() - 7 * day).toISOString()).toArray();
    const n = (k: string) => ev.filter((e) => e.kind === k).length;
    const where = (p: { municipality?: string; county?: string }) => [p.municipality, p.county && `${p.county} County`].filter(Boolean).join(", ");
    const lines = [
      `Here's the week in Waller Leads.`,
      "",
      `NEW LEADS (${fresh.length} Strong or Maybe this week)`,
      ...(fresh.length ? fresh.slice(0, 10).map((p) => `- ${p.name}, ${where(p)} (${p.fit})`) : ["- None new this week."]),
      "",
      ...(() => {
        const added = this.sql.exec(`SELECT name FROM leads WHERE removed = 0 AND at >= ?`, new Date(Date.now() - 7 * day).toISOString()).toArray();
        return added.length ? [`ADDED BY HAND THIS WEEK (${added.length})`, ...added.slice(0, 10).map((l) => `- ${l.name}`), ""] : [];
      })(),
      `OUTREACH THIS WEEK`,
      `- Outreach plans started: ${n("approved")}`,
      `- Emails sent: ${n("email_sent") + n("follow_up_sent")}`,
      `- Calls made: ${n("talked") + n("left_voicemail") + n("no_answer")}; talked to someone: ${n("talked")}`,
      `- Texts sent: ${n("text_sent")}`,
      `- Letters mailed: ${n("letter_mailed")}`,
      `- Replies, interested: ${n("replied_interested")}; not now: ${n("replied_not_now")}`,
      `- Meetings set: ${n("meeting_set")}; invited to bid: ${n("bid_invite")}; bids in: ${n("bid_submitted")}`,
      `- Jobs won: ${n("won")}; lost: ${n("lost")}`,
      "",
      `COMING UP (public meetings in the next two weeks)`,
      ...(soon.length ? soon.slice(0, 10).map((p) => `- ${p.next_date}: ${p.name}, ${where(p)}`) : ["- Nothing on the calendar."]),
      "",
      `The full numbers are on the Results page in the app.`,
    ];
    // Anything broken in the daily run (wl/alert.py), so it doesn't go unnoticed for weeks.
    const meta = await this.env.ASSETS.fetch(new Request("https://assets.local/data/meta.json")).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { problems?: string[] } | null;
    if (meta?.problems?.length) lines.push("", "NEEDS A LOOK (for whoever looks after the app)", ...meta.problems.map((x) => `- ${x}`));
    return { subject: `Waller Leads: the week of ${today}`, body: lines.join("\n") };
  }

  async sendWeekly(auth: MicrosoftAuth, s: Record<string, string>) {
    const { subject, body } = await this.weeklyText();
    for (const to of s.weekly_to.split(/[,;\s]+/).filter((x) => /@/.test(x))) {
      const mime = buildMime({ from: auth.email, fromName: "Waller Leads", to, subject, body });
      await msSendMime(this.env, auth, this.keepAuth, mime);
    }
  }

  async answer(reply_id: number, senderName: string, who: Person) {
    this.ensureOutreach();
    const r = this.sql.exec(`SELECT * FROM replies WHERE id = ?`, reply_id).toArray()[0];
    if (!r) throw new Error("That reply is gone.");
    this.checkCap();
    const ours = this.sql.exec(`SELECT * FROM messages WHERE id = ?`, r.message_id).toArray()[0];
    const { body, usd } = await draftAnswer({ key: this.env.ANTHROPIC_API_KEY, base: this.env.ANTHROPIC_API_BASE }, {
      project: String(r.project_id), sentBody: String(ours?.body ?? ""), replyText: String(r.text), senderName,
    });
    this.sql.exec(`UPDATE replies SET answer = ? WHERE id = ?`, body, reply_id);
    this.sql.exec(`INSERT INTO spend (at, kind, what, credits, usd, by_name) VALUES (?, 'claude', ?, 0, ?, ?)`, new Date().toISOString(), `Drafted an answer to ${r.from_addr}`, usd, who.name);
    return this.outreach();
  }

  async sendAnswer(reply_id: number, body: string, sender: Sender, who: Person) {
    this.ensureOutreach();
    const auth = this.auth();
    if (!auth) throw new Error("Outlook isn't connected yet.");
    const r = this.sql.exec(`SELECT * FROM replies WHERE id = ?`, reply_id).toArray()[0];
    if (!r) throw new Error("That reply is gone.");
    const ours = this.sql.exec(`SELECT subject FROM messages WHERE id = ?`, r.message_id).toArray()[0];
    const subject = String(ours?.subject ?? "");
    const mime = buildMime({ from: auth.email, fromName: sender.name || auth.name, to: emailOf(String(r.from_addr)) ?? String(r.from_addr), subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`, body: signed(body, sender, false), inReplyTo: (r.rfc822 as string) || null });
    await msSendMime(this.env, auth, this.keepAuth, mime);
    this.sql.exec(`UPDATE replies SET status = 'answered', answer = ? WHERE id = ?`, body, reply_id);
    this.event(Number(r.plan_id), String(r.project_id), "answered", `Answered ${r.from_addr}`, who);
    return this.outreach();
  }

  replyDone(reply_id: number, who: Person) {
    this.ensureOutreach();
    const r = this.sql.exec(`SELECT * FROM replies WHERE id = ?`, reply_id).toArray()[0];
    if (!r) throw new Error("That reply is gone.");
    this.sql.exec(`UPDATE replies SET status = 'done' WHERE id = ?`, reply_id);
    this.event(Number(r.plan_id), String(r.project_id), "reply_handled", `Reply from ${r.from_addr} marked handled`, who);
    return this.outreach();
  }

  lookups(): Lookup[] {
    return this.sql.exec(`SELECT key, project_id, asked_name, asked_org, found, by_name, at FROM lookups ORDER BY at`).toArray()
      .map((r) => ({
        key: String(r.key), project_id: String(r.project_id), asked_name: String(r.asked_name), asked_org: String(r.asked_org),
        found: r.found ? (JSON.parse(String(r.found)) as Found) : null, by_name: String(r.by_name), at: String(r.at),
      }));
  }

  getLookup(key: string): Lookup | null {
    return this.lookups().find((r) => r.key === key) ?? null;
  }

  saveLookup(key: string, project_id: string, asked_name: string, asked_org: string, found: Found | null, who: Person) {
    const at = new Date().toISOString();
    this.sql.exec(
      `INSERT OR REPLACE INTO lookups (key, project_id, asked_name, asked_org, found, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      key, project_id, asked_name, asked_org, found ? JSON.stringify(found) : null, who.name, at,
    );
    this.sql.exec(`INSERT INTO spend (at, kind, what, credits, usd, by_name) VALUES (?, 'apollo', ?, 1, 0, ?)`, at, `Email for ${asked_name}`, who.name);
    return this.getLookup(key);
  }

  spendLog() {
    return this.sql.exec(`SELECT at, kind, what, credits, usd, by_name FROM spend ORDER BY id DESC LIMIT 500`).toArray();
  }

  list() {
    return this.sql.exec(`SELECT id, project_id, kind, value, detail, person, by_name, at FROM marks WHERE removed = 0 ORDER BY id`).toArray();
  }

  // ---------- leads and people added by hand ----------

  crm() {
    return {
      leads: this.sql.exec(`SELECT * FROM leads WHERE removed = 0 ORDER BY at DESC`).toArray(),
      people: this.sql.exec(`SELECT * FROM people WHERE removed = 0 ORDER BY id`).toArray(),
    };
  }

  lead(id: string) {
    return this.sql.exec(`SELECT * FROM leads WHERE id = ? AND removed = 0`, id).toArray()[0] ?? null;
  }

  /** A hand-added lead in the shape the outreach writer reads. Null if it isn't one. */
  leadAsProject(id: string): Record<string, unknown> | null {
    const l = this.lead(id);
    if (!l) return null;
    return {
      id: l.id, keys: [l.id], name: l.name, municipality: l.municipality || null, county: l.county || null, state: l.state || null,
      building_use: l.building_use || "unknown", work_type: l.work_type || null, size_text: l.size_text || null, timeline: [],
      next_date: null, manual_detail: l.detail || "", heard_from: l.heard_from || "",
    };
  }

  addLead(l: LeadInput, contact: PersonInput | null, who: Person) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    // "m" + hex: never collides with the daily run's ids (12 hex characters) and passes every id check.
    const id = "m" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 11);
    const at = new Date().toISOString();
    this.sql.exec(`INSERT INTO leads (id, name, municipality, county, state, building_use, work_type, size_text, est_value_usd, heard_from, detail, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, l.name, l.municipality, l.county, l.state, l.building_use, l.work_type, l.size_text, l.est_value_usd, l.heard_from, l.detail, who.name, at);
    // Adding it means going after it, and says how Waller heard: the same marks the triage buttons make.
    this.add({ project_id: id, kind: "pursue", value: "", detail: "", also_ids: [], person: "" }, who);
    if (l.heard_from) this.add({ project_id: id, kind: "knew", value: l.heard_from, detail: "", also_ids: [], person: "" }, who);
    if (contact) this.addPerson({ ...contact, project_id: id }, who);
    return { id, ...this.crm(), marks: this.list() };
  }

  editLead(id: string, l: LeadInput) {
    if (!this.lead(id)) throw new Error("That lead isn't here.");
    this.sql.exec(`UPDATE leads SET name = ?, municipality = ?, county = ?, state = ?, building_use = ?, work_type = ?, size_text = ?, est_value_usd = ?, heard_from = ?, detail = ? WHERE id = ?`,
      l.name, l.municipality, l.county, l.state, l.building_use, l.work_type, l.size_text, l.est_value_usd, l.heard_from, l.detail, id);
    return this.crm();
  }

  /** Only for a lead added by mistake: once anyone has written to someone about it, it stays (stop going after it instead). */
  removeLead(id: string, who: Person) {
    this.ensureOutreach();
    if (!this.lead(id)) throw new Error("That lead isn't here.");
    const n = Number(this.sql.exec(`SELECT COUNT(*) AS n FROM plans WHERE project_id = ? AND status != 'stopped'`, id).toArray()[0]?.n ?? 0);
    if (n) throw new Error("Outreach has started on this lead, so it can't be removed. Use \"Stop going after this lead\" instead.");
    this.sql.exec(`UPDATE leads SET removed = 1 WHERE id = ?`, id);
    this.sql.exec(`UPDATE people SET removed = 1 WHERE project_id = ?`, id);
    this.sql.exec(`UPDATE marks SET removed = 1 WHERE project_id = ?`, id);
    this.event(null, id, "lead_removed", "A lead added by hand was removed", who);
    return { ...this.crm(), marks: this.list() };
  }

  addPerson(x: PersonInput & { project_id: string }, who: Person) {
    this.sql.exec(`INSERT INTO people (project_id, name, title, organization, role, email, phone, address, note, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      x.project_id, x.name, x.title, x.organization, x.role, x.email, x.phone, x.address, x.note, who.name, new Date().toISOString());
    return this.crm();
  }

  removePerson(id: number) {
    this.sql.exec(`UPDATE people SET removed = 1 WHERE id = ?`, id);
    return this.crm();
  }

  /** Everything the team has entered, as one file: the backup before a move, and the way out if Waller ever leaves the app. */
  backup() {
    this.ensureOutreach();
    const all = (t: string) => this.sql.exec(`SELECT * FROM ${t}`).toArray();
    const settings = all("settings").filter((r) => !["ms_auth", "ms_state"].includes(String(r.key)));
    return {
      made_at: new Date().toISOString(),
      note: "Everything the Waller Leads team entered. The leads the app finds each morning are in data/projects.json in the code repository.",
      leads_added_by_hand: all("leads"), people_added_by_hand: all("people"), marks: all("marks"), plans: all("plans"),
      messages: all("messages"), replies: all("replies"), events: all("events"), steps: all("steps"), email_lookups: all("lookups"),
      spend: all("spend"), settings,
    };
  }

  add(m: { project_id: string; kind: string; value: string; detail: string; also_ids: string[]; person?: string }, who: Person) {
    // "knew", "not_for_us" and "watching" are one-per-project switches: a new one replaces the old one.
    // also_ids: older ids the same project had, so a switch set under an old id is replaced too.
    if (m.kind !== "note" && m.kind !== "same_as") {
      for (const pid of [m.project_id, ...m.also_ids]) {
        this.sql.exec(`UPDATE marks SET removed = 1 WHERE project_id = ? AND kind = ? AND removed = 0`, pid, m.kind);
      }
    }
    const at = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO marks (project_id, kind, value, detail, person, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      m.project_id, m.kind, m.value, m.detail, m.person ?? "", who.email, who.name, at,
    );
    const ids = new Set([m.project_id, ...m.also_ids]);
    return this.list().filter((r) => ids.has(r.project_id as string));
  }

  remove(id: number) {
    const row = this.sql.exec(`SELECT project_id FROM marks WHERE id = ?`, id).toArray()[0];
    this.sql.exec(`UPDATE marks SET removed = 1 WHERE id = ?`, id);
    return row ? this.list().filter((r) => r.project_id === row.project_id) : [];
  }
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

export default {
  // Every hour: read replies and send what's allowed to go on its own (nothing, until the owner turns it on).
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    msBases(env);
    ctx.waitUntil(env.BOARD.get(env.BOARD.idFromName("waller")).tick());
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    msBases(env);
    const email = await signedInEmail(req, env);
    if (!email) return new Response("Sign-in required. Turn on Cloudflare Access for this Worker.", { status: 401 });
    const who = whoIs(email, env);
    if (!who) return new Response(`${email} doesn't have a login yet. Ask the owner to add you.`, { status: 403 });

    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);

    const board = env.BOARD.get(env.BOARD.idFromName("waller"));

    if (url.pathname === "/api/me") {
      // The morning text links back here; the app learns its own address from the first visit.
      const known = (await board.settings()).app_url;
      if (known !== url.origin) await board.saveSettings({ app_url: url.origin });
      return json({ ...who, can_edit: who.role !== "viewer", knew_how: KNEW_HOW, not_for_us_why: NOT_FOR_US_WHY });
    }
    if (url.pathname === "/api/marks" && req.method === "GET") {
      return json({ marks: await board.list() });
    }
    if (url.pathname === "/api/marks" && req.method === "POST") {
      if (who.role === "viewer") return json({ error: "Viewers can look but not mark leads." }, 403);
      const mark = cleanMark(await req.json().catch(() => null));
      if (typeof mark === "string") return json({ error: mark }, 400);
      return json({ marks: await board.add(mark, who) });
    }
    if (url.pathname === "/api/marks/remove" && req.method === "POST") {
      if (who.role === "viewer") return json({ error: "Viewers can look but not mark leads." }, 403);
      const b = (await req.json().catch(() => null)) as { id?: unknown } | null;
      if (!b || typeof b.id !== "number") return json({ error: "Send the mark's id." }, 400);
      return json({ marks: await board.remove(b.id) });
    }
    if (url.pathname === "/api/lookups" && req.method === "GET") {
      return json({ lookups: await board.lookups(), apollo_ready: !!env.APOLLO_API_KEY });
    }
    if (url.pathname === "/api/lookup" && req.method === "POST") {
      if (who.role === "viewer") return json({ error: "Viewers can look but not spend credits." }, 403);
      const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
      const name = typeof b?.name === "string" ? b.name.trim().slice(0, 120) : "";
      const project_id = typeof b?.project_id === "string" ? b.project_id : "";
      const organization = typeof b?.organization === "string" ? b.organization.trim().slice(0, 160) : "";
      const domain = bareDomain(typeof b?.domain === "string" ? b.domain : null);
      if (!name || !/^[a-z0-9]{6,40}$/i.test(project_id)) return json({ error: "Send the person's name and the project." }, 400);
      const key = `${name.toLowerCase()}|${(domain || organization).toLowerCase()}`;
      const prior = await board.getLookup(key);
      if (prior) return json({ lookup: prior, reused: true });
      const { first, last } = splitName(name);
      try {
        const found = await findEmail(env, { first, last, domain, organization: organization || null });
        return json({ lookup: await board.saveLookup(key, project_id, name, organization, found, who) });
      } catch (e) {
        const status = e instanceof ApolloError ? e.status : 500;
        return json({ error: e instanceof Error ? e.message : "Apollo lookup failed." }, status >= 400 && status < 600 ? status : 500);
      }
    }
    if (url.pathname === "/api/microsoft/connect" && req.method === "GET") {
      if (who.role !== "owner") return new Response("Only the owner connects Outlook.", { status: 403 });
      try {
        const state = await board.startConnect();
        return Response.redirect(msAuthUrl(env, `${url.origin}/api/microsoft/callback`, state), 302);
      } catch (e) {
        return new Response(e instanceof Error ? e.message : "Outlook isn't set up.", { status: 503 });
      }
    }
    if (url.pathname === "/api/microsoft/callback" && req.method === "GET") {
      if (who.role !== "owner") return new Response("Only the owner connects Outlook.", { status: 403 });
      const err = url.searchParams.get("error_description") || url.searchParams.get("error");
      if (err) return Response.redirect(`${url.origin}/#/help?mailbox=${encodeURIComponent(err.slice(0, 200))}`, 302);
      try {
        await board.finishConnect(url.searchParams.get("code") ?? "", url.searchParams.get("state") ?? "", `${url.origin}/api/microsoft/callback`, who);
        return Response.redirect(`${url.origin}/#/help?mailbox=connected`, 302);
      } catch (e) {
        return Response.redirect(`${url.origin}/#/help?mailbox=${encodeURIComponent((e instanceof Error ? e.message : "failed").slice(0, 200))}`, 302);
      }
    }
    if (url.pathname === "/api/crm" && req.method === "GET") {
      return json(await board.crm());
    }
    if (url.pathname === "/api/export" && req.method === "GET") {
      if (who.role !== "owner") return new Response("Only the owner downloads the backup.", { status: 403 });
      return new Response(JSON.stringify(await board.backup(), null, 1), {
        headers: { "content-type": "application/json", "content-disposition": `attachment; filename="waller-leads-backup-${etDate()}.json"`, "cache-control": "no-store" },
      });
    }
    if (url.pathname.startsWith("/api/leads/") || url.pathname.startsWith("/api/people/")) {
      if (req.method !== "POST") return json({ error: "Not found" }, 404);
      if (who.role === "viewer") return json({ error: "Viewers can look but not add or change leads." }, 403);
      const b = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      try {
        switch (url.pathname) {
          case "/api/leads/add": {
            const l = cleanLead(b.lead);
            if (typeof l === "string") return json({ error: l }, 400);
            const c = cleanPerson(b.contact);
            if (typeof c === "string") return json({ error: c }, 400);
            return json(await board.addLead(l, c, who));
          }
          case "/api/leads/edit": {
            const l = cleanLead(b.lead);
            if (typeof l === "string") return json({ error: l }, 400);
            return json(await board.editLead(str(b.id, 20), l));
          }
          case "/api/leads/remove":
            return json(await board.removeLead(str(b.id, 20), who));
          case "/api/people/add": {
            const c = cleanPerson(b.person);
            if (!c) return json({ error: "Give the person's name." }, 400);
            if (typeof c === "string") return json({ error: c }, 400);
            const project_id = str(b.project_id, 40);
            if (project_id && !/^[a-z0-9]{6,40}$/i.test(project_id)) return json({ error: "That lead id is malformed." }, 400);
            return json(await board.addPerson({ ...c, project_id }, who));
          }
          case "/api/people/remove":
            return json(await board.removePerson(Number(b.id)));
        }
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
      return json({ error: "Not found" }, 404);
    }
    if (url.pathname.startsWith("/api/outreach") || url.pathname === "/api/settings" || url.pathname === "/api/microsoft/disconnect") {
      return outreachApi(req, url, env, board, who);
    }
    if (url.pathname === "/api/spend" && req.method === "GET") {
      return json({ spend: await board.spendLog() });
    }
    return json({ error: "Not found" }, 404);
  },
};

const str = (x: unknown, max = 400) => (typeof x === "string" ? x.trim().slice(0, max) : "");
const SETTING_KEYS = ["sender_name", "sender_title", "sender_phone", "sender_email", "signature", "letter_return_address", "auto_first_emails", "weekly_to", "monthly_cap_usd", "text_to"];

async function senderOf(board: DurableObjectStub<Board>): Promise<Sender> {
  const s = await board.settings();
  return { name: s.sender_name ?? "", title: s.sender_title ?? "", phone: s.sender_phone ?? "", email: s.sender_email ?? "", signature: s.signature ?? "", postal: s.letter_return_address ?? "" };
}

/** "Pastor Jim Hart" -> "Jim", "P. Ronald Sabatino" -> "Ronald", for a note that starts "Hi Jim". Same rule as firstName() in app.js. */
export function firstOf(name: string): string {
  const words = name.replace(/\(.*?\)/g, " ").replace(/,.*$/, "").trim().split(/\s+/).filter((w) => !/^(pastor|father|fr\.?|rev\.?|reverend|dr\.?|mr\.?|mrs\.?|ms\.?|msgr\.?|deacon)$/i.test(w));
  const initial = (w: string | undefined) => !!w && /^[A-Za-z]\.?$/.test(w);
  // A leading initial ("P. Ronald Sabatino") gives way to the name after it. "J. Smith" has no first name to use.
  if (initial(words[0])) return words.length >= 3 && !initial(words[1]) ? words[1] : words.join(" ") || name;
  return words[0] || name;
}

/** "Pastor Jim Hart (St. Anne)" and "jim  hart" -> "jim hart". */
function normName(n: unknown): string {
  return String(n ?? "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/\b(pastor|father|fr|rev|reverend|dr|mr|mrs|ms|msgr|deacon)\b\.?/g, " ").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
}

type LeadInput = { name: string; municipality: string; county: string; state: string; building_use: string; work_type: string; size_text: string; est_value_usd: number | null; heard_from: string; detail: string };
type PersonInput = { name: string; title: string; organization: string; role: string; email: string; phone: string; address: string; note: string };

/** "$4.5M", "about 4 million", "800k", "$2,500,000" -> dollars; anything else -> null. */
export function parseMoney(text: string): number | null {
  const m = /(\$)?\s*([\d,]+(?:\.\d+)?)\s*(m|mm|mil|million|k|thousand)?\b/i.exec(text.replace(/about|around|roughly|~/gi, ""));
  // A bare number is probably square feet or acres, not dollars: only "$..." or "... million/k" counts.
  if (!m || (!m[1] && !m[3])) return null;
  let n = Number(m[2].replace(/,/g, ""));
  const unit = (m[3] ?? "").toLowerCase();
  if (unit.startsWith("m")) n *= 1e6;
  else if (unit.startsWith("k") || unit === "thousand") n *= 1e3;
  return Number.isFinite(n) && n >= 10_000 ? Math.round(n) : null;
}

export function cleanLead(x: unknown): LeadInput | string {
  if (!x || typeof x !== "object") return "Send the lead.";
  const b = x as Record<string, unknown>;
  const name = str(b.name, 200);
  if (!name) return "Give the job a name, like \"St. Anne's fellowship hall\".";
  const heard_from = str(b.heard_from, 40);
  if (heard_from && !HEARD_FROM.includes(heard_from)) return `How Waller heard must be one of ${HEARD_FROM.join(", ")}.`;
  const building_use = str(b.building_use, 40);
  const work_type = str(b.work_type, 40);
  const size_text = str(b.size_text, 120);
  return {
    name, municipality: str(b.municipality, 120), county: str(b.county, 80), state: ["PA", "OH", "WV"].includes(str(b.state, 2)) ? str(b.state, 2) : "",
    building_use: BUILDING_USES.includes(building_use) ? building_use : "", work_type: WORK_TYPES.includes(work_type) ? work_type : "",
    size_text, est_value_usd: parseMoney(size_text), heard_from, detail: str(b.detail, 2000),
  };
}

export function cleanPerson(x: unknown): PersonInput | string | null {
  if (!x || typeof x !== "object") return null;
  const b = x as Record<string, unknown>;
  const name = str(b.name, 160);
  const email = str(b.email, 200);
  const phone = str(b.phone, 60);
  if (!name) return email || phone ? "Give the person's name." : null;
  if (email && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return "That email address doesn't look right.";
  const role = str(b.role, 40);
  return {
    name, title: str(b.title, 160), organization: str(b.organization, 200), role: PERSON_ROLES.includes(role) ? role : "other",
    email, phone, address: str(b.address, 300), note: str(b.note, 1000),
  };
}

function cleanContact(x: unknown): Contact | null {
  if (!x || typeof x !== "object") return null;
  const c = x as Record<string, unknown>;
  const name = str(c.name, 160);
  if (!name) return null;
  const email = str(c.email, 200);
  return {
    name, title: str(c.title, 160) || null, organization: str(c.organization, 200) || null, role: str(c.role, 60) || null,
    email: /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email) ? email : null, phone: str(c.phone, 60) || null,
    address: str(c.address, 300) || null, source_url: str(c.source_url, 600) || null,
  };
}

function cleanEdited(x: unknown, fallback: Draft): Draft {
  if (!x || typeof x !== "object") return fallback;
  const d = x as Record<string, any>;
  return {
    angle: str(d.angle, 400) || fallback.angle,
    email: { subject: str(d.email?.subject, 160) || fallback.email.subject, body: str(d.email?.body, 6000) || fallback.email.body },
    follow_up: { subject: str(d.follow_up?.subject, 160) || fallback.follow_up.subject, body: str(d.follow_up?.body, 6000) || fallback.follow_up.body },
    call: fallback.call,
    letter: { body: str(d.letter?.body, 8000) || fallback.letter.body },
    checks: fallback.checks,
    // The pieces used later in a plan are kept as written (and can be edited the same way).
    ...(fallback.closing ? { closing: { subject: str(d.closing?.subject, 160) || fallback.closing.subject, body: str(d.closing?.body, 6000) || fallback.closing.body } } : {}),
    ...(fallback.texts ? { texts: { after_call: str(d.texts?.after_call, 320) || fallback.texts.after_call } } : {}),
  };
}

async function loadProject(req: Request, env: Env, id: string): Promise<Record<string, unknown> | null> {
  const res = await env.ASSETS.fetch(new Request(new URL("/data/projects.json", req.url)));
  if (!res.ok) return null;
  const all = (await res.json()) as (Record<string, unknown> & { id: string; keys?: string[] })[];
  return all.find((p) => p.id === id || (p.keys ?? []).includes(id)) ?? null;
}

async function ownerKindOf(req: Request, env: Env, p: { id: string; keys?: string[] }): Promise<string | null> {
  const res = await env.ASSETS.fetch(new Request(new URL("/data/research.json", req.url)));
  if (!res.ok) return null;
  const all = (await res.json()) as Record<string, { owner?: { kind?: string } | null }>;
  for (const k of [p.id, ...(p.keys ?? [])]) if (all[k]) return all[k].owner?.kind ?? null;
  return null;
}

async function outreachApi(req: Request, url: URL, env: Env, board: DurableObjectStub<Board>, who: Person): Promise<Response> {
  const fail = (e: unknown, status = 400) => json({ error: e instanceof Error ? e.message : String(e) }, status);
  if (req.method === "GET" && url.pathname === "/api/outreach") {
    const o = await board.outreach();
    return json({ ...o, mailbox_connected: !!o.mailbox, outlook_ready: microsoftReady(env), texts_ready: textsReady(env), draft_estimate_usd: DRAFT_ESTIMATE_USD, answer_estimate_usd: ANSWER_ESTIMATE_USD, writer_ready: !!env.ANTHROPIC_API_KEY, access_checked: !!env.ACCESS_AUD, owner_name: env.OWNER_NAME, today: etDate() });
  }
  if (req.method !== "POST") return json({ error: "Not found" }, 404);
  if (who.role === "viewer") return json({ error: "Viewers can look but not run outreach." }, 403);
  const b = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    switch (url.pathname) {
      case "/api/settings": {
        if (who.role !== "owner") return json({ error: "Only the owner changes these settings." }, 403);
        const values: Record<string, string> = {};
        for (const k of SETTING_KEYS) if (typeof b[k] === "string") values[k] = str(b[k], 1500);
        if ("monthly_cap_usd" in values) {
          const v = Number(values.monthly_cap_usd.replace(/[$,\s]/g, ""));
          if (!Number.isFinite(v) || v < 1 || v > 1000) return json({ error: "The monthly cap should be a dollar amount between 1 and 1000." }, 400);
          values.monthly_cap_usd = String(Math.round(v));
        }
        if ("text_to" in values) values.text_to = phoneList(values.text_to).join(", ");
        if (values.auto_first_emails === "on") {
          const o = await board.outreach();
          if (!o.mailbox) return json({ error: "Connect Outlook first." }, 400);
          if (!o.auto_allowed_from || o.auto_allowed_from > new Date().toISOString())
            return json({ error: "Automatic sending opens two weeks after the first email goes out from Outlook, so the team sees how they land first." }, 400);
        }
        await board.saveSettings(values);
        return json({ settings: (await board.outreach()).settings });
      }
      case "/api/outreach/draft": {
        const project_id = str(b.project_id, 40);
        const contact = cleanContact(b.contact);
        if (!contact) return json({ error: "Pick who to write to." }, 400);
        const p = (await loadProject(req, env, project_id)) ?? (await board.leadAsProject(project_id));
        if (!p) return json({ error: "That lead isn't in today's list." }, 404);
        await board.checkBlocked(contact);
        await board.checkCap();
        const sender = await senderOf(board);
        const kind = await ownerKindOf(req, env, p as { id: string; keys?: string[] });
        const { draft, usd } = await writeOutreach(env.ANTHROPIC_API_KEY, p as never, contact, sender, new Date().toISOString().slice(0, 10), env.ANTHROPIC_API_BASE, kind);
        return json(await board.addPlan(String(p.id), contact, draft, usd, who));
      }
      case "/api/outreach/edit": {
        const id = Number(b.plan_id);
        const p = await board.plan(id);
        if (!p) return json({ error: "That plan is gone." }, 404);
        const contact = cleanContact(b.contact) ?? p.contact;
        const plays = Array.isArray(b.plays) ? b.plays.filter((x): x is string => ["email", "call", "text", "letter", "meeting"].includes(String(x))) : p.plays;
        return json(await board.editPlan(id, cleanEdited(b.draft, p.draft), plays, contact));
      }
      case "/api/outreach/approve":
        return json(await board.approve(Number(b.plan_id), await senderOf(board), who, { next_date: str(b.next_date, 10) || null, send: b.send === true, campaign: str(b.campaign, 20) || null }));
      case "/api/outreach/dnc/add":
        return json(await board.addDnc({ email: str(b.email, 200), name: str(b.name, 160), reason: str(b.reason, 300) }, who));
      case "/api/outreach/dnc/remove":
        if (who.role !== "owner") return json({ error: "Only the owner takes someone off the do-not-contact list." }, 403);
        return json(await board.removeDnc(Number(b.id)));
      case "/api/outreach/undo":
        return json(await board.undo(Number(b.message_id), who));
      case "/api/outreach/queue":
        return json(await board.queue(Number(b.message_id), who));
      case "/api/outreach/rewrite": {
        const how = str(b.how, 20);
        const e = (b.email ?? {}) as Record<string, unknown>;
        const email = { subject: str(e.subject, 160), body: str(e.body, 6000) };
        if (how === "both") {
          // The same person already heard from Waller about another job: one note about both instead of a second cold email.
          const o = (b.other ?? {}) as Record<string, unknown>;
          const other = str(o.name, 200);
          if (!other) return json({ error: "Which other job?" }, 400);
          const when = str(o.when, 40);
          return json(await board.rewrite(Number(b.plan_id), "both", email, who,
            `This person already heard from Waller${when ? ` on ${when}` : ""} about another project: "${other}". Rewrite the email as a short, friendly second note that mentions both projects together, without repeating the first email. Don't claim anything about the other project beyond its name. Keep it under 110 words.`));
        }
        if (!(how in REWRITES)) return json({ error: "Pick shorter, friendlier or direct." }, 400);
        return json(await board.rewrite(Number(b.plan_id), how as RewriteHow, email, who));
      }
      case "/api/outreach/step":
        return json(await board.doStep(Number(b.step_id), str(b.result, 30), str(b.note, 2000), who));
      case "/api/outreach/step/snooze":
        return json(await board.snoozeStep(Number(b.step_id), Number(b.days), who));
      case "/api/outreach/plan/next":
        return json(await board.planNext(Number(b.plan_id), str(b.action, 20), who));
      case "/api/outreach/test-text": {
        if (who.role !== "owner") return json({ error: "Only the owner sends test texts." }, 403);
        const r = await board.morning(true);
        return json({ ...r, note: r.text ? `Sent to ${r.sent} number${r.sent === 1 ? "" : "s"}.` : "Nothing to do today, so there was nothing to text." });
      }
      case "/api/outreach/sent":
        return json(await board.markSent(Number(b.message_id), await senderOf(board), who));
      case "/api/outreach/skip":
        return json(await board.skipMessage(Number(b.message_id), who));
      case "/api/outreach/message/now":
        return json(await board.sendEarly(Number(b.message_id)));
      case "/api/outreach/outcome": {
        const kind = str(b.kind, 40);
        if (!OUTCOMES.includes(kind)) return json({ error: "Unknown result." }, 400);
        return json(await board.outcome(Number(b.plan_id), kind, str(b.note, 2000), who));
      }
      case "/api/outreach/stop":
        return json(await board.stopPlan(Number(b.plan_id), who));
      case "/api/outreach/send":
        return json(await board.sendNow(Number(b.message_id), await senderOf(board), who));
      case "/api/outreach/weekly-preview":
        return json(await board.weeklyText());
      case "/api/outreach/sync":
        await board.tick();
        return json(await board.outreach());
      case "/api/outreach/answer":
        return json(await board.answer(Number(b.reply_id), (await senderOf(board)).name, who));
      case "/api/outreach/answer/send":
        return json(await board.sendAnswer(Number(b.reply_id), str(b.body, 6000), await senderOf(board), who));
      case "/api/outreach/reply/done":
        return json(await board.replyDone(Number(b.reply_id), who));
      case "/api/microsoft/disconnect":
        if (who.role !== "owner") return json({ error: "Only the owner connects or disconnects Outlook." }, 403);
        return json(await board.disconnect(who));
    }
  } catch (e) {
    return fail(e);
  }
  return json({ error: "Not found" }, 404);
}
