/**
 * A lead in plain words: where it stands, why it got its label, and the phone numbers in what the research wrote.
 *
 * Everything here is worked out from what the daily run already saved on the lead (its meeting records and its
 * scoring reasons). Nothing is looked up and nothing is guessed. No page code in here, so it can be tested
 * (tests/brief.test.mjs).
 */

const tidy = (s) => String(s || "").replace(/\s+/g, " ").trim();
const capFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
/** A record's own summary as a sentence: first letter up, a period on the end, and not too long. */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function sentence(s, max = 260) {
  let t = tidy(s).replace(/\s*\(continued from previous page\)\s*$/i, "")
    // A date the records write as 2026-10-08 reads as "Oct 8, 2026".
    .replace(/\b(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g, (_, y, m, d) => `${MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`);
  if (!t) return "";
  if (t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
  t = capFirst(t);
  return /[.!?…]$/.test(t) ? t : t + ".";
}

// Minutes say what was decided; an agenda only says it was coming up. On the same day, the minutes win.
const DOC_RANK = { minutes: 0, news: 1, notice: 2, page: 2, agenda: 3 };

/** The newest record that says something about the lead. */
export function latestRecord(p) {
  const rows = (p?.timeline || []).filter((t) => tidy(t.action) || tidy(t.quote));
  if (!rows.length) return null;
  return [...rows].sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || "")) ||
    (tidy(a.action) ? 0 : 1) - (tidy(b.action) ? 0 : 1) ||
    (DOC_RANK[a.doc_type] ?? 2) - (DOC_RANK[b.doc_type] ?? 2))[0];
}

const TURNED_DOWN = /\b(denied|denial|rejected|disapproved|turned down|not approved)\b/i;
const WITHDRAWN = /\b(withdrawn|withdrew|withdrawal)\b/i;
const PUT_OFF = /\b(tabled|postponed|deferred)\b/i;

/**
 * Where the lead stands, going by its newest record.
 * `flag` is set when that record says the project was turned down, withdrawn or put off: worth knowing before a call.
 * `read` is true for a web page or public notice: its date is the day the app read the page, not the day of a meeting.
 */
export function standing(p) {
  const t = latestRecord(p);
  if (!t) return null;
  const said = tidy(t.action) || tidy(t.quote);
  const flag = TURNED_DOWN.test(said) ? "turned_down" : WITHDRAWN.test(said) ? "withdrawn" : PUT_OFF.test(said) ? "put_off" : null;
  return {
    text: tidy(t.action) ? sentence(t.action) : `“${sentence(t.quote, 220)}”`,
    source: tidy(t.source), doc: t.doc_type || "", date: t.date || "", url: t.url || "",
    read: t.doc_type === "notice" || t.doc_type === "page",
    flag,
  };
}

export const FLAG_WORDS = {
  turned_down: "The newest record says it was turned down. It may be dead, or coming back changed. Check before you reach out.",
  withdrawn: "The newest record says it was withdrawn. Check before you reach out.",
  put_off: "The newest record says it was put off to a later meeting.",
};

// The kinds of work the scoring names. Anything else that ends in "building" is the kind of building.
const WORK = new Set(["new building", "addition", "rezoning", "change of use", "commercial subdivision", "renovation", "other", "site work", "lot line revision", "ordinance or policy", "residential subdivision", "mixed use"]);
const STAGE = {
  concept: [true, "Early: still an idea, before plans are drawn"],
  sketch: [true, "Early: still at the sketch plan"],
  "conditional use": [true, "Early: still getting its zoning approval"],
  "special exception": [true, "Early: still getting its zoning approval"],
  variance: [true, "Early: still getting its zoning approval"],
  rezoning: [true, "Early: the land is still being rezoned"],
  preliminary: [true, "Still in planning: at the preliminary plan"],
  final: [true, "At the final plan, so building is close"],
  "stalled or bond issue": [true, "On record as stalled, or with a bond problem"],
  permit: [false, "Already at the permit stage, when a builder is often picked"],
  "under construction": [false, "Already under construction"],
};

/**
 * The scoring reasons ("+30 new building", "-20 national chain (...)") as two short lists a person can read:
 * what's going for the lead and what to watch out for. `kind` is the lead's "What it is" line ("New building, church").
 */
export function plainReasons(p, kind = "") {
  const good = [];
  const bad = [];
  let use = 0;
  let work = 0;
  for (const raw of p?.reasons || []) {
    const m = /^([+-]?)(\d+)\s+(.*)$/.exec(tidy(raw));
    if (!m) {
      // A flat verdict with no points, like "House lots, not a job for a commercial builder".
      if (tidy(raw)) bad.push(capFirst(tidy(raw)));
      continue;
    }
    const plus = m[1] !== "-";
    const t = m[3].trim();
    let x;
    if (WORK.has(t)) {
      work = plus ? Number(m[2]) : 0;
      continue;
    }
    if (/ building$/.test(t)) {
      use = plus ? Number(m[2]) : 0;
      continue;
    }
    if ((x = /^stage: (.+)$/.exec(t))) {
      const s = STAGE[x[1]];
      if (s) (s[0] ? good : bad).push(s[1]);
      continue;
    }
    let text;
    if (/^church, school or nonprofit owner/.test(t)) text = "A church, school or nonprofit owner: Waller's kind of client";
    else if ((x = /^about (.+): Waller's usual size$/.exec(t))) text = `About ${x[1]}: Waller's usual size`;
    else if ((x = /^about (.+): big job, check bonding$/.exec(t))) text = `About ${x[1]}: a big job, so check bonding`;
    else if ((x = /^about (.+): bigger than Waller usually bonds$/.exec(t))) text = `About ${x[1]}: bigger than Waller usually bonds`;
    else if ((x = /^small: about (.+)$/.exec(t))) text = `Small: about ${x[1]}`;
    else if ((x = /^([\d.]+) acres$/.exec(t))) text = `Sits on ${x[1]} acres`;
    else if ((x = /^active in the last (\d+) months?$/.exec(t))) text = `In the public records in the last ${x[1]} months`;
    else if ((x = /^no news in (\d+) months?$/.exec(t))) text = `Nothing new in the records for ${x[1]} months`;
    else if ((x = /^seen in (\d+) sources$/.exec(t))) text = `Shows up in ${x[1]} different sources`;
    else if (/^paperwork so far, but at a church/.test(t)) text = "Only paperwork so far, but at a church, school or nonprofit, where that often comes before a building";
    else if (/^paperwork so far/.test(t)) text = "Only paperwork so far: lot or land changes, with no building named yet";
    else if (/^national chain/.test(t)) text = "A national chain: they often bring their own builder";
    else if (/^public job/.test(t)) text = "A public job: it goes to the low bidder";
    else if ((x = /^builder already named: (.+)$/.exec(t))) text = `A builder is already named: ${x[1]}`;
    else text = capFirst(t);
    (plus ? good : bad).push(text);
  }
  // The kind of job is said once, first, when both the kind of building and the kind of work count in its favor.
  if (kind && use >= 20 && work >= 10) good.unshift(`${kind}: the kind of job Waller builds`);
  return { good, bad };
}

/**
 * Research text, ready to show. Research saved before Dec 2026 kept only its first 600 characters, so some of it stops
 * mid-sentence: that gets "…" on the end, so it reads as cut off and not as a typo.
 */
export function endCleanly(text) {
  const s = tidy(text);
  return !s || /[.!?…)"”]$/.test(s) ? s : s.replace(/[,;:]+$/, "") + "…";
}

const PHONE = /(?:\(\d{3}\)\s?|\b\d{3}[-.\s])\d{3}[-.]\d{4}\b/;
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/;
const URL_RE = /https?:\/\/[^\s<>"]+/;
const ANY = new RegExp(`(${URL_RE.source})|(${EMAIL.source})|(${PHONE.source})`, "g");

/**
 * Text cut into pieces so phone numbers, email addresses and web links in it can be made tappable.
 * Each piece is { text } alone, or { text, tel } / { text, email } / { text, url }.
 */
export function pieces(text) {
  const s = String(text || "");
  const out = [];
  let at = 0;
  for (const m of s.matchAll(ANY)) {
    let hit = m[0];
    // A link at the end of a sentence doesn't include the sentence's period or closing bracket.
    if (m[1]) hit = hit.replace(/[.,;:!?)\]]+$/, "");
    if (m.index > at) out.push({ text: s.slice(at, m.index) });
    if (m[1]) out.push({ text: hit, url: hit });
    else if (m[2]) out.push({ text: hit, email: hit });
    else {
      const digits = hit.replace(/\D/g, "");
      out.push({ text: hit, tel: "+1" + digits });
    }
    at = m.index + hit.length;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}

/** A phone number the way a text or call link needs it: "+17245550100". Null when it isn't a plain US number. */
export function dialable(phone) {
  const d = String(phone || "").replace(/(?:\bx|\bext\.?|×)\s*\d+\s*$/i, "").replace(/\D/g, "");
  return d.length === 10 ? "+1" + d : d.length === 11 && d[0] === "1" ? "+" + d : null;
}
