// Waller Leads front end. Plain JavaScript, no build step.
// Today is one short list of things to do, each with one big button; finishing one goes straight to the next.
import { planById as campaignById, plansFor as campaignsFor, suggestPlan, stepsFor, expectedDates, workday, addDays as planAddDays, stepName, fallbackText } from "/campaigns.js";
import { standing, latestRecord as newestRecord, plainReasons, pieces, dialable, endCleanly, FLAG_WORDS } from "/brief.js";

const state = {
  me: null,
  projects: [],
  byId: new Map(),
  meta: null,
  lookups: [], // Apollo lookups already paid for
  apolloReady: false,
  out: { plans: [], messages: [], events: [], settings: {}, mailbox_connected: false, draft_estimate_usd: 0.03, writer_ready: false },
  parties: {}, // project id -> names printed on its posted plan drawings
  research: {}, // project id (or an older id) -> who's behind it, from the web research step
  marks: new Map(), // project id -> { knew, not_for_us, watching, notes: [] }
  marksRaw: [],
  keyIndex: new Map(), // any mention key -> project id, so marks survive a project's id changing
  filters: loadFilters(),
  shown: 50,
  foundProjects: [], // what the daily run found (data/projects.json)
  manual: [], // leads added by hand
  people: [], // people added by hand
  dir: null, // the people directory, rebuilt when anything changes
  hay: null, // search text per lead
  extraLeads: 0, // "Show 3 more new leads" taps today
  triage: null, // { id, step } while a new lead is being sorted
};

// ---------- Labels ----------

const USE_GROUPS = [
  ["Church", ["church"]],
  ["School or college", ["school", "college"]],
  ["Nonprofit", ["nonprofit"]],
  ["Medical or senior living", ["medical", "senior_living"]],
  ["Office", ["office"]],
  ["Retail, restaurant or dealer", ["retail", "restaurant", "auto_dealer", "funeral home"]],
  ["Industrial or warehouse", ["industrial", "warehouse", "data_center"]],
  ["Government or public safety", ["government", "public_safety"]],
  ["Apartments or mixed use", ["multifamily", "mixed_use"]],
  ["Recreation", ["recreation"]],
  ["Utility", ["utility"]],
  ["Houses", ["single_family", "residential", "residential_single_family", "residential_subdivision", "residential_subdivision_placeholder"]],
];
const USE_LABEL = new Map();
for (const [label, keys] of USE_GROUPS) for (const k of keys) USE_LABEL.set(k, label);
const useLabel = (u) => USE_LABEL.get(u) || "Not sure yet";

const WORK_LABEL = {
  new_building: "New building", addition: "Addition", renovation: "Renovation", change_of_use: "Change of use",
  site_work: "Site work", commercial_subdivision: "Commercial lots", residential_subdivision: "House lots",
  rezoning: "Rezoning", ordinance_or_policy: "Ordinance or policy", lot_line_revision: "Lot line change",
  mixed_use: "Mixed use", other: "Other work",
};
const workLabel = (w) => WORK_LABEL[w] || "Other work";

const STAGE_LABEL = {
  concept: "Early idea", sketch: "Sketch plan", preliminary: "Preliminary plan", final: "Final plan",
  conditional_use: "Conditional use hearing", special_exception: "Special exception hearing", variance: "Zoning variance",
  rezoning: "Rezoning", permit: "Permit", under_construction: "Under construction",
  stalled_or_bond_issue: "Stalled or bond issue", other: "Mentioned",
};
const DOC_LABEL = { agenda: "Agenda", minutes: "Minutes", notice: "Public notice", page: "Web page" };

const FITS = ["Strong", "Maybe", "Added", "Long shot", "Skip"];
const fitClass = (f) => "fit-" + (f || "Skip").split(" ")[0];

// ---------- Small helpers ----------

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function safeUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === "https:" || x.protocol === "http:" ? x.href : "#";
  } catch {
    return "#";
  }
}
/** The app's small line drawings: one weight, one size, drawn on a 24 by 24 grid. Decoration only, so screen readers skip them. */
const svg = (d, cls = "ic") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const IC = {
  back: svg(`<path d="M15 5l-7 7 7 7"/>`),
  chev: svg(`<path d="M9 5l7 7-7 7"/>`, "ic chev"),
  check: svg(`<path d="M5 12.5l4.5 4.5L19 7.5"/>`),
  plus: svg(`<path d="M12 5v14M5 12h14"/>`),
  x: svg(`<path d="M6 6l12 12M18 6L6 18"/>`),
  search: svg(`<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>`),
  phone: svg(`<path d="M6.5 4h3l1.5 4-2 1.5a12 12 0 0 0 5.5 5.5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A16 16 0 0 1 4.5 6.2 2 2 0 0 1 6.5 4z"/>`),
  mail: svg(`<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="M4.5 7.5l7.5 5.5 7.5-5.5"/>`),
  reply: svg(`<path d="M9.5 7l-5 5 5 5M4.5 12h9a6 6 0 0 1 6 6v.5"/>`),
  doc: svg(`<path d="M6.5 4.5a1 1 0 0 1 1-1H14l4 4v12a1 1 0 0 1-1 1H7.5a1 1 0 0 1-1-1zM14 3.5v4h4M9.5 12.5h5M9.5 16h5"/>`),
  note: svg(`<path d="M4.5 19.5l1-4L16 5a2.1 2.1 0 0 1 3 3L8.5 18.5z"/>`),
  star: svg(`<path d="M12 4l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z"/>`),
  day: svg(`<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M8 3v4M16 3v4M4 10h16"/>`),
  site: svg(`<path d="M5 20V6.5A1.5 1.5 0 0 1 6.5 5h7A1.5 1.5 0 0 1 15 6.5V20M15 10h3.5a1.5 1.5 0 0 1 1.5 1.5V20M3 20h18M8.5 9h3M8.5 12.5h3M8.5 16h3"/>`),
  people: svg(`<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.6-3.3 3-5 6-5s5.4 1.7 6 5M16 5.6a3.2 3.2 0 0 1 0 5.8M17.5 14.9c1.9.6 3.1 2.2 3.5 4.6"/>`),
  next: svg(`<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`),
  help: svg(`<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.5a2.4 2.4 0 1 1 3.5 2.2c-.8.5-1.2 1-1.2 1.8M12 16.8v.1"/>`),
  filter: svg(`<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>`),
  text: svg(`<path d="M5.5 5h13a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H12l-4.5 3.5v-3.5h-2a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>`),
  warn: svg(`<path d="M12 4.5l8.5 14.5h-17zM12 10v4.5M12 17.2v.1"/>`),
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(d) {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return "";
  // A full timestamp ("2026-12-11T00:30:00Z") is shown as the local day it happened, not the UTC day.
  if (d.length > 10 && d[10] === "T") {
    const t = new Date(d);
    if (!isNaN(t)) d = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
  }
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  const thisYear = new Date().getFullYear();
  return `${MONTHS[m - 1]} ${day}${y !== thisYear ? ", " + y : ""}`;
}
/** "Mon, Dec 14": for a step that's a few days out, the weekday is what people plan by. */
function fmtDay(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || "")) return fmtDate(d);
  const [y, m, day] = d.split("-").map(Number);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(y, m - 1, day).getDay()]}, ${fmtDate(d)}`;
}
/** A record's date in words. Some records only give a month ("2026-08"). */
function fmtWhen(d) {
  const m = /^(\d{4})-(\d{2})$/.exec(d || "");
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : fmtDate(d);
}
function todayStr() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + "T12:00:00");
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 86400000);
}
function money(n) {
  if (!n) return "";
  return n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1000)}K`;
}
/** "about $4.2M" or "probably $2.5M–4.0M" (collectors/wl/size.py works it out); "" when unknown. */
function sizeShort(p) {
  const s = p.size;
  if (!s) return "";
  return s.low === s.high ? `about ${money(s.low)}` : `probably ${money(s.low)}–${money(s.high).replace("$", "")}`;
}
function sizeText(p) {
  const bits = [];
  if (p.size) bits.push(`${sizeShort(p)} (${p.size.basis})`);
  if (p.building_sqft && p.size?.how !== "sqft") bits.push(`${Number(p.building_sqft).toLocaleString()} sq ft`);
  if (p.acres) bits.push(`${p.acres} acres`);
  return bits.join(" · ");
}
const isPublic = (p) => p.lane === "public";
function place(p) {
  return [p.municipality, p.county && `${p.county} County`, p.state].filter(Boolean).join(", ");
}
function loadFilters() {
  const base = { q: "", fits: ["Strong", "Maybe", "Added"], county: "", use: "", sort: "score", hideNo: true, onlyWatch: false, v: 2 };
  try {
    const saved = { ...base, ...JSON.parse(localStorage.getItem("wl-filters") || "{}") };
    // Filters saved before hand-added leads existed: show those too.
    if ((saved.v || 1) < 2) saved.fits = [...new Set([...saved.fits, "Added"])];
    saved.v = 2;
    return saved;
  } catch {
    return base;
  }
}
function saveFilters() {
  try {
    localStorage.setItem("wl-filters", JSON.stringify(state.filters));
  } catch {}
}
async function api(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- Marks ----------

/**
 * "Same job" marks join leads the matcher kept apart: the best-scored one stays, the others fold into it (their
 * meetings, names and sources), and their ids point to it from then on.
 */
function applyMerges() {
  const raw = state.rawProjects || [];
  const idx = new Map();
  for (const p of raw) for (const k of [p.id, ...(p.keys || [])]) idx.set(k, p.id);
  const parent = new Map(raw.map((p) => [p.id, p.id]));
  const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
  for (const r of state.marksRaw || []) {
    if (r.kind !== "same_as") continue;
    const a = idx.get(r.project_id), b = idx.get(r.value);
    if (a && b && a !== b) parent.set(find(a), find(b));
  }
  const groups = new Map();
  for (const p of raw) {
    const root = find(p.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(p);
  }
  const out = [];
  state.keyIndex = new Map();
  state.byId = new Map();
  for (const members of groups.values()) {
    let p = members[0];
    if (members.length > 1) {
      const sorted = [...members].sort((x, y) => y.score - x.score || (x.first_seen || "").localeCompare(y.first_seen || ""));
      const main = sorted[0];
      const rest = sorted.slice(1);
      const all = [main, ...rest];
      const dates = (f) => all.map((x) => x[f]).filter(Boolean).sort();
      const today = todayStr();
      p = {
        ...main,
        keys: [...new Set(all.flatMap((x) => [x.id, ...(x.keys || [])]))],
        other_names: [...new Set([...(main.other_names || []), ...rest.flatMap((x) => [x.name, ...(x.other_names || [])])])],
        sources: [...new Set(all.flatMap((x) => x.sources || []))],
        timeline: all.flatMap((x) => x.timeline || []),
        mention_count: all.reduce((n, x) => n + (x.mention_count || 0), 0),
        first_seen: dates("first_seen")[0] || main.first_seen,
        last_seen: dates("last_seen").at(-1) || main.last_seen,
        next_date: dates("next_date").find((d) => d >= today) || main.next_date,
        parcel_ids: [...new Set(all.flatMap((x) => x.parcel_ids || []))],
        county_plan_numbers: [...new Set(all.flatMap((x) => x.county_plan_numbers || []))],
        address: main.address || rest.find((x) => x.address)?.address || null,
        merged: rest.map((x) => ({ id: x.id, name: x.name })),
      };
    }
    out.push(p);
    for (const k of p.keys || [p.id]) { state.keyIndex.set(k, p.id); state.byId.set(k, p); }
    state.keyIndex.set(p.id, p.id);
    state.byId.set(p.id, p);
  }
  state.projects = out;
}

function setMarks(rows) {
  state.marksRaw = rows;
  state.hay = null;
  state.dir = null;
  applyMerges();
  state.marks.clear();
  for (const r of rows) {
    if (r.kind === "same_as") continue;
    const pid = state.keyIndex.get(r.project_id) || r.project_id;
    const m = state.marks.get(pid) || { notes: [] };
    if (r.kind === "note") m.notes.push(r);
    else if (!m[r.kind] || m[r.kind].id < r.id) m[r.kind] = r;
    state.marks.set(pid, m);
  }
}
const marksFor = (id) => state.marks.get(id) || { notes: [] };

function markTags(id) {
  const m = marksFor(id);
  const t = [];
  const lp = state.byId.get(id);
  if (lp && isPublic(lp)) t.push(`<span class="tag pub">Public bid</span>`);
  const where = lp && m.pursue ? planWhere(lp) : "";
  if (m.pursue) t.push(`<span class="tag watch">Going after it${where ? `: ${where}` : ""}</span>`);
  if (m.watching) t.push(`<span class="tag watch">${lp && isPublic(lp) ? "Watching for the bid" : "Watching"}</span>`);
  if (m.knew) t.push(m.knew.value === "New to us" ? `<span class="tag knew">New to Waller</span>` : `<span class="tag knew">Knew via ${esc(m.knew.value || "other")}</span>`);
  if (m.not_for_us) t.push(`<span class="tag no">Not for us${m.not_for_us.value ? ": " + esc(m.not_for_us.value) : ""}</span>`);
  const p = state.byId.get(id);
  const r = p && researchFor(p);
  const hasPlan = p && [p.id, ...(p.keys || [])].some((k) => state.parties[k]);
  if (hasPlan || (r && (r.owner || (r.people || []).length || (r.firms || []).length))) t.push(`<span class="tag">Contacts found</span>`);
  if (m.notes.length) t.push(`<span class="tag">${m.notes.length} note${m.notes.length > 1 ? "s" : ""}</span>`);
  return t.join("");
}

// ---------- Rows ----------

/** One lead in a list: how good a fit, its name, where, and one line on what it is. `note` is an extra line (a role, a meeting date). */
function row(p, note) {
  const m = marksFor(p.id);
  const tags = markTags(p.id);
  return `<a class="row${m.not_for_us ? " dim" : ""}" href="#/p/${esc(p.id)}">
    <div class="row-main">
      <div class="fitword ${fitClass(p.fit)}">${esc(fitWord(p.fit))}</div>
      <div class="name">${esc(p.name)}</div>
      <div class="meta">${esc(place(p))}</div>
      <div class="meta">${esc(whyLine(p))}</div>
      ${note ? `<div class="meta">${esc(note)}</div>` : ""}
      ${tags ? `<div class="row-tags">${tags}</div>` : ""}
    </div>
    ${IC.chev}
  </a>`;
}

// ---------- Plain words ----------

const FIT_WORD = { Strong: "Great fit", Maybe: "Worth a look", Added: "Added by hand", "Long shot": "Long shot", Skip: "Skip" };
const fitWord = (f) => FIT_WORD[f] || f || "";
const NEW_LEADS_PER_DAY = 3;

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
/** Join the parts of a description, leaving out any part that's already inside another ("Owner" when the title says "Owner, The Wembley Club"). */
function joinParts(parts, sep = ", ") {
  const list = parts.map((x) => String(x || "").trim()).filter(Boolean);
  const low = list.map((x) => x.toLowerCase());
  // Whole words only: "Engineer" stays beside "Gibson-Thomas Engineering".
  const inside = (a, b) => new RegExp(`(^|[^a-z0-9])${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(b);
  return list.filter((x, i) => !low.some((y, j) => j !== i && inside(low[i], y) && (y.length > low[i].length || j < i))).join(sep);
}
/** A title with the organization's name taken off the end, for when the organization is shown right after it. */
function titleOnly(title, org) {
  const t = String(title || "").trim();
  const o = String(org || "").trim();
  if (!o || !t.toLowerCase().endsWith(o.toLowerCase())) return t;
  return t.slice(0, t.length - o.length).replace(/[\s,;:(–-]+(at|of|for)?[\s,;:(–-]*$/i, "").trim();
}
/** What kind of job it is: "New building, church". */
function kindOf(p) {
  const use = useLabel(p.building_use);
  return [workLabel(p.work_type), use !== "Not sure yet" ? use.toLowerCase() : null].filter(Boolean).join(", ");
}
/** When the records next (or last) mention it: "on an agenda Dec 21". */
function whenOf(p) {
  if (p.manual) return `added ${fmtDate(p.first_seen)}`;
  if (p.next_date && p.next_date >= todayStr()) return `on an agenda ${fmtDate(p.next_date)}`;
  return p.last_seen ? `last on an agenda ${fmtDate(p.last_seen)}` : "";
}
/** One line on why a lead matters: what it is, how big, and when it's next on an agenda. */
function whyLine(p) {
  const bits = [kindOf(p), sizeShort(p), whenOf(p)].filter(Boolean).map(cap);
  return bits.length ? bits.join(". ") + "." : "";
}

/** The newest thing a meeting record actually said about the project. */
function latestQuote(p) {
  const t = [...(p.timeline || [])].filter((x) => x.quote || x.action).sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
  if (!t) return null;
  // A short quote (often just the agenda line) says less than the meeting's own summary; use whichever says more.
  const quote = String(t.quote || "").trim();
  const action = String(t.action || "").trim();
  let q = (quote.length >= 80 || quote.length >= action.length ? quote : action).replace(/\s+/g, " ").trim();
  if (q.length > 320) q = q.slice(0, 317).replace(/\s+\S*$/, "") + "…";
  return { quote: q, source: t.source, date: t.date, url: t.url, doc: DOC_LABEL[t.doc_type] || "Document" };
}

const ROLE_RANK = { owner: 0, developer: 1, applicant: 1, architect: 2, civil_engineer: 3, builder: 9 };
/** Who to write to first: someone on the owner's side with an email, then the architect or engineer, then anyone we can call or mail. */
function bestContact(p) {
  // Only someone we can actually reach: an email, a phone or a mailing address.
  const cs = contactsFor(p).filter((c) => c.role !== "builder" && (c.email || c.phone || c.address) && !dncFor(c));
  const reach = (c) => (c.email ? 0 : c.phone ? 1 : c.address ? 2 : 3);
  // Someone the team added by hand comes first: they know who to talk to better than research does.
  return [...cs].sort((a, b) => reach(a) - reach(b) || (b.manual ? 1 : 0) - (a.manual ? 1 : 0) || (ROLE_RANK[a.role] ?? 5) - (ROLE_RANK[b.role] ?? 5))[0] || null;
}
/** "Pastor Jim Hart" -> "Jim"; "Monongalia County Board of Education" -> the whole name. */
/** The do-not-contact entry covering this person, if any (the server checks again before anything is written or sent). */
function dncFor(c) {
  const email = String(c?.email || "").trim().toLowerCase();
  const n = normPerson(c?.name);
  return (state.out.dnc || []).find((r) => (r.email && email && r.email === email) || (!r.email && n && normPerson(r.name) === n)) || null;
}
const firstName = (n) => {
  const words = String(n || "").replace(/\(.*?\)/g, "").replace(/,.*$/, "").trim().split(/\s+/).filter((w) => !/^(pastor|father|fr\.?|rev\.?|reverend|dr\.?|mr\.?|mrs\.?|ms\.?|msgr\.?|deacon)$/i.test(w));
  if (ORGISH.test(String(n || ""))) return String(n || "");
  // A leading initial ("P. Ronald Sabatino") gives way to the name after it. "J. Smith" has no first name to use.
  const initial = (w) => !!w && /^[A-Za-z]\.?$/.test(w);
  if (initial(words[0])) return words.length >= 3 && !initial(words[1]) ? words[1] : words.join(" ") || String(n || "");
  return words[0] || String(n || "");
};
/** A person's initials (or a building, for a firm) in a circle. */
function avatar(name, firm) {
  const words = String(name || "").replace(/\(.*?\)/g, "").trim().split(/\s+/).filter((w) => /^[A-Za-z]/.test(w) && !/^(pastor|father|fr\.?|rev\.?|reverend|dr\.?|mr\.?|mrs\.?|ms\.?|msgr\.?|deacon)$/i.test(w));
  const ini = firm || ORGISH.test(String(name || "")) ? "" : ((words[0]?.[0] || "") + (words.length > 1 ? words.at(-1)[0] : "")).toUpperCase();
  return `<span class="avatar" aria-hidden="true">${ini || IC.site}</span>`;
}
/** A lead shows this many people; the rest are one tap away, so History isn't pushed far down the page. */
const PEOPLE_SHOWN = 4;
/** Where "back" goes from a lead: the list it was opened from. */
function leadBack() {
  const h = state.from || "#/";
  const label = h.startsWith("#/board") ? "Leads" : h.startsWith("#/people") ? "People" : h.startsWith("#/map") ? "Map" : h.startsWith("#/scorecard") ? "Results" : h.startsWith("#/person/") ? "Back" : "Today";
  return `<a class="back" href="${esc(h)}">${IC.back}${label}</a>`;
}
const projOf = (id) => state.byId.get(state.keyIndex.get(id) || id);
const leadName = (id) => projOf(id)?.name || "a lead";
const planById = (id) => state.out.plans.find((x) => x.id === Number(id));
const isOutlook = () => !!state.out.mailbox_connected;

/** Make these text boxes as tall as their text: now, as it's typed, and when the screen is turned or resized. */
function fitBox(el) {
  el.style.height = "auto";
  el.style.height = el.scrollHeight + "px";
}
function autoGrow(...ids) {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.dataset.grow = "1";
    el.addEventListener("input", () => fitBox(el));
    fitBox(el);
  }
}
window.addEventListener("resize", () => document.querySelectorAll("textarea[data-grow]").forEach(fitBox));

// ---------- Toast (with Undo) ----------

let toastTimer = null;
function toast(text, undo) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.innerHTML = `<span>${esc(text)}</span>${undo ? `<button class="btn" id="toastUndo">Undo</button>` : ""}<button class="x" id="toastX" aria-label="Close">${IC.x}</button>`;
  el.className = "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ""), undo ? 20000 : 6000);
  document.getElementById("toastX").onclick = () => (el.className = "");
  if (undo) document.getElementById("toastUndo").onclick = async () => {
    el.className = "";
    try {
      await undo();
    } catch (e) {
      toast(e.message);
    }
  };
}

// ---------- The Today list ----------

function triagedToday() {
  const since = new Date(Date.now() - 86400000).toISOString();
  return state.marksRaw.filter((r) => ["pursue", "not_for_us", "watching"].includes(r.kind) && r.at >= since).length;
}
function untriaged() {
  const today = todayStr();
  const soon = addDays(today, 21);
  return state.projects
    .filter((p) => (p.fit === "Strong" || p.fit === "Maybe") && !marksFor(p.id).pursue && !marksFor(p.id).not_for_us && !marksFor(p.id).watching)
    .sort((a, b) => {
      // Private work first (Waller can win it early); public jobs go to the low bidder, so they come after.
      const sa = a.next_date && a.next_date >= today && a.next_date <= soon ? 0 : 1;
      const sb = b.next_date && b.next_date >= today && b.next_date <= soon ? 0 : 1;
      return (isPublic(a) ? 1 : 0) - (isPublic(b) ? 1 : 0) || sa - sb || b.score - a.score;
    });
}
// A plan's email step is shown as its email (a message), so it isn't in this list.
const openSteps = () => (state.out.steps || []).filter((s) => s.status === "open" && s.kind !== "email");
/** The steps a plan was started with, in order. Empty for a pursuit from before plans. */
const planSteps = (planId) => (state.out.steps || []).filter((s) => s.plan_id === planId && s.seq !== null && s.seq !== undefined).sort((a, b) => a.seq - b.seq);
/** Where a step sits in its plan: ", step 3 of 6" ("" when it isn't part of one). */
function stepOf(st) {
  if (!st || st.seq === null || st.seq === undefined) return "";
  return `, step ${st.seq + 1} of ${planSteps(st.plan_id).length}`;
}
/** Where a lead's plan stands, in a few words for its tag in a list: "step 3 of 6", "they answered", "plan done". */
function planWhere(p) {
  const pl = plansFor(p).filter((x) => x.status === "active").sort((a, b) => b.id - a.id)[0];
  const steps = pl ? planSteps(pl.id) : [];
  if (!steps.length) return "";
  const i = steps.findIndex((x) => x.status === "open");
  if (i >= 0) return `step ${i + 1} of ${steps.length}`;
  return steps.some((x) => x.status === "skipped" && x.result === "answered") ? "they answered" : "plan done";
}
/** The plan step an email belongs to, if any. */
const stepOfMessage = (m) => (state.out.steps || []).find((s) => s.message_id === m.id) || null;
/** What an email is called: "Email", "Follow-up" or "Last email". */
function emailWord(m) {
  if (m.kind === "first") return "Email";
  return stepOfMessage(m)?.piece === "closing" ? "Last email" : "Follow-up";
}
/** After finishing a step: what the plan does next, for the little confirmation. "" when nothing is set. */
function nextUpWords(planId) {
  const today = state.out.today || todayStr();
  const steps = planSteps(planId);
  const i = steps.findIndex((s) => s.status === "open");
  const first = firstName(planById(planId)?.contact.name);
  if (i >= 0) {
    const st = steps[i];
    return ` Next: ${stepName(steps, i, first).replace(/^./, (ch) => ch.toLowerCase()).replace(/ if there's no answer$/, "")}, ${st.due <= today ? "today" : fmtDay(st.due)}.`;
  }
  const other = openSteps().filter((x) => x.plan_id === planId).sort((a, b) => a.due.localeCompare(b.due))[0];
  return other ? ` Next: ${{ call: "call", letter: "letter", meeting: "the public meeting", check_in: "check in", text: "text" }[other.kind] || "step"}, ${other.due <= today ? "today" : fmtDay(other.due)}.` : "";
}
/** A plan that's live but has nothing planned: no open step, no email on its way, no reply waiting. */
function stuckPlans() {
  const busy = new Set([
    ...openSteps().map((s) => s.plan_id),
    ...state.out.messages.filter((m) => ["scheduled", "waiting", "queued"].includes(m.status)).map((m) => m.plan_id),
    ...(state.out.replies || []).filter((r) => r.status === "new").map((r) => r.plan_id),
  ]);
  return state.out.plans.filter((x) => x.status === "active" && !busy.has(x.id));
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const latestRecord = (p) => (p.timeline || []).map((t) => t.date).filter((d) => ISO.test(d || "")).sort().at(-1) || null;
/** New public records on a lead someone is watching or going after, since they last opened it. */
function updateFor(p) {
  const m = marksFor(p.id);
  if (p.manual || m.not_for_us || !(m.pursue || m.watching)) return null;
  const latest = latestRecord(p);
  if (!latest) return null;
  const n = (p.timeline || []).length;
  const seenDate = m.seen?.value || [m.pursue?.at, m.watching?.at].filter(Boolean).map((x) => x.slice(0, 10)).sort().at(-1) || "";
  const seenCount = m.seen ? Number(m.seen.detail) || 0 : n;
  if (latest <= seenDate && n <= seenCount) return null;
  const t = [...p.timeline].sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
  return { latest, n, text: `${fmtDate(t.date)}, ${t.source}: ${t.action || STAGE_LABEL[t.stage] || "mentioned again"}` };
}
/** Opening a lead counts as seeing its records: Today stops showing them as new. */
function markSeen(p) {
  const u = updateFor(p);
  if (!u || !state.me?.can_edit) return;
  mark(p, "seen", u.latest, String(u.n)).catch(() => null);
}

/** Everything to do, in one list: replies, this week's meetings, emails, due steps, stuck leads, then a few new leads. */
function buildQueue() {
  const today = state.out.today || todayStr();
  const items = [];
  const contactName = (planId, fallback) => planById(planId)?.contact.name || fallback || "them";
  for (const r of (state.out.replies || []).filter((x) => x.status === "new"))
    items.push({ key: "reply:" + r.id, type: "Reply", href: "#/reply/" + r.id, title: `${contactName(r.plan_id, r.from_addr)} wrote back`, sub: leadName(r.project_id), why: r.summary, btn: "Read it", order: 0 });
  for (const p of state.projects) {
    const u = updateFor(p);
    if (u) items.push({ key: "upd:" + p.id, type: isPublic(p) ? "Public job update" : "Update", href: "#/p/" + p.id, title: p.name, sub: place(p), why: u.text, btn: "Open", order: 0.5 });
  }
  for (const st of openSteps().filter((s) => s.kind === "meeting" && s.due >= today && s.due <= addDays(today, 7)))
    items.push({ key: "step:" + st.id, type: "Public meeting", href: "#/step/" + st.id, title: leadName(st.project_id), why: `On the agenda ${fmtDate(st.due)}${st.due === today ? " (today)" : ""}. Go and introduce Waller.`, btn: "Open", order: 1 });
  for (const pl of state.out.plans.filter((x) => x.status === "draft"))
    items.push({ key: "plan:" + pl.id, type: "Plan to look over", href: "#/review/" + pl.id, title: `Reach out to ${pl.contact.name}`, sub: leadName(pl.project_id), why: pl.draft.angle, btn: "Look it over", order: 2 });
  for (const m of state.out.messages.filter((x) => x.status === "waiting")) {
    const word = emailWord(m);
    const st = stepOfMessage(m);
    const why = m.kind === "first" ? (st && st.seq > 0 ? "The call didn't reach them. This puts it in writing." : "Approved but not sent yet.") : word === "Last email" ? "Still no answer. A last, polite note is ready." : "No answer yet. A short nudge is ready.";
    items.push({ key: "msg:" + m.id, type: m.kind === "first" ? "Email to send" : word, href: "#/msg/" + m.id, title: `${word} to ${contactName(m.plan_id, m.to_email)}`, sub: leadName(m.project_id) + stepOf(st), why, btn: "Look it over", order: 2 });
  }
  for (const st of openSteps().filter((s) => s.kind !== "meeting" && s.due <= today).sort((a, b) => a.due.localeCompare(b.due))) {
    const c = planById(st.plan_id)?.contact || {};
    const late = st.due < today ? ` (was due ${fmtDate(st.due)})` : "";
    const t = { call: ["Call", `Call ${c.name}`, "Call"], text: ["Text", `Text ${c.name}`, "Open"], letter: ["Letter", `Mail a letter to ${c.name}`, "Open"], check_in: ["Check in", `Check in on ${leadName(st.project_id)}`, "Update"] }[st.kind] || ["To do", leadName(st.project_id), "Open"];
    items.push({ key: "step:" + st.id, type: t[0], href: "#/step/" + st.id, title: t[1], sub: (st.kind === "check_in" ? c.name : leadName(st.project_id)) + stepOf(st), why: st.why + late, btn: t[2], order: 3 });
  }
  for (const pl of stuckPlans())
    items.push({ key: "stuck:" + pl.id, type: "Needs a next step", href: "#/stuck/" + pl.id, title: leadName(pl.project_id), sub: pl.contact.name, why: `Nothing is planned with ${firstName(pl.contact.name)} right now.`, btn: "Decide", order: 4 });
  const room = Math.max(0, NEW_LEADS_PER_DAY + (state.extraLeads || 0) - triagedToday());
  for (const p of untriaged().slice(0, room))
    items.push({ key: "lead:" + p.id, type: isPublic(p) ? "Public job" : "New lead", href: "#/p/" + p.id, title: p.name, sub: place(p), why: (maybeSameJob(p).length ? "Might be a job you already added by hand. " : "") + (isPublic(p) ? "Goes to public bid. " : "") + whyLine(p), btn: "Look at it", order: 5, fit: p.fit });
  return items.sort((a, b) => a.order - b.order);
}

/** After finishing something, go straight to the next thing on the list (or the "done" screen). */
async function next(doneKey) {
  await loadOutreach();
  const items = buildQueue().filter((x) => x.key !== doneKey);
  const href = items[0]?.href || "#/";
  if (location.hash === href) route();
  else location.hash = href;
}

function queuedBanner() {
  const q = state.out.messages.filter((m) => m.status === "queued");
  if (!q.length) return "";
  return q.map((m) => {
    const mins = Math.max(0, Math.ceil((Date.parse(m.due_at) - Date.now()) / 60000));
    return `<div class="banner">Email to ${esc(planById(m.plan_id)?.contact.name || m.to_email)} goes out ${mins ? `in ${mins} minute${mins === 1 ? "" : "s"}` : "now"}.${m.error ? ` <span class="err">Outlook said: ${esc(m.error)}</span>` : ""} ${state.me.can_edit ? `<button class="btn" data-undo="${m.id}">Undo</button>` : ""}</div>`;
  }).join("");
}
function wireUndo(after) {
  document.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      setOut(await api("/api/outreach/undo", { message_id: Number(b.dataset.undo) }));
      toast("Stopped. It didn't go out.");
      after();
    } catch (e) {
      toast(e.message);
    }
  }));
}

/** The picture beside each kind of thing on Today. */
const TYPE_ICON = { Reply: "reply", "Public job update": "doc", Update: "doc", "Public meeting": "day", "Email to look over": "mail", "Plan to look over": "note", "Email to send": "mail", "Follow-up": "mail", "Last email": "mail", Call: "phone", Text: "text", Letter: "doc", "Check in": "check", "Needs a next step": "next", "Public job": "site", "New lead": "site" };
const queueIcon = (x) => IC[TYPE_ICON[x.type] || "check"];

/** The orange count on the Today tab: how many things are waiting, from any page. */
function showTodoCount(n = buildQueue().length) {
  const el = document.getElementById("todo");
  if (!el) return;
  el.hidden = !n;
  el.textContent = n > 99 ? "99+" : String(n);
  el.setAttribute("aria-label", `${n} to do`);
}

function renderToday() {
  const items = buildQueue();
  showTodoCount(items.length);
  const more = untriaged().length - items.filter((x) => x.type === "New lead").length;
  const d = new Date();
  const updated = state.meta?.data_updated ? new Date(state.meta.data_updated) : null;
  const [first, ...rest] = items;
  const kind = (x) => `<div class="qtype">${esc(x.type)}${x.fit ? `<span class="fitword ${fitClass(x.fit)}">${esc(fitWord(x.fit))}</span>` : ""}</div>`;
  main(`
    <h1>Today</h1>
    <p class="sub">${d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}${items.length ? `. ${items.length} thing${items.length === 1 ? "" : "s"} to do${items.length > 1 ? ", and each one takes you to the next" : ""}.` : ""}</p>
    ${queuedBanner()}
    ${first
      ? `<a class="nextup" href="${esc(first.href)}">
          ${kind(first)}
          <div class="nu-title${first.title.length > 56 ? " long" : ""}">${esc(first.title)}</div>
          ${first.sub ? `<div class="nu-sub">${esc(first.sub)}</div>` : ""}
          ${first.why ? `<div class="nu-why">${esc(first.why)}</div>` : ""}
          <span class="btn big">${esc(first.btn)}</span>
        </a>
        ${rest.length ? `<h2>After that</h2>
          <div class="rows queue">${rest.map((x) => `
            <a class="qrow" href="${esc(x.href)}">
              <span class="qico">${queueIcon(x)}</span>
              <div class="qmain">
                ${kind(x)}
                <div class="qtitle">${esc(x.title)}</div>
                ${x.sub ? `<div class="qsub">${esc(x.sub)}</div>` : ""}
                ${x.why ? `<div class="qwhy">${esc(x.why)}</div>` : ""}
              </div>
              ${IC.chev}
            </a>`).join("")}</div>` : ""}`
      : `<div class="done"><div class="check">${IC.check}</div><h2>You're done for today.</h2><p>New leads come in every morning.</p></div>`}
    ${more > 0 && state.me.can_edit ? `<p class="center foot"><button class="btn" id="moreLeads">Show ${Math.min(3, more)} more new lead${Math.min(3, more) === 1 ? "" : "s"}</button><br><span class="small muted">${more} not looked at yet</span></p>` : ""}
    <p class="small muted center foot">${updated ? `Leads last updated ${updated.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${updated.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}. ` : ""}<a href="#/board">See all leads</a></p>
  `);
  document.getElementById("moreLeads")?.addEventListener("click", () => {
    state.extraLeads = (state.extraLeads || 0) + 3;
    renderToday();
  });
  wireUndo(renderToday);
}

// ---------- Marks, from any page ----------

async function mark(p, kind, value = "", detail = "", person = "") {
  const also_ids = (p.keys || []).filter((k) => k !== p.id);
  const { marks } = await api("/api/marks", { project_id: p.id, also_ids, kind, value, detail, person });
  const mine = new Set([p.id, ...(p.keys || [])]);
  const changed = new Set(marks.map((r) => r.project_id));
  setMarks([...state.marksRaw.filter((r) => !mine.has(r.project_id) && !changed.has(r.project_id)), ...marks]);
  showTodoCount();
}
async function unmark(p, row) {
  const { marks } = await api("/api/marks/remove", { id: row.id });
  const changed = new Set([p.id, ...(p.keys || []), ...marks.map((r) => r.project_id)]);
  setMarks([...state.marksRaw.filter((r) => !changed.has(r.project_id)), ...marks]);
  showTodoCount();
}

// ---------- Lead page ----------

const STAGES = [["meeting_set", "Meeting set"], ["bid_invite", "Invited to bid"], ["bid_submitted", "Bid is in"], ["won", "Won it"], ["lost", "Lost it"]];
function stageOf(planIds) {
  const order = STAGES.map((x) => x[0]);
  let best = -1;
  for (const e of state.out.events) if (planIds.includes(e.plan_id)) best = Math.max(best, order.indexOf(e.kind));
  return best >= 0 ? order[best] : null;
}

/** A set of answers as big buttons, two across. An answer marked "primary" goes full width on top; an odd one out at the end goes full width too. */
function choiceGrid(list, attr) {
  const plain = list.filter((x) => !x[2]);
  const odd = plain.length % 2 ? plain.at(-1)[0] : null;
  return `<div class="bigbtns grid2">${list.map(([k, v, cls]) => `<button class="btn big${cls ? " " + cls : ""}${!cls && k === odd ? " wide" : ""}" data-${attr}="${esc(k)}">${esc(v)}</button>`).join("")}</div>`;
}

/** The one thing to do next on a lead someone is chasing. */
function nextForLead(p) {
  const plans = plansFor(p);
  const ids = plans.map((x) => x.id);
  const today = state.out.today || todayStr();
  const draft = plans.find((x) => x.status === "draft");
  if (draft) return { label: `Look over the plan for ${firstName(draft.contact.name)}`, href: "#/review/" + draft.id };
  const reply = (state.out.replies || []).find((r) => r.status === "new" && ids.includes(r.plan_id));
  if (reply) return { label: "Read their reply", href: "#/reply/" + reply.id };
  const queued = state.out.messages.find((m) => m.status === "queued" && ids.includes(m.plan_id));
  if (queued) return { text: `The email to ${planById(queued.plan_id)?.contact.name} is about to go out.` };
  const waiting = state.out.messages.find((m) => m.status === "waiting" && ids.includes(m.plan_id));
  if (waiting) return { label: waiting.kind === "first" ? "Send the email" : emailWord(waiting) === "Last email" ? "Send the last email" : "Send the follow-up", href: "#/msg/" + waiting.id };
  // What's coming: the earliest open step, or an email that's set for a later day.
  const st = openSteps().filter((s) => ids.includes(s.plan_id)).sort((a, b) => a.due.localeCompare(b.due))[0];
  const sched = state.out.messages.filter((m) => m.status === "scheduled" && ids.includes(m.plan_id)).sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)))[0];
  const schedDay = sched ? String(sched.due_at).slice(0, 10) : "";
  if (st && (!sched || st.due <= schedDay)) {
    const c = planById(st.plan_id)?.contact || {};
    const what = { call: `Call ${c.name}`, text: `Text ${c.name}`, letter: `Mail the letter to ${c.name}`, meeting: "Go to the public meeting", check_in: "Check in" }[st.kind] || "Next step";
    return st.due <= today ? { label: what, href: "#/step/" + st.id } : { text: `Next: ${what}, ${fmtDay(st.due)}. It shows up on Today that day.`, href: "#/step/" + st.id, label2: "Do it now" };
  }
  if (sched) return { text: `Next: ${emailWord(sched).toLowerCase()} to ${planById(sched.plan_id)?.contact.name}, ${fmtDay(schedDay)}. You look it over before it goes.`, early: sched.id };
  const stuck = stuckPlans().find((x) => ids.includes(x.id));
  if (stuck) return { label: "Decide the next step", href: "#/stuck/" + stuck.id };
  if (plans.some((x) => x.status === "active" || x.status === "draft")) return null;
  return { none: true };
}

// ---------- A lead in plain words ----------

/** While the app's Claude key is missing, say so before anyone taps, and say who can fix it. */
const writerOff = () => state.out.writer_ready === false && !!state.out.today;
function writerOffHtml() {
  if (!writerOff()) return "";
  const who = state.me.role === "owner" ? `<a href="#/help/settings">See how to switch it on</a> (two minutes, in Cloudflare).` : `${esc(state.out.owner_name || "The app's owner")} can switch it on in two minutes.`;
  return `<div class="notice">${IC.warn}<div><b>Writing is switched off.</b> The app can't write emails or call notes until its Claude key is added. ${who} Until then you can still call or email from the People list and log it under History.</div></div>`;
}

/** Research text with its phone numbers, email addresses and links made tappable. */
function linked(text) {
  return pieces(text).map((x) => (x.tel ? `<a href="tel:${esc(x.tel)}">${esc(x.text)}</a>` : x.email ? `<a href="mailto:${esc(x.email)}">${esc(x.text)}</a>` : x.url ? `<a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">${esc(host(x.url))}</a>` : esc(x.text))).join("");
}

/** The short version of a lead: where it stands, why it got its label, and who's behind it. All from what the daily run saved. */
function briefHtml(p, r) {
  if (p.manual) return "";
  const st = standing(p);
  const why = plainReasons(p, kindOf(p));
  const bad = [...why.bad];
  if (r?.builder_already_chosen && !bad.some((x) => x.startsWith("A builder is already named"))) bad.push("A web page says a builder may already be picked");
  const good = why.good.slice(0, 4);
  const parts = [];
  if (st) {
    const from = [st.doc === "agenda" || st.doc === "minutes" ? `${st.source} ${st.doc}` : st.source, `${st.read ? "as of " : ""}${fmtWhen(st.date) || "date unknown"}`].filter(Boolean).join(", ");
    const see = { agenda: "See the agenda", minutes: "See the minutes", news: "See the story" }[st.doc] || "See the page";
    parts.push(`<div class="b-part"><h3>Where it stands</h3>
      <p>${esc(st.text)}</p>
      <p class="b-src">${esc(from)}.${st.url ? ` <a href="${esc(safeUrl(st.url))}" target="_blank" rel="noopener">${see}</a>` : ""}</p>
      ${st.flag ? `<p class="b-flag">${IC.warn}<span>${esc(FLAG_WORDS[st.flag])}</span></p>` : ""}</div>`);
  }
  const whyHead = { Strong: "Why it's a great fit", Maybe: "Why it's worth a look", "Long shot": "Why it's a long shot", Skip: "Why it's a skip" }[p.fit] || "Why it got its label";
  if (good.length || bad.length) parts.push(`<div class="b-part"><h3>${whyHead}</h3>
    <ul class="b-why">${good.map((x) => `<li class="yes">${IC.check}<span>${esc(x)}</span></li>`).join("")}${bad.map((x) => `<li class="no">${IC.warn}<span>${esc(x)}</span></li>`).join("")}</ul></div>`);
  if (r?.summary) parts.push(`<div class="b-part"><h3>Who's behind it, and how to reach them</h3>
    <p>${linked(endCleanly(r.summary))}</p>
    <p class="b-src">Written by the app's web research${r.researched_at ? ` on ${esc(fmtDate(r.researched_at))}` : ""}. Check a name or number before you count on it.</p></div>`);
  else if (p.fit === "Strong" || p.fit === "Maybe") parts.push(`<div class="b-part"><h3>Who's behind it</h3><p class="muted">Web research hasn't run on this one yet. It runs every morning, best leads first.</p></div>`);
  return parts.length ? `<section class="brief">${parts.join("")}</section>` : "";
}

// ---------- The plan with one person ----------

const STEP_ICON = { email: "mail", call: "phone", text: "text", letter: "doc" };
const CALL_DONE = { voicemail: "left a voicemail", no_answer: "no answer", interested: "they're interested", not_now: "not right now", meeting: "meeting set", no: "not interested" };
/** What a finished step is called, with what came of it: "Called Jim: left a voicemail". */
function stepDoneWords(st, first) {
  if (st.kind === "email") return st.piece === "closing" ? "Sent the last email" : st.piece === "follow_up" ? "Sent the follow-up" : `Emailed ${first}`;
  if (st.kind === "call") return `Called ${first}${CALL_DONE[st.result] ? `: ${CALL_DONE[st.result]}` : ""}`;
  if (st.kind === "text") return `Texted ${first}`;
  if (st.kind === "letter") return `Mailed ${first} a letter`;
  return "Done";
}
/** Why the rest of a plan was dropped, going by how its leftover steps were closed. */
function droppedWords(result, first) {
  if (result === "answered") return `${first} answered, so the rest of the plan was dropped. A person takes it from here.`;
  if (result === "stopped") return "The plan was stopped, so the rest was dropped.";
  if (result === "do_not_contact") return `${first} asked not to be contacted, so the rest was dropped.`;
  return "The rest of the plan was dropped.";
}
/** One row of a plan: a picture for the kind of step, what it is, and when. */
const stepRow = (cls, icon, title, when) => `<li class="${cls}"><span class="s-ico">${icon}</span><div><b>${esc(title)}</b><span>${esc(when)}</span></div></li>`;

/** A plan on its lead's page: what's been done (when, and by whom), what's next, and what's still to come. */
function planHtml(pl, canEdit) {
  const steps = planSteps(pl.id);
  if (!steps.length) return "";
  const def = campaignById(pl.campaign);
  const first = firstName(pl.contact.name);
  const today = state.out.today || todayStr();
  const cur = steps.find((x) => x.status === "open");
  // Days for the steps still to come are counted on from the open step's day, the way the server will set them.
  let day = cur && cur.due > today ? cur.due : today;
  let dropped = null;
  const rows = [];
  steps.forEach((x, i) => {
    const icon = IC[STEP_ICON[x.kind] || "check"];
    const name = stepName(steps, i, first);
    if (x.status === "done") rows.push(stepRow("s-done", IC.check, stepDoneWords(x, first), `${fmtDate(x.done_at)}${x.done_by ? `, ${x.done_by}` : ""}`));
    else if (x.status === "skipped" && (x.result === "skip" || x.result === "bounced")) rows.push(stepRow("s-skip", icon, name.replace(/ if there's no answer$/, ""), x.result === "bounced" ? "Dropped: the email address bounced" : `Skipped ${fmtDate(x.done_at)}${x.done_by ? `, ${x.done_by}` : ""}`));
    else if (x.status === "skipped") dropped ||= x.result || "other";
    else if (x.status === "open") {
      const m = x.message_id ? state.out.messages.find((y) => y.id === x.message_id) : null;
      rows.push(stepRow("s-now", icon, name, m?.status === "queued" ? "Going out in a few minutes" : x.due <= today ? "Next up: today" : `Next up: ${fmtDay(x.due)}`));
    } else {
      day = x.wait > 0 ? workday(planAddDays(day, x.wait)) : day;
      rows.push(stepRow("s-later", icon, name, x.kind === "text" && !x.wait ? "Right after the call" : fmtDay(day)));
    }
  });
  const live = pl.status === "active" && steps.some((x) => x.status === "open" || x.status === "planned");
  const note = dropped ? droppedWords(dropped, first)
    : live ? `Each step shows up on Today on its day. The plan stops by itself as soon as ${first} answers.`
    : "Every step is done. In two weeks the app asks whether anything came back.";
  return `<section class="plan">
    <div class="plan-head"><h2>The plan with ${esc(pl.contact.name)}</h2>${def ? `<span class="tag">${esc(def.name)}</span>` : ""}</div>
    <ol class="steps">${rows.join("")}</ol>
    <p class="small muted">${esc(note)}</p>
    ${canEdit && live ? `<div class="btns"><button class="btn" data-stop-plan="${pl.id}">Stop this plan</button></div>` : ""}
  </section>`;
}

/** What's been done on a lead so far, in one line: "2 emails, 1 call and 1 text so far. No answer yet." */
function activityLine(p) {
  const ids = new Set(plansFor(p).map((x) => x.id));
  const keys = new Set([p.id, ...(p.keys || [])]);
  const ev = state.out.events.filter((e) => ids.has(e.plan_id));
  const n = (...kinds) => ev.filter((e) => kinds.includes(e.kind)).length;
  const notes = state.marksRaw.filter((r) => keys.has(r.project_id) && r.kind === "note");
  const note = (v) => notes.filter((r) => r.value === v).length;
  const counts = [
    [n("email_sent", "follow_up_sent") + note("I emailed from my own email"), "email", "emails"],
    [n("talked", "left_voicemail", "no_answer") + note("I called them"), "call", "calls"],
    [n("text_sent"), "text", "texts"],
    [n("letter_mailed"), "letter", "letters"],
    [n("went_to_meeting") + note("We met"), "meeting", "meetings"],
  ].filter((x) => x[0]).map(([k, one, many]) => `${k} ${k === 1 ? one : many}`);
  if (!counts.length) return "";
  const heard = n("talked", "replied_interested", "replied_not_now", "meeting_set", "wrong_person", "not_interested", "bid_invite", "bid_submitted", "won", "lost") + note("They called") + note("We met") > 0
    || (state.out.replies || []).some((r) => ids.has(r.plan_id) && !["bounce", "out_of_office"].includes(r.kind));
  const list = counts.length > 1 ? `${counts.slice(0, -1).join(", ")} and ${counts.at(-1)}` : counts[0];
  return `${list} so far. ${heard ? "They've answered." : "No answer yet."}`;
}

function renderLead(id) {
  const p = state.byId.get(id);
  if (!p) return main(`<a class="back" href="#/">${IC.back}Today</a><div class="empty">This project isn't in today's list. It may have been joined to another one.</div>`);
  const m = marksFor(p.id);
  const canEdit = state.me?.can_edit;
  const c = bestContact(p);
  const r = researchFor(p);
  const flow = state.triage?.id === p.id ? state.triage.step : null;
  const plans = plansFor(p);
  const stage = stageOf(plans.map((x) => x.id));

  let action = "";
  if (!canEdit) action = "";
  else if (flow === "knew") {
    action = `<div class="ask"><div class="q">Had Waller already heard about this job?</div>
      ${state.me.knew_how.includes("New to us") ? `<div class="bigbtns"><button class="btn big primary" data-knew="New to us">No, it's new to us</button></div>
      <p class="heard">Yes, through:</p>` : ""}
      ${choiceGrid(state.me.knew_how.filter((v) => v !== "New to us").map((v) => [v, v]), "knew")}
      <p class="small muted">This is how Mr. Waller will judge whether the app finds work earlier.</p></div>`;
  } else if (flow === "why_no") {
    action = `<div class="ask"><div class="q">Why isn't it for Waller?</div>
      ${choiceGrid(state.me.not_for_us_why.map((v) => [v, v]), "no")}
      <p><button class="btn" id="cancelNo">Never mind</button></p></div>`;
  } else if (flow === "writing") {
    action = `<div class="ask"><div class="q">Writing the plan for ${esc(c?.name || "them")}…</div><p class="muted">The email, what to say on the phone, and the follow-ups. About 20 seconds.</p></div>`;
  } else if (isPublic(p) && !m.pursue && !m.not_for_us && !m.watching) {
    action = `<div class="ask"><div class="q">Public job: watch for the bid?</div>
      <p class="small" style="margin-top:0">${esc(p.lane_why ? p.lane_why[0].toUpperCase() + p.lane_why.slice(1) : "A public owner")}. Public owners have to take the lowest bid${p.state === "PA" ? " (in Pennsylvania, as separate contracts for each trade)" : ""}, so an early email won't win it. Watch it, and bid it when it's advertised.</p>
      <div class="bigbtns two"><button class="btn big primary" id="watch">Watch for the bid</button><button class="btn big" id="nope">Not for us</button></div>
      <p class="small muted">Any new meeting record about it shows up on Today. <a href="#" id="goAnyway">Reach out anyway</a> (for example, if they're using design-build).</p></div>`;
  } else if (isPublic(p) && m.watching && !m.pursue && !m.not_for_us) {
    action = `<div class="ask quiet">Watching for the bid since ${esc(fmtDate(m.watching.at))}. New meeting records about it show up on Today.
      <div class="btns" style="margin-top:8px"><button class="btn" id="unwatch">Stop watching</button><button class="btn" id="goAnyway">Reach out anyway</button></div></div>`;
  } else if (!m.pursue && !m.not_for_us) {
    action = `<div class="ask"><div class="q">Worth going after?</div>
      <div class="bigbtns two"><button class="btn big primary" id="go">Go after it</button><button class="btn big" id="nope">Not for us</button></div>
      ${c ? `<p class="small muted">"Go after it" sets up a plan to reach ${esc(c.name)}${c.organization ? ` at ${esc(c.organization)}` : ""}, starting with ${c.email ? "an email" : c.phone ? "a phone call" : "a letter"}. You see every step before anything goes out.</p>` : `<p class="small muted">No email, phone or address found for anyone on this one yet. "Go after it" keeps it on your list until research finds one.</p>`}
      ${c ? writerOffHtml() : ""}</div>`;
  } else if (m.not_for_us) {
    action = `<div class="ask quiet">Marked not for us${m.not_for_us.value ? ` (${esc(m.not_for_us.value.toLowerCase())})` : ""} by ${esc(m.not_for_us.by_name)}. <button class="btn" id="undoNo">Undo</button></div>`;
  } else {
    const n = nextForLead(p);
    if (n?.none) {
      action = `<div class="ask">${!c ? `<div class="q">No one's named yet</div><p class="muted">Research runs every morning. When it finds the owner or architect, this lead comes back to Today.</p>`
        : writerOff() ? `<div class="q">Reach out to ${esc(c.name)}</div>${writerOffHtml()}`
        : `<div class="q">Reach out to ${esc(c.name)}?</div><button class="btn big primary" id="write">Set up the plan</button><p class="small muted">Starts with ${c.email ? "an email" : c.phone ? "a phone call" : "a letter"}. You see every step before anything goes out.</p>`}</div>`;
    } else if (n) {
      action = `<div class="ask">${n.text ? `<p style="margin:0 0 8px">${esc(n.text)}</p>` : ""}${n.label ? `<a class="btn big primary" href="${esc(n.href)}">${esc(n.label)}</a>` : n.early ? `<button class="btn" data-early="${n.early}">Look it over now</button>` : n.label2 ? `<a class="btn" href="${esc(n.href)}">${esc(n.label2)}</a>` : ""}</div>`;
    }
  }

  // The facts at a glance. The full detail on each person is under People, so a long title is left out here.
  const upcoming = p.next_date && p.next_date >= todayStr();
  const sizeBits = [p.building_sqft && p.size?.how !== "sqft" ? `${Number(p.building_sqft).toLocaleString()} sq ft` : "", p.acres ? `${p.acres} acres` : ""].filter(Boolean);
  const sizeMain = p.size ? cap(sizeShort(p)) : sizeBits.join(", ") || p.size_text || "Not known yet";
  const sizeSub = p.size ? [p.size.basis, ...sizeBits].filter(Boolean).join(", ") : "";
  const cWhere = c ? joinParts([c.title && c.title.length <= 40 ? c.title : "", c.organization]) : "";
  // A web page or news story isn't a meeting: its date is when it was read or printed, so it's "in the records".
  const lastDoc = standing(p)?.doc;
  const facts = [
    ["What it is", esc(kindOf(p)), "wide"],
    ["Size", `${esc(sizeMain)}${sizeSub ? `<span>${esc(sizeSub)}</span>` : ""}`],
    [p.manual ? "Added" : upcoming ? "Next on an agenda" : lastDoc === "agenda" || lastDoc === "minutes" ? "Last on an agenda" : "Last in the records", esc(p.manual ? fmtDate(p.first_seen) : upcoming ? fmtDate(p.next_date) : fmtWhen(p.last_seen) || "Not known")],
    ["Best person to reach", c ? `${esc(c.name)}${cWhere ? `<span>${esc(cWhere)}</span>` : ""}` : "Not found yet", "wide"],
  ];

  // Once someone has decided to go after it, what to do next comes first. Before that, the short version comes first.
  const chasing = !!m.pursue && !m.not_for_us && !flow;
  const plansShown = plans.filter((x) => x.status === "active").map((x) => planHtml(x, canEdit)).join("");
  const stageHtml = canEdit && plans.length && m.pursue ? `<div class="stage"><b>How far has it gone?</b> <span class="small muted">Tap when it gets there.</span><div class="btns">${STAGES.map(([k, v]) => `<button class="btn ${stage === k ? "on" : ""}" data-stage="${k}">${esc(v)}</button>`).join("")}</div></div>` : "";
  // The record's own words are shown when they add something to the one-line summary under "Where it stands".
  const rec = p.manual ? null : newestRecord(p);
  const verbatim = String(rec?.quote || "").replace(/\s+/g, " ").trim();
  const said = verbatim.length >= 40 ? (verbatim.length > 320 ? verbatim.slice(0, 317).replace(/\s+\S*$/, "") + "…" : verbatim) : "";
  const sofar = activityLine(p);

  const people = contactsFor(p);
  const dir = buildPeople();
  const keysSet = new Set([p.id, ...(p.keys || [])]);
  const same = canEdit ? maybeSameJob(p) : [];
  const writing = new Set(plans.filter((x) => x.status !== "stopped").map((x) => x.contact.name.toLowerCase()));
  // People in the order they're useful: whoever Waller is already writing to, anyone added by hand, then the easiest to reach.
  const reachRank = (c) => (writing.has(c.name.toLowerCase()) ? 0 : c.manual ? 1 : c.email ? 2 : c.phone ? 3 : c.address ? 4 : 5);
  const inOrder = people.map((c, i) => ({ c, i })).sort((a, b) => reachRank(a.c) - reachRank(b.c) || (ROLE_RANK[a.c.role] ?? 5) - (ROLE_RANK[b.c.role] ?? 5) || a.i - b.i);
  /** `i` is the person's place in contactsFor(p) (what the Write button sends); `pos` is where they sit on the page. */
  const personLine = ({ c, i }, pos) => {
    const e = entryFor(dir, c);
    const elsewhere = e ? [...e.leads.keys()].filter((id) => !keysSet.has(id)).length : 0;
    const touched = e ? e.touches.some((t) => !keysSet.has(state.keyIndex.get(t.project_id) || t.project_id)) : false;
    const blocked = dncFor(c);
    const badge = blocked ? `<span class="tag no">Asked not to be contacted</span>` : touched ? `<span class="tag watch">In touch on another lead</span>` : elsewhere ? `<span class="tag">On ${elsewhere} other lead${elsewhere === 1 ? "" : "s"}</span>` : "";
    const canWrite = canEdit && m.pursue && !blocked && !writerOff() && !writing.has(c.name.toLowerCase()) && (c.email || c.phone || c.address);
    const reach = [
      c.phone ? `<a class="btn" href="tel:${esc(String(c.phone).replace(/[^\d+]/g, ""))}">${IC.phone}<span>${esc(c.phone)}</span></a>` : "",
      c.email ? `<a class="btn" href="mailto:${esc(c.email)}">${IC.mail}<span>${esc(c.email)}</span></a>` : "",
      canWrite ? `<button class="btn" data-write="${i}">${IC.note}<span>Reach out to ${ORGISH.test(c.name) ? "them" : esc(firstName(c.name))}</span></button>` : "",
    ].filter(Boolean).join("");
    return `<div class="prow${pos >= PEOPLE_SHOWN ? " p-more" : ""}" ${pos >= PEOPLE_SHOWN ? "hidden" : ""}>${avatar(c.name)}<div class="pmain">
        <div class="name">${e ? `<a href="${personHref(e)}">${esc(c.name)}</a>` : esc(c.name)} ${badge}</div>
        <div class="meta">${esc(joinParts([roleWord(c.role) === "Other" ? "" : roleWord(c.role), c.title, c.organization]))}</div>
        ${!c.phone && !c.email ? `<div class="meta">${c.address ? esc(c.address) : "No phone or email yet"}</div>` : ""}
        ${reach ? `<div class="reach">${reach}</div>` : ""}</div></div>`;
  };

  main(`
    ${leadBack()}
    <div class="lead-top">
      <div class="fitword big ${fitClass(p.fit)}">${esc(fitWord(p.fit))}</div>${isPublic(p) ? ` <span class="tag pub">Public bid</span>` : ""}
      <h1${p.name.length > 56 ? ` class="long"` : ""}>${esc(p.name)}</h1>
      <div class="where">${esc(place(p))}</div>
    </div>
    ${same.length ? `<div class="ask quiet join"><div class="q">Might be the same job as ${same.length === 1 ? "this one" : "one of these"}</div>
      ${same.map((x) => `<div class="dupe"><div><a href="#/p/${esc(x.id)}"><b>${esc(x.name)}</b></a><div class="small muted">${esc(place(x))} · ${esc(fitWord(x.fit))}${x.manual ? ` · added by ${esc(x.manual.by_name)}` : ""}</div></div>
        <div class="btns"><button class="btn primary" data-join="${esc(x.id)}">Same job: join them</button><button class="btn" data-notsame="${esc(x.id)}">Different job</button></div></div>`).join("")}
      <p class="small muted">Joining keeps one lead with everything from both. It can be undone under More details.</p></div>` : ""}
    <dl class="tb">${facts.map(([k, v, wide]) => `<div${wide ? ` class="wide"` : ""}><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>
    ${chasing ? `${action}<div class="err" id="err"></div>${plansShown}${stageHtml}` : ""}
    ${briefHtml(p, r)}
    ${chasing ? "" : `${action}<div class="err" id="err"></div>${plansShown}${stageHtml}`}

    ${p.manual ? `<section class="sec"><h2>What was typed in</h2>
      <blockquote class="quote">${p.manual.detail ? `“${esc(p.manual.detail)}”` : "Nothing typed in about it yet."}<cite>Added by hand by ${esc(p.manual.by_name)}, ${esc(fmtDate(String(p.manual.at)))}${p.manual.heard_from ? `. Heard from: ${esc(p.manual.heard_from.toLowerCase())}` : ""}.${canEdit ? ` <a href="#/add/${esc(p.manual.id)}">Change it</a>` : ""}</cite></blockquote></section>`
      : said ? `<section class="sec"><h2>In the record's own words</h2>
      <blockquote class="quote">“${esc(said)}”<cite>${esc(rec.source)}, ${esc(fmtWhen(rec.date) || "date unknown")}.${rec.url ? ` <a href="${esc(safeUrl(rec.url))}" target="_blank" rel="noopener">See the ${esc((DOC_LABEL[rec.doc_type] || "document").toLowerCase())}</a>` : ""}</cite></blockquote></section>` : ""}

    <section class="sec"><div class="sec-head"><h2>People</h2>${canEdit ? `<button class="btn" id="pfOpen">${IC.plus}Add a person</button>` : ""}</div>
      ${canEdit ? personFormHtml() : ""}
      ${people.length ? `<div class="rows">${inOrder.map(personLine).join("")}</div>${people.length > PEOPLE_SHOWN ? `<button class="more" id="morePeople">Show all ${people.length} people</button>` : ""}` : `<p class="muted small">No one named yet.${p.manual ? "" : " Research runs every morning."}</p>`}
    </section>

    <section class="sec"><div class="sec-head"><h2>History</h2>${canEdit ? `<button class="btn" id="logOpen">${IC.plus}Add a note or log a call</button>` : ""}</div>
      ${canEdit ? logFormHtml(people.map((c) => c.name)) : ""}
      ${sofar ? `<p class="sofar">${esc(sofar)}</p>` : ""}
      ${historyHtml(historyFor(p), { limit: 6 })}
    </section>

    <details class="more" ${state.openMore ? "open" : ""}>
      <summary>More details</summary>
      <div class="panel box"><h3>What we know</h3>
        <dl class="facts">${[["Work", workLabel(p.work_type)], ["Building", useLabel(p.building_use)], ["Size", sizeText(p) || p.size_text], ["Address", p.address], ["County plan #", (p.county_plan_numbers || []).join(", ")], ["Parcel", (p.parcel_ids || []).join(", ")], ["First seen", fmtDate(p.first_seen)], ["Last seen", fmtDate(p.last_seen)], ["Found in", (p.sources || []).join("; ")]].filter((x) => x[1]).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
        ${(p.other_names || []).length ? `<p class="small muted">Also called: ${esc(p.other_names.slice(0, 6).join("; "))}</p>` : ""}</div>
      ${p.manual ? "" : `<div class="panel box"><h3>What the research found</h3>${whoPanel(p)}</div>`}
      ${p.manual ? "" : `<div class="panel box"><h3>Why it's "${esc(fitWord(p.fit))}" (score ${p.score})</h3>
        <ul class="reasons">${(p.reasons || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
        <p class="small muted">Great fit is 60 or more. Worth a look is 40 to 59. Houses are always Skip.</p></div>`}
      ${canEdit ? `<div class="panel box"><h3>Had Waller already heard about it?</h3>
        <div class="btns">${state.me.knew_how.map((v) => `<button class="btn ${m.knew?.value === v ? "on" : ""}" data-knew2="${esc(v)}">${esc(v === "New to us" ? "No, new to us" : v)}</button>`).join("")}</div>
        ${m.knew ? `<p class="small muted">Answered by ${esc(m.knew.by_name)} on ${esc(fmtDate(m.knew.at))}.</p>` : ""}</div>` : ""}
      ${canEdit ? `<div class="panel box"><h3>Same job as another lead?</h3>
        ${(p.merged || []).length ? `<p class="small">Joined here: ${p.merged.map((x) => `${esc(x.name)} <a href="#" data-unmerge="${esc(x.id)}" class="small">undo</a>`).join("; ")}</p>` : ""}
        <input id="sameq" class="inp" placeholder="Type part of the other lead's name"><div id="samehits" class="btns col"></div></div>` : ""}
      ${canEdit && p.manual ? `<p><a class="btn" href="#/add/${esc(p.manual.id)}">Change or remove this lead</a></p>` : ""}
      ${canEdit && m.pursue ? `<p><button class="btn" id="stopChasing">Stop going after this lead</button></p>` : ""}
    </details>
  `);
  wireHistory();
  document.getElementById("morePeople")?.addEventListener("click", (e) => {
    document.querySelectorAll(".p-more").forEach((el) => (el.hidden = false));
    e.currentTarget.remove();
  });
  markSeen(p);
  wireLogForm(() => p, () => renderLead(p.id));
  wirePersonForm(p.id, () => renderLead(p.id));
  document.querySelectorAll("[data-join]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await mark(p, "same_as", b.dataset.join);
      toast("Joined into one lead.");
      const to = state.keyIndex.get(p.id) || p.id;
      if (location.hash === "#/p/" + to) renderLead(to);
      else location.hash = "#/p/" + to;
    } catch (e) {
      toast(e.message);
      b.disabled = false;
    }
  }));
  document.querySelectorAll("[data-notsame]").forEach((b) => b.addEventListener("click", () => {
    let d = [];
    try {
      d = JSON.parse(localStorage.getItem("wl-notsame") || "[]");
    } catch {}
    d.push([p.id, b.dataset.notsame].sort().join("|"));
    try {
      localStorage.setItem("wl-notsame", JSON.stringify(d));
    } catch {}
    renderLead(p.id);
  }));

  const err = document.getElementById("err");
  const guard = (f) => async (...a) => {
    err.textContent = "";
    try {
      await f(...a);
    } catch (e) {
      err.textContent = e.message;
      state.triage = null;
    }
  };
  document.querySelector("details.more")?.addEventListener("toggle", (e) => (state.openMore = e.target.open));

  // Go after it -> had we heard of it? -> write the plan's pieces -> look it over and pick the plan.
  const startWriting = async () => {
    const contact = bestContact(p);
    if (!contact) {
      state.triage = null;
      toast("On your list. It comes back to Today when research names someone.");
      return next("lead:" + p.id);
    }
    if (writerOff()) {
      // Nothing can be written yet. The lead is on the list, and its page says why and who can fix it.
      state.triage = null;
      return renderLead(p.id);
    }
    state.triage = { id: p.id, step: "writing" };
    renderLead(p.id);
    try {
      setOut(await api("/api/outreach/draft", { project_id: p.id, contact }));
    } finally {
      state.triage = null;
    }
    const pl = plansFor(p).filter((x) => x.status === "draft").sort((a, b) => b.id - a.id)[0];
    location.hash = pl ? "#/review/" + pl.id : "#/p/" + p.id;
  };
  document.getElementById("go")?.addEventListener("click", guard(async () => {
    await mark(p, "pursue");
    if (m.knew) return startWriting();
    state.triage = { id: p.id, step: "knew" };
    renderLead(p.id);
  }));
  document.querySelectorAll("[data-knew]").forEach((b) => b.addEventListener("click", guard(async () => {
    await mark(p, "knew", b.dataset.knew);
    if (state.triage?.then === "watch") {
      state.triage = null;
      toast("Watching. New meeting records about it will show up on Today.");
      return next("lead:" + p.id);
    }
    await startWriting().catch((e) => {
      renderLead(p.id);
      document.getElementById("err").textContent = e.message;
    });
  })));
  document.getElementById("write")?.addEventListener("click", guard(startWriting));
  document.getElementById("watch")?.addEventListener("click", guard(async () => {
    await mark(p, "watching");
    const u = updateFor(p);
    if (u) await mark(p, "seen", u.latest, String(u.n));
    if (marksFor(p.id).knew) {
      toast("Watching. New meeting records about it will show up on Today.");
      return next("lead:" + p.id);
    }
    state.triage = { id: p.id, step: "knew", then: "watch" };
    renderLead(p.id);
  }));
  document.getElementById("unwatch")?.addEventListener("click", guard(async () => {
    await unmark(p, m.watching);
    renderLead(p.id);
  }));
  document.getElementById("goAnyway")?.addEventListener("click", guard(async (e) => {
    e.preventDefault();
    await mark(p, "pursue");
    if (m.knew) return startWriting();
    state.triage = { id: p.id, step: "knew", then: "write" };
    renderLead(p.id);
  }));
  document.getElementById("nope")?.addEventListener("click", () => {
    state.triage = { id: p.id, step: "why_no" };
    renderLead(p.id);
  });
  document.getElementById("cancelNo")?.addEventListener("click", () => {
    state.triage = null;
    renderLead(p.id);
  });
  document.querySelectorAll("[data-no]").forEach((b) => b.addEventListener("click", guard(async () => {
    await mark(p, "not_for_us", b.dataset.no);
    state.triage = null;
    toast(`Marked not for us: ${b.dataset.no.toLowerCase()}.`, async () => {
      const row = marksFor(p.id).not_for_us;
      if (row) await unmark(p, row);
      location.hash = "#/p/" + p.id;
      route();
    });
    next("lead:" + p.id);
  })));
  document.getElementById("undoNo")?.addEventListener("click", guard(async () => {
    await unmark(p, m.not_for_us);
    renderLead(p.id);
  }));
  document.querySelectorAll("[data-knew2]").forEach((b) => b.addEventListener("click", guard(async () => {
    if (m.knew?.value === b.dataset.knew2) await unmark(p, m.knew);
    else await mark(p, "knew", b.dataset.knew2);
    renderLead(p.id);
  })));
  document.querySelectorAll("[data-stage]").forEach((b) => b.addEventListener("click", guard(async () => {
    const pl = plans.find((x) => x.status === "active") || plans[0];
    setOut(await api("/api/outreach/outcome", { plan_id: pl.id, kind: b.dataset.stage, note: "" }));
    toast(`Logged: ${b.textContent}.`);
    renderLead(p.id);
  })));
  document.getElementById("stopChasing")?.addEventListener("click", guard(async () => {
    for (const pl of plans.filter((x) => x.status === "active" || x.status === "draft")) setOut(await api("/api/outreach/stop", { plan_id: pl.id }));
    if (m.pursue) await unmark(p, m.pursue);
    toast("Stopped. It's off your list.");
    renderLead(p.id);
  }));
  document.querySelectorAll("[data-del]").forEach((a) => a.addEventListener("click", guard(async (e) => {
    e.preventDefault();
    await unmark(p, m.notes.find((n) => n.id === Number(a.dataset.del)));
    renderLead(p.id);
  })));
  // An email set for a later day: bring it up now.
  document.querySelectorAll("[data-early]").forEach((b) => b.addEventListener("click", guard(async () => {
    b.disabled = true;
    setOut(await api("/api/outreach/message/now", { message_id: Number(b.dataset.early) }));
    location.hash = "#/msg/" + b.dataset.early;
  })));
  document.querySelectorAll("[data-stop-plan]").forEach((b) => b.addEventListener("click", guard(async () => {
    if (!b.dataset.sure) {
      b.dataset.sure = "1";
      b.textContent = "Stop the plan? Tap again";
      return;
    }
    setOut(await api("/api/outreach/stop", { plan_id: Number(b.dataset.stopPlan) }));
    toast("Plan stopped. Nothing more will come up for it.");
    renderLead(p.id);
  })));
  document.querySelectorAll("[data-find]").forEach((b) => b.addEventListener("click", guard(async () => {
    const x = r.people[Number(b.dataset.find)];
    b.disabled = true;
    b.textContent = "Looking…";
    try {
      const { lookup } = await api("/api/lookup", { project_id: p.id, name: x.name, organization: x.organization || r.owner?.name || "", domain: personDomain(r, x) || "" });
      state.lookups = [...state.lookups.filter((l) => l.key !== lookup.key), lookup];
    } finally {
      renderLead(p.id);
    }
  })));
  document.querySelectorAll("[data-write]").forEach((b) => b.addEventListener("click", guard(async () => {
    const contact = contactsFor(p)[Number(b.dataset.write)];
    b.disabled = true;
    b.textContent = "Writing…";
    setOut(await api("/api/outreach/draft", { project_id: p.id, contact }));
    const pl = plansFor(p).filter((x) => x.status === "draft").sort((a, b2) => b2.id - a.id)[0];
    if (!m.pursue) await mark(p, "pursue");
    location.hash = "#/review/" + pl.id;
  })));
  const sameq = document.getElementById("sameq");
  sameq?.addEventListener("input", () => {
    const qq = sameq.value.trim().toLowerCase();
    const hits = qq.length < 3 ? [] : state.projects
      .filter((x) => x.id !== p.id && [x.name, ...(x.other_names || [])].join(" ").toLowerCase().includes(qq))
      .sort((a, b) => (b.county === p.county) - (a.county === p.county) || b.score - a.score)
      .slice(0, 6);
    const box = document.getElementById("samehits");
    box.innerHTML = hits.map((x) => `<button class="btn" data-same="${esc(x.id)}" style="text-align:left">${esc(x.name)} <span class="small muted">· ${esc(place(x))}</span></button>`).join("");
    box.querySelectorAll("[data-same]").forEach((b) => b.addEventListener("click", guard(async () => {
      await mark(p, "same_as", b.dataset.same);
      toast("Joined into one lead.");
      renderLead(state.keyIndex.get(p.id) || p.id);
    })));
  });
  document.querySelectorAll("[data-unmerge]").forEach((a) => a.addEventListener("click", guard(async (e) => {
    e.preventDefault();
    const other = state.rawProjects.find((x) => x.id === a.dataset.unmerge);
    const otherKeys = new Set([other.id, ...(other.keys || [])]);
    const links = state.marksRaw.filter((x) => x.kind === "same_as" && (otherKeys.has(x.project_id) || otherKeys.has(x.value)));
    for (const x of links) await api("/api/marks/remove", { id: x.id }).catch(() => null);
    setMarks(state.marksRaw.filter((x) => !links.includes(x)));
    renderLead(p.id);
  })));
}

// ---------- Look over an email, then send ----------

/** After an email is opened in the person's own mail app: did it go? */
function askDidItSend(messageId, key) {
  const box = document.getElementById("after");
  box.innerHTML = `<div class="ask"><div class="q">Did it send?</div><div class="bigbtns two"><button class="btn big primary" id="yesSent">Yes, it's sent</button><button class="btn big" id="notYet">Not yet</button></div>
    <p class="small muted">If your email app didn't open, copy the text above into a new email.</p></div>`;
  box.scrollIntoView({ behavior: "smooth", block: "center" });
  document.getElementById("yesSent").onclick = async () => {
    const planId = state.out.messages.find((m) => m.id === messageId)?.plan_id;
    setOut(await api("/api/outreach/sent", { message_id: messageId }));
    toast(`Logged as sent.${planId ? nextUpWords(planId) : ""}`);
    next(key);
  };
  document.getElementById("notYet").onclick = () => next(key);
}

function renderReview(id) {
  const pl = planById(id);
  if (!pl) return main(`<a class="back" href="#/">${IC.back}Today</a><div class="empty">That plan isn't here anymore.</div>`);
  const p = projOf(pl.project_id);
  if (pl.status !== "draft") return (location.hash = p ? "#/p/" + p.id : "#/");
  const c = pl.contact;
  const d = pl.draft;
  const first = firstName(c.name);
  const today = state.out.today || todayStr();
  // The plans that fit this person. The app suggests one; the choice is kept while the page is worked on.
  const offered = campaignsFor(c);
  if (state.pick?.id !== pl.id) state.pick = { id: pl.id, campaign: offered.some((x) => x.id === pl.campaign) ? pl.campaign : suggestPlan(c), email: null };
  const camp = campaignById(state.pick.campaign) || offered[0] || null;
  const steps = camp ? stepsFor(camp, c) : [];
  const dates = expectedDates(steps, today);
  const firstKind = steps[0]?.kind || "";
  const emailAt = steps.findIndex((x) => x.kind === "email" && x.piece === "email");
  const emailFirst = firstKind === "email";
  const em = state.pick.email || d.email;
  const look = lookupFor(c.name);
  const unverified = c.email && look?.found?.email === c.email && look.found.email_status && !/verified|valid/i.test(look.found.email_status);
  const s = state.out.settings || {};
  const from = state.out.mailbox?.email || s.sender_email || "your own email";
  const meeting = p?.next_date && p.next_date >= today && p.next_date <= addDays(today, 45);
  const blocked = dncFor(c);
  const canEdit = state.me.can_edit && !blocked;
  const recent = recentContact(pl);
  const send = emailFirst ? (isOutlook() ? "Send and start the plan" : "Start the plan") : firstKind === "call" ? "Start with the call" : "Start with the letter";
  const mailHtml = emailAt < 0 ? "" : `
      <div class="mailsheet">
        <div class="mailrow"><span>To</span><div>${esc(c.name)} &lt;${esc(c.email)}&gt;${unverified ? ` <span class="warn">This address isn't verified.</span>` : ""}</div></div>
        <div class="mailrow"><span>From</span><div>${esc(from)}</div></div>
        <label class="mailrow"><span>Subject</span><textarea id="subj" rows="1" maxlength="160" ${canEdit ? "" : "disabled"}>${esc(em.subject)}</textarea></label>
        <textarea id="body" rows="11" aria-label="The email" ${canEdit ? "" : "disabled"}>${esc(em.body)}</textarea>
      </div>
      ${canEdit ? `<p class="small muted">Tap the subject or the email to change anything. Your signature is added at the end.</p>
        <div class="small muted" style="margin-top:14px">Or have it rewritten:</div>
        <div class="rewrite">${Object.entries({ shorter: "Shorter", friendlier: "Friendlier", direct: "More direct" }).map(([k, v]) => `<button class="btn" data-rw="${k}">${v}</button>`).join("")}</div>` : ""}
      ${(d.checks || []).length || d.angle ? `<div class="checks">
        ${(d.checks || []).length ? `<div class="q">Check these before it goes</div><p class="small" style="margin:0">The email says these things. Make sure they're right.</p><ul>${d.checks.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        ${d.angle ? `<p class="small muted">Why ${esc(first)}: ${esc(d.angle)}</p>` : ""}</div>` : ""}`;
  const firstStep = !camp ? `<div class="empty">There's no email address, phone number or mailing address for ${esc(first)} yet, so there's nothing to start. Add one under People on the lead's page.</div>`
    : emailFirst ? `<h2>Step 1, today: the email</h2>${mailHtml}`
    : firstKind === "call" ? `<h2>Step 1, today: the call</h2>
        <div class="panel box"><div class="q">What to say</div><p style="margin:0">${esc(d.call.opener)}</p><p class="small" style="margin:10px 0 0"><b>If you get voicemail:</b> ${esc(d.call.voicemail)}</p></div>
        ${emailAt > 0 ? `<details class="later"><summary>Look over the email that goes out ${esc(fmtDay(dates[emailAt]))}</summary>${mailHtml}</details>` : d.angle ? `<p class="small muted">Why ${esc(first)}: ${esc(d.angle)}</p>` : ""}`
    : `<h2>Step 1, today: the letter</h2><div class="mailsheet"><pre class="msg">${esc(d.letter.body)}</pre></div>${d.angle ? `<p class="small muted">Why ${esc(first)}: ${esc(d.angle)}</p>` : ""}`;
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">${IC.back}${esc(p?.name || "Lead")}</a>
    ${blocked ? `<div class="banner warnbox">${esc(c.name)} asked not to be contacted (${esc(fmtDate(blocked.at))}${blocked.reason ? `: ${esc(blocked.reason)}` : ""}). Nothing will be sent. The owner can take them off the list in Settings.</div>` : ""}
    <h1>Reach out to ${esc(c.name)}</h1>
    <div class="muted">${esc(joinParts([c.title, c.organization]))}</div>
    ${recent ? `<div class="banner warnbox"><div>${recent.sent ? `${esc(first)} already heard from Waller about “${esc(recent.lead)}” on ${esc(recent.when)}${recent.replied ? " and wrote back" : ", with no reply yet"}. Two separate cold emails close together can feel like a lot.` : `There's also a plan for ${esc(first)} about “${esc(recent.lead)}” waiting to be looked over.`}</div>
      ${recent.sent && emailAt >= 0 && canEdit ? `<button class="btn" id="both">Mention both jobs in one email</button>` : ""}</div>` : ""}
    ${camp ? `<section class="plan pick">
      <h2>The plan</h2>
      ${offered.length > 1 && canEdit ? `<div class="pickgrid" role="radiogroup" aria-label="Which plan to use">${offered.map((x) => `<button class="btn${x.id === camp.id ? " on" : ""}" role="radio" aria-checked="${x.id === camp.id}" data-plan="${esc(x.id)}">${esc(x.name)}</button>`).join("")}</div>` : `<p class="plan-name">${esc(camp.name)}</p>`}
      <p class="plan-blurb">${esc(camp.blurb)}</p>
      <ol class="steps">${steps.map((x, i) => stepRow(i ? "s-later" : "s-now", IC[STEP_ICON[x.kind] || "check"], stepName(steps, i, first), !i ? "Today" : x.kind === "text" && !x.wait ? "Right after the call" : fmtDay(dates[i]))).join("")}</ol>
      <p class="small muted">Each step shows up on Today on its day, with what to say or send. The plan stops by itself as soon as ${esc(first)} answers.${meeting ? ` A reminder about the public meeting on ${esc(fmtDate(p.next_date))} is added too.` : ""}</p>
    </section>` : ""}
    ${firstStep}
    ${canEdit ? `
      ${camp ? `<div class="bigbtns sendrow"><button class="btn big primary" id="send">${esc(send)}</button></div>` : ""}
      ${emailFirst ? `<p class="small muted">${isOutlook() ? `The email waits ${state.out.hold_minutes || 10} minutes before it goes, so you can undo.` : "Your own email app opens with the email ready. You send it from there."}</p>` : ""}
      <div class="btns"><button class="btn" id="later">Not now</button><button class="btn" id="toss">Throw it away</button></div>` : ""}
    <div id="after"></div>
    <div class="err" id="err"></div>
  `);
  const err = document.getElementById("err");
  const key = "plan:" + pl.id;
  const vals = () => ({ subject: (document.getElementById("subj")?.value ?? em.subject).replace(/\s*\n\s*/g, " ").trim(), body: document.getElementById("body")?.value ?? em.body });
  const draftNow = () => ({ email: vals(), follow_up: d.follow_up, letter: d.letter });
  autoGrow("subj", "body");
  // An email tucked under "Look over the email…" has no height until it's opened.
  document.querySelector("details.later")?.addEventListener("toggle", () => document.querySelectorAll("details.later textarea").forEach(fitBox));
  document.getElementById("subj")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") e.preventDefault();
  });
  const busy = (b, label) => { b.disabled = true; b.dataset.label = b.textContent; b.textContent = label; };
  const free = (b) => { b.disabled = false; b.textContent = b.dataset.label; };
  // Picking another plan keeps whatever was typed into the email.
  document.querySelectorAll("[data-plan]").forEach((b) => b.addEventListener("click", () => {
    state.pick = { id: pl.id, campaign: b.dataset.plan, email: vals() };
    const y = window.scrollY;
    renderReview(pl.id);
    window.scrollTo(0, y);
    document.querySelector(`[data-plan="${b.dataset.plan}"]`)?.focus({ preventScroll: true });
  }));
  const rewrite = async (b, body, after) => {
    err.textContent = "";
    busy(b, "Rewriting…");
    try {
      setOut(await api("/api/outreach/rewrite", body));
      state.pick.email = null;
      const open = !!document.querySelector("details.later")?.open;
      renderReview(pl.id);
      if (open) document.querySelector("details.later")?.setAttribute("open", "");
      document.querySelectorAll("details.later textarea").forEach(fitBox);
      after?.();
    } catch (e) {
      err.textContent = e.message;
      free(b);
    }
  };
  document.querySelectorAll("[data-rw]").forEach((b) => b.addEventListener("click", () => rewrite(b, { plan_id: pl.id, how: b.dataset.rw, email: vals() })));
  document.getElementById("both")?.addEventListener("click", (ev) => rewrite(ev.currentTarget, { plan_id: pl.id, how: "both", email: vals(), other: { name: recent.lead, when: recent.when } }, () => toast("Rewritten to mention both jobs. Check it over.")));
  document.getElementById("send")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    err.textContent = "";
    if (emailAt >= 0 && !vals().body.trim()) return (err.textContent = "The email is empty.");
    busy(b, "Working…");
    try {
      await api("/api/outreach/edit", { plan_id: pl.id, plays: pl.plays, draft: draftNow() });
      setOut(await api("/api/outreach/approve", { plan_id: pl.id, send: true, next_date: p?.next_date || null, campaign: camp.id }));
      state.pick = null;
      if (!emailFirst) {
        // A plan that starts with a call or a letter: go straight to it.
        const st = planSteps(pl.id).find((x) => x.status === "open" && x.kind !== "email");
        toast("The plan is started.");
        if (st) return (location.hash = "#/step/" + st.id);
        return next(key);
      }
      const msg = state.out.messages.find((m) => m.plan_id === pl.id && m.kind === "first");
      if (msg?.status === "queued") {
        toast(`The plan is started. The email goes to ${first} in ${state.out.hold_minutes || 10} minutes.`, async () => {
          setOut(await api("/api/outreach/undo", { message_id: msg.id }));
          location.hash = "#/review/" + pl.id;
          route();
        });
        return next(key);
      }
      location.href = mailto(msg);
      b.textContent = "Opened in your email";
      askDidItSend(msg.id, key);
    } catch (e) {
      err.textContent = e.message;
      free(b);
    }
  });
  document.getElementById("later")?.addEventListener("click", async () => {
    try {
      if (emailAt >= 0) await api("/api/outreach/edit", { plan_id: pl.id, plays: pl.plays, draft: draftNow() });
      toast("Saved. It stays on Today.");
      next(key);
    } catch (e) {
      err.textContent = e.message;
    }
  });
  document.getElementById("toss")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    if (!b.dataset.sure) {
      b.dataset.sure = "1";
      b.textContent = "Throw it away? Tap again";
      return;
    }
    setOut(await api("/api/outreach/stop", { plan_id: pl.id }));
    state.pick = null;
    toast("Thrown away.");
    next(key);
  });
}

/** A waiting email: a follow-up whose week is up, or a first email approved before Outlook was connected. */
function renderMsg(id) {
  const m = state.out.messages.find((x) => x.id === Number(id));
  if (!m || m.status !== "waiting") return main(`<a class="back" href="#/">${IC.back}Today</a><div class="empty">${m?.status === "queued" ? "That email is on its way." : m?.status === "sent" ? "That email already went out." : "That email isn't waiting anymore."}</div>`);
  const pl = planById(m.plan_id);
  const p = projOf(m.project_id);
  const key = "msg:" + m.id;
  const word = emailWord(m);
  const st = stepOfMessage(m);
  const about = m.kind === "first" ? (st && st.seq > 0 ? "The call didn't reach them, so this puts it in writing." : "This was approved but hasn't gone out yet.")
    : word === "Last email" ? "Still no answer. This is the last note: short, polite, and it leaves the door open."
    : "No answer yet. Here's a short nudge on the same project.";
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">${IC.back}${esc(p?.name || "Lead")}</a>
    <h1>${esc(word)} to ${esc(pl?.contact.name || m.to_email)}</h1>
    <p class="muted">${esc(about)}${st ? ` Step ${st.seq + 1} of ${planSteps(m.plan_id).length} in the plan.` : ""}</p>
    <div class="mailsheet">
      <div class="mailrow"><span>To</span><div>${esc(m.to_email)}</div></div>
      <div class="mailrow"><span>Subject</span><div><b>${esc(m.subject)}</b></div></div>
      <pre class="msg">${esc(m.body)}</pre>
    </div>
    ${m.error ? `<p class="err">Outlook didn't send it last time: ${esc(m.error)}</p>` : ""}
    ${state.me.can_edit ? `<div class="bigbtns sendrow"><button class="btn big primary" id="send">${isOutlook() ? "Send" : "Open in my email"}</button></div>
      <div class="btns"><button class="btn" id="skip">Don't send this one</button></div>
      ${st ? `<p class="small muted">Skipping it moves the plan on to its next step.</p>` : ""}` : ""}
    <div id="after"></div><div class="err" id="err"></div>`);
  document.getElementById("send")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    b.disabled = true;
    try {
      if (isOutlook()) {
        setOut(await api("/api/outreach/queue", { message_id: m.id }));
        toast(`Sending in ${state.out.hold_minutes || 10} minutes.`, async () => {
          setOut(await api("/api/outreach/undo", { message_id: m.id }));
          location.hash = "#/msg/" + m.id;
          route();
        });
        return next(key);
      }
      location.href = mailto(m);
      askDidItSend(m.id, key);
    } catch (e) {
      document.getElementById("err").textContent = e.message;
      b.disabled = false;
    }
  });
  document.getElementById("skip")?.addEventListener("click", async () => {
    setOut(await api("/api/outreach/skip", { message_id: m.id }));
    toast(`Skipped.${nextUpWords(m.plan_id)}`);
    next(key);
  });
}

// ---------- Calls, letters, meetings, check-ins ----------

const CALL_RESULTS = [["interested", "Talked: they're interested"], ["meeting", "Meeting set"], ["not_now", "Talked: not right now"], ["voicemail", "Left a voicemail"], ["no_answer", "No answer"], ["no", "Not interested or wrong person"]];
function checkInChoices(planId) {
  const st = stageOf([planId]);
  if (st === "bid_submitted") return [["won", "We won it", "primary"], ["lost", "We lost it"], ["still", "Still waiting to hear"]];
  if (st === "bid_invite") return [["bid_submitted", "The bid is in", "primary"], ["still", "Still working on it"], ["dead", "Not bidding it after all"]];
  if (st === "meeting_set") return [["bid_invite", "Invited to bid", "primary"], ["still", "Still talking"], ["dead", "It's dead"]];
  return [["meeting", "Meeting set", "primary"], ["still", "Still talking"], ["dead", "It's dead"]];
}

function renderStep(id) {
  const st = (state.out.steps || []).find((x) => x.id === Number(id));
  if (!st) return main(`<a class="back" href="#/">${IC.back}Today</a><div class="empty">That step isn't here anymore.</div>`);
  const pl = planById(st.plan_id);
  const c = pl?.contact || {};
  const d = pl?.draft || {};
  const p = projOf(st.project_id);
  const key = "step:" + st.id;
  const done = st.status !== "open";
  const can = state.me.can_edit && !done;
  const tel = (ph) => `<a class="btn big primary" href="tel:${esc(String(ph).replace(/[^\d+]/g, ""))}">${IC.phone}Call ${esc(ph)}</a>`;
  const choices = (list) => choiceGrid(list, "res");
  // A step that's part of a plan says where it sits in it, and can be skipped: the plan moves on.
  const inPlan = st.seq !== null && st.seq !== undefined;
  const where = inPlan ? ` Step ${st.seq + 1} of ${planSteps(st.plan_id).length} in the plan.` : "";
  let body = "";
  if (st.kind === "text") {
    // The person sends it from their own phone. "{{me}}" in the writer's text stands for whoever that is.
    const me = firstName(state.me.name || state.out.settings?.sender_name || "") || "the team";
    const words = (d.texts?.after_call || fallbackText(firstName(c.name), me)).replace(/\{\{\s*me\s*\}\}/gi, me);
    const to = dialable(c.phone);
    body = `<h1>Text ${esc(c.name)}</h1><div class="muted">${esc(joinParts([c.title, c.organization]))}</div>
      <p class="why">${esc(st.why)}${esc(where)}</p>
      ${to ? "" : `<p class="warn">${esc(c.phone || "This number")} doesn't look like a number that can get a text. Skip this one.</p>`}
      <label class="lbl" for="sms">The text, to ${esc(c.phone || "")}</label>
      <textarea id="sms" rows="4" maxlength="320" ${can ? "" : "disabled"}>${esc(words)}</textarea>
      <p class="small muted">Change anything you like. It goes from your own phone, so ${esc(firstName(c.name))} sees your number and can text or call you back. On a computer, use "Copy the text" and send it from your phone.</p>
      ${can && to ? `<div class="bigbtns"><a class="btn big primary" id="openSms" data-to="${esc(to)}" href="#">${IC.text}Open it in Messages</a></div>
        <div class="btns"><button class="btn" id="copySms">Copy the text</button><span class="small muted" id="copied"></span></div>` : ""}
      ${can ? `<div class="ask"><div class="q">Did it go?</div>${choices([["sent", "I sent it"], ["skip", "Skip the text"]])}
        <p class="small muted">A text only reaches a cell phone. If ${esc(c.phone || "this")} is an office line, skip it.</p></div>` : ""}`;
  } else if (st.kind === "call") {
    body = `<h1>Call ${esc(c.name)}</h1><div class="muted">${esc(joinParts([c.title, c.organization]))}</div>
      <p class="why">${esc(st.why)}${esc(where)}</p>
      ${c.phone ? `<div class="bigbtns">${tel(c.phone)}</div>` : `<p class="warn">There's no phone number for ${esc(firstName(c.name))}.</p>`}
      ${d.call ? `<div class="panel box script"><div class="q">What to say</div><p>${esc(d.call.opener)}</p>
        <details><summary>If they have a minute</summary><ul class="who-list">${d.call.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><div class="small"><b>Ask:</b></div><ul class="who-list">${d.call.questions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>
        <details><summary>If you get voicemail</summary><p>${esc(d.call.voicemail)}</p></details>
        <details><summary>If someone else answers</summary><p>${esc(d.call.gatekeeper)}</p></details></div>` : ""}
      ${can ? `<div class="ask"><div class="q">How did it go?</div><input id="note" class="inp" placeholder="Anything to remember? (optional)">${choices(CALL_RESULTS)}</div>` : ""}`;
  } else if (st.kind === "letter") {
    body = `<h1>Mail a letter to ${esc(c.name)}</h1><p class="why">${esc(st.why)}${esc(where)}</p>
      <div class="panel box"><pre class="msg">${esc([c.name, c.title, c.organization, c.address].filter(Boolean).join("\n"))}</pre></div>
      <div class="bigbtns"><a class="btn big" href="#/letter/${pl?.id}" target="_blank">Print the letter</a></div>
      ${can ? `<div class="bigbtns"><button class="btn big primary" data-res="mailed">I mailed it</button></div>` : ""}`;
  } else if (st.kind === "meeting") {
    body = `<h1>Public meeting: ${esc(p?.name || "")}</h1><p class="why">${esc(fmtDate(st.due))}${st.due === todayStr() ? " (today)" : ""}. ${esc(st.why)}</p>
      <p>${esc(p ? place(p) : "")}. The project is on the agenda. Introduce Waller to ${esc(c.name || "the owner")}${c.organization ? ` (${esc(c.organization)})` : ""} if they're there.</p>
      ${p && latestQuote(p) ? `<p class="small"><a href="${esc(safeUrl(latestQuote(p).url))}" target="_blank" rel="noopener">See the agenda</a></p>` : ""}
      ${can ? choices([["went", "I went", "primary"], ["skip", "Not going"]]) : ""}`;
  } else {
    body = `<h1>Check in: ${esc(p?.name || "")}</h1><p class="why">${esc(st.why)}</p>
      <p>${esc(c.name)}${c.organization ? `, ${esc(c.organization)}` : ""}</p>
      ${c.phone || c.email ? `<div class="reach">${c.phone ? `<a class="btn" href="tel:${esc(String(c.phone).replace(/[^\d+]/g, ""))}">${IC.phone}<span>${esc(c.phone)}</span></a>` : ""}${c.email ? `<a class="btn" href="mailto:${esc(c.email)}">${IC.mail}<span>${esc(c.email)}</span></a>` : ""}</div>` : ""}
      ${can ? `<div class="ask"><div class="q">Where does it stand?</div><input id="note" class="inp" placeholder="Anything to remember? (optional)">${choices(checkInChoices(st.plan_id))}</div>` : ""}`;
  }
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">${IC.back}${esc(p?.name || "Today")}</a>
    ${done ? `<p class="banner">This one's done.</p>` : ""}
    ${body}
    ${can && st.kind !== "text" ? `<div class="snooze"><span class="small muted">Not today?</span> <button class="btn" data-snooze="1">Tomorrow</button><button class="btn" data-snooze="7">Next week</button><button class="btn" data-snooze="30">Next month</button>${inPlan && (st.kind === "call" || st.kind === "letter") ? `<button class="btn" data-res="skip">Skip this step</button>` : ""}</div>` : ""}
    <div class="err" id="err"></div>`);
  const err = document.getElementById("err");
  autoGrow("sms");
  // The text link is built when it's tapped, so it carries whatever the words are by then.
  document.getElementById("openSms")?.addEventListener("click", (ev) => {
    const a = ev.currentTarget;
    a.href = `sms:${a.dataset.to}?&body=${encodeURIComponent(document.getElementById("sms").value)}`;
  });
  document.getElementById("copySms")?.addEventListener("click", async () => {
    const note = document.getElementById("copied");
    try {
      await navigator.clipboard.writeText(document.getElementById("sms").value);
      note.textContent = "Copied.";
    } catch {
      document.getElementById("sms").select();
      note.textContent = "Press and hold the text to copy it.";
    }
  });
  document.querySelectorAll("[data-res]").forEach((b) => b.addEventListener("click", async () => {
    err.textContent = "";
    b.disabled = true;
    try {
      setOut(await api("/api/outreach/step", { step_id: st.id, result: b.dataset.res, note: document.getElementById("note")?.value || "" }));
      toast(`${b.dataset.res === "skip" ? "Skipped." : "Logged."}${nextUpWords(st.plan_id)}`);
      // No answer on a call, and the plan's next step is a text for right now: go straight to it.
      const now = planSteps(st.plan_id).find((x) => x.status === "open" && x.kind === "text" && x.due <= (state.out.today || todayStr()));
      if (st.kind === "call" && now) return (location.hash = "#/step/" + now.id);
      next(key);
    } catch (e) {
      err.textContent = e.message;
      b.disabled = false;
    }
  }));
  document.querySelectorAll("[data-snooze]").forEach((b) => b.addEventListener("click", async () => {
    setOut(await api("/api/outreach/step/snooze", { step_id: st.id, days: Number(b.dataset.snooze) }));
    toast(`Moved to ${fmtDate(addDays(todayStr(), Number(b.dataset.snooze)))}.`);
    next(key);
  }));
}

function renderStuck(planId) {
  const pl = planById(planId);
  if (!pl) return main(`<a class="back" href="#/">${IC.back}Today</a><div class="empty">That isn't here anymore.</div>`);
  const p = projOf(pl.project_id);
  const c = pl.contact;
  const key = "stuck:" + pl.id;
  const ev = state.out.events.filter((e) => e.plan_id === pl.id)[0];
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">${IC.back}${esc(p?.name || "Today")}</a>
    <h1>What's next with ${esc(c.name)}?</h1>
    <p class="why">${esc(p?.name || "")}. Nothing is planned right now.${ev ? ` Last thing that happened: ${esc((EVENT_LABEL[ev.kind] || ev.kind).toLowerCase())}, ${esc(fmtDate(ev.at))}.` : ""}</p>
    ${state.me.can_edit ? `<div class="bigbtns">
      ${c.phone ? `<button class="btn big primary" data-act="call">Call ${esc(firstName(c.name))} now</button>` : ""}
      <button class="btn big ${c.phone ? "" : "primary"}" data-act="check_in">Check in again in 2 weeks</button>
      <button class="btn big" data-act="month">Try again in a month</button>
      <button class="btn big" data-act="close">Close it out</button></div>` : ""}
    <div class="err" id="err"></div>`);
  document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
    try {
      setOut(await api("/api/outreach/plan/next", { plan_id: pl.id, action: b.dataset.act }));
      if (b.dataset.act === "call") {
        const st = openSteps().filter((x) => x.plan_id === pl.id && x.kind === "call").sort((a, b2) => b2.id - a.id)[0];
        location.hash = "#/step/" + st.id;
        return;
      }
      toast(b.dataset.act === "close" ? "Closed out." : b.dataset.act === "month" ? "Set for a month from now." : "Set for two weeks from now.");
      next(key);
    } catch (e) {
      document.getElementById("err").textContent = e.message;
    }
  }));
}

const REPLY_KIND = { interested: "Interested", not_now: "Not now", wrong_person: "Pointed to someone else", not_interested: "Not interested", out_of_office: "Out of office", bounce: "Bounced", other: "Other" };
function renderReply(id) {
  const r = (state.out.replies || []).find((x) => x.id === Number(id));
  if (!r) return main(`<a class="back" href="#/">${IC.back}Today</a><div class="empty">That reply isn't here anymore.</div>`);
  const p = projOf(r.project_id);
  const key = "reply:" + r.id;
  const can = state.me.can_edit && r.status === "new";
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">${IC.back}${esc(p?.name || "Today")}</a>
    <h1>${esc(planById(r.plan_id)?.contact.name || r.from_addr)} wrote back</h1>
    <div class="muted">${esc(REPLY_KIND[r.kind] || r.kind)}, ${esc(fmtDate(r.date))}</div>
    <p class="why">${esc(r.summary)}${r.refer_to ? `<br>Talk to: ${esc(r.refer_to)}` : ""}${r.when_text ? `<br>When: ${esc(r.when_text)}` : ""}</p>
    <pre class="msg big">${esc(r.text)}</pre>
    ${can ? (r.answer
      ? `<label class="lbl">Your answer</label><textarea id="ans" rows="7">${esc(r.answer)}</textarea><div class="bigbtns two"><button class="btn big primary" id="sendAns">Send this answer</button><button class="btn big" id="handled">I answered another way</button></div>`
      : `<div class="bigbtns two"><button class="btn big primary" id="draftAns">Write an answer for me</button><button class="btn big" id="handled">I answered another way</button></div>`) : ""}
    <div class="err" id="err"></div>`);
  const err = document.getElementById("err");
  autoGrow("ans");
  const run = (path, body, after) => async (ev) => {
    const b = ev.currentTarget;
    b.disabled = true;
    b.textContent = "Working…";
    try {
      setOut(await api(path, body()));
      after();
    } catch (e) {
      err.textContent = e.message;
      b.disabled = false;
    }
  };
  document.getElementById("draftAns")?.addEventListener("click", run("/api/outreach/answer", () => ({ reply_id: r.id }), () => renderReply(r.id)));
  document.getElementById("sendAns")?.addEventListener("click", run("/api/outreach/answer/send", () => ({ reply_id: r.id, body: document.getElementById("ans").value }), () => { toast("Answer sent."); next(key); }));
  document.getElementById("handled")?.addEventListener("click", run("/api/outreach/reply/done", () => ({ reply_id: r.id }), () => next(key)));
}

// ---------- Leads added by hand ----------

/** A hand-added lead, in the same shape as the leads the daily run finds. fit "Added" keeps it out of the app's own numbers. */
function manualAsProject(l) {
  const day = String(l.at || "").slice(0, 10);
  return {
    id: l.id, keys: [l.id], name: l.name, municipality: l.municipality || null, county: l.county || null, state: l.state || null,
    address: null, building_use: l.building_use || null, work_type: l.work_type || null, size_text: l.size_text || null,
    est_value_usd: l.est_value_usd || null, building_sqft: null, acres: null, first_seen: day, last_seen: day, next_date: null,
    size: l.est_value_usd ? { low: l.est_value_usd, high: l.est_value_usd, how: "stated", basis: "typed in by hand" } : null, lane: "private",
    sources: ["Added by hand"], timeline: [], score: 0, fit: "Added", reasons: [], other_names: [], manual: l,
  };
}

/** Rebuild the lead list from the daily run's leads plus the hand-added ones (marks and joins are re-applied). */
function rebuildProjects() {
  state.rawProjects = [...state.foundProjects, ...state.manual.map(manualAsProject)];
  setMarks(state.marksRaw);
}

async function loadCrm() {
  try {
    const { leads, people } = await api("/api/crm");
    state.manual = leads || [];
    state.people = people || [];
  } catch {}
}
function setCrm(data) {
  if (data.leads) state.manual = data.leads;
  if (data.people) state.people = data.people;
  if (data.marks) state.marksRaw = data.marks;
  rebuildProjects();
}

const NAME_STOP = new Set("the of and a an at for to in on new building buildings project plan plans site land development phase addition additions renovation renovations expansion center township twp borough city county lot lots subdivision final preliminary sketch proposed st saint street road rd ave avenue drive dr inc llc".split(" "));
const nameWords = (s) => new Set(String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !NAME_STOP.has(w)));
const sameText = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
/** How alike two jobs look: shared name words, plus a point for the same town. Two or more means "might be the same job". */
function likeness(a, b) {
  const wa = nameWords(a.name);
  let shared = 0;
  for (const w of nameWords(b.name)) if (wa.has(w)) shared++;
  const town = sameText(a.municipality, b.municipality);
  if (!shared) return 0;
  return shared + (town ? 1 : 0) + (sameText(a.county, b.county) ? 0.5 : 0);
}
function similarLeads(x, pool) {
  return pool.map((p) => ({ p, s: likeness(x, p) })).filter((o) => o.s >= 2).sort((a, b) => b.s - a.s).slice(0, 4).map((o) => o.p);
}
/** Hand-added leads that might be this job (or, on a hand-added lead, found leads that might be). Dismissed pairs stay dismissed. */
function maybeSameJob(p) {
  let dismissed = [];
  try {
    dismissed = JSON.parse(localStorage.getItem("wl-notsame") || "[]");
  } catch {}
  const mine = new Set([p.id, ...(p.keys || [])]);
  const pool = state.projects.filter((x) => !mine.has(x.id) && (p.fit === "Added" ? x.fit !== "Added" && x.fit !== "Skip" : x.fit === "Added"));
  return similarLeads(p, pool).filter((x) => !dismissed.includes([p.id, x.id].sort().join("|")));
}

// ---------- People ----------

const ORG_STOP = /\b(the|inc|incorporated|llc|llp|pllc|pc|corp|corporation|co|company|ltd)\b/g;
const normOrg = (s) => String(s || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/&/g, " and ").replace(/[^a-z0-9 ]/g, " ").replace(ORG_STOP, " ").replace(/\s+/g, " ").trim();
const TITLES = new Set(["mr", "mrs", "ms", "dr", "jr", "sr", "pe", "ra", "aia", "esq", "rev", "pastor", "father", "fr"]);
const normPerson = (s) => String(s || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z ]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !TITLES.has(w)).join(" ");
const PLACEHOLDER = /not (named|identified|listed|known)|unknown|unnamed|\btbd\b|n\/a|design team|excerpt/i;
const ORGISH = /^the\s|\b(inc|llc|llp|lp|ltd|corp|corporation|company|club|association|society|academy|institute|enterprises|investments|homes|ventures|management|contracting|church|parish|ministr|school|district|county|township|borough|city|board|authority|associates|architects?|engineers?|engineering|group|partners|development|university|college|hospital|foundation|trust|bank|center|council|commission|department|services|properties|holdings|realty|construction|builders?|design|studio|collaborative)\b/i;
const ROLE_WORD = { owner: "Owner", applicant: "Applicant", developer: "Developer", architect: "Architect", civil_engineer: "Engineer", engineer: "Engineer", surveyor: "Surveyor", landscape_architect: "Landscape architect", traffic_engineer: "Traffic engineer", builder: "Builder", attorney: "Attorney", other: "Other" };
const roleWord = (r) => ROLE_WORD[r] || "";

function keyOfContact(c) {
  const email = String(c.email || "").trim().toLowerCase();
  if (c.kind === "firm") return "f:" + normOrg(c.name);
  if (email) return "e:" + email;
  return "p:" + normPerson(c.name) + "@" + normOrg(c.organization);
}

/**
 * Everyone on the leads that matter (great fit, worth a look, added by hand, or being worked), from research, plan
 * drawings, meeting documents, outreach and people added by hand. The same email is the same person. Without an email,
 * the same name at the same firm (or with no firm given) is the same person; the same name at two different firms is
 * shown as "maybe the same", never joined on its own.
 */
function buildPeople() {
  const sig = [state.marksRaw.length, state.lookups.length, state.out.plans.length, state.out.events.length, state.people.length, state.projects.length, (state.out.replies || []).length, state.out.messages.length].join("|");
  if (state.dir && state.dir.sig === sig) return state.dir;
  const byKey = new Map();
  const alias = new Map();
  const inScope = (pid) => {
    const p = state.byId.get(pid);
    if (!p) return false;
    const m = marksFor(p.id);
    return p.fit === "Strong" || p.fit === "Maybe" || p.fit === "Added" || m.pursue || m.notes.length || plansFor(p).length;
  };
  const add = (raw, pidRaw, source) => {
    const name = String(raw.name || "").replace(/\s*\(.*$/, "").replace(/\s+-\s+.*$/, "").trim();
    if (!name || name.length < 3 || PLACEHOLDER.test(raw.name || "")) return;
    const pid = pidRaw ? state.keyIndex.get(pidRaw) || pidRaw : null;
    if (pid && !inScope(pid)) return;
    const kind = raw.kind || (raw.organization ? "person" : ORGISH.test(name) ? "firm" : "person");
    const c = { ...raw, name, kind };
    const key = keyOfContact(c);
    if (key === "f:" || key === "p:@") return;
    let e = byKey.get(key);
    if (!e) {
      e = { key, kind, name, org: kind === "person" ? raw.organization || "" : "", titles: new Set(), emails: new Set(), phones: new Set(), addresses: new Set(), leads: new Map(), planIds: new Set(), sources: new Set(), manual: [], maybe: [] };
      byKey.set(key, e);
    }
    alias.set(key, key);
    if (!e.org && raw.organization && kind === "person") e.org = raw.organization;
    if (raw.title) e.titles.add(raw.title);
    if (raw.email) e.emails.add(String(raw.email).toLowerCase());
    if (raw.phone) e.phones.add(String(raw.phone));
    if (raw.address) e.addresses.add(String(raw.address));
    if (pid) {
      if (!e.leads.has(pid)) e.leads.set(pid, new Set());
      if (raw.role) e.leads.get(pid).add(raw.role);
    }
    if (raw.plan_id) e.planIds.add(raw.plan_id);
    if (raw.manual_id) e.manual.push(raw.manual_id);
    e.sources.add(source);
    // A firm a person works for gets its own entry too, so "Gateway Engineers" lists its people and all its leads.
    if (kind === "person" && raw.organization && ORGISH.test(raw.organization)) add({ name: raw.organization, kind: "firm", role: raw.role }, pidRaw, source);
  };
  for (const p of state.projects) {
    if (!inScope(p.id)) continue;
    for (const [f, role] of [["owner", "owner"], ["applicant", "applicant"], ["architect", "architect"], ["engineer", "civil_engineer"]]) {
      if (p[f]) add({ name: p[f], kind: ORGISH.test(p[f]) ? "firm" : "person", role }, p.id, "meeting documents");
    }
    const r = researchFor(p);
    if (r) {
      if (r.owner) add({ name: r.owner.name, kind: ORGISH.test(r.owner.name || "") ? "firm" : "person", role: "owner", phone: r.owner.phone, address: r.owner.mailing_address }, p.id, "web research");
      for (const x of r.people || []) {
        const l = lookupFor(x.name);
        add({ name: x.name, title: x.title, organization: x.organization, role: x.role, email: x.email || l?.found?.email || null, phone: x.phone, kind: "person" }, p.id, "web research");
      }
      for (const x of r.firms || []) add({ name: x.name, kind: "firm", role: x.role, phone: x.phone }, p.id, "web research");
    }
    for (const pl of [p.id, ...(p.keys || [])].flatMap((k) => state.parties[k] || [])) {
      for (const x of pl.parties) {
        if (x.person) add({ name: x.person, organization: x.company, role: x.role, email: x.email, phone: x.phone, address: x.address, kind: "person" }, p.id, "plan drawings");
        else if (x.company) add({ name: x.company, kind: "firm", role: x.role, email: x.email, phone: x.phone, address: x.address }, p.id, "plan drawings");
      }
    }
  }
  for (const pl of state.out.plans) add({ ...pl.contact, plan_id: pl.id }, pl.project_id, "outreach");
  for (const x of state.people) add({ name: x.name, title: x.title, organization: x.organization, role: x.role, email: x.email, phone: x.phone, address: x.address, kind: x.organization || !ORGISH.test(x.name) ? "person" : "firm", manual_id: x.id }, x.project_id || null, "added by hand");

  // Same name, no email: join to the entry with an email at the same firm (or where either has no firm); otherwise "maybe".
  const persons = [...byKey.values()].filter((e) => e.kind === "person");
  const byName = new Map();
  for (const e of persons) {
    const n = normPerson(e.name);
    if (!byName.has(n)) byName.set(n, []);
    byName.get(n).push(e);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const e of group) {
      if (!byKey.has(e.key) || e.key.startsWith("e:")) continue;
      const target = group.find((o) => o !== e && byKey.has(o.key) && (normOrg(o.org) === normOrg(e.org) || !normOrg(o.org) || !normOrg(e.org)) && (o.key.startsWith("e:") || normOrg(o.org).length > normOrg(e.org).length));
      if (!target) continue;
      for (const f of ["titles", "emails", "phones", "addresses", "planIds", "sources"]) for (const v of e[f]) target[f].add(v);
      for (const [pid, roles] of e.leads) {
        if (!target.leads.has(pid)) target.leads.set(pid, new Set());
        for (const r of roles) target.leads.get(pid).add(r);
      }
      target.manual.push(...e.manual);
      if (!target.org) target.org = e.org;
      byKey.delete(e.key);
      alias.set(e.key, target.key);
    }
    const left = group.filter((e) => byKey.has(e.key));
    for (const e of left) e.maybe = left.filter((o) => o !== e).map((o) => o.key);
  }
  const resolve = (k) => {
    let x = k;
    for (let i = 0; i < 5 && alias.get(x) && alias.get(x) !== x; i++) x = alias.get(x);
    return byKey.has(x) ? x : null;
  };
  // What's happened with each: emails, replies, calls and other results, and log entries that name them.
  const SHOWN = new Set(["talked", "left_voicemail", "no_answer", "text_sent", "not_interested", "wrong_person", "meeting_set", "letter_mailed", "went_to_meeting", "bid_invite", "bid_submitted", "won", "lost", "checked_in", "answered"]);
  for (const e of byKey.values()) {
    e.touches = [];
    for (const m of state.out.messages) if (e.planIds.has(m.plan_id) && (m.status === "sent" || m.status === "queued")) e.touches.push({ at: m.sent_at || m.due_at, project_id: m.project_id, kind: "email", m });
    for (const r of state.out.replies || []) if (e.planIds.has(r.plan_id)) e.touches.push({ at: r.date, project_id: r.project_id, kind: "reply", r });
    for (const ev of state.out.events) if (e.planIds.has(ev.plan_id) && SHOWN.has(ev.kind) && !String(ev.detail).startsWith("Email reply:")) e.touches.push({ at: ev.at, project_id: ev.project_id, kind: "event", ev });
    for (const n of state.marksRaw) {
      if (n.kind !== "note" || !n.person) continue;
      const pid = state.keyIndex.get(n.project_id) || n.project_id;
      const hit = e.kind === "person" ? normPerson(n.person) === normPerson(e.name) : normOrg(n.person) === normOrg(e.name);
      if (hit && (e.leads.has(pid) || !e.leads.size)) e.touches.push({ at: n.at, project_id: n.project_id, kind: "note", n });
    }
    e.touches.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    e.last = e.touches[0]?.at || null;
  }
  state.dir = { sig, byKey, resolve };
  return state.dir;
}
const entryFor = (dir, c) => {
  const k = dir.resolve(keyOfContact({ ...c, kind: c.kind || (c.organization ? "person" : ORGISH.test(c.name || "") ? "firm" : "person") }));
  return k ? dir.byKey.get(k) : null;
};
const personHref = (e) => "#/person/" + encodeURIComponent(e.key);

/** Another job where Waller already reached out to the person this draft goes to (sent in the last 30 days, or still a draft). */
function recentContact(pl) {
  const dir = buildPeople();
  const e = entryFor(dir, pl.contact);
  if (!e) return null;
  const p = projOf(pl.project_id);
  const mine = new Set(p ? plansFor(p).map((x) => x.id) : [pl.id]);
  const since = Date.now() - 30 * 86400000;
  let best = null;
  for (const pid of e.planIds) {
    if (mine.has(pid)) continue;
    const op = planById(pid);
    if (!op || op.status === "stopped") continue;
    const sent = state.out.messages.filter((m) => m.plan_id === pid && (m.status === "sent" || m.status === "queued")).map((m) => m.sent_at || m.due_at).sort().at(-1);
    const replied = (state.out.replies || []).some((r) => r.plan_id === pid);
    const c = sent && Date.parse(sent) >= since ? { lead: leadName(op.project_id), when: fmtDate(sent), at: sent, sent: true, replied }
      : op.status === "draft" || (op.status === "active" && !sent) ? { lead: leadName(op.project_id), at: op.created_at, sent: false } : null;
    if (c && (!best || String(c.at) > String(best.at))) best = c;
  }
  return best;
}

// ---------- One history per lead ----------

const NOTE_LABEL = { "": "Note", Note: "Note", "I called them": "Called", "They called": "They called", "We met": "Met", "I emailed from my own email": "Emailed (own email)" };
/** Everything that's happened on a lead, newest first: public meetings, decisions, emails and replies with their text, calls, notes. */
function historyFor(p) {
  const keys = new Set([p.id, ...(p.keys || [])]);
  const plans = plansFor(p);
  const planIds = new Set(plans.map((x) => x.id));
  const cname = (planId) => planById(planId)?.contact.name || "";
  const out = [];
  for (const t of p.timeline || [])
    out.push({ at: t.date || "", kind: "record", title: `${STAGE_LABEL[t.stage] || "Mentioned"}: ${t.source}`, text: t.action || "", quote: t.quote, url: t.url, doc: DOC_LABEL[t.doc_type] || "Document" });
  for (const l of state.manual) if (keys.has(l.id))
    out.push({ at: l.at, kind: "added", title: `Added by hand${l.heard_from ? ` (heard from: ${l.heard_from.toLowerCase()})` : ""}`, by: l.by_name, text: l.detail });
  for (const r of state.marksRaw) {
    if (!keys.has(r.project_id)) continue;
    if (r.kind === "pursue") out.push({ at: r.at, kind: "decide", title: "Decided to go after it", by: r.by_name });
    else if (r.kind === "not_for_us") out.push({ at: r.at, kind: "decide", title: `Marked not for us${r.value ? `: ${r.value.toLowerCase()}` : ""}`, by: r.by_name });
    else if (r.kind === "note") out.push({ at: r.at, kind: "note", title: `${NOTE_LABEL[r.value] || r.value}${r.person ? ` · ${r.person}` : ""}`, by: r.by_name, text: r.detail, markId: r.id });
    else if (r.kind === "knew" && r.value !== "New to us") out.push({ at: r.at, kind: "decide", title: `Waller had already heard of it: ${r.value}`, by: r.by_name });
  }
  for (const m of state.out.messages) {
    if (!planIds.has(m.plan_id)) continue;
    if (m.status === "sent") out.push({ at: m.sent_at, kind: "email", title: `${emailWord(m)} to ${cname(m.plan_id) || m.to_email}`, by: m.by_name, text: m.subject, body: m.body });
    else if (m.status === "queued") out.push({ at: m.due_at, kind: "email", title: `Email to ${cname(m.plan_id) || m.to_email} (going out shortly)`, text: m.subject, body: m.body });
  }
  for (const r of state.out.replies || []) {
    if (!planIds.has(r.plan_id)) continue;
    out.push({ at: r.date, kind: "reply", title: `${cname(r.plan_id) || r.from_addr} wrote back: ${(REPLY_KIND[r.kind] || r.kind).toLowerCase()}`, text: r.summary, body: r.text });
    if (r.status === "answered" && r.answer) out.push({ at: r.date + "~", kind: "email", title: `Answered ${cname(r.plan_id) || r.from_addr}`, body: r.answer });
  }
  const SHOWN = new Set(["talked", "left_voicemail", "no_answer", "text_sent", "not_interested", "wrong_person", "meeting_set", "letter_mailed", "went_to_meeting", "bid_invite", "bid_submitted", "won", "lost", "checked_in", "stopped", "approved", "plan_finished"]);
  for (const e of state.out.events) {
    if (!planIds.has(e.plan_id) || !SHOWN.has(e.kind) || String(e.detail).startsWith("Email reply:")) continue;
    const who = cname(e.plan_id);
    out.push({ at: e.at, kind: eventKind(e.kind), title: `${EVENT_LABEL[e.kind] || e.kind}${who && e.kind !== "stopped" ? ` · ${who}` : ""}`, by: e.by_name, text: e.kind === "stopped" || e.kind === "plan_finished" ? "" : e.detail });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
const HIST_ICON = { record: IC.doc, added: IC.plus, decide: IC.check, note: IC.note, email: IC.mail, reply: IC.reply, call: IC.phone, text: IC.text, plan: IC.next, result: IC.star };
/** Which picture goes beside something that happened. */
function eventKind(kind) {
  return ["talked", "left_voicemail", "no_answer"].includes(kind) ? "call" : kind === "text_sent" ? "text" : kind === "approved" || kind === "plan_finished" ? "plan" : "result";
}
function historyHtml(items, opts = {}) {
  if (!items.length) return `<p class="muted small">Nothing yet.</p>`;
  const canEdit = state.me?.can_edit;
  return `<ul class="hist-list">${items.map((h, i) => `
    <li class="h-${h.kind}${opts.limit && i >= opts.limit ? " h-more" : ""}" ${opts.limit && i >= opts.limit ? "hidden" : ""}>
      <div class="h-top"><span class="h-ico">${HIST_ICON[h.kind] || IC.check}</span><b>${esc(h.title)}</b></div>
      <div class="h-meta"><span>${esc(fmtDate(String(h.at)) || "Date unknown")}${h.by ? `, ${esc(h.by)}` : ""}</span>${h.lead ? `<a href="#/p/${esc(h.lead.id)}">${esc(h.lead.name)}</a>` : ""}${h.url ? `<a href="${esc(safeUrl(h.url))}" target="_blank" rel="noopener">See the ${esc(h.doc.toLowerCase())}</a>` : ""}${h.markId && canEdit ? `<a href="#" data-del="${h.markId}">Remove</a>` : ""}</div>
      ${h.text ? `<div class="h-text">${esc(h.text)}</div>` : ""}
      ${h.quote && h.quote !== h.text ? `<blockquote>${esc(h.quote)}</blockquote>` : ""}
      ${h.body ? `<details class="h-body"><summary>Read it</summary><pre class="msg">${esc(h.body)}</pre></details>` : ""}
    </li>`).join("")}</ul>
    ${opts.limit && items.length > opts.limit ? `<button class="btn" data-showall>Show all ${items.length}</button>` : ""}`;
}
function wireHistory() {
  document.querySelectorAll("[data-showall]").forEach((b) => b.addEventListener("click", () => {
    b.parentElement.querySelectorAll(".h-more").forEach((li) => (li.hidden = false));
    b.remove();
  }));
}

/** The small "log something" form: what happened, with whom, and a line about it. */
function logFormHtml(people, leads) {
  return `<div class="logform" id="logform" hidden>
    <div class="small muted">What happened?</div>
    <div class="btns" id="logkinds">${Object.keys(NOTE_LABEL).filter((k) => k !== "").map((k, i) => `<button class="btn ${i === 0 ? "on" : ""}" data-lk="${esc(k)}">${esc(k)}</button>`).join("")}</div>
    ${leads ? `<label class="lbl">Which lead?</label><select id="logLead" class="inp">${leads.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select>` : ""}
    ${people && people.length ? `<label class="lbl">With whom? <span class="small muted">(optional)</span></label><select id="logWho" class="inp"><option value="">Nobody in particular</option>${people.map((n) => `<option>${esc(n)}</option>`).join("")}</select>` : ""}
    <label class="lbl">What about it?</label><textarea id="logText" rows="3" placeholder="What they said, what's next"></textarea>
    <div class="btns"><button class="btn primary" id="logSave">Save</button><button class="btn" id="logCancel">Cancel</button></div>
  </div>`;
}
function wireLogForm(getProject, after) {
  const form = document.getElementById("logform");
  if (!form) return;
  let kind = "Note";
  document.getElementById("logOpen")?.addEventListener("click", (e) => {
    form.hidden = false;
    e.currentTarget.hidden = true;
    document.getElementById("logText").focus();
  });
  document.getElementById("logCancel").onclick = () => {
    form.hidden = true;
    document.getElementById("logOpen").hidden = false;
  };
  form.querySelectorAll("[data-lk]").forEach((b) => b.addEventListener("click", () => {
    kind = b.dataset.lk;
    form.querySelectorAll("[data-lk]").forEach((x) => x.classList.toggle("on", x === b));
  }));
  document.getElementById("logSave").onclick = async (e) => {
    const text = document.getElementById("logText").value.trim();
    if (!text) return (document.getElementById("logText").placeholder = "Write a line first");
    e.currentTarget.disabled = true;
    try {
      await mark(getProject(), "note", kind === "Note" ? "" : kind, text, document.getElementById("logWho")?.value || "");
      toast("Saved.");
      after();
    } catch (err) {
      toast(err.message);
      e.currentTarget.disabled = false;
    }
  };
}

/** "Add a person": a referral, someone met at a meeting, a better contact than research found. */
function personFormHtml() {
  return `<div class="logform" id="personform" hidden>
    <label class="lbl">Name</label><input id="pf-name" class="inp" placeholder="Bob Smith">
    <label class="lbl">Their part in it</label><select id="pf-role" class="inp">
      <option value="owner">Owner's side (pastor, board member, owner)</option><option value="architect">Architect</option><option value="civil_engineer">Engineer</option><option value="developer">Developer</option><option value="other">Other</option></select>
    <label class="lbl">Company or organization <span class="small muted">(optional)</span></label><input id="pf-org" class="inp" placeholder="Grace Church">
    <label class="lbl">Title <span class="small muted">(optional)</span></label><input id="pf-title" class="inp" placeholder="Building committee chair">
    <label class="lbl">Phone</label><input id="pf-phone" class="inp" inputmode="tel" placeholder="724-555-0100">
    <label class="lbl">Email</label><input id="pf-email" class="inp" inputmode="email" placeholder="bob@example.com">
    <label class="lbl">Anything to remember? <span class="small muted">(optional)</span></label><input id="pf-note" class="inp" placeholder="The pastor said to call him">
    <div class="btns"><button class="btn primary" id="pfSave">Add them</button><button class="btn" id="pfCancel">Cancel</button></div>
  </div>`;
}
function wirePersonForm(projectId, after) {
  const form = document.getElementById("personform");
  if (!form) return;
  document.getElementById("pfOpen")?.addEventListener("click", (e) => {
    form.hidden = false;
    e.currentTarget.hidden = true;
    document.getElementById("pf-name").focus();
  });
  document.getElementById("pfCancel").onclick = () => {
    form.hidden = true;
    document.getElementById("pfOpen").hidden = false;
  };
  document.getElementById("pfSave").onclick = async (e) => {
    const v = (k) => document.getElementById("pf-" + k).value.trim();
    e.currentTarget.disabled = true;
    try {
      setCrm(await api("/api/people/add", { project_id: projectId || "", person: { name: v("name"), role: v("role"), organization: v("org"), title: v("title"), phone: v("phone"), email: v("email"), note: v("note") } }));
      toast(`Added ${v("name")}.`);
      after();
    } catch (err) {
      toast(err.message);
      e.currentTarget.disabled = false;
    }
  };
}

// ---------- People pages ----------

function personRow(e, extra = "") {
  const where = joinParts([e.titles.size ? [...e.titles][0] : "", e.org]);
  return `<a class="prow" href="${personHref(e)}">${avatar(e.name, e.kind === "firm")}
    <div class="pmain"><div class="name">${esc(e.name)}${e.kind === "firm" ? ` <span class="tag">Firm</span>` : ""}</div>
      ${where ? `<div class="meta">${esc(where)}</div>` : ""}
      <div class="meta">On ${e.leads.size} lead${e.leads.size === 1 ? "" : "s"}${e.last ? `, last in touch ${esc(fmtDate(String(e.last)))}` : ""}${extra}</div></div>
    <div class="side">${e.phones.size ? IC.phone : ""}${e.emails.size ? IC.mail : ""}</div>${IC.chev}</a>`;
}

function renderPeople() {
  const dir = buildPeople();
  const all = [...dir.byKey.values()];
  const q = (state.peopleQ || "").trim().toLowerCase();
  main(`
    <div class="today-head"><h1>People</h1>${state.me.can_edit ? `<button class="btn" id="pfOpen">${IC.plus}Add a person</button>` : ""}</div>
    ${personFormHtml()}
    <div class="filters"><div class="search">${IC.search}<input type="search" id="pq" placeholder="Search a name, firm, email or phone" value="${esc(state.peopleQ || "")}"></div></div>
    <div id="plist"></div>`);
  const draw = () => {
    const qq = (state.peopleQ || "").trim().toLowerCase();
    const hit = (e) => !qq || [e.name, e.org, ...e.titles, ...e.emails, ...e.phones].join(" ").toLowerCase().includes(qq) || (qq.replace(/\D/g, "").length >= 4 && [...e.phones].some((ph) => ph.replace(/\D/g, "").includes(qq.replace(/\D/g, ""))));
    const touched = all.filter((e) => e.last && hit(e)).sort((a, b) => String(b.last).localeCompare(String(a.last)));
    const rest = all.filter((e) => !e.last && hit(e)).sort((a, b) => b.leads.size - a.leads.size || a.name.localeCompare(b.name));
    const shown = state.peopleShown || 40;
    document.getElementById("plist").innerHTML = `
      <h2>Been in touch (${touched.length})</h2>
      ${touched.length ? `<div class="rows">${touched.map((e) => personRow(e)).join("")}</div>` : `<div class="empty">${qq ? "Nobody you've been in touch with matches." : "Nobody yet. Everyone Waller writes to, calls or logs a note about shows up here."}</div>`}
      <h2>Everyone else on the leads (${rest.length})</h2>
      ${rest.length ? `<div class="rows">${rest.slice(0, shown).map((e) => personRow(e)).join("")}</div>${rest.length > shown ? `<button class="more" id="pmore">Show more (${rest.length - shown} left)</button>` : ""}` : `<div class="empty">Nobody matches.</div>`}`;
    document.getElementById("pmore")?.addEventListener("click", () => {
      state.peopleShown = shown + 40;
      draw();
    });
  };
  document.getElementById("pq").addEventListener("input", (e) => {
    state.peopleQ = e.target.value;
    state.peopleShown = 40;
    draw();
  });
  if (q) document.getElementById("pq").focus();
  wirePersonForm("", renderPeople);
  draw();
}

function renderPerson(key) {
  const dir = buildPeople();
  const e = dir.byKey.get(dir.resolve(key) || key);
  if (!e) return main(`<a class="back" href="#/people">${IC.back}People</a><div class="empty">That person isn't on any current lead.</div>`);
  const firm = e.kind === "person" && e.org ? dir.byKey.get(dir.resolve("f:" + normOrg(e.org))) : null;
  const staff = e.kind === "firm" ? [...dir.byKey.values()].filter((o) => o.kind === "person" && normOrg(o.org) === normOrg(e.name)) : [];
  const leads = [...e.leads.keys()].map((id) => state.byId.get(id)).filter(Boolean).sort((a, b) => (marksFor(b.id).pursue ? 1 : 0) - (marksFor(a.id).pursue ? 1 : 0) || b.score - a.score);
  const items = e.touches.map((t) => {
    const lead = projOf(t.project_id);
    if (t.kind === "email") return { at: t.at, kind: "email", title: `${emailWord(t.m)} sent`, by: t.m.by_name, text: t.m.subject, body: t.m.body, lead };
    if (t.kind === "reply") return { at: t.at, kind: "reply", title: `Wrote back: ${(REPLY_KIND[t.r.kind] || t.r.kind).toLowerCase()}`, text: t.r.summary, body: t.r.text, lead };
    if (t.kind === "note") return { at: t.at, kind: "note", title: NOTE_LABEL[t.n.value] || t.n.value, by: t.n.by_name, text: t.n.detail, lead };
    return { at: t.at, kind: eventKind(t.ev.kind), title: EVENT_LABEL[t.ev.kind] || t.ev.kind, by: t.ev.by_name, text: t.ev.detail, lead };
  });
  const maybe = e.maybe.map((k) => dir.byKey.get(k)).filter(Boolean);
  const tel = (ph) => `<a class="btn" href="tel:${esc(String(ph).replace(/[^\d+]/g, ""))}">${IC.phone}<span>${esc(ph)}</span></a>`;
  main(`
    <a class="back" href="#/people">${IC.back}People</a>
    <h1>${esc(e.name)}</h1>
    <div class="muted">${(() => {
      const t = titleOnly([...e.titles][0], e.org);
      return `${esc(t)}${t && e.org ? ", " : ""}${firm ? `<a href="${personHref(firm)}">${esc(e.org)}</a>` : esc(e.org || "")}${e.kind === "firm" ? "Firm or organization" : ""}`;
    })()}</div>
    ${e.phones.size || e.emails.size ? `<div class="reach" style="margin:14px 0">${[...e.phones].map(tel).join("")}${[...e.emails].map((m) => `<a class="btn" href="mailto:${esc(m)}">${IC.mail}<span>${esc(m)}</span></a>`).join("")}</div>` : ""}
    ${[...e.addresses].length ? `<p class="small">${[...e.addresses].map(esc).join("<br>")}</p>` : ""}
    ${(() => {
      const b = dncFor({ email: [...e.emails][0], name: e.name });
      if (b) return `<p class="warn">Asked not to be contacted (${esc(fmtDate(b.at))}${b.reason ? `: ${esc(b.reason)}` : ""}). The app won't write to them.</p>`;
      return state.me.can_edit && e.kind === "person" ? `<p><button class="btn" id="dncAdd">They asked not to be contacted</button></p>` : "";
    })()}
    ${maybe.length ? `<p class="warn">Maybe the same person as ${maybe.map((o) => `<a href="${personHref(o)}">${esc(o.name)}${o.org ? ` (${esc(o.org)})` : ""}</a>`).join(", ")}. The app keeps them apart because the firms differ.</p>` : ""}
    <p class="small muted">Found in: ${esc([...e.sources].join(", "))}.</p>
    ${staff.length ? `<h2>People there</h2><div class="rows">${staff.map((o) => personRow(o)).join("")}</div>` : ""}
    <h2>Leads they're on (${leads.length})</h2>
    ${leads.length ? `<div class="rows">${leads.map((p) => row(p, [...(e.leads.get(p.id) || [])].map(roleWord).filter(Boolean).join(", "))).join("")}</div>` : `<div class="empty">Not on a current lead.</div>`}
    <h2>History with ${esc(e.kind === "firm" ? "them" : firstName(e.name))}</h2>
    ${state.me.can_edit && leads.length ? `<button class="btn" id="logOpen">${IC.plus}Add a note or log a call</button>${logFormHtml([e.name], leads)}` : ""}
    ${historyHtml(items, { limit: 10 })}
  `);
  wireHistory();
  document.getElementById("dncAdd")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    if (!b.dataset.sure) {
      b.dataset.sure = "1";
      b.textContent = "Stop all outreach to them? Tap again";
      return;
    }
    try {
      setOut(await api("/api/outreach/dnc/add", { email: [...e.emails][0] || "", name: e.name, reason: "Added by hand" }));
      toast(`${e.name} is on the do-not-contact list. Anything planned with them is stopped.`);
      renderPerson(e.key);
    } catch (err) {
      toast(err.message);
    }
  });
  wireLogForm(() => state.byId.get(document.getElementById("logLead").value), () => renderPerson(e.key));
  document.querySelectorAll("[data-del]").forEach((a) => a.addEventListener("click", async (ev) => {
    ev.preventDefault();
    const row = state.marksRaw.find((r) => r.id === Number(a.dataset.del));
    const p = row && projOf(row.project_id);
    if (p) await unmark(p, row);
    renderPerson(e.key);
  }));
}

// ---------- Add (or change) a lead by hand ----------

const USE_CHOICES = [["church", "Church"], ["school", "School"], ["college", "College"], ["nonprofit", "Nonprofit"], ["medical", "Medical"], ["senior_living", "Senior living"], ["office", "Office"], ["retail", "Retail"], ["restaurant", "Restaurant"], ["industrial", "Industrial"], ["warehouse", "Warehouse"], ["government", "Government"], ["public_safety", "Fire, police or EMS"], ["multifamily", "Apartments"], ["mixed_use", "Mixed use"], ["recreation", "Recreation"], ["hotel", "Hotel"], ["other", "Something else"]];
const WORK_CHOICES = [["new_building", "New building"], ["addition", "Addition"], ["renovation", "Renovation"], ["site_work", "Site work"], ["other", "Not sure"]];
const HEARD = ["Word of mouth", "Past client", "ConstructConnect", "PlanHub", "Builders Exchange", "Other"];
const COUNTIES = ["Allegheny", "Beaver", "Butler", "Greene", "Lawrence", "Washington", "Westmoreland", "Erie", "Mercer", "Blair", "Ohio", "Monongalia", "Marshall", "Brooke", "Hancock", "Columbiana", "Mahoning", "Belmont", "Jefferson"];

function renderAdd(editId) {
  const ed = editId ? state.manual.find((l) => l.id === editId) : null;
  if (editId && !ed) return main(`<a class="back" href="#/board">${IC.back}Leads</a><div class="empty">That lead isn't here.</div>`);
  const v = (k) => esc(ed?.[k] ?? "");
  const sel = (id, list, cur) => `<select id="${id}" class="inp"><option value="">Choose…</option>${list.map(([k, t]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  main(`
    <a class="back" href="${ed ? "#/p/" + esc(ed.id) : "#/board"}">${IC.back}${ed ? "Back" : "Leads"}</a>
    <h1>${ed ? "Change this lead" : "Add a lead"}</h1>
    ${ed ? "" : `<p class="muted">For a job Waller heard about another way: a referral, a past client, a bid site. It goes straight onto your list, and it's kept apart from the leads the app finds so Mr. Waller's numbers stay honest.</p>`}
    <label class="lbl">What's the job?</label><input id="f-name" class="inp big" value="${v("name")}" placeholder="St. Anne's fellowship hall">
    <label class="lbl">Town</label><input id="f-town" class="inp" value="${v("municipality")}" placeholder="Peters Township">
    <div class="two-col"><div><label class="lbl">County</label><input id="f-county" class="inp" list="counties" value="${v("county")}" placeholder="Washington"><datalist id="counties">${COUNTIES.map((c) => `<option>${c}</option>`).join("")}</datalist></div>
      <div><label class="lbl">State</label><select id="f-state" class="inp">${["PA", "OH", "WV", ""].map((s) => `<option value="${s}" ${(ed?.state ?? "PA") === s ? "selected" : ""}>${s || "Other"}</option>`).join("")}</select></div></div>
    <div class="two-col"><div><label class="lbl">Kind of building</label>${sel("f-use", USE_CHOICES, ed?.building_use)}</div><div><label class="lbl">New or existing?</label>${sel("f-work", WORK_CHOICES, ed?.work_type)}</div></div>
    <label class="lbl">Rough size or budget <span class="small muted">(optional)</span></label><input id="f-size" class="inp" value="${v("size_text")}" placeholder="about $4M, 20,000 sq ft">
    <label class="lbl">How did Waller hear about it?</label>
    <div class="btns" id="f-heard">${HEARD.map((h) => `<button class="btn ${ed?.heard_from === h ? "on" : ""}" data-h="${esc(h)}">${esc(h)}</button>`).join("")}</div>
    <label class="lbl">What do you know about it?</label>
    <textarea id="f-detail" rows="4" placeholder="What they're planning and when they want to start.">${v("detail")}</textarea>
    <p class="small muted">The email Claude writes uses only what's typed here, and never says how Waller heard about the job or who told you.</p>
    ${ed ? "" : `<h2>Who to reach <span class="small muted">(optional)</span></h2>
      <label class="lbl">Name</label><input id="c-name" class="inp" placeholder="Pastor Jim Hart">
      <div class="two-col"><div><label class="lbl">Organization</label><input id="c-org" class="inp" placeholder="St. Anne Parish"></div><div><label class="lbl">Title</label><input id="c-title" class="inp" placeholder="Pastor"></div></div>
      <div class="two-col"><div><label class="lbl">Phone</label><input id="c-phone" class="inp" inputmode="tel"></div><div><label class="lbl">Email</label><input id="c-email" class="inp" inputmode="email"></div></div>`}
    <div id="dupes"></div>
    <div class="bigbtns sendrow"><button class="btn big primary" id="save">${ed ? "Save" : "Add it"}</button></div>
    ${ed ? `<p><button class="btn" id="remove">Remove this lead</button> <span class="small muted">Only for a lead added by mistake.</span></p>` : ""}
    <div class="err" id="err"></div>`);
  let heard = ed?.heard_from || "";
  document.querySelectorAll("[data-h]").forEach((b) => b.addEventListener("click", () => {
    heard = b.dataset.h;
    document.querySelectorAll("[data-h]").forEach((x) => x.classList.toggle("on", x === b));
  }));
  const val = (id) => document.getElementById(id)?.value.trim() || "";
  const lead = () => ({ name: val("f-name"), municipality: val("f-town"), county: val("f-county").replace(/\s+county$/i, ""), state: val("f-state"), building_use: val("f-use"), work_type: val("f-work"), size_text: val("f-size"), heard_from: heard, detail: val("f-detail") });
  const contact = () => (val("c-name") || val("c-email") || val("c-phone") ? { name: val("c-name"), organization: val("c-org"), title: val("c-title"), phone: val("c-phone"), email: val("c-email"), role: "owner" } : null);
  const err = document.getElementById("err");
  const save = async (b) => {
    b.disabled = true;
    try {
      if (ed) {
        setCrm(await api("/api/leads/edit", { id: ed.id, lead: lead() }));
        toast("Saved.");
        location.hash = "#/p/" + ed.id;
      } else {
        const res = await api("/api/leads/add", { lead: lead(), contact: contact() });
        setCrm(res);
        toast("Added. It's on your list.");
        location.hash = "#/p/" + res.id;
      }
    } catch (e) {
      err.textContent = e.message;
      b.disabled = false;
    }
  };
  document.getElementById("save").addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    err.textContent = "";
    const l = lead();
    if (!l.name) return (err.textContent = "Give the job a name.");
    if (!heard) return (err.textContent = "Pick how Waller heard about it. It keeps the Results page honest.");
    // Before adding: is it a job the app already has?
    const dupes = ed || b.dataset.checked ? [] : similarLeads(l, state.projects.filter((p) => p.fit !== "Skip"));
    if (dupes.length) {
      b.dataset.checked = "1";
      b.textContent = "No, it's a different job. Add it";
      document.getElementById("dupes").innerHTML = `<div class="ask"><div class="q">Is it one of these? The app may already have it.</div>
        ${dupes.map((p) => `<div class="dupe"><div><b>${esc(p.name)}</b><div class="small muted">${esc(place(p))} · ${esc(fitWord(p.fit))}</div></div><button class="btn primary" data-same="${esc(p.id)}">Yes, this one</button></div>`).join("")}</div>`;
      document.querySelectorAll("[data-same]").forEach((x) => x.addEventListener("click", async () => {
        const p = state.byId.get(x.dataset.same);
        try {
          if (!marksFor(p.id).pursue) await mark(p, "pursue");
          if (!marksFor(p.id).knew) await mark(p, "knew", heard);
          const c = contact();
          if (c && c.name) setCrm(await api("/api/people/add", { project_id: p.id, person: c }));
          if (l.detail) await mark(p, "note", "", l.detail);
          toast("Got it. It's on your list.");
          location.hash = "#/p/" + p.id;
        } catch (e) {
          err.textContent = e.message;
        }
      }));
      document.getElementById("dupes").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    save(b);
  });
  document.getElementById("remove")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    if (!b.dataset.sure) {
      b.dataset.sure = "1";
      b.textContent = "Remove it? Tap again";
      return;
    }
    try {
      setCrm(await api("/api/leads/remove", { id: ed.id }));
      toast("Removed.");
      location.hash = "#/board";
    } catch (e) {
      err.textContent = e.message;
    }
  });
}

// ---------- All leads ----------

/** Everything a search can match on a lead: its names and places, everyone on it, notes, and what was typed in by hand. */
function hayOf(p) {
  state.hay ||= new Map();
  let h = state.hay.get(p.id);
  if (h === undefined) {
    const keys = new Set([p.id, ...(p.keys || [])]);
    const notes = state.marksRaw.filter((x) => x.kind === "note" && keys.has(x.project_id)).map((x) => `${x.detail} ${x.person || ""}`);
    h = [p.name, ...(p.other_names || []), p.municipality, p.county, p.address, p.owner, p.applicant, p.architect, p.engineer, ...(p.county_plan_numbers || []), ...(p.parcel_ids || []), p.manual?.detail, researchFor(p)?.summary,
      ...contactsFor(p).flatMap((c) => [c.name, c.organization, c.title, c.email, c.phone]), ...notes].filter(Boolean).join(" ").toLowerCase();
    state.hay.set(p.id, h);
  }
  return h;
}

function filtered() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  let arr = state.projects.filter((p) => {
    if (!f.fits.includes(p.fit)) return false;
    if (f.county && p.county !== f.county) return false;
    if (f.use && useLabel(p.building_use) !== f.use) return false;
    if (f.lane && (p.lane || "private") !== f.lane) return false;
    const m = marksFor(p.id);
    if (f.hideNo && m.not_for_us) return false;
    if (f.onlyWatch && !m.pursue && !m.watching) return false;
    if (q) {
      if (!hayOf(p).includes(q)) return false;
    }
    return true;
  });
  const by = {
    score: (a, b) => b.score - a.score || (b.last_seen || "").localeCompare(a.last_seen || ""),
    recent: (a, b) => (b.last_seen || "").localeCompare(a.last_seen || "") || b.score - a.score,
    // Biggest first; leads with no size go to the end.
    size: (a, b) => (b.size ? b.size.low + b.size.high : -1) - (a.size ? a.size.low + a.size.high : -1) || b.score - a.score,
    newest: (a, b) => (b.first_seen || "").localeCompare(a.first_seen || "") || b.score - a.score,
    next: (a, b) => (a.next_date || "9999").localeCompare(b.next_date || "9999") || b.score - a.score,
  }[f.sort] || ((a, b) => b.score - a.score);
  return arr.sort(by);
}

function renderBoard() {
  const f = state.filters;
  const counties = [...new Set(state.projects.map((p) => p.county).filter(Boolean))].sort();
  const uses = [...USE_GROUPS.map((g) => g[0]), "Not sure yet"];
  const counts = Object.fromEntries(FITS.map((x) => [x, state.projects.filter((p) => p.fit === x).length]));
  main(`
    <div class="today-head"><h1>Leads</h1>${state.me.can_edit ? `<a class="btn" href="#/add">${IC.plus}Add a lead</a>` : ""}</div>
    <div class="filters">
      <div class="search">${IC.search}<input type="search" id="q" placeholder="Search leads, people, firms or notes" value="${esc(f.q)}"></div>
      <button class="btn${state.showFilters ? " on" : ""}" id="showFilters" aria-expanded="${state.showFilters ? "true" : "false"}">${IC.filter}Filters</button>
    </div>
    <div class="panel filterbox" ${state.showFilters ? "" : "hidden"}>
      <div class="two-col">
        <div><label class="lbl" for="county">County</label><select id="county"><option value="">All counties</option>${counties.map((c) => `<option ${c === f.county ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></div>
        <div><label class="lbl" for="use">Kind of building</label><select id="use"><option value="">All kinds of buildings</option>${uses.map((u) => `<option ${u === f.use ? "selected" : ""}>${esc(u)}</option>`).join("")}</select></div>
      </div>
      <div class="two-col">
        <div><label class="lbl" for="lane">Private or public</label><select id="lane"><option value="">Private and public</option><option value="private" ${f.lane === "private" ? "selected" : ""}>Private only</option><option value="public" ${f.lane === "public" ? "selected" : ""}>Public bids only</option></select></div>
        <div><label class="lbl" for="sort">Put in order by</label><select id="sort">
          <option value="score" ${f.sort === "score" ? "selected" : ""}>Best fit first</option>
          <option value="recent" ${f.sort === "recent" ? "selected" : ""}>Most recent activity</option>
          <option value="newest" ${f.sort === "newest" ? "selected" : ""}>Newest found</option>
          <option value="next" ${f.sort === "next" ? "selected" : ""}>Next meeting date</option>
          <option value="size" ${f.sort === "size" ? "selected" : ""}>Biggest first</option>
        </select></div>
      </div>
      <div class="lbl">Show these</div>
      <div class="chips">${FITS.map((x) => `<button class="chip ${f.fits.includes(x) ? "on" : ""}" data-fit="${esc(x)}" aria-pressed="${f.fits.includes(x) ? "true" : "false"}">${esc(fitWord(x))} (${counts[x]})</button>`).join("")}</div>
      <label class="small"><input type="checkbox" id="hideNo" ${f.hideNo ? "checked" : ""}> Hide "Not for us"</label>
      <label class="small"><input type="checkbox" id="onlyWatch" ${f.onlyWatch ? "checked" : ""}> Only ones we're going after</label>
    </div>
    <div id="list"></div>
  `);
  const draw = () => {
    const arr = filtered();
    const shown = arr.slice(0, state.shown);
    document.getElementById("list").innerHTML = `
      <div class="count">${arr.length} project${arr.length === 1 ? "" : "s"}</div>
      ${arr.length ? `<div class="rows">${shown.map((p) => row(p, f.sort === "next" && p.next_date ? "Next meeting " + fmtDate(p.next_date) : null)).join("")}</div>` : `<div class="empty">Nothing matches. Open Filters and turn on more kinds of leads.</div>`}
      ${arr.length > shown.length ? `<button class="more" id="more">Show more (${arr.length - shown.length} left)</button>` : ""}
      <p class="small muted center"><a href="#/map">Where these leads come from: see the map</a></p>`;
    document.getElementById("more")?.addEventListener("click", () => {
      state.shown += 50;
      draw();
    });
  };
  const change = () => {
    state.shown = 50;
    saveFilters();
    draw();
  };
  document.getElementById("q").addEventListener("input", (e) => { f.q = e.target.value; change(); });
  for (const id of ["county", "use", "lane", "sort"]) document.getElementById(id).addEventListener("change", (e) => { f[id] = e.target.value; change(); });
  for (const id of ["hideNo", "onlyWatch"]) document.getElementById(id).addEventListener("change", (e) => { f[id] = e.target.checked; change(); });
  document.querySelectorAll("[data-fit]").forEach((b) =>
    b.addEventListener("click", () => {
      const x = b.dataset.fit;
      f.fits = f.fits.includes(x) ? f.fits.filter((y) => y !== x) : [...f.fits, x];
      b.setAttribute("aria-pressed", String(b.classList.toggle("on")));
      change();
    }),
  );
  document.getElementById("showFilters").addEventListener("click", () => {
    state.showFilters = !state.showFilters;
    renderBoard();
  });
  draw();
}

// ---------- Who's behind it ----------

const ROLE_LABEL = {
  owner: "Owner", developer: "Developer", civil_engineer: "Civil engineer", architect: "Architect", builder: "Builder",
  attorney: "Attorney", other: "Other",
};
function researchFor(p) {
  for (const k of [p.id, ...(p.keys || [])]) if (state.research[k]) return state.research[k];
  return null;
}
function host(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "source";
  }
}
const src = (u) => (u ? ` <a class="small" href="${esc(safeUrl(u))}" target="_blank" rel="noopener">(${esc(host(u))})</a>` : "");
const tel = (ph) => (ph ? ` · <a href="tel:${esc(String(ph).replace(/[^\d+]/g, ""))}">${esc(ph)}</a>` : "");
const mail = (em) => (em ? ` · <a href="mailto:${esc(em)}">${esc(em)}</a>` : "");
const site = (w) => (w ? ` · <a href="${esc(safeUrl(/^https?:/.test(w) ? w : "https://" + w))}" target="_blank" rel="noopener">website</a>` : "");

function domainOf(u) {
  if (!u) return null;
  try {
    return new URL(/^https?:/.test(u) ? u : "https://" + u).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}
const letters = (x) => String(x || "").toLowerCase().replace(/[^a-z]/g, "");
/** The website domain for a researched person: their firm's, else the owner's. */
function personDomain(r, x) {
  const org = letters(x.organization);
  const pool = [...(r.firms || []), ...(r.owner ? [r.owner] : [])];
  const hit = pool.find((f) => org && letters(f.name).length >= 4 && (letters(f.name).includes(org.slice(0, 12)) || org.includes(letters(f.name).slice(0, 12))));
  return domainOf(hit?.website) || (x.email ? x.email.split("@")[1] : null) || domainOf(r.owner?.website);
}
function lookupFor(name) {
  const n = String(name).toLowerCase();
  return state.lookups.find((l) => l.asked_name.toLowerCase() === n) || null;
}
function lookupHtml(x, i) {
  const l = lookupFor(x.name);
  if (l) {
    if (l.found?.email) return ` · <a href="mailto:${esc(l.found.email)}">${esc(l.found.email)}</a> <span class="small muted">(Apollo${l.found.email_status ? ", " + esc(l.found.email_status) : ""})</span>`;
    return ` · <span class="small muted">Apollo didn't have an email</span>`;
  }
  if (x.email || !state.me?.can_edit || !state.apolloReady) return "";
  return ` · <button class="btn small-btn" data-find="${i}">Find email (1 Apollo credit)</button>`;
}

function whoPanel(p) {
  const docPeople = [["Owner", p.owner], ["Applicant", p.applicant], ["Architect", p.architect], ["Engineer", p.engineer], ["Builder", p.contractor]].filter((x) => x[1]);
  const r = researchFor(p);
  const parts = [];
  const plans = [p.id, ...(p.keys || [])].flatMap((k) => state.parties[k] || []);
  if (plans.length) {
    const PLAN_ROLE = { owner: "Owner", applicant: "Applicant", developer: "Developer", civil_engineer: "Civil engineer", architect: "Architect", surveyor: "Surveyor", landscape_architect: "Landscape architect", traffic_engineer: "Traffic engineer", builder: "Builder", other: "Other" };
    const rows = plans.flatMap((pl) => pl.parties.map((x) => `<li><b>${esc(x.company || x.person)}</b>${x.company && x.person ? ", " + esc(x.person) : ""} · ${esc(PLAN_ROLE[x.role] || x.role)}${tel(x.phone)}${mail(x.email)}${x.address ? ` · <span class="small">${esc(x.address)}</span>` : ""} <a class="small" href="${esc(safeUrl(pl.url))}" target="_blank" rel="noopener">(plan sheet)</a></li>`));
    parts.push(`<div class="small muted">From the posted plan drawings</div><ul class="who-list">${rows.join("")}</ul>`);
  }
  if (docPeople.length) {
    parts.push(`<div class="small muted">From the meeting documents</div>
      <dl class="facts">${docPeople.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`);
  }
  if (r) {
    if (r.builder_already_chosen) parts.push(`<p class="err" style="margin:8px 0">A page says a builder has already been picked. Check before reaching out.</p>`);
    const rows = [];
    if (r.owner) rows.push(`<li><b>${esc(r.owner.name)}</b> · owner${site(r.owner.website)}${tel(r.owner.phone)}${r.owner.mailing_address ? ` · ${esc(r.owner.mailing_address)}` : ""}${src(r.owner.source_url)}</li>`);
    (r.people || []).forEach((x, i) => rows.push(`<li><b>${esc(x.name)}</b>${x.title ? ", " + esc(x.title) : ""}${x.organization ? ", " + esc(x.organization) : ""} · ${esc(ROLE_LABEL[x.role] || x.role)}${tel(x.phone)}${mail(x.email)}${src(x.source_url)}${lookupHtml(x, i)}</li>`));
    for (const x of r.firms || []) rows.push(`<li><b>${esc(x.name)}</b> · ${esc(ROLE_LABEL[x.role] || x.role)}${x.city ? ", " + esc(x.city) : ""}${site(x.website)}${tel(x.phone)}${src(x.source_url)}</li>`);
    if (r.address) rows.push(`<li>${esc(r.address.street)}${r.address.parcel ? ` · parcel ${esc(r.address.parcel)}` : ""}${src(r.address.source_url)}</li>`);
    parts.push(`<div class="small muted" style="margin-top:${docPeople.length ? 10 : 0}px">From web research, ${esc(fmtDate(r.researched_at))}</div>
      ${r.summary ? `<p style="margin:4px 0 6px">${esc(r.summary)}</p>` : ""}
      ${rows.length ? `<ul class="who-list">${rows.join("")}</ul>` : `<p class="muted small" style="margin:0">The research didn't find anyone it could back up with a source.</p>`}
      ${(r.news || []).length ? `<div class="small muted" style="margin-top:8px">In the news</div><ul class="who-list">${r.news.map((n) => `<li><a href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener">${esc(n.headline)}</a>${n.date ? ` · ${esc(n.date)}` : ""}<br><span class="small">${esc(n.what_it_says)}</span></li>`).join("")}</ul>` : ""}`);
  }
  if (!r) {
    parts.push(`<p class="muted small" style="margin:${parts.length ? "8px" : "0"} 0 0">${p.fit === "Strong" || p.fit === "Maybe" ? "Web research hasn't run on this one yet. Strong and Maybe leads are researched each morning, best first." : "Long shots and Skips aren't researched, to save money."}</p>`);
  }
  return parts.join("");
}

// ---------- Outreach data ----------

const OUTCOME_LABEL = {
  talked: "Talked to them", left_voicemail: "Left a voicemail", no_answer: "No answer", replied_interested: "Replied: interested",
  replied_not_now: "Replied: not now", wrong_person: "Wrong person", not_interested: "Not interested", meeting_set: "Meeting set",
  letter_mailed: "Letter mailed", went_to_meeting: "Went to the public meeting", bid_invite: "Invited to bid", bid_submitted: "Bid submitted",
  won: "Won the job", lost: "Lost the job",
};
const EVENT_LABEL = { ...OUTCOME_LABEL, approved: "Started a plan", plan_finished: "The plan ran out with no answer", text_sent: "Sent a text", email_sent: "First email sent", follow_up_sent: "Follow-up sent", skipped: "Skipped", stopped: "Stopped going after it", undone: "Stopped an email before it went", snoozed: "Moved a step", checked_in: "Checked in", reply: "Reply", bounced: "Email bounced", answered: "Answered a reply", reply_handled: "Reply handled" };

async function loadOutreach() {
  try {
    state.out = await api("/api/outreach");
  } catch {}
}
function setOut(data) {
  state.out = { ...state.out, ...data };
  showTodoCount();
}
const plansFor = (p) => state.out.plans.filter((x) => x.project_id === p.id || (p.keys || []).includes(x.project_id));

/** Everyone we could write to for a lead: plan drawings, research, Apollo. */
function contactsFor(p) {
  const out = [];
  const add = (c) => {
    if (!c.name) return;
    c = { ...c, name: String(c.name).replace(/\s*\([^)]*\)/g, "").replace(/\s*\(.*$/, "").replace(/\s+-\s+.*$/, "").replace(/\s+/g, " ").trim() };
    if (!c.name) return;
    const k = c.name.toLowerCase();
    const prior = out.find((x) => x.name.toLowerCase() === k);
    if (prior) {
      for (const f of ["email", "phone", "address", "title", "organization"]) prior[f] ||= c[f];
    } else out.push(c);
  };
  for (const pl of [p.id, ...(p.keys || [])].flatMap((k) => state.parties[k] || [])) {
    for (const x of pl.parties) add({ name: x.person || x.company, organization: x.person ? x.company : null, role: x.role, email: x.email, phone: x.phone, address: x.address, source_url: pl.url });
  }
  const r = researchFor(p);
  if (r) {
    for (const x of r.people || []) {
      const l = lookupFor(x.name);
      add({ name: x.name, title: x.title, organization: x.organization, role: x.role, email: x.email || l?.found?.email || null, phone: x.phone, source_url: x.source_url });
    }
    if (r.owner) add({ name: r.owner.name, organization: null, role: "owner", phone: r.owner.phone, address: r.owner.mailing_address, source_url: r.owner.source_url });
    for (const x of r.firms || []) add({ name: x.name, role: x.role, phone: x.phone, source_url: x.source_url });
  }
  const keys = new Set([p.id, ...(p.keys || [])]);
  for (const x of state.people || []) {
    if (keys.has(x.project_id)) add({ name: x.name, title: x.title || null, organization: x.organization || null, role: x.role || "other", email: x.email || null, phone: x.phone || null, address: x.address || null, manual: true });
  }
  return out;
}

function mailto(m) {
  return `mailto:${encodeURIComponent(m.to_email)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
}

// ---------- Printable letter ----------

function renderLetter(id) {
  const x = state.out.plans.find((pl) => pl.id === Number(id));
  if (!x) return main(`<div class="empty">That letter isn't here.</div>`);
  const s = state.out.settings || {};
  const sig = s.signature?.trim() || [s.sender_name, s.sender_title, "Waller Corporation", s.sender_phone, s.sender_email].filter(Boolean).join("\n");
  document.body.classList.add("print-letter");
  main(`<div class="letter">
    <div class="ret">${esc(s.letter_return_address || "Waller Corporation\n2051 W. Chestnut St.\nWashington, PA 15301")}</div>
    <p>${esc(new Date().toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }))}</p>
    <div class="to">${esc([x.contact.name, x.contact.title, x.contact.organization, x.contact.address].filter(Boolean).join("\n"))}</div>
    <div class="body">${esc(x.draft.letter.body)}</div>
    <div class="sig">Sincerely,\n\n\n${esc(sig)}</div>
    <p class="noprint"><button class="btn primary" onclick="window.print()">Print</button> <a href="#/outreach">Back</a></p>
  </div>`);
}

function settingsHtml() {
  if (state.me.role !== "owner") return "";
  const s = state.out.settings || {};
  const f = (k, label, ph = "") => `<label class="small">${esc(label)}<input class="inp" data-set="${k}" value="${esc(s[k] || "")}" placeholder="${esc(ph)}"></label>`;
  const on = `<span class="tag ok">${IC.check}On</span>`;
  const off = `<span class="tag no">${IC.warn}Off</span>`;
  // The sign-in double-check: undefined means an older server that doesn't say, so the row is left out.
  const checked = state.out.access_checked;
  const missing = [state.out.writer_ready ? "" : "writing", state.apolloReady ? "" : "lookups", checked === false ? "check" : ""].filter(Boolean);
  return `<h2 id="settings">What's switched on</h2>
    <div class="panel box">
      <p class="switch">${state.out.writer_ready ? on : off}<span><b>Writing</b> (Claude writes the emails, call notes and texts).${state.out.writer_ready ? "" : ` The running app can't see a Claude key, so nothing can be written.`}</span></p>
      <p class="switch">${state.apolloReady ? on : off}<span><b>Email lookups</b> (Apollo finds a person's email address).</span></p>
      ${checked === undefined ? "" : `<p class="switch">${checked ? on : off}<span><b>Sign-in double-check</b> (the app checks each sign-in with Cloudflare itself).${checked ? "" : ` Right now it trusts Cloudflare's sign-in page alone.`}</span></p>`}
      ${missing.length ? `<details class="howto" open><summary>How to switch ${missing.length > 1 ? "them" : "it"} on</summary>
        <ol>
          <li>Sign in at dash.cloudflare.com and open <b>Workers &amp; Pages</b>, then <b>waller-leads</b>, then <b>Settings</b>.</li>
          <li>Go to the <b>top</b> of that page, to the first box named <b>Variables and Secrets</b>. A second box with the same name sits further down, under <b>Build</b>. That one is only used while the app is being built, so anything saved there never reaches the running app.</li>
          ${missing.includes("writing") || missing.includes("lookups") ? `<li>Tap <b>Add</b> and choose the type <b>Secret</b>.${state.out.writer_ready ? "" : ` Name it <code>ANTHROPIC_API_KEY</code> and paste a Claude API key (made in the Claude Console, under API keys).`}${state.apolloReady ? "" : ` ${state.out.writer_ready ? "Name it" : "Add a second one named"} <code>APOLLO_API_KEY</code> with the key from Apollo.`}</li>` : ""}
          ${missing.includes("check") ? `<li>Tap <b>Add</b> and choose the type <b>Text</b>. Name it <code>ACCESS_AUD</code>. Its value is the AUD tag of this app's Cloudflare Access application.</li>` : ""}
          <li>Tap <b>Deploy</b>. Come back here and reload: the switch above turns to On.</li>
        </ol>
        <p class="small muted">The keys saved in GitHub are for the daily lead run. The app keeps its own copies in Cloudflare, and they only count in that top box.</p></details>` : ""}
    </div>
    <h2>Who emails and letters come from</h2>
    <div class="panel box settings">
      ${f("sender_name", "Name", "Jane Smith")}${f("sender_title", "Title", "Business Development")}${f("sender_phone", "Phone", "724-555-0100")}${f("sender_email", "Email", "jane@wallercorporation.com")}
      <label class="small">Signature (optional; replaces the lines above)<textarea data-set="signature" rows="4">${esc(s.signature || "")}</textarea></label>
      <label class="small">Return address for letters<textarea data-set="letter_return_address" rows="3" placeholder="Waller Corporation&#10;2051 W. Chestnut St.&#10;Washington, PA 15301">${esc(s.letter_return_address || "")}</textarea></label>
      ${f("weekly_to", "Monday summary goes to (7 a.m., once Outlook is connected; separate several with commas)", "louis@wallercorporation.com, ...")}
      <div class="btns"><button class="btn primary" id="saveSettings">Save</button><button class="btn" id="previewWeekly">Preview the weekly email</button><span class="small muted" id="savedNote"></span></div>
      <pre class="msg" id="weeklyPreview" style="display:none"></pre>
    </div>
    <h2>Morning text</h2>
    <div class="panel box settings">
      <p class="small" style="margin-top:0">Weekdays around 6:45 a.m., a short text with what's on Today, only when there's something to do.</p>
      ${f("text_to", "Text these phone numbers (separate with commas)", "724-555-0100, 412-555-0199")}
      ${state.out.texts_ready ? `<div class="btns"><button class="btn" id="testText">Send a test text now</button><span class="small muted" id="textNote"></span></div>` : `<p class="small muted">Texting isn't switched on yet. It needs a Twilio account and Waller's number registered with the phone carriers (steps in docs/TEXTS.md).</p>`}
    </div>
    <h2>Writing budget</h2>
    <div class="panel box settings">
      <p class="small" style="margin-top:0">Claude writes emails, rewrites and answers. This month: <b>$${Number(state.out.month_spend_usd || 0).toFixed(2)}</b> of $${esc(String(state.out.monthly_cap_usd || 40))}. When it's used up, writing pauses until the 1st.</p>
      ${f("monthly_cap_usd", "Monthly cap, in dollars", "40")}
    </div>
    <div class="btns"><button class="btn primary" id="saveSettings2">Save</button><span class="small muted" id="savedNote2"></span></div>
    <h2>Waller's mailbox (Outlook)</h2>
    <div class="panel box">
      ${state.out.mailbox
        ? `<p style="margin:0 0 8px">Connected: <b>${esc(state.out.mailbox.email)}</b> since ${esc(fmtDate(state.out.mailbox.connected_at))}. Approved emails go out from it and replies are read every hour.</p>
           <label class="small"><input type="checkbox" id="autoSend" ${s.auto_first_emails === "on" ? "checked" : ""} ${!state.out.auto_allowed_from || state.out.auto_allowed_from > new Date().toISOString() ? "disabled" : ""}> Send approved emails and follow-ups without a tap (weekdays, 8 to 5 Eastern). Replies to real people always wait for a person.</label>
           ${!state.out.auto_allowed_from ? `<p class="small muted">This switch opens two weeks after the first email goes out from Outlook.</p>` : state.out.auto_allowed_from > new Date().toISOString() ? `<p class="small muted">This switch opens ${esc(fmtDate(state.out.auto_allowed_from))}.</p>` : ""}
           <p><button class="btn" id="disconnectMs">Disconnect Outlook</button></p>`
        : state.out.outlook_ready
          ? `<p style="margin:0 0 8px">Not connected. Sign in with the Waller mailbox the emails should come from.</p><a class="btn primary" href="/api/microsoft/connect">Connect Outlook</a>`
          : `<p class="small muted" style="margin:0">Not set up yet. Waller's IT person registers the app in Microsoft 365 once (about 15 minutes, steps in docs/MAILBOX.md), then a Connect button shows up here. Until then, Send opens each email in your own mail app.</p>`}
      <p class="small muted" id="msNote">${esc(new URLSearchParams(location.hash.split("?")[1] || "").get("mailbox") === "connected" ? "Outlook is connected." : new URLSearchParams(location.hash.split("?")[1] || "").get("mailbox") || "")}</p>
    </div>
    <h2>Do not contact</h2>
    <div class="panel box">
      <p class="small" style="margin-top:0">People who asked not to hear from Waller. Replies like "no thanks" or "not interested" are added on their own; anyone can add someone from their page under People. The app won't write to anyone here, on any lead.</p>
      ${(state.out.dnc || []).length ? `<ul class="notes">${state.out.dnc.map((r) => `<li><b>${esc(r.name || r.email)}</b>${r.name && r.email ? ` · ${esc(r.email)}` : ""} · ${esc(fmtDate(r.at))}${r.reason ? `<br><span class="small">${esc(r.reason)}</span>` : ""}${state.me.role === "owner" ? ` <a href="#" data-undnc="${r.id}" class="small">take off the list</a>` : ""}</li>`).join("")}</ul>` : `<p class="muted small">Nobody yet.</p>`}
    </div>
    <h2>Backup</h2>
    <div class="panel box"><p class="small" style="margin-top:0">One file with everything the team has entered: leads and people added by hand, notes, emails, replies and results. Download one before any move, and now and then. (The leads the app finds are kept in the code repository.)</p>
      <a class="btn" href="/api/export" download>Download a backup</a></div>`;
}


// ---------- Scorecard ----------

const TEST_START = "2027-01-04";
const TEST_END = "2027-04-05";

async function renderScorecard() {
  main(`<p class="muted pad">Adding it up…</p>`);
  const [runSpend, appSpend] = await Promise.all([
    fetch("/data/spend.json").then((r) => (r.ok ? r.json() : [])).catch(() => []),
    api("/api/spend").then((d) => d.spend).catch(() => []),
  ]);
  const today = todayStr();
  const since = (d, days) => d && d.slice(0, 10) >= addDays(today, -days);
  const live = state.projects.filter((p) => p.fit === "Strong" || p.fit === "Maybe");
  // Leads added by hand were known to Waller by definition: they never count toward "does the app find new work?".
  const knew = [...state.marks.entries()].filter(([, m]) => m.knew).map(([id, m]) => ({ p: state.byId.get(id), v: m.knew.value })).filter((x) => x.p && x.p.fit !== "Added");
  const newToUs = knew.filter((x) => x.v === "New to us").length;
  const how = {};
  for (const x of knew) if (x.v !== "New to us") how[x.v] = (how[x.v] || 0) + 1;
  const isHand = (e) => projOf(e.project_id)?.fit === "Added";
  const ev = state.out.events.filter((e) => !isHand(e));
  const evHand = state.out.events.filter(isHand);
  const count = (k, days) => ev.filter((e) => e.kind === k && (!days || since(e.at, days))).length;
  const countH = (k, days) => evHand.filter((e) => e.kind === k && (!days || since(e.at, days))).length;
  const withContacts = live.filter((p) => contactsFor(p).length).length;
  const sum = (arr, f) => arr.reduce((a, x) => a + (Number(f(x)) || 0), 0);
  const money = (n) => `$${n.toFixed(2)}`;
  const runAll = sum(runSpend, (x) => x.usd);
  const run30 = sum(runSpend.filter((x) => since(x.at, 30)), (x) => x.usd);
  const drafts = sum(appSpend.filter((x) => x.kind === "claude"), (x) => x.usd);
  const credits = sum(appSpend.filter((x) => x.kind === "apollo"), (x) => x.credits);
  const week = today < TEST_START ? null : Math.min(13, Math.floor(daysBetween(TEST_START, today) / 7) + 1);
  const row = (label, all, recent, hint = "") => `<tr><td>${esc(label)}${hint ? `<div class="small muted">${esc(hint)}</div>` : ""}</td><td class="num">${all}</td><td class="num">${recent ?? ""}</td></tr>`;
  const table = (rows) => `<table class="score-table"><thead><tr><th></th><th class="num">So far</th><th class="num">Last 7 days</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
  main(`
    <h1>Results</h1>
    ${state.meta?.problems?.length ? `<div class="banner warnbox"><b>Part of the daily lead run needs a look.</b><ul>${state.meta.problems.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><span class="small">Whoever looks after the app gets an email about this from GitHub, and it's in the Monday summary. <a href="#/map">See it on the map</a></span></div>` : state.meta?.problems_checked ? `<p class="small muted">Every lead source worked in the last daily run (${esc(fmtDate(state.meta.problems_checked))}). <a href="#/map">See where we look</a></p>` : ""}
    <p class="muted">${week ? `Week ${week} of Mr. Waller's 13-week test (${fmtDate(TEST_START)} to ${fmtDate(TEST_END)}).` : `Mr. Waller's 13-week test runs ${fmtDate(TEST_START)} to ${fmtDate(TEST_END)}. Until then these numbers are a warm-up.`} At the end he decides, with these numbers, whether it works better alongside ConstructConnect and the Builders Exchange.</p>

    <h2>1. Does it find jobs Waller wouldn't have heard about?</h2>
    <div class="cards3">
      <div class="panel stat"><b>${live.length}</b><span>Great-fit and worth-a-look leads right now</span></div>
      <div class="panel stat"><b>${knew.length}</b><span>Checked: "Did Waller already know?"</span></div>
      <div class="panel stat"><b>${newToUs}</b><span>New to Waller${knew.length ? ` (${Math.round((100 * newToUs) / knew.length)}%)` : ""}</span></div>
      <div class="panel stat"><b>${withContacts}</b><span>Leads with someone to contact</span></div>
    </div>
    ${Object.keys(how).length ? `<p class="small">Already known from: ${Object.entries(how).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} (${v})`).join(", ")}.</p>` : `<p class="small muted">Fills in as leads are sorted: each "Go after it" asks whether Waller had heard of the job.</p>`}

    ${(() => {
      const bySource = new Map();
      for (const x of knew) for (const src of new Set(x.p.sources || [])) {
        const row = bySource.get(src) || { checked: 0, fresh: 0 };
        row.checked++;
        if (x.v === "New to us") row.fresh++;
        bySource.set(src, row);
      }
      if (!bySource.size) return "";
      const rows = [...bySource.entries()].sort((a, b) => b[1].fresh - a[1].fresh || b[1].checked - a[1].checked);
      return `<h3>Which sources find what Waller didn't know</h3>
        <table class="score-table"><thead><tr><th>Source</th><th class="num">Checked</th><th class="num">New to Waller</th></tr></thead><tbody>
        ${rows.map(([src, r]) => `<tr><td>${esc(src)}</td><td class="num">${r.checked}</td><td class="num">${r.fresh}</td></tr>`).join("")}</tbody></table>`;
    })()}
    ${(() => {
      const no = [...state.marks.values()].filter((m) => m.not_for_us).map((m) => m.not_for_us.value || "No reason given");
      if (!no.length) return "";
      const counts = {};
      for (const v of no) counts[v] = (counts[v] || 0) + 1;
      return `<h3>Why leads were marked "Not for us"</h3><p class="small">${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} (${v})`).join(", ")}.</p>
        <p class="small muted">If one reason keeps coming up, the scoring can be changed to rank those leads lower.</p>`;
    })()}

    <h2>2. Does the team reach the people behind them?</h2>
    ${table([
      row("Outreach plans started", count("approved"), count("approved", 7)),
      row("First emails sent", count("email_sent"), count("email_sent", 7)),
      row("Follow-ups sent", count("follow_up_sent"), count("follow_up_sent", 7)),
      row("Calls: talked to someone", count("talked"), count("talked", 7)),
      row("Calls: voicemail or no answer", count("left_voicemail") + count("no_answer"), count("left_voicemail", 7) + count("no_answer", 7)),
      row("Texts sent", count("text_sent"), count("text_sent", 7)),
      row("Letters mailed", count("letter_mailed"), count("letter_mailed", 7)),
      row("Public meetings attended", count("went_to_meeting"), count("went_to_meeting", 7)),
    ])}

    <h2>3. Does it turn into work?</h2>
    ${table([
      row("Replies: interested", count("replied_interested"), count("replied_interested", 7)),
      row("Replies: not now", count("replied_not_now"), count("replied_not_now", 7)),
      row("Meetings set", count("meeting_set"), count("meeting_set", 7)),
      row("Invited to bid", count("bid_invite"), count("bid_invite", 7)),
      row("Bids submitted", count("bid_submitted"), count("bid_submitted", 7)),
      row("Jobs won", count("won"), count("won", 7)),
      row("Jobs lost", count("lost"), count("lost", 7)),
    ])}

    <h2>Leads added by hand</h2>
    <p class="small muted">Jobs Waller heard about another way. They're counted here and not above, so the numbers above show only what the app found.</p>
    ${table([
      row("Leads added", state.manual.length, state.manual.filter((l) => since(l.at, 7)).length),
      row("Emails sent", countH("email_sent") + countH("follow_up_sent"), countH("email_sent", 7) + countH("follow_up_sent", 7)),
      row("Calls: talked to someone", countH("talked"), countH("talked", 7)),
      row("Meetings set", countH("meeting_set"), countH("meeting_set", 7)),
      row("Invited to bid", countH("bid_invite"), countH("bid_invite", 7)),
      row("Jobs won", countH("won"), countH("won", 7)),
    ])}

    <h2>4. What it costs</h2>
    <table class="score-table"><thead><tr><th></th><th class="num">So far</th><th class="num">Last 30 days</th></tr></thead><tbody>
      ${row("Daily run: reading documents, plan drawings, research (Claude)", money(runAll), money(run30))}
      ${row("Outreach drafts (Claude)", money(drafts), money(sum(appSpend.filter((x) => x.kind === "claude" && since(x.at, 30)), (x) => x.usd)))}
      ${row("Apollo lookups", `${credits} credit${credits === 1 ? "" : "s"}`, `${sum(appSpend.filter((x) => x.kind === "apollo" && since(x.at, 30)), (x) => x.credits)}`)}
    </tbody></table>
    <p class="small muted">Not counted here: the Cloudflare and GitHub plans, and the Apollo plan itself (lookups use its monthly credits).</p>

    <h2>Recent activity</h2>
    ${state.out.events.length ? `<ul class="notes">${state.out.events.slice(0, 40).map((e) => `<li><b>${esc(EVENT_LABEL[e.kind] || e.kind)}</b>${projOf(e.project_id) ? `: <a href="#/p/${esc(projOf(e.project_id).id)}">${esc(projOf(e.project_id).name)}</a>` : ""}<br><span class="muted">${esc(fmtDate(e.at))}, ${esc(e.by_name)}</span>${e.detail ? `<br>${esc(e.detail)}` : ""}</li>`).join("")}</ul>` : `<div class="empty">Nothing yet.</div>`}
  `);
}

// ---------- How it works ----------

function renderHelp() {
  main(`<div class="help">
    <h1>How it works</h1>
    <p>Every morning, this app reads the public agendas, minutes and notices from planning commissions, township boards and county offices around Waller's part of Pennsylvania and West Virginia. Projects show up there months before they're put out to bid.</p>
    <div class="btns"><a class="btn" href="#/map">See the map of where we look</a>${state.me.role === "owner" ? `<button class="btn" id="toSettings">Go to settings</button>` : ""}</div>
    <p>An AI reads each document and pulls out the projects. When the same project shows up in more than one place, like a township agenda and then a county review, they're joined into one lead with a timeline.</p>
    <h2>Using it day to day</h2>
    <ol>
      <li><b>Open Today</b> (or tap the link in the morning text). The big block at the top is the next thing to do. Tap its button, and each thing you finish takes you to the next.</li>
      <li><b>New lead:</b> the page says what it is, where it stands, why it got its label, and who's behind it. Then tap <b>Go after it</b> or <b>Not for us</b>. Going after it asks whether Waller had already heard of the job, then writes a plan for you.</li>
      <li><b>The plan:</b> a short list of steps with a day on each: an email, a call, a text if nobody picks up, a follow-up. The app suggests one; tap another if it fits better (<b>Email first</b>, <b>Call first</b>, <b>Light touch</b>, <b>Letter first</b>). Read the first step, change anything you like, and tap the yellow button. An email waits a few minutes before it goes, so you can undo.</li>
      <li><b>Each step shows up on Today on its day</b>, with what to say or send. After a call, tap what happened. The plan stops by itself as soon as the person answers; from there the app asks you what's next.</li>
      <li><b>Texts go from your own phone.</b> The app writes the text and opens it in Messages; you tap send. It's only suggested right after a call nobody picked up. Skip it if the number is an office line.</li>
      <li>When the list is empty, you're done for the day.</li>
    </ol>
    <h2>Keeping track</h2>
    <ul>
      <li><b>Each lead's page</b> shows <b>the plan</b> (what's been done, by whom, and what's next), the people on it, and its <b>History</b>: every public meeting it came up in, every email and reply (tap "Read it"), every call and text, and every note. Use <b>Add a note or log a call</b> for anything that happened outside the app, like a call from your own phone.</li>
      <li><b>People</b> lists everyone on the leads. A person's page shows every lead they're on and everything Waller has sent them or heard back. If someone already heard from Waller about another job, the app says so before you email them again.</li>
      <li><b>Add a lead</b> (on Leads) is for jobs Waller heard about another way. They're kept apart from the leads the app finds, so the Results page stays honest.</li>
      <li><b>Search</b> on Leads finds names, towns, people, firms, phone numbers and notes.</li>
      <li><b>Map</b> shows every county and town the app reads. Darker means watched more closely; gray means not watched yet. Tap a county, then a town, to see what's read there and the leads it found.</li>
      <li><b>Public bid</b> marks jobs for school districts, towns, counties and authorities. They have to go to the lowest bidder, so the app suggests <b>Watch for the bid</b> instead of an email. Anything new in the meeting records about a job you're watching or going after shows up on Today as an update.</li>
      <li><b>Do not contact:</b> anyone who replies "no thanks" or "not interested" is added on their own, and you can add someone from their page under People. The app won't write to them again, on any lead. The list is in Settings.</li>
      <li><b>Size</b> is a stated dollar figure when the records give one, or a rough range from the building's square feet and a typical cost for that kind of building. Unknown means nobody has said yet.</li>
    </ul>
    <h2>The labels</h2>
    <ul>
      <li><b>Great fit:</b> the kind of job Waller does well. Churches, schools, nonprofits and offices rank highest, and new buildings and additions rank above paperwork.</li>
      <li><b>Worth a look:</b> could be Waller's kind of job.</li>
      <li><b>Long shot:</b> kept just in case. Chains, utility work, public bids and jobs that already have a builder land here.</li>
      <li><b>Skip:</b> single-family houses only.</li>
    </ul>
    <p>Each lead says why it got its label near the top of its page; the points behind it are under <b>More details</b>. Only a few new leads come to Today each day, best first; the rest are under <b>Leads</b>.</p>
    ${settingsHtml()}
    <p class="small muted">Signed in as ${esc(state.me.email)} (${esc(state.me.role)}).</p>
  </div>`);
  document.getElementById("toSettings")?.addEventListener("click", () => document.getElementById("settings")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  document.getElementById("previewWeekly")?.addEventListener("click", async () => {
    const w = await api("/api/outreach/weekly-preview", {});
    const el = document.getElementById("weeklyPreview");
    el.style.display = "block";
    el.textContent = `Subject: ${w.subject}\n\n${w.body}`;
  });
  document.getElementById("autoSend")?.addEventListener("change", async (e) => {
    try {
      const { settings } = await api("/api/settings", { auto_first_emails: e.target.checked ? "on" : "off" });
      state.out.settings = settings;
    } catch (err) {
      e.target.checked = !e.target.checked;
      document.getElementById("msNote").textContent = err.message;
    }
  });
  document.getElementById("disconnectMs")?.addEventListener("click", async () => {
    setOut(await api("/api/microsoft/disconnect", {}));
    renderHelp();
  });
  document.querySelectorAll("[data-undnc]").forEach((a) => a.addEventListener("click", async (ev) => {
    ev.preventDefault();
    if (!a.dataset.sure) {
      a.dataset.sure = "1";
      a.textContent = "they said it's OK to write again? tap again";
      return;
    }
    try {
      setOut(await api("/api/outreach/dnc/remove", { id: Number(a.dataset.undnc) }));
      renderHelp();
    } catch (err) {
      toast(err.message);
    }
  }));
  document.getElementById("testText")?.addEventListener("click", async (e) => {
    const note = document.getElementById("textNote");
    e.target.disabled = true;
    try {
      const r = await api("/api/outreach/test-text", {});
      note.textContent = r.note + (r.text ? ` It said: "${r.text}"` : "");
    } catch (err) {
      note.textContent = err.message;
    }
    e.target.disabled = false;
  });
  document.getElementById("saveSettings2")?.addEventListener("click", () => document.getElementById("saveSettings").click());
  document.getElementById("saveSettings")?.addEventListener("click", async () => {
    const body = {};
    document.querySelectorAll("[data-set]").forEach((x) => (body[x.dataset.set] = x.value));
    try {
      const { settings } = await api("/api/settings", body);
      state.out.settings = settings;
      document.getElementById("savedNote").textContent = "Saved.";
      if (document.getElementById("savedNote2")) document.getElementById("savedNote2").textContent = "Saved.";
      await loadOutreach();
    } catch (e) {
      document.getElementById("savedNote").textContent = e.message;
      if (document.getElementById("savedNote2")) document.getElementById("savedNote2").textContent = e.message;
    }
  });
}

// ---------- Shell ----------

function main(html) {
  document.getElementById("main").innerHTML = html;
}

/**
 * "Where we look": the map of what the app reads (public/map.js, loaded only when it's opened).
 * The address says what's picked: #/map, #/map/<county>, #/map/<county>/<town>, so Back steps out one level.
 */
async function openMap(h) {
  const [county, town] = h.slice(6).split("/");
  const onMap = !!document.getElementById("wlmap");
  if (!onMap) {
    main(`<p class="muted pad">Drawing the map…</p>`);
    window.scrollTo(0, 0);
  }
  try {
    const { renderMap } = await import("/map.js");
    if (!(location.hash || "").startsWith("#/map")) return; // they went somewhere else while it loaded
    await renderMap({ state, esc, safeUrl, fmtDate, main, row, IC }, county || null, town || null);
  } catch (e) {
    main(`<h1>Where we look</h1><div class="empty">The map couldn't be drawn: ${esc(e.message)}. Everything else works as usual.</div>`);
  }
}

/** Pages a lead can be opened from. Its back link returns to whichever one it was. */
const LIST_PAGE = /^#\/($|board|people|person\/|map|scorecard)/;

// Keeping your place. The browser's own scroll-restoring is switched off (in start), and the app does it instead,
// because the app redraws each page: going back should land where you left off, and going somewhere new should start at the top.
const VISIT = Math.random().toString(36).slice(2, 8); // tells this opening of the app from earlier ones
let steps = 0;
const scrollAt = new Map(); // a step in the browser's history -> how far down it was scrolled
const leftAt = new Map(); // a page's address -> how far down it was the last time it was left

function route() {
  const h = location.hash || "#/";
  const prev = state.hash ?? null; // the page being left; null when the app has just opened
  if (state.step) scrollAt.set(state.step, window.scrollY);
  if (prev) leftAt.set(prev, window.scrollY);
  // Each step in the browser's history is stamped the first time it's shown. A step that already has a stamp is a return visit (Back or Forward).
  const stamp = history.state?.wl;
  const revisit = typeof stamp === "string";
  state.step = revisit ? stamp : `${VISIT}:${++steps}`;
  if (!revisit) history.replaceState({ wl: state.step }, "");
  state.hash = h;
  document.body.classList.remove("print-letter");
  if (h.startsWith("#/outreach")) return (location.hash = "#/");
  if (h.startsWith("#/p/") && (prev === null || LIST_PAGE.test(prev))) state.from = prev || "#/";
  // Which tab is lit. A lead belongs to wherever it was opened from, so the tab and its back link agree.
  const at = h.startsWith("#/p/") ? state.from || "#/" : h;
  const tab = at.startsWith("#/board") || at.startsWith("#/add") ? "board" : at.startsWith("#/people") || at.startsWith("#/person/") ? "people" : at.startsWith("#/map") ? "map" : at.startsWith("#/help") ? "help" : at.startsWith("#/scorecard") ? "scorecard" : "today";
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("on", a.dataset.nav === tab);
    if (a.dataset.nav === tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  showTodoCount();
  if (!h.startsWith("#/p/")) state.openMore = false;
  if (h.startsWith("#/p/")) renderLead(decodeURIComponent(h.slice(4)));
  else if (h.startsWith("#/person/")) renderPerson(decodeURIComponent(h.slice(9)));
  else if (h.startsWith("#/people")) renderPeople();
  else if (h.startsWith("#/add")) renderAdd(h.startsWith("#/add/") ? decodeURIComponent(h.slice(6)) : null);
  else if (h.startsWith("#/review/")) renderReview(h.slice(9));
  else if (h.startsWith("#/msg/")) renderMsg(h.slice(6));
  else if (h.startsWith("#/step/")) renderStep(h.slice(7));
  else if (h.startsWith("#/stuck/")) renderStuck(h.slice(8));
  else if (h.startsWith("#/reply/")) renderReply(h.slice(8));
  else if (h.startsWith("#/letter/")) renderLetter(h.slice(9));
  else if (h.startsWith("#/map")) return openMap(h);
  else if (tab === "scorecard") renderScorecard();
  else if (tab === "board") renderBoard();
  else if (tab === "help") renderHelp();
  else renderToday();
  // A back link from a lead to the list it came from, or from a person to People, also returns to where that list was left.
  const backToList = !!prev && ((prev.startsWith("#/p/") && h === state.from) || (prev.startsWith("#/person/") && h.startsWith("#/people")));
  window.scrollTo(0, revisit ? scrollAt.get(state.step) || 0 : backToList ? leftAt.get(h) || 0 : 0);
  // A link straight to the settings (from "Writing is switched off") lands on them.
  if (h === "#/help/settings" && !revisit) document.getElementById("settings")?.scrollIntoView();
}

async function start() {
  try {
    const [me, projects, meta, marks, research, lookups, parties, crm] = await Promise.all([
      api("/api/me"),
      fetch("/data/projects.json").then((r) => r.json()),
      fetch("/data/meta.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      api("/api/marks"),
      fetch("/data/research.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      api("/api/lookups").catch(() => ({ lookups: [], apollo_ready: false })),
      fetch("/data/parties.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      api("/api/crm").catch(() => ({ leads: [], people: [] })),
    ]);
    state.parties = parties || {};
    state.lookups = lookups.lookups || [];
    state.apolloReady = !!lookups.apollo_ready;
    state.research = research || {};
    state.me = me;
    state.foundProjects = Array.isArray(projects) ? projects : projects.projects || [];
    state.manual = crm.leads || [];
    state.people = crm.people || [];
    state.rawProjects = [...state.foundProjects, ...state.manual.map(manualAsProject)];
    state.projects = state.rawProjects;
    state.byId = new Map(state.projects.map((p) => [p.id, p]));
    state.meta = meta;
    for (const p of state.projects) for (const k of [p.id, ...(p.keys || [])]) state.keyIndex.set(k, p.id);
    setMarks(marks.marks);
    document.getElementById("who").innerHTML = `<a href="#/help" data-nav="help">${IC.help}<span class="who-short">Help</span><span class="who-long">${me.role === "owner" ? "Settings and help" : "Help"}</span></a>`;
    await loadOutreach();
    if ("scrollRestoration" in history) history.scrollRestoration = "manual"; // route() keeps your place instead
    window.addEventListener("hashchange", route);
    // Coming back to the tab (after a call, or from the mail app): pick up anything that changed.
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState === "visible" && (location.hash || "#/") === "#/") {
        await loadOutreach();
        renderToday();
      }
    });
    route();
  } catch (e) {
    main(`<div class="empty">Couldn't load the leads: ${esc(e.message)}. Try reloading the page.</div>`);
  }
}

start();
