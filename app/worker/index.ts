// Waller Leads Worker.
// Every request passes the sign-in check before any page, data file or API answer is served.
// Team marks on leads ("Waller already knew", "Not for us", "Watching", notes) live in one Durable Object (SQLite).
import { DurableObject } from "cloudflare:workers";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { ApolloError, bareDomain, findEmail, splitName, type Found } from "./apollo";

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
    if (url.pathname === "/api/spend" && req.method === "GET") {
      return json({ spend: await board.spendLog() });
    }
    return json({ error: "Not found" }, 404);
  },
};
