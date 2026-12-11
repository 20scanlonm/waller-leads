/**
 * Replies: sort each reply into a bucket (Claude Haiku, a fraction of a cent), and, when someone asks, draft an answer
 * (Claude Sonnet, about 2 cents) that a person reads and sends with one tap. Nothing here sends anything.
 */
import { WALLER_FACTS } from "./outreach";

export const REPLY_KINDS = ["interested", "not_now", "wrong_person", "not_interested", "out_of_office", "bounce", "other"] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];

export const REPLY_LABEL: Record<ReplyKind, string> = {
  interested: "Interested",
  not_now: "Not now",
  wrong_person: "Pointed to someone else",
  not_interested: "Not interested",
  out_of_office: "Out of office",
  bounce: "Bounced",
  other: "Other",
};

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
const PRICES: Record<string, [number, number]> = { [HAIKU]: [0.1, 0.5], [SONNET]: [2, 10] };
export const ANSWER_ESTIMATE_USD = 0.02;

type Call = { key?: string; base?: string };

async function claude(c: Call, model: string, system: string, user: string, tool: Record<string, unknown>): Promise<{ input: Record<string, unknown>; usd: number }> {
  if (!c.key) throw new Error("Writing isn't switched on yet. The running app can't see a Claude key (ANTHROPIC_API_KEY). It has to be saved in the Worker's own Variables and Secrets in Cloudflare, not the box of the same name under Build. The steps are under Help, in Settings.");
  let wait = 3000;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${(c.base ?? "https://api.anthropic.com").replace(/\/$/, "")}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": c.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 1500, system, tools: [tool], tool_choice: { type: "tool", name: tool.name }, messages: [{ role: "user", content: user }] }),
    });
    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      await res.text().catch(() => "");
      await new Promise((r) => setTimeout(r, wait));
      wait *= 2;
      continue;
    }
    if (!res.ok) throw new Error(`Claude ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { content?: { type: string; input?: Record<string, unknown> }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    const [pin, pout] = PRICES[model];
    const usd = ((data.usage?.input_tokens ?? 0) * pin + (data.usage?.output_tokens ?? 0) * pout) / 1_000_000;
    const t = data.content?.find((b) => b.type === "tool_use");
    if (!t?.input) throw new Error("Claude didn't answer. Try again.");
    return { input: t.input, usd };
  }
  throw new Error("Claude is busy. Try again in a minute.");
}

const SORT_TOOL = {
  name: "sort_reply",
  description: "Sort the reply.",
  input_schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: REPLY_KINDS },
      summary: { type: "string", description: "One plain sentence: what they said." },
      refer_to: { type: ["string", "null"], description: "If they named someone else to talk to: the name and email or phone as written." },
      when: { type: ["string", "null"], description: "If they said when to come back (a month, a season, a date): as written." },
    },
    required: ["kind", "summary"],
  },
};

export async function sortReply(c: Call, sentSubject: string, replyText: string): Promise<{ kind: ReplyKind; summary: string; refer_to: string | null; when: string | null; usd: number }> {
  const { input, usd } = await claude(
    c,
    HAIKU,
    "You sort replies to a general contractor's first email about a building project. Read only the new part of the reply. Bounce: an automatic delivery failure. Out of office: an automatic away message. Wrong person: they point to someone else. Not now: maybe later. Not interested: no, or a builder is already picked. Interested: they want to talk, meet, or send plans.",
    `Our email's subject: ${sentSubject}\n\nTheir reply:\n${replyText.slice(0, 4000)}`,
    SORT_TOOL,
  );
  const kind = REPLY_KINDS.includes(input.kind as ReplyKind) ? (input.kind as ReplyKind) : "other";
  const s = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim().slice(0, 400) : null);
  return { kind, summary: s(input.summary) ?? "", refer_to: s(input.refer_to), when: s(input.when), usd };
}

const ANSWER_TOOL = {
  name: "save_answer",
  description: "Save the answer email.",
  input_schema: { type: "object", properties: { body: { type: "string" } }, required: ["body"] },
};

export async function draftAnswer(c: Call, ctx: { project: string; sentBody: string; replyText: string; senderName: string }): Promise<{ body: string; usd: number }> {
  const { input, usd } = await claude(
    c,
    SONNET,
    `You write a short answer to a reply, for ${ctx.senderName || "the sender"} at Waller Corporation, a general contractor. Answer what they asked, and propose one concrete next step (a call at a time they choose, a site walk, or them sending the plans). Plain and warm, 40 to 100 words, no em dashes, no exclamation points, no signature (the app adds it). Say nothing about Waller beyond these facts:\n${WALLER_FACTS}\nNever quote a price, a schedule or a promise.`,
    `Project: ${ctx.project}\n\nWhat we sent:\n${ctx.sentBody.slice(0, 3000)}\n\nTheir reply:\n${ctx.replyText.slice(0, 4000)}`,
    ANSWER_TOOL,
  );
  return { body: String(input.body ?? "").replace(/\s*[–—]\s*/g, ", ").replace(/!+/g, ".").trim().slice(0, 4000), usd };
}
