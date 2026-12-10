/** Plain-text email as MIME, and the small encoders it needs (from Dockline's shared/autopilot.ts). */
import { b64 } from "./microsoft";

export function encodeWord(s: string): string {
  const clean = s.replace(/[\r\n]+/g, " ");
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${b64(clean)}?=`;
}

const addr = (email: string, name?: string | null) =>
  name && name.trim() ? `${/[",<>@]/.test(name) ? `"${name.replace(/"/g, "'")}"` : encodeWord(name.trim())} <${email}>` : email;

/** A plain-text email as RFC 2822, its body base64 so any character survives; a follow-up names the message it answers. */
export function buildMime(m: { from: string; fromName?: string | null; to: string; toName?: string | null; subject: string; body: string; inReplyTo?: string | null }): string {
  const headers = [
    `From: ${addr(m.from, m.fromName)}`,
    `To: ${addr(m.to, m.toName)}`,
    `Subject: ${encodeWord(m.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  if (m.inReplyTo) headers.push(`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`);
  const body = (b64(m.body.replace(/\r?\n/g, "\r\n")).match(/.{1,76}/g) ?? []).join("\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

/** The address inside a From header ("Jane Doe <jane@x.com>" or "jane@x.com"), lowercased. */
export function emailOf(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /<([^>]+)>/.exec(header) ?? /([^\s<>"]+@[^\s<>"]+)/.exec(header);
  return m ? m[1].trim().toLowerCase() : null;
}

/** The new part of a reply: everything above the quoted original. */
export function newPart(text: string): string {
  const lines = text.replace(/\r/g, "").split("\n");
  const cut = lines.findIndex((l) => /^\s*(On .+wrote:|From: .+|-{2,}\s*Original Message|_{5,})\s*$/i.test(l) || /^\s*>/.test(l));
  return (cut > 0 ? lines.slice(0, cut) : lines).join("\n").trim().slice(0, 4000);
}
