// Waller Leads Worker.
// Every request passes the sign-in check before any page, data file or API answer is served.
// Team marks on leads ("Waller already knew", "Not for us", "Watching", notes) live in one Durable Object (SQLite).
import { DurableObject } from "cloudflare:workers";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { ApolloError, bareDomain, findEmail, splitName, type Found } from "./apollo";
import { DRAFT_ESTIMATE_USD, signed, writeOutreach, type Contact, type Draft, type Sender } from "./outreach";

interface Env {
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

const MARK_KINDS = ["knew", "not_for_us", "watching", "note"] as const;
type MarkKind = (typeof MARK_KINDS)[number];
const KNEW_HOW = ["New to us", "ConstructConnect", "Builders Exchange", "Dodge", "Word of mouth", "Already bidding", "Other"];
const NOT_FOR_US_WHY = ["Too small", "Too far", "Wrong kind of work", "Builder already picked", "Already over", "Other"];

export function cleanMark(body: unknown): { project_id: string; kind: MarkKind; value: string; detail: string; also_ids: string[] } | string {
  if (!body || typeof body !== "object") return "Send a JSON object.";
  const b = body as Record<string, unknown>;
  const project_id = typeof b.project_id === "string" ? b.project_id.trim() : "";
  if (!/^[a-z0-9]{6,40}$/i.test(project_id)) return "project_id is missing or malformed.";
  const kind = b.kind as MarkKind;
  if (!MARK_KINDS.includes(kind)) return `kind must be one of ${MARK_KINDS.join(", ")}.`;
  const value = typeof b.value === "string" ? b.value.trim().slice(0, 60) : "";
  const detail = typeof b.detail === "string" ? b.detail.trim().slice(0, 2000) : "";
  if (kind === "knew" && value && !KNEW_HOW.includes(value)) return `How Waller knew must be one of ${KNEW_HOW.join(", ")}.`;
  if (kind === "not_for_us" && value && !NOT_FOR_US_WHY.includes(value)) return `Why must be one of ${NOT_FOR_US_WHY.join(", ")}.`;
  if (kind === "note" && !detail) return "A note needs some text.";
  const also_ids = Array.isArray(b.also_ids)
    ? b.also_ids.filter((x): x is string => typeof x === "string" && /^[a-z0-9]{6,40}$/i.test(x)).slice(0, 200)
    : [];
  return { project_id, kind, value, detail, also_ids };
}

const OUTCOMES = ["replied_interested", "replied_not_now", "wrong_person", "not_interested", "no_answer", "left_voicemail", "talked", "meeting_set", "letter_mailed", "went_to_meeting", "bid_invite", "bid_submitted", "won", "lost"];
const STOPS_FOLLOW_UP = new Set(["replied_interested", "replied_not_now", "wrong_person", "not_interested", "talked", "meeting_set", "bid_invite"]);

export type Lookup = { key: string; project_id: string; asked_name: string; asked_org: string; found: Found | null; by_name: string; at: string };

export class Board extends DurableObject<Env> {
  sql: SqlStorage;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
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

  ensureOutreach() {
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
    return { plans, messages, events, settings: this.settings() };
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
      ? { id: Number(r.id), project_id: String(r.project_id), status: String(r.status), contact: JSON.parse(String(r.contact)) as Contact, draft: JSON.parse(String(r.draft)) as Draft, plays: JSON.parse(String(r.plays)) as string[] }
      : null;
  }

  editPlan(id: number, draft: Draft, plays: string[], contact: Contact) {
    const p = this.plan(id);
    if (!p) throw new Error("That plan is gone.");
    if (p.status !== "draft") throw new Error("This plan is already approved. Stop it and make a new one to change it.");
    this.sql.exec(`UPDATE plans SET draft = ?, plays = ?, contact = ? WHERE id = ?`, JSON.stringify(draft), JSON.stringify(plays), JSON.stringify(contact), id);
    return this.outreach();
  }

  approve(id: number, sender: Sender, who: Person) {
    const p = this.plan(id);
    if (!p) throw new Error("That plan is gone.");
    if (p.status !== "draft") return this.outreach();
    const at = new Date().toISOString();
    this.sql.exec(`UPDATE plans SET status = 'active', approved_by = ?, approved_at = ? WHERE id = ?`, who.name, at, id);
    if (p.plays.includes("email") && p.contact.email) {
      // The first email waits for one tap (the first two weeks, and always until the mailbox is connected).
      this.sql.exec(`INSERT INTO messages (plan_id, project_id, kind, to_email, subject, body, status, due_at) VALUES (?, ?, 'first', ?, ?, ?, 'waiting', ?)`,
        id, p.project_id, p.contact.email, p.draft.email.subject, signed(p.draft.email.body, sender), at);
    }
    this.event(id, String(p.project_id), "approved", `Plan for ${p.contact.name}: ${p.plays.join(", ") || "nothing yet"}`, who);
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
    if (m.kind === "first") {
      const p = this.plan(Number(m.plan_id));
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
    return this.outreach();
  }

  outcome(plan_id: number, kind: string, note: string, who: Person) {
    const p = this.plan(plan_id);
    if (!p) throw new Error("That plan is gone.");
    this.event(plan_id, String(p.project_id), kind, note, who);
    // Any answer from a real person stops the automatic follow-up: a person replies from here on.
    if (STOPS_FOLLOW_UP.has(kind)) {
      this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE plan_id = ? AND status IN ('scheduled', 'waiting') AND kind = 'follow_up'`, plan_id);
    }
    if (kind === "not_interested" || kind === "wrong_person") this.sql.exec(`UPDATE plans SET status = 'done' WHERE id = ?`, plan_id);
    return this.outreach();
  }

  stopPlan(plan_id: number, who: Person) {
    const p = this.plan(plan_id);
    if (!p) throw new Error("That plan is gone.");
    this.sql.exec(`UPDATE plans SET status = 'stopped' WHERE id = ?`, plan_id);
    this.sql.exec(`UPDATE messages SET status = 'skipped' WHERE plan_id = ? AND status IN ('scheduled', 'waiting')`, plan_id);
    this.event(plan_id, String(p.project_id), "stopped", `Plan for ${p.contact.name} stopped`, who);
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
    return this.sql.exec(`SELECT id, project_id, kind, value, detail, by_name, at FROM marks WHERE removed = 0 ORDER BY id`).toArray();
  }

  add(m: { project_id: string; kind: string; value: string; detail: string; also_ids: string[] }, who: Person) {
    // "knew", "not_for_us" and "watching" are one-per-project switches: a new one replaces the old one.
    // also_ids: older ids the same project had, so a switch set under an old id is replaced too.
    if (m.kind !== "note") {
      for (const pid of [m.project_id, ...m.also_ids]) {
        this.sql.exec(`UPDATE marks SET removed = 1 WHERE project_id = ? AND kind = ? AND removed = 0`, pid, m.kind);
      }
    }
    const at = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO marks (project_id, kind, value, detail, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      m.project_id, m.kind, m.value, m.detail, who.email, who.name, at,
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
  async fetch(req: Request, env: Env): Promise<Response> {
    const email = await signedInEmail(req, env);
    if (!email) return new Response("Sign-in required. Turn on Cloudflare Access for this Worker.", { status: 401 });
    const who = whoIs(email, env);
    if (!who) return new Response(`${email} doesn't have a login yet. Ask the owner to add you.`, { status: 403 });

    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);

    const board = env.BOARD.get(env.BOARD.idFromName("waller"));

    if (url.pathname === "/api/me") {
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
    if (url.pathname.startsWith("/api/outreach") || url.pathname === "/api/settings") {
      return outreachApi(req, url, env, board, who);
    }
    if (url.pathname === "/api/spend" && req.method === "GET") {
      return json({ spend: await board.spendLog() });
    }
    return json({ error: "Not found" }, 404);
  },
};

const str = (x: unknown, max = 400) => (typeof x === "string" ? x.trim().slice(0, max) : "");
const SETTING_KEYS = ["sender_name", "sender_title", "sender_phone", "sender_email", "signature", "letter_return_address", "auto_first_emails"];

async function senderOf(board: DurableObjectStub<Board>): Promise<Sender> {
  const s = await board.settings();
  return { name: s.sender_name ?? "", title: s.sender_title ?? "", phone: s.sender_phone ?? "", email: s.sender_email ?? "", signature: s.signature ?? "" };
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
    return json({ ...(await board.outreach()), mailbox_connected: false, draft_estimate_usd: DRAFT_ESTIMATE_USD, writer_ready: !!env.ANTHROPIC_API_KEY });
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
        return json({ settings: await board.saveSettings(values) });
      }
      case "/api/outreach/draft": {
        const project_id = str(b.project_id, 40);
        const contact = cleanContact(b.contact);
        if (!contact) return json({ error: "Pick who to write to." }, 400);
        const p = await loadProject(req, env, project_id);
        if (!p) return json({ error: "That lead isn't in today's list." }, 404);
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
        const plays = Array.isArray(b.plays) ? b.plays.filter((x): x is string => ["email", "call", "letter", "meeting"].includes(String(x))) : p.plays;
        return json(await board.editPlan(id, cleanEdited(b.draft, p.draft), plays, contact));
      }
      case "/api/outreach/approve":
        return json(await board.approve(Number(b.plan_id), await senderOf(board), who));
      case "/api/outreach/sent":
        return json(await board.markSent(Number(b.message_id), await senderOf(board), who));
      case "/api/outreach/skip":
        return json(await board.skipMessage(Number(b.message_id), who));
      case "/api/outreach/outcome": {
        const kind = str(b.kind, 40);
        if (!OUTCOMES.includes(kind)) return json({ error: "Unknown result." }, 400);
        return json(await board.outcome(Number(b.plan_id), kind, str(b.note, 2000), who));
      }
      case "/api/outreach/stop":
        return json(await board.stopPlan(Number(b.plan_id), who));
    }
  } catch (e) {
    return fail(e);
  }
  return json({ error: "Not found" }, 404);
}
