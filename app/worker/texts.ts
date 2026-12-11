/**
 * The morning text: one short message to Mr. Waller and whoever else the owner lists, on weekdays, only when there's
 * something to do. Sent through Twilio. Waller registers its number with US carriers once (A2P 10DLC, "Low-Volume
 * Standard" brand, since Waller has a tax ID); see docs/TEXTS.md.
 */

export type TwilioEnv = { TWILIO_ACCOUNT_SID?: string; TWILIO_AUTH_TOKEN?: string; TWILIO_FROM?: string; TWILIO_API_BASE?: string };

export const textsReady = (env: TwilioEnv) => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM);

/** "724-555-0100, (412) 555 0199" -> ["+17245550100", "+14125550199"]; anything that isn't a US number is dropped. */
export function phoneList(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? "").split(/[,;\n]+/)) {
    const d = part.replace(/\D/g, "");
    const n = d.length === 10 ? `+1${d}` : d.length === 11 && d.startsWith("1") ? `+${d}` : null;
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

export async function sendText(env: TwilioEnv, to: string, body: string): Promise<void> {
  if (!textsReady(env)) throw new Error("Texting isn't set up yet (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM).");
  const base = (env.TWILIO_API_BASE ?? "https://api.twilio.com").replace(/\/$/, "");
  const res = await fetch(`${base}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: "POST",
    headers: {
      authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ To: to, From: env.TWILIO_FROM!, Body: body }).toString(),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    let msg = t.slice(0, 200);
    try {
      msg = (JSON.parse(t) as { message?: string }).message ?? msg;
    } catch {}
    throw new Error(`Twilio ${res.status}: ${msg}`);
  }
}

export type MorningCounts = { newLeads: { name: string; what: string }[]; replies: number; emails: number; calls: number; texts?: number; letters: number; meetings: number; other: number };

/** The text itself, kept under two text segments (about 300 characters). Null when there's nothing to do. */
export function morningText(c: MorningCounts, appUrl: string | undefined): string | null {
  const bits: string[] = [];
  const n = (k: number, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : null);
  if (c.newLeads.length) {
    const top = c.newLeads[0];
    const more = c.newLeads.length - 1;
    bits.push(`${c.newLeads.length} new lead${c.newLeads.length === 1 ? "" : "s"}: ${top.name}${top.what ? ` (${top.what})` : ""}${more ? ` + ${more} more` : ""}`);
  }
  for (const x of [
    n(c.replies, "reply to read", "replies to read"),
    n(c.emails, "email ready to send", "emails ready to send"),
    n(c.calls, "call to make", "calls to make"),
    n(c.texts ?? 0, "text to send", "texts to send"),
    n(c.letters, "letter to mail", "letters to mail"),
    n(c.meetings, "public meeting this week", "public meetings this week"),
    n(c.other, "lead needs a next step", "leads need a next step"),
  ]) if (x) bits.push(x);
  if (!bits.length) return null;
  let text = `Waller Leads today: ${bits.join(". ")}.`;
  if (text.length > 240) text = text.slice(0, 237).replace(/\s+\S*$/, "") + "...";
  return appUrl ? `${text}\n${appUrl.replace(/\/$/, "")}/` : text;
}
