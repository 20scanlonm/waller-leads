/**
 * Outreach writing: for one lead and one contact, Claude writes every piece an outreach plan can use: the first
 * email, a follow-up, a last email, a call card, a short text for after a missed call, and a letter. It writes from
 * what the public records and the research say and the facts Waller has published about itself.
 * Nothing here sends anything; the Board decides what waits for a tap and what goes out.
 */

export type Contact = {
  name: string;
  title?: string | null;
  organization?: string | null;
  role?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  source_url?: string | null;
};

export type Draft = {
  email: { subject: string; body: string };
  follow_up: { subject: string; body: string };
  call: { opener: string; points: string[]; questions: string[]; voicemail: string; gatekeeper: string };
  letter: { body: string };
  angle: string;
  /** Two or three short facts the email states that a person should confirm before it goes out. */
  checks?: string[];
  /** The last email of a plan: a polite close. Missing on drafts written before plans had one. */
  closing?: { subject: string; body: string };
  /** Texts a person sends from their own phone. `after_call` goes out right after a call nobody picked up. */
  texts?: { after_call: string };
};

export type Sender = { name: string; title: string; phone: string; email: string; signature: string; postal?: string };

export const WALLER_POSTAL = "Waller Corporation, 2051 W. Chestnut St., Washington, PA 15301";

/** What Waller has published about itself (its website and its capability statement). Nothing else may be claimed. */
export const WALLER_FACTS = `Waller Corporation, 2051 W. Chestnut St., Washington, PA. A general contractor offering design-build, \
construction management and general construction across western Pennsylvania, northern West Virginia and eastern Ohio.
Work Waller lists on its own website and capability statement:
- Schools: Muse Elementary School for the Canon-McMillan School District; additions and renovations at Triadelphia Middle School; Coover Hall at California University of Pennsylvania.
- Public safety and civic: North Strabane Township fire station; Wheeling Police; Brooke County EMS; Pennsylvania Trolley Museum.
- Hospitality: Courtyard by Marriott, Morgantown.
- Childcare: La Petite Academy near Pittsburgh International Airport.
- Retail, banks and dealers: Huntington Bank branches in Seven Fields and Peters Township; Washington Hyundai; Panera.
- It has also worked for the University of Pittsburgh, UPMC, the Port Authority and Oglebay, and does interior renovations.`;

/** Which past jobs fit which kind of building, so the draft names the closest match. */
const NEAREST: Record<string, string> = {
  church: "Waller's school, childcare and civic buildings (no church is on its published list, so don't claim church work)",
  school: "Muse Elementary (Canon-McMillan) and the Triadelphia Middle School additions and renovations",
  college: "Coover Hall at California University of Pennsylvania",
  nonprofit: "the Pennsylvania Trolley Museum",
  medical: "work for UPMC",
  senior_living: "work for UPMC and the Courtyard by Marriott in Morgantown",
  office: "the Huntington Bank branches in Seven Fields and Peters Township",
  retail: "Panera and the Huntington Bank branches",
  restaurant: "Panera",
  auto_dealer: "Washington Hyundai",
  hotel: "the Courtyard by Marriott in Morgantown",
  government: "the North Strabane Township fire station and Wheeling Police",
  public_safety: "the North Strabane Township fire station, Wheeling Police and Brooke County EMS",
  recreation: "the Pennsylvania Trolley Museum",
};


export const SYSTEM = `You write first-touch outreach for Waller Corporation, a general contractor. The reader is the owner of a \
building project, or the person who decides for them, or their engineer or architect. Waller wants a conversation early, \
before the job goes out to bid, so Waller can help with budget and builder selection.

WHAT YOU MAY SAY ABOUT WALLER: only the facts below, word for word in substance. Never invent a project, a number, a \
client, an award, a price, a schedule promise or a certification.
${WALLER_FACTS}

WHAT YOU MAY SAY ABOUT THEM: only what the public record says (the meeting, the board, the date, what was proposed). \
Say it the way the record does. When the brief says there's no public record yet and gives "What Waller was told", use only \
that instead, and never say how Waller heard about the project or who told Waller. Never say how you found the person or their email. Never mention research, websites, \
bulletins, databases or Apollo. Never guess a budget, a size or a timeline the record doesn't give. Never congratulate.

STYLE: plain, warm, short, like a local builder writing to a neighbor. No em dashes or en dashes. No exclamation points. \
No buzzwords (synergy, solutions, leverage, partner with you, value-add, best-in-class, turnkey). One clear ask: a short \
call or a site walk. Always give them an easy out ("if you already have a builder, no problem").

THE ANGLE depends on the owner:
- A private owner (church, nonprofit, business, developer): offer an early budget check and a look at the plans before \
they pick a builder; mention design-build only as an option.
- A public owner (school district, township, county, authority): they must bid it publicly. The ask is to be added to the \
bidders list and to hear when it goes out, plus an offer to answer constructability questions. Never suggest skipping the bid.
- An engineer or architect: ask who the owner is talking to about construction and offer budget help on the project; \
never ask them to go around their client.

LENGTHS: email 60 to 110 words before the signature, subject 3 to 7 words, sentence case, no "quick question". Follow-up \
50 to 80 words, a new angle on the same project, sent a week later. Closing email 40 to 70 words, sent last if nobody \
has answered: say plainly that this is the last note, repeat the one offer, leave the door open, no guilt and no \
pressure. Letter 120 to 200 words, for mailing. Call opener 2 sentences. Voicemail 35 words or fewer. Gatekeeper line \
25 words or fewer. Text 30 words or fewer: someone at Waller sends it from their own phone right after a call nobody \
picked up. It starts "Hi <their first name>, this is {{me}} with Waller Corporation" (write {{me}} exactly like that; \
the app puts in the name of whoever sends it), then says they just tried calling and what about. No links, no offer, \
no "reply STOP".

Do not write a signature; the app adds it. Call save_outreach once.`;

export const TOOL = {
  name: "save_outreach",
  description: "Save the outreach pieces for this contact.",
  input_schema: {
    type: "object",
    properties: {
      angle: { type: "string", description: "One sentence: why this person, why now, what we ask for." },
      checks: {
        type: "array",
        items: { type: "string" },
        description: "2 or 3 short facts the first email states that the sender should confirm before sending, each under 12 words: the project detail it names, any date, and the Waller job it mentions. Example: 'Says the board reviewed the site plan on Nov 12'.",
      },
      email: { type: "object", properties: { subject: { type: "string" }, body: { type: "string" } }, required: ["subject", "body"] },
      follow_up: { type: "object", properties: { subject: { type: "string" }, body: { type: "string" } }, required: ["subject", "body"] },
      call: {
        type: "object",
        properties: {
          opener: { type: "string" },
          points: { type: "array", items: { type: "string" }, description: "2 to 4 things to say if they have a minute." },
          questions: { type: "array", items: { type: "string" }, description: "2 to 4 questions to ask." },
          voicemail: { type: "string" },
          gatekeeper: { type: "string" },
        },
        required: ["opener", "points", "questions", "voicemail", "gatekeeper"],
      },
      letter: { type: "object", properties: { body: { type: "string" } }, required: ["body"] },
      closing: { type: "object", description: "The last email, sent only if nobody has answered.", properties: { subject: { type: "string" }, body: { type: "string" } }, required: ["subject", "body"] },
      text: { type: "string", description: "The text for right after a missed call. 30 words or fewer. The sender's name is written as {{me}}." },
    },
    required: ["angle", "checks", "email", "follow_up", "call", "letter", "closing", "text"],
  },
};

type Project = Record<string, unknown> & { name: string; timeline?: Record<string, unknown>[] };

const PRIVATE_KINDS = new Set(["church", "nonprofit", "business", "person", "developer"]);

/** Public or private: the research's owner kind wins; a school or college alone could be either. */
export function ownerType(use: string, ownerKind: string | null): string {
  if (ownerKind === "government") return "public (must bid publicly)";
  if (ownerKind && PRIVATE_KINDS.has(ownerKind)) return `private (${ownerKind})`;
  if (use === "school" || use === "college") return "not sure: a public district must bid publicly, a private or church school need not. Write so it works either way and ask how they'll pick a builder";
  if (use === "government" || use === "public_safety" || use === "utility") return "probably public (must bid publicly)";
  return "probably private";
}

export function brief(p: Project, c: Contact, sender: Sender, today: string, ownerKind: string | null = null): string {
  const use = String(p.building_use ?? "unknown");
  const tl = [...(p.timeline ?? [])].sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? ""))).slice(0, 4);
  const lines = [
    `Today: ${today}`,
    `Project: ${p.name}`,
    `Where: ${[p.municipality, p.county && `${p.county} County`, p.state].filter(Boolean).join(", ")}`,
    `What: ${p.work_type ?? ""} ${use !== "unknown" ? `(${use})` : ""} ${p.size_text ? `· ${p.size_text}` : ""}`,
    `Owner type: ${ownerType(use, ownerKind)}`,
    p.next_date ? `Next meeting on record: ${p.next_date}` : "",
    ...(tl.length ? ["Public record (newest first):", ...tl.map((t) => `- ${t.date}: ${t.source}, ${t.doc_type}: ${t.action ?? ""}`)] : []),
    ...(p.manual_detail !== undefined
      ? ["No public record yet: Waller heard about this project directly.", `What Waller was told (use only this; never say who told Waller or how Waller heard): ${p.manual_detail || "only the project name and place above"}`]
      : []),
    "",
    `Writing to: ${c.name}${c.title ? `, ${c.title}` : ""}${c.organization ? `, ${c.organization}` : ""}${c.role ? ` (role on the project: ${c.role})` : ""}`,
    `Closest Waller work to mention: ${NEAREST[use] ?? "the schools, civic buildings and commercial work on Waller's list, whichever fits best"}`,
    `From: ${sender.name || "(the sender)"}${sender.title ? `, ${sender.title}` : ""}, Waller Corporation`,
  ];
  return lines.filter((x) => x !== "").join("\n");
}

const DASHES = /\s*[\u2013\u2014]\s*/g;
export function tidy(s: unknown, max = 4000): string {
  return String(s ?? "").replace(DASHES, ", ").replace(/!+/g, ".").replace(/[ \t]+\n/g, "\n").trim().slice(0, max);
}

export function cleanDraft(raw: Record<string, unknown>): Draft {
  const e = (raw.email ?? {}) as Record<string, unknown>;
  const f = (raw.follow_up ?? {}) as Record<string, unknown>;
  const c = (raw.call ?? {}) as Record<string, unknown>;
  const l = (raw.letter ?? {}) as Record<string, unknown>;
  const cl = (raw.closing ?? {}) as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? x.map((y) => tidy(y, 400)).filter(Boolean).slice(0, 5) : []);
  const draft: Draft = {
    angle: tidy(raw.angle, 400),
    email: { subject: tidy(e.subject, 120), body: tidy(e.body) },
    follow_up: { subject: tidy(f.subject, 120), body: tidy(f.body) },
    call: { opener: tidy(c.opener, 600), points: list(c.points), questions: list(c.questions), voicemail: tidy(c.voicemail, 600), gatekeeper: tidy(c.gatekeeper, 400) },
    letter: { body: tidy(l.body) },
    checks: list(raw.checks).slice(0, 3),
  };
  // The newer pieces are kept only when the writer supplied them; a plan falls back to plain stand-in words otherwise.
  if (tidy(cl.body)) draft.closing = { subject: tidy(cl.subject, 120), body: tidy(cl.body) };
  if (tidy(raw.text, 320)) draft.texts = { after_call: tidy(raw.text, 320) };
  return draft;
}

export const WRITER_MODEL = "claude-sonnet-5-5";
// Sonnet 5.5, dollars per million tokens (Anthropic's price list, Dec 2026).
const PRICE_IN = 2;
const PRICE_OUT = 10;
export const DRAFT_ESTIMATE_USD = 0.03;

/** One Claude call that must answer with the named tool. Retries when Claude is busy. */
async function callTool(key: string | undefined, base: string | undefined, body: Record<string, unknown>, toolName: string): Promise<{ input: Record<string, unknown>; usd: number }> {
  if (!key) throw new Error("Writing isn't switched on yet. The running app can't see a Claude key (ANTHROPIC_API_KEY). It has to be saved in the Worker's own Variables and Secrets in Cloudflare, not the box of the same name under Build. The steps are under Help, in Settings.");
  let wait = 3000;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${(base ?? "https://api.anthropic.com").replace(/\/$/, "")}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      await res.text().catch(() => "");
      await new Promise((r) => setTimeout(r, wait));
      wait *= 2;
      continue;
    }
    if (!res.ok) throw new Error(`Claude ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { content?: { type: string; name?: string; input?: Record<string, unknown> }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    const usd = ((data.usage?.input_tokens ?? 0) * PRICE_IN + (data.usage?.output_tokens ?? 0) * PRICE_OUT) / 1_000_000;
    const tool = data.content?.find((b) => b.type === "tool_use" && b.name === toolName);
    if (!tool?.input) throw new Error("Claude didn't return a draft. Try again.");
    return { input: tool.input, usd };
  }
  throw new Error("Claude is busy. Try again in a minute.");
}

export async function writeOutreach(key: string | undefined, p: Project, c: Contact, sender: Sender, today: string, base?: string, ownerKind: string | null = null): Promise<{ draft: Draft; usd: number }> {
  const { input, usd } = await callTool(key, base, {
    model: WRITER_MODEL,
    max_tokens: 3000,
    system: SYSTEM,
    tools: [TOOL],
    tool_choice: { type: "tool", name: "save_outreach" },
    messages: [{ role: "user", content: brief(p, c, sender, today, ownerKind) }],
  }, "save_outreach");
  return { draft: cleanDraft(input), usd };
}

export const REWRITES = {
  shorter: "Make it shorter: about 60 words before the signature. Keep the one project fact and the one ask.",
  friendlier: "Make it warmer and more neighborly, like a local builder writing to someone in town. Same facts, same ask, same length or shorter.",
  direct: "Make it more direct: lead with the ask in the first two sentences. Same facts, no pressure, keep the easy out.",
} as const;
export type RewriteHow = keyof typeof REWRITES;

const REWRITE_TOOL = {
  name: "save_email",
  description: "Save the rewritten first email.",
  input_schema: {
    type: "object",
    properties: {
      subject: { type: "string" },
      body: { type: "string" },
      checks: { type: "array", items: { type: "string" }, description: "2 or 3 short facts this email states that the sender should confirm, each under 12 words." },
    },
    required: ["subject", "body", "checks"],
  },
};

/** Rewrite the first email one way (shorter, friendlier, more direct), under the same rules as the first draft. */
export async function rewriteEmail(key: string | undefined, instruction: string, email: { subject: string; body: string }, base?: string): Promise<{ subject: string; body: string; checks: string[]; usd: number }> {
  const { input, usd } = await callTool(key, base, {
    model: WRITER_MODEL,
    max_tokens: 1200,
    system: SYSTEM.replace("Call save_outreach once.", "Call save_email once."),
    tools: [REWRITE_TOOL],
    tool_choice: { type: "tool", name: "save_email" },
    messages: [{ role: "user", content: `Here is a first email Waller is about to send.\n\nSubject: ${email.subject}\n\n${email.body}\n\n${instruction} Don't add any fact that isn't already in it. Don't write a signature.` }],
  }, "save_email");
  const list = Array.isArray(input.checks) ? input.checks.map((y) => tidy(y, 200)).filter(Boolean).slice(0, 3) : [];
  return { subject: tidy(input.subject, 120) || email.subject, body: tidy(input.body) || email.body, checks: list, usd };
}

/**
 * The email body with the signature, and (for outreach, not for answers to someone's reply) a short footer with
 * Waller's postal address and a plain way to opt out, which the federal email law (CAN-SPAM) asks for. A reply that
 * says "no thanks" puts the sender on the do-not-contact list automatically.
 */
export function signed(body: string, s: Sender, footer = true): string {
  const sig = s.signature?.trim() || [s.name, s.title, "Waller Corporation", s.phone, s.email].filter(Boolean).join("\n");
  const postal = (s.postal || "").split(/\n+/).map((x) => x.trim()).filter(Boolean).join(", ") || WALLER_POSTAL;
  const foot = footer ? `\n\n--\n${postal}\nIf you'd rather not hear from us, reply "no thanks" and we won't email you again.` : "";
  return `${body.trim()}\n\n${sig}${foot}`;
}

/** A reply that asks not to be contacted again. */
export const OPT_OUT = /\b(unsubscribe|remove me|take me off|stop (emailing|contacting|sending|writing)|do not (email|contact)|don'?t (email|contact)|no thanks|no thank you|not interested)\b/i;
