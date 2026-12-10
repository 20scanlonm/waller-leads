/**
 * Outlook (Microsoft 365): Waller's mail runs on Microsoft 365. Connect one mailbox once (OAuth, offline access), then
 * send approved outreach from it and read the conversations it started for replies, through Microsoft Graph.
 * Copied from Dockline's worker/microsoft.ts.
 *
 * Needs MS_CLIENT_ID and MS_CLIENT_SECRET in Cloudflare, from an app registration in Microsoft Entra ID (platform "Web",
 * redirect URI https://<this app's host>/api/microsoft/callback), and MS_TENANT: Waller's directory (tenant) ID.
 * docs/MAILBOX.md walks through it. The refresh token is kept in the Board's storage; Microsoft hands back a new one now
 * and then, and the newest is the one kept.
 */
/** One message in a conversation, oldest first. */
export type MailMessage = { id: string; threadId: string; from: string; to: string; subject: string; date: string; rfc822: string | null; text: string; snippet: string; labels: string[] };

export type MicrosoftEnv = { MS_CLIENT_ID?: string; MS_CLIENT_SECRET?: string; MS_TENANT?: string };

export type MicrosoftAuth = { refresh_token: string; email: string; name: string | null; scopes: string; tenant: string; connected_at: string };

export class MicrosoftError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Send and read mail as the person who connects, and stay connected (offline_access). Mail.ReadWrite is for the draft each send starts as. */
export const MS_SCOPES = ["openid", "email", "profile", "offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send"];

let GRAPH = "https://graph.microsoft.com/v1.0";
let LOGIN = "https://login.microsoftonline.com";
const login = (tenant: string) => `${LOGIN}/${encodeURIComponent(tenant)}/oauth2/v2.0`;

/** For local testing only: point Graph and the sign-in at a stand-in server. */
export function msBases(env: { MS_GRAPH_BASE?: string; MS_LOGIN_BASE?: string }) {
  if (env.MS_GRAPH_BASE) GRAPH = env.MS_GRAPH_BASE.replace(/\/$/, "");
  if (env.MS_LOGIN_BASE) LOGIN = env.MS_LOGIN_BASE.replace(/\/$/, "");
}

export const microsoftReady = (env: MicrosoftEnv) => !!(env.MS_CLIENT_ID && env.MS_CLIENT_SECRET);
export const tenantOf = (env: MicrosoftEnv) => (env.MS_TENANT ?? "").trim() || "organizations";

/** Where to send the rep to connect a Microsoft 365 mailbox. */
export function msAuthUrl(env: MicrosoftEnv, redirectUri: string, state: string): string {
  if (!microsoftReady(env)) throw new MicrosoftError(503, "Outlook isn't set up in Cloudflare yet (MS_CLIENT_ID and MS_CLIENT_SECRET). See docs/MAILBOX.md.");
  const q = new URLSearchParams({
    client_id: env.MS_CLIENT_ID!,
    response_type: "code",
    redirect_uri: redirectUri,
    response_mode: "query",
    scope: MS_SCOPES.join(" "),
    state,
    prompt: "select_account",
  });
  return `${login(tenantOf(env))}/authorize?${q.toString()}`;
}

type TokenReply = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string; error_codes?: number[] };

async function token(env: MicrosoftEnv, form: Record<string, string>): Promise<{ ok: boolean; data: TokenReply }> {
  const res = await fetch(`${login(tenantOf(env))}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.MS_CLIENT_ID ?? "", client_secret: env.MS_CLIENT_SECRET ?? "", scope: MS_SCOPES.join(" "), ...form }).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as TokenReply;
  return { ok: res.ok && !!data.access_token, data };
}

/** Microsoft's first line of an error, without the trace and correlation ids it appends. */
const firstLine = (d: TokenReply) => (d.error_description ?? d.error ?? "no reason given").split(/\r?\n/)[0].replace(/\s*Trace ID:.*$/i, "").slice(0, 220);

/** Access tokens by mailbox, while this instance lives. */
const tokens = new Map<string, { token: string; exp: number }>();

/** Swap the code Microsoft sent back for a refresh token, and ask Graph whose mailbox it is. */
export async function msExchangeCode(env: MicrosoftEnv, code: string, redirectUri: string): Promise<MicrosoftAuth> {
  const { ok, data } = await token(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
  if (!ok) throw new MicrosoftError(502, `Microsoft didn't connect: ${firstLine(data)}`);
  if (!data.refresh_token) throw new MicrosoftError(502, "Microsoft sent no refresh token. The app registration needs the offline_access permission.");
  const res = await fetch(`${GRAPH}/me?$select=displayName,mail,userPrincipalName`, { headers: { authorization: `Bearer ${data.access_token}`, accept: "application/json" } });
  const me = (await res.json().catch(() => ({}))) as { displayName?: string; mail?: string | null; userPrincipalName?: string };
  const email = (me.mail || me.userPrincipalName || "").toLowerCase();
  if (!res.ok || !email.includes("@")) throw new MicrosoftError(502, "Microsoft didn't say which mailbox this is.");
  tokens.set(email, { token: data.access_token!, exp: Date.now() + (data.expires_in ?? 3600) * 1000 });
  return { refresh_token: data.refresh_token, email, name: me.displayName ?? null, scopes: data.scope ?? MS_SCOPES.join(" "), tenant: tenantOf(env), connected_at: new Date().toISOString() };
}

/** A fresh access token; when Microsoft hands back a new refresh token with it, keep saves it. */
export async function msAccessToken(env: MicrosoftEnv, auth: MicrosoftAuth, keep: (a: MicrosoftAuth) => void): Promise<string> {
  const hit = tokens.get(auth.email);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  if (!microsoftReady(env)) throw new MicrosoftError(503, "Outlook isn't set up in Cloudflare (MS_CLIENT_ID and MS_CLIENT_SECRET).");
  const { ok, data } = await token(env, { grant_type: "refresh_token", refresh_token: auth.refresh_token });
  if (!ok) {
    const ended = data.error === "invalid_grant" || data.error === "interaction_required";
    throw new MicrosoftError(ended ? 401 : 502, ended ? "Outlook's access has ended. Connect Outlook again under How it works." : `Microsoft refused a token: ${firstLine(data)}`);
  }
  if (data.refresh_token && data.refresh_token !== auth.refresh_token) keep({ ...auth, refresh_token: data.refresh_token });
  tokens.set(auth.email, { token: data.access_token!, exp: Date.now() + (data.expires_in ?? 3600) * 1000 });
  return data.access_token!;
}

/** One Graph call. Ids are asked for as immutable, so a message keeps its id when it moves from Drafts to Sent Items. */
async function graph<T>(env: MicrosoftEnv, auth: MicrosoftAuth, keep: (a: MicrosoftAuth) => void, path: string, init: RequestInit = {}, prefer?: string): Promise<T> {
  const t = await msAccessToken(env, auth, keep);
  const res = await fetch(`${GRAPH}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${t}`, accept: "application/json", prefer: ['IdType="ImmutableId"', prefer].filter(Boolean).join(", ") },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 401) tokens.delete(auth.email);
    const msg = (data as { error?: { message?: string } } | null)?.error?.message ?? `${res.status}`;
    throw new MicrosoftError(res.status === 401 ? 401 : res.status === 429 || res.status >= 500 ? 503 : 502, `Outlook said: ${msg}`);
  }
  return data as T;
}

/** Base64 of the UTF-8 bytes, the way Graph takes a MIME message. */
export function b64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Send a MIME message from the mailbox. It's saved as a draft first, so its id, its conversation and its Message-ID
 * come back (Graph's one-step send returns nothing), then sent. The MIME's In-Reply-To keeps a follow-up in the thread.
 */
export async function msSendMime(env: MicrosoftEnv, auth: MicrosoftAuth, keep: (a: MicrosoftAuth) => void, mime: string): Promise<{ id: string; threadId: string; rfc822: string | null }> {
  const draft = await graph<{ id: string; conversationId: string; internetMessageId?: string | null }>(env, auth, keep, "/me/messages", { method: "POST", headers: { "content-type": "text/plain" }, body: b64(mime) });
  if (!draft?.id) throw new MicrosoftError(502, "Outlook didn't save the email.");
  await graph<null>(env, auth, keep, `/me/messages/${encodeURIComponent(draft.id)}/send`, { method: "POST" });
  return { id: draft.id, threadId: draft.conversationId, rfc822: draft.internetMessageId ?? null };
}

type GraphAddress = { emailAddress?: { name?: string; address?: string } };
type GraphMessage = {
  id: string;
  conversationId: string;
  internetMessageId?: string | null;
  subject?: string | null;
  from?: GraphAddress | null;
  toRecipients?: GraphAddress[];
  receivedDateTime?: string | null;
  sentDateTime?: string | null;
  body?: { contentType?: string; content?: string } | null;
  bodyPreview?: string | null;
  isDraft?: boolean;
};

const addr = (a: GraphAddress | null | undefined) => {
  const e = a?.emailAddress;
  if (!e?.address) return "";
  return e.name && e.name !== e.address ? `${e.name} <${e.address}>` : e.address;
};

/** Every message in a conversation, oldest first, in the shape the reply sorter reads (the same as Gmail's thread). */
export async function msThread(env: MicrosoftEnv, auth: MicrosoftAuth, keep: (a: MicrosoftAuth) => void, conversationId: string): Promise<MailMessage[]> {
  const q = new URLSearchParams({
    $filter: `conversationId eq '${conversationId.replace(/'/g, "''")}'`,
    $select: "id,conversationId,internetMessageId,subject,from,toRecipients,receivedDateTime,sentDateTime,body,bodyPreview,isDraft",
    $top: "50",
  });
  // no $orderby: Graph refuses a filter on conversationId sorted by date; sorted here instead
  const r = await graph<{ value?: GraphMessage[] }>(env, auth, keep, `/me/messages?${q.toString()}`, {}, 'outlook.body-content-type="text"');
  return (r?.value ?? [])
    .filter((m) => !m.isDraft)
    .map((m) => ({
      id: m.id,
      threadId: m.conversationId,
      from: addr(m.from),
      to: (m.toRecipients ?? []).map(addr).filter(Boolean).join(", "),
      subject: m.subject ?? "",
      date: m.receivedDateTime ?? m.sentDateTime ?? new Date(0).toISOString(),
      rfc822: m.internetMessageId ?? null,
      text: m.body?.content ?? "",
      snippet: m.bodyPreview ?? "",
      labels: [],
    }))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}
