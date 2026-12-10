/**
 * Apollo, for the email of a person the research step already named (Apollo's People Enrichment, /people/match).
 * One lookup costs one Apollo credit; the app asks before spending it. Phone numbers come later: Apollo sends those
 * to a webhook, which needs a path let through Cloudflare Access first.
 *
 * Needs APOLLO_API_KEY in the Worker's secrets (a master key).
 */
export type ApolloEnv = { APOLLO_API_KEY?: string; APOLLO_API_BASE?: string };

export class ApolloError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Found = {
  name: string;
  title: string | null;
  organization: string | null;
  email: string | null;
  email_status: string | null;
  linkedin_url: string | null;
  city: string | null;
};

export type Ask = { first: string; last: string | null; domain: string | null; organization: string | null };

/** "acme.com" from "https://www.acme.com/about". */
export function bareDomain(d: string | null | undefined): string | null {
  return d?.toLowerCase().trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#:].*$/, "") || null;
}

/** "Rev. Charles Bober" -> Charles / Bober; "Joan Tosto" -> Joan / Tosto. */
export function splitName(full: string): { first: string; last: string | null } {
  const words = full
    .replace(/\(.*?\)/g, " ")
    .replace(/\b(rev|fr|father|mr|mrs|ms|dr|msgr|pastor|sister|sr|deacon|hon)\.?\s+/gi, " ")
    .replace(/,?\s+(jr|sr|ii|iii|iv|p\.?e\.?|esq|ra|aia)\.?$/i, "")
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return { first: full.trim(), last: null };
  const last = words.length > 1 ? words[words.length - 1] : null;
  return { first: words[0], last };
}

const letters = (x: string | null | undefined) => (x ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "");

/** Apollo sometimes matches the wrong person; this keeps only an answer with the same last name. */
export function sameLast(asked: Ask, gotLast: string | null): boolean {
  return !asked.last || !gotLast || letters(asked.last) === letters(gotLast);
}

export async function findEmail(env: ApolloEnv, ask: Ask): Promise<Found | null> {
  if (!env.APOLLO_API_KEY) throw new ApolloError(503, "The Apollo key isn't in Cloudflare yet (APOLLO_API_KEY).");
  const base = (env.APOLLO_API_BASE ?? "https://api.apollo.io/api/v1").replace(/\/$/, "");
  const body: Record<string, unknown> = {
    first_name: ask.first,
    ...(ask.last ? { last_name: ask.last } : {}),
    ...(ask.domain ? { domain: ask.domain } : {}),
    ...(ask.organization ? { organization_name: ask.organization } : {}),
    reveal_personal_emails: false,
  };
  let wait = 2000;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${base}/people/match`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "cache-control": "no-cache", "x-api-key": env.APOLLO_API_KEY },
      body: JSON.stringify(body),
    });
    if (res.status === 429 || res.status >= 500) {
      await res.text().catch(() => "");
      await new Promise((r) => setTimeout(r, wait));
      wait *= 2;
      continue;
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new ApolloError(res.status, `Apollo refused the key (${res.status}). It needs to be a master key.`);
    if (!res.ok) throw new ApolloError(res.status, `Apollo ${res.status}: ${text.slice(0, 200)}`);
    const data = JSON.parse(text) as { person?: Record<string, unknown> | null };
    const p = data.person;
    if (!p) return null;
    const last = typeof p.last_name === "string" ? p.last_name : null;
    if (!sameLast(ask, last)) return null;
    const org = (p.organization ?? {}) as Record<string, unknown>;
    const email = typeof p.email === "string" && !/email_not_unlocked|@domain\.com$/.test(p.email) ? p.email : null;
    return {
      name: [p.first_name, last].filter(Boolean).join(" "),
      title: typeof p.title === "string" ? p.title : null,
      organization: typeof org.name === "string" ? org.name : null,
      email,
      email_status: typeof p.email_status === "string" ? p.email_status : null,
      linkedin_url: typeof p.linkedin_url === "string" ? p.linkedin_url : null,
      city: typeof p.city === "string" ? p.city : null,
    };
  }
  throw new ApolloError(429, "Apollo is busy. Try again in a minute.");
}
