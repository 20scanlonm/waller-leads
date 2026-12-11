/**
 * Outreach plans: what happens, in what order, once someone decides to go after a lead.
 *
 * A plan is a short list of steps (an email, a call, a text, a letter). Each step has the day it falls on, counted
 * from the day the plan starts. When a plan runs, each step waits that many days after the one before it is done,
 * so nothing piles up when a step is done late. A plan stops by itself as soon as the person answers.
 *
 * One list, used by the server (which makes the steps) and by the pages (which show them). To change a plan or add
 * one, edit PLANS below; nothing else needs to change.
 *
 * Texts are never sent by the app. A text step writes the words and opens the person's own Messages app, because
 * US carriers and the federal texting law expect the receiver's OK before a business texts them automatically.
 */

/**
 * @typedef {{ kind: string, piece?: string, day: number, unless?: string }} PlanStep  one step as a plan lists it
 * @typedef {{ id: string, name: string, blurb: string, steps: PlanStep[] }} Plan
 * @typedef {{ kind: string, piece: string, wait: number }} Step  one step as it runs for a person
 * @typedef {{ name?: string | null, email?: string | null, phone?: string | null, address?: string | null }} Reach
 */

/** @type {Plan[]} */
export const PLANS = [
  {
    id: "standard",
    name: "Email first",
    blurb: "The usual way in: an email, a call, a second email, one more call, then a last email. About three weeks.",
    steps: [
      { kind: "email", piece: "email", day: 0 },
      { kind: "call", day: 3 },
      { kind: "text", piece: "after_call", day: 3 },
      { kind: "email", piece: "follow_up", day: 7 },
      { kind: "call", day: 11 },
      { kind: "email", piece: "closing", day: 18 },
    ],
  },
  {
    id: "phone",
    name: "Call first",
    blurb: "Start on the phone, then put it in writing. For when there's no email address, or a call is the better way in.",
    steps: [
      { kind: "call", day: 0 },
      { kind: "text", piece: "after_call", day: 0 },
      { kind: "email", piece: "email", day: 1 },
      { kind: "letter", day: 1, unless: "email" },
      { kind: "call", day: 5 },
      { kind: "email", piece: "follow_up", day: 9 },
      { kind: "call", day: 14 },
    ],
  },
  {
    id: "light",
    name: "Light touch",
    blurb: "One email, one call, one follow-up. For an architect or engineer, or anyone you don't want to press.",
    steps: [
      { kind: "email", piece: "email", day: 0 },
      { kind: "call", day: 5 },
      { kind: "email", piece: "follow_up", day: 12 },
    ],
  },
  {
    id: "mail",
    name: "Letter first",
    blurb: "A mailed letter, then a call a week later. For when all there is to go on is a mailing address.",
    steps: [
      { kind: "letter", day: 0 },
      { kind: "call", day: 7 },
      { kind: "text", piece: "after_call", day: 7 },
      { kind: "call", day: 14 },
    ],
  },
];

/** @param {string | null | undefined} id @returns {Plan | null} */
export const planById = (id) => PLANS.find((p) => p.id === id) || null;

/** An office line with an extension can't get a text. @param {string | null | undefined} phone */
export const hasExtension = (phone) => /(?:\bx|\bext\.?|×)\s*\d+\s*$/i.test(String(phone || "").trim());

/**
 * What can be done with this person, going by what's known about how to reach them.
 * @param {Reach | null | undefined} contact
 * @returns {Record<string, boolean>}
 */
export function canDo(contact) {
  /** @type {Reach} */
  const c = contact || {};
  return { email: !!c.email, call: !!c.phone, text: !!c.phone && !hasExtension(c.phone), letter: !!c.address };
}

/**
 * The steps of a plan that fit this person, in order. A step that can't be done (a call with no number) is left
 * out, and the days it would have taken are kept, so the steps after it still fall where the plan puts them.
 * Each step comes back with `wait`: how many days after the step before it.
 * @param {Plan | null} plan
 * @param {Reach | null | undefined} contact
 * @returns {Step[]}
 */
export function stepsFor(plan, contact) {
  if (!plan) return [];
  const can = canDo(contact);
  const has = /** @type {Record<string, unknown>} */ (contact || {});
  const kept = plan.steps.filter((s) => can[s.kind] && !(s.unless && has[s.unless]));
  let prev = kept.length ? kept[0].day : 0;
  return kept.map((s) => {
    const wait = Math.max(0, s.day - prev);
    prev = s.day;
    return { kind: s.kind, piece: s.piece || "", wait };
  });
}

/** The plans that make sense for this person: the ones whose first step can be done. @param {Reach | null | undefined} contact @returns {Plan[]} */
export function plansFor(contact) {
  const can = canDo(contact);
  return PLANS.filter((p) => can[p.steps[0].kind]);
}

/** The plan the app picks when nobody chooses: email if there's an address for it, else the phone, else a letter. @param {Reach | null | undefined} contact @returns {string | null} */
export function suggestPlan(contact) {
  const can = canDo(contact);
  return can.email ? "standard" : can.call ? "phone" : can.letter ? "mail" : null;
}

// ---------- dates ----------

/** "2026-12-11" plus n days. @param {string} date @param {number} n @returns {string} */
export function addDays(date, n) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The big US holidays, plus the day after Thanksgiving and Christmas Eve: days an office is closed or nobody picks up. @param {string} date */
export function isHoliday(date) {
  const d = new Date(date + "T12:00:00Z");
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const dow = d.getUTCDay();
  return (m === 1 && day === 1) // New Year's Day
    || (m === 5 && dow === 1 && day >= 25) // Memorial Day: the last Monday of May
    || (m === 7 && day === 4) // Independence Day
    || (m === 9 && dow === 1 && day <= 7) // Labor Day: the first Monday of September
    || (m === 11 && dow === 4 && day >= 22 && day <= 28) // Thanksgiving: the fourth Thursday of November
    || (m === 11 && dow === 5 && day >= 23 && day <= 29) // the day after Thanksgiving
    || (m === 12 && (day === 24 || day === 25)); // Christmas Eve and Christmas Day
}

/** A weekend or a holiday moves to the next working day: nobody is asked to make a call on Christmas. @param {string} date @returns {string} */
export function workday(date) {
  let d = date;
  for (let i = 0; i < 10; i++) {
    const dow = new Date(d + "T12:00:00Z").getUTCDay();
    if (dow === 6) d = addDays(d, 2);
    else if (dow === 0 || isHoliday(d)) d = addDays(d, 1);
    else break;
  }
  return d;
}

/** The day each step is expected to fall on if the plan starts on `start` and every step is done on its day. @param {Step[]} steps @param {string} start @returns {string[]} */
export function expectedDates(steps, start) {
  let d = start;
  return steps.map((s, i) => {
    d = i === 0 ? start : workday(addDays(d, s.wait));
    return d;
  });
}

// ---------- words ----------

/** What a step is called on the page: "Email Jim", "Call Jim again", "Last email". @param {{ kind: string, piece?: string | null }[]} steps @param {number} i @param {string} [first] @returns {string} */
export function stepName(steps, i, first) {
  const s = steps[i];
  const who = first || "them";
  const earlier = steps.slice(0, i).filter((x) => x.kind === s.kind).length;
  if (s.kind === "email") return s.piece === "closing" ? "Last email" : earlier || s.piece === "follow_up" ? "Follow-up email" : `Email ${who}`;
  if (s.kind === "call") return !earlier ? `Call ${who}` : earlier >= 2 && !steps.slice(i + 1).some((x) => x.kind === "call") ? `Call ${who} one last time` : `Call ${who} again`;
  if (s.kind === "text") return `Text ${who} if there's no answer`;
  if (s.kind === "letter") return `Mail ${who} a letter`;
  return "Next step";
}

/** A plan in a few words: "Email, call and a text, follow-up email, another call, last email". @param {{ kind: string, piece?: string | null }[]} steps @returns {string} */
export function planInWords(steps) {
  /** @type {string[]} */
  const bits = [];
  steps.forEach((s, i) => {
    if (s.kind === "text") {
      if (bits.length) bits[bits.length - 1] += " and a text";
      else bits.push("text");
      return;
    }
    const earlier = steps.slice(0, i).filter((x) => x.kind === s.kind).length;
    const lastCall = earlier >= 2 && !steps.slice(i + 1).some((x) => x.kind === "call");
    bits.push(s.kind === "email" ? (s.piece === "closing" ? "last email" : earlier || s.piece === "follow_up" ? "follow-up email" : "email") : s.kind === "call" ? (!earlier ? "call" : lastCall ? "a last call" : "another call") : "letter");
  });
  const text = bits.join(", ");
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

/** The text to send after a missed call, when the writer didn't supply one. Says who is texting and why, nothing more. @param {string} [first] @param {string} [senderFirst] @returns {string} */
export function fallbackText(first, senderFirst) {
  return `Hi ${first || "there"}, this is ${senderFirst || "the team"} with Waller Corporation in Washington, PA. I just tried calling about your building project. Glad to talk whenever works for you.`;
}

/** The last email, when the writer didn't supply one: a polite close that leaves the door open. @param {string} [first] @returns {string} */
export function fallbackClosing(first) {
  return `Hi ${first || "there"},\n\nI don't want to crowd your inbox, so this is my last note about your project. If an early look at the budget or the plans would help before you choose a builder, I'd be glad to do it. If you already have someone, no problem at all.\n\nThanks for your time.`;
}
