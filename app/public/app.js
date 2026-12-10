// Waller Leads front end. Plain JavaScript, no build step.
// Today is one short list of things to do, each with one big button; finishing one goes straight to the next.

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

const FITS = ["Strong", "Maybe", "Long shot", "Skip"];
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
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(d) {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return "";
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  const thisYear = new Date().getFullYear();
  return `${MONTHS[m - 1]} ${day}${y !== thisYear ? ", " + y : ""}`;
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
function sizeText(p) {
  const bits = [];
  if (p.building_sqft) bits.push(`${Number(p.building_sqft).toLocaleString()} sq ft`);
  if (p.acres) bits.push(`${p.acres} acres`);
  if (p.est_value_usd) bits.push(`about ${money(p.est_value_usd)}`);
  return bits.join(" · ");
}
function place(p) {
  return [p.municipality, p.county && `${p.county} County`, p.state].filter(Boolean).join(", ");
}
function loadFilters() {
  const base = { q: "", fits: ["Strong", "Maybe"], county: "", use: "", sort: "score", hideNo: true, onlyWatch: false };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem("wl-filters") || "{}") };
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
  if (m.pursue) t.push(`<span class="tag watch">Going after it</span>`);
  if (m.watching) t.push(`<span class="tag watch">Watching</span>`);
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

function row(p, side) {
  const m = marksFor(p.id);
  return `<a class="row${m.not_for_us ? " dim" : ""}" href="#/p/${esc(p.id)}">
    <div class="fitword ${fitClass(p.fit)}">${esc(fitWord(p.fit))}</div>
    <div>
      <div class="name">${esc(p.name)}</div>
      <div class="meta">${esc(place(p))}</div>
      <div class="meta">${esc(whyLine(p))}</div>
      <div>${markTags(p.id)}</div>
    </div>
    <div class="side">${side ?? ""}</div>
  </a>`;
}

// ---------- Plain words ----------

const FIT_WORD = { Strong: "Great fit", Maybe: "Worth a look", "Long shot": "Long shot", Skip: "Skip" };
const fitWord = (f) => FIT_WORD[f] || f || "";
const NEW_LEADS_PER_DAY = 3;

/** One line on why a lead matters: what it is, how big, and when it's next on an agenda. */
function whyLine(p) {
  const use = useLabel(p.building_use);
  const what = [workLabel(p.work_type), use !== "Not sure yet" ? use.toLowerCase() : null].filter(Boolean).join(", ");
  const size = p.est_value_usd ? `about ${money(p.est_value_usd)}` : p.building_sqft ? `${Number(p.building_sqft).toLocaleString()} sq ft` : null;
  const today = todayStr();
  const when = p.next_date && p.next_date >= today ? `on an agenda ${fmtDate(p.next_date)}` : p.last_seen ? `last on an agenda ${fmtDate(p.last_seen)}` : null;
  return [what, size, when].filter(Boolean).join(" · ");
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
  const cs = contactsFor(p).filter((c) => c.role !== "builder" && (c.email || c.phone || c.address));
  const reach = (c) => (c.email ? 0 : c.phone ? 1 : c.address ? 2 : 3);
  return [...cs].sort((a, b) => reach(a) - reach(b) || (ROLE_RANK[a.role] ?? 5) - (ROLE_RANK[b.role] ?? 5))[0] || null;
}
const firstName = (n) => String(n || "").split(/\s+/)[0];
const projOf = (id) => state.byId.get(state.keyIndex.get(id) || id);
const leadName = (id) => projOf(id)?.name || "a lead";
const planById = (id) => state.out.plans.find((x) => x.id === Number(id));
const isOutlook = () => !!state.out.mailbox_connected;

// ---------- Toast (with Undo) ----------

let toastTimer = null;
function toast(text, undo) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.innerHTML = `<span>${esc(text)}</span>${undo ? `<button class="btn" id="toastUndo">Undo</button>` : ""}<button class="x" id="toastX" aria-label="Close">×</button>`;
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
  return state.marksRaw.filter((r) => (r.kind === "pursue" || r.kind === "not_for_us") && r.at >= since).length;
}
function untriaged() {
  const today = todayStr();
  const soon = addDays(today, 21);
  return state.projects
    .filter((p) => (p.fit === "Strong" || p.fit === "Maybe") && !marksFor(p.id).pursue && !marksFor(p.id).not_for_us)
    .sort((a, b) => {
      const sa = a.next_date && a.next_date >= today && a.next_date <= soon ? 0 : 1;
      const sb = b.next_date && b.next_date >= today && b.next_date <= soon ? 0 : 1;
      return sa - sb || b.score - a.score;
    });
}
const openSteps = () => (state.out.steps || []).filter((s) => s.status === "open");
/** A plan that's live but has nothing planned: no open step, no email on its way, no reply waiting. */
function stuckPlans() {
  const busy = new Set([
    ...openSteps().map((s) => s.plan_id),
    ...state.out.messages.filter((m) => ["scheduled", "waiting", "queued"].includes(m.status)).map((m) => m.plan_id),
    ...(state.out.replies || []).filter((r) => r.status === "new").map((r) => r.plan_id),
  ]);
  return state.out.plans.filter((x) => x.status === "active" && !busy.has(x.id));
}

/** Everything to do, in one list: replies, this week's meetings, emails, due steps, stuck leads, then a few new leads. */
function buildQueue() {
  const today = state.out.today || todayStr();
  const items = [];
  const contactName = (planId, fallback) => planById(planId)?.contact.name || fallback || "them";
  for (const r of (state.out.replies || []).filter((x) => x.status === "new"))
    items.push({ key: "reply:" + r.id, type: "Reply", href: "#/reply/" + r.id, title: `${contactName(r.plan_id, r.from_addr)} wrote back`, sub: leadName(r.project_id), why: r.summary, btn: "Read it", order: 0 });
  for (const st of openSteps().filter((s) => s.kind === "meeting" && s.due >= today && s.due <= addDays(today, 7)))
    items.push({ key: "step:" + st.id, type: "Public meeting", href: "#/step/" + st.id, title: leadName(st.project_id), why: `On the agenda ${fmtDate(st.due)}${st.due === today ? " (today)" : ""}. Go and introduce Waller.`, btn: "Open", order: 1 });
  for (const pl of state.out.plans.filter((x) => x.status === "draft"))
    items.push({ key: "plan:" + pl.id, type: pl.contact.email ? "Email to look over" : "Plan to look over", href: "#/review/" + pl.id, title: `${pl.contact.email ? "Email to" : pl.contact.phone ? "Call" : "Letter to"} ${pl.contact.name}`, sub: leadName(pl.project_id), why: pl.draft.angle, btn: "Look it over", order: 2 });
  for (const m of state.out.messages.filter((x) => x.status === "waiting"))
    items.push({ key: "msg:" + m.id, type: m.kind === "first" ? "Email to send" : "Follow-up", href: "#/msg/" + m.id, title: `${m.kind === "first" ? "Email" : "Follow-up"} to ${contactName(m.plan_id, m.to_email)}`, sub: leadName(m.project_id), why: m.kind === "first" ? "Approved but not sent yet." : "No answer in a week. A short nudge is ready.", btn: "Look it over", order: 2 });
  for (const st of openSteps().filter((s) => s.kind !== "meeting" && s.due <= today).sort((a, b) => a.due.localeCompare(b.due))) {
    const c = planById(st.plan_id)?.contact || {};
    const late = st.due < today ? ` (was due ${fmtDate(st.due)})` : "";
    const t = { call: ["Call", `Call ${c.name}`, "Call"], letter: ["Letter", `Mail a letter to ${c.name}`, "Open"], check_in: ["Check in", `Check in on ${leadName(st.project_id)}`, "Update"] }[st.kind] || ["To do", leadName(st.project_id), "Open"];
    items.push({ key: "step:" + st.id, type: t[0], href: "#/step/" + st.id, title: t[1], sub: st.kind === "check_in" ? c.name : leadName(st.project_id), why: st.why + late, btn: t[2], order: 3 });
  }
  for (const pl of stuckPlans())
    items.push({ key: "stuck:" + pl.id, type: "Needs a next step", href: "#/stuck/" + pl.id, title: leadName(pl.project_id), sub: pl.contact.name, why: `Nothing is planned with ${firstName(pl.contact.name)} right now.`, btn: "Decide", order: 4 });
  const room = Math.max(0, NEW_LEADS_PER_DAY + (state.extraLeads || 0) - triagedToday());
  for (const p of untriaged().slice(0, room))
    items.push({ key: "lead:" + p.id, type: "New lead", href: "#/p/" + p.id, title: p.name, sub: place(p), why: whyLine(p), btn: "Look at it", order: 5, fit: p.fit });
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

function renderToday() {
  const items = buildQueue();
  const more = untriaged().length - items.filter((x) => x.type === "New lead").length;
  const d = new Date();
  const updated = state.meta?.data_updated ? new Date(state.meta.data_updated) : null;
  main(`
    <div class="today-head">
      <div><h1>Today</h1><div class="muted">${d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</div></div>
      ${items.length && state.me.can_edit ? `<a class="btn big primary start" href="${esc(items[0].href)}">Start</a>` : ""}
    </div>
    ${queuedBanner()}
    ${items.length
      ? `<p class="muted">${items.length} thing${items.length === 1 ? "" : "s"} to do. Start at the top; each one takes you to the next.</p>
        <div class="queue">${items.map((x) => `
          <a class="qcard" href="${esc(x.href)}">
            <div class="qtype">${esc(x.type)}${x.fit ? ` · <span class="fitword ${fitClass(x.fit)}">${esc(fitWord(x.fit))}</span>` : ""}</div>
            <div class="qtitle">${esc(x.title)}</div>
            ${x.sub ? `<div class="qsub">${esc(x.sub)}</div>` : ""}
            ${x.why ? `<div class="qwhy">${esc(x.why)}</div>` : ""}
            <span class="btn big">${esc(x.btn)}</span>
          </a>`).join("")}</div>`
      : `<div class="done"><div class="check">✓</div><h2>You're done for today.</h2><p>New leads come in every morning.</p></div>`}
    ${more > 0 && state.me.can_edit ? `<p class="center"><button class="btn" id="moreLeads">Show ${Math.min(3, more)} more new lead${Math.min(3, more) === 1 ? "" : "s"}</button> <span class="small muted">(${more} not looked at yet)</span></p>` : ""}
    <p class="small muted center">${updated ? `Leads last updated ${updated.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${updated.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}. ` : ""}<a href="#/board">See all leads</a></p>
  `);
  document.getElementById("moreLeads")?.addEventListener("click", () => {
    state.extraLeads = (state.extraLeads || 0) + 3;
    renderToday();
  });
  wireUndo(renderToday);
}

// ---------- Marks, from any page ----------

async function mark(p, kind, value = "", detail = "") {
  const also_ids = (p.keys || []).filter((k) => k !== p.id);
  const { marks } = await api("/api/marks", { project_id: p.id, also_ids, kind, value, detail });
  const mine = new Set([p.id, ...(p.keys || [])]);
  const changed = new Set(marks.map((r) => r.project_id));
  setMarks([...state.marksRaw.filter((r) => !mine.has(r.project_id) && !changed.has(r.project_id)), ...marks]);
}
async function unmark(p, row) {
  const { marks } = await api("/api/marks/remove", { id: row.id });
  const changed = new Set([p.id, ...(p.keys || []), ...marks.map((r) => r.project_id)]);
  setMarks([...state.marksRaw.filter((r) => !changed.has(r.project_id)), ...marks]);
}

// ---------- Lead page ----------

const STAGES = [["meeting_set", "Meeting set"], ["bid_invite", "Invited to bid"], ["bid_submitted", "Bid is in"], ["won", "Won it"], ["lost", "Lost it"]];
function stageOf(planIds) {
  const order = STAGES.map((x) => x[0]);
  let best = -1;
  for (const e of state.out.events) if (planIds.includes(e.plan_id)) best = Math.max(best, order.indexOf(e.kind));
  return best >= 0 ? order[best] : null;
}

/** The one thing to do next on a lead someone is chasing. */
function nextForLead(p) {
  const plans = plansFor(p);
  const ids = plans.map((x) => x.id);
  const draft = plans.find((x) => x.status === "draft");
  if (draft) return { label: `Look over the ${draft.contact.email ? "email" : "plan"} for ${firstName(draft.contact.name)}`, href: "#/review/" + draft.id };
  const reply = (state.out.replies || []).find((r) => r.status === "new" && ids.includes(r.plan_id));
  if (reply) return { label: "Read their reply", href: "#/reply/" + reply.id };
  const queued = state.out.messages.find((m) => m.status === "queued" && ids.includes(m.plan_id));
  if (queued) return { text: `The email to ${planById(queued.plan_id)?.contact.name} is about to go out.` };
  const waiting = state.out.messages.find((m) => m.status === "waiting" && ids.includes(m.plan_id));
  if (waiting) return { label: waiting.kind === "first" ? "Send the email" : "Send the follow-up", href: "#/msg/" + waiting.id };
  const st = openSteps().filter((s) => ids.includes(s.plan_id)).sort((a, b) => a.due.localeCompare(b.due))[0];
  if (st) {
    const c = planById(st.plan_id)?.contact || {};
    const what = { call: `Call ${c.name}`, letter: `Mail the letter to ${c.name}`, meeting: "Go to the public meeting", check_in: "Check in" }[st.kind] || "Next step";
    return st.due <= todayStr() ? { label: what, href: "#/step/" + st.id } : { text: `Next: ${what}, ${fmtDate(st.due)}. It shows up on Today that day.`, href: "#/step/" + st.id, label2: "Do it now" };
  }
  const stuck = stuckPlans().find((x) => ids.includes(x.id));
  if (stuck) return { label: "Decide the next step", href: "#/stuck/" + stuck.id };
  if (plans.some((x) => x.status === "active" || x.status === "draft")) return null;
  return { none: true };
}

function renderLead(id) {
  const p = state.byId.get(id);
  if (!p) return main(`<a class="back" href="#/">← Today</a><div class="empty">This project isn't in today's list. It may have been joined to another one.</div>`);
  const m = marksFor(p.id);
  const canEdit = state.me?.can_edit;
  const q = latestQuote(p);
  const c = bestContact(p);
  const r = researchFor(p);
  const flow = state.triage?.id === p.id ? state.triage.step : null;
  const plans = plansFor(p);
  const stage = stageOf(plans.map((x) => x.id));

  let action = "";
  if (!canEdit) action = "";
  else if (flow === "knew") {
    action = `<div class="ask"><div class="q">Had Waller already heard about this job?</div>
      <div class="bigbtns">${state.me.knew_how.map((v) => `<button class="btn big ${v === "New to us" ? "primary" : ""}" data-knew="${esc(v)}">${esc(v === "New to us" ? "No, it's new to us" : v)}</button>`).join("")}</div>
      <p class="small muted">This is how Mr. Waller will judge whether the app finds work earlier.</p></div>`;
  } else if (flow === "why_no") {
    action = `<div class="ask"><div class="q">Why isn't it for Waller?</div>
      <div class="bigbtns">${state.me.not_for_us_why.map((v) => `<button class="btn big" data-no="${esc(v)}">${esc(v)}</button>`).join("")}</div>
      <p><button class="btn" id="cancelNo">Never mind</button></p></div>`;
  } else if (flow === "writing") {
    action = `<div class="ask"><div class="q">Writing an email to ${esc(c?.name || "them")}…</div><p class="muted">About 20 seconds.</p></div>`;
  } else if (!m.pursue && !m.not_for_us) {
    action = `<div class="ask"><div class="q">Worth going after?</div>
      <div class="bigbtns two"><button class="btn big primary" id="go">Go after it</button><button class="btn big" id="nope">Not for us</button></div>
      ${c ? `<p class="small muted">"Go after it" writes an email to ${esc(c.name)}${c.organization ? ` at ${esc(c.organization)}` : ""} for you to look over.</p>` : `<p class="small muted">No email, phone or address found for anyone on this one yet. "Go after it" keeps it on your list until research finds one.</p>`}
      ${r?.builder_already_chosen ? `<p class="warn">A web page says a builder may already be picked. Worth a look before going after it.</p>` : ""}</div>`;
  } else if (m.not_for_us) {
    action = `<div class="ask quiet">Marked not for us${m.not_for_us.value ? ` (${esc(m.not_for_us.value.toLowerCase())})` : ""} by ${esc(m.not_for_us.by_name)}. <button class="btn" id="undoNo">Undo</button></div>`;
  } else {
    const n = nextForLead(p);
    if (n?.none) {
      action = `<div class="ask">${c ? `<div class="q">Write to ${esc(c.name)}?</div><button class="btn big primary" id="write">Write the email</button>` : `<div class="q">No one's named yet</div><p class="muted">Research runs every morning. When it finds the owner or architect, this lead comes back to Today.</p>`}</div>`;
    } else if (n) {
      action = `<div class="ask">${n.text ? `<p style="margin:0 0 8px">${esc(n.text)}</p>` : ""}${n.label ? `<a class="btn big primary" href="${esc(n.href)}">${esc(n.label)}</a>` : n.label2 ? `<a class="btn" href="${esc(n.href)}">${esc(n.label2)}</a>` : ""}</div>`;
    }
  }

  const facts = [
    ["Size", sizeText(p) || p.size_text || "Not known yet"],
    ["Next on an agenda", p.next_date && p.next_date >= todayStr() ? fmtDate(p.next_date) : "Nothing scheduled"],
    ["Best person to reach", c ? `${c.name}${c.title ? ", " + c.title : ""}${c.organization ? ", " + c.organization : ""}` : "Not found yet"],
  ];

  main(`
    <a class="back" href="#/">← Today</a>
    <div class="lead-top">
      <div class="fitword big ${fitClass(p.fit)}">${esc(fitWord(p.fit))}</div>
      <h1>${esc(p.name)}</h1>
      <div class="where">${esc(place(p))}</div>
      <div class="why">${esc(whyLine(p))}</div>
    </div>
    ${q ? `<blockquote class="quote">“${esc(q.quote)}”<cite>${esc(q.source)}, ${esc(fmtDate(q.date) || "date unknown")} · <a href="${esc(safeUrl(q.url))}" target="_blank" rel="noopener">see the ${esc(q.doc.toLowerCase())}</a></cite></blockquote>` : ""}
    <dl class="facts big">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    ${action}
    <div class="err" id="err"></div>
    ${canEdit && plans.length && m.pursue ? `<div class="stage"><div class="small muted">Where it stands</div><div class="btns">${STAGES.map(([k, v]) => `<button class="btn ${stage === k ? "on" : ""}" data-stage="${k}">${esc(v)}</button>`).join("")}</div></div>` : ""}

    <details class="more" ${state.openMore ? "open" : ""}>
      <summary>More details</summary>
      <div class="panel box"><h3>What we know</h3>
        <dl class="facts">${[["Work", workLabel(p.work_type)], ["Building", useLabel(p.building_use)], ["Size", sizeText(p) || p.size_text], ["Address", p.address], ["County plan #", (p.county_plan_numbers || []).join(", ")], ["Parcel", (p.parcel_ids || []).join(", ")], ["First seen", fmtDate(p.first_seen)], ["Last seen", fmtDate(p.last_seen)], ["Found in", (p.sources || []).join("; ")]].filter((x) => x[1]).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
        ${(p.other_names || []).length ? `<p class="small muted">Also called: ${esc(p.other_names.slice(0, 6).join("; "))}</p>` : ""}</div>
      <div class="panel box"><h3>Who's behind it</h3>${whoPanel(p)}</div>
      ${outreachHistory(p)}
      <div class="panel box"><h3>Every time it came up</h3>
        <ul class="timeline">${[...(p.timeline || [])].sort((a, b) => (b.date || "").localeCompare(a.date || "")).map((t) => `
          <li><div class="when">${esc(fmtDate(t.date) || "Date unknown")} · ${esc(STAGE_LABEL[t.stage] || "Mentioned")}</div>
            <div class="src">${esc(t.source)} · <a href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener">${esc(DOC_LABEL[t.doc_type] || "Document")}</a></div>
            ${t.action ? `<div>${esc(t.action)}</div>` : ""}${t.quote ? `<blockquote>${esc(t.quote)}</blockquote>` : ""}</li>`).join("")}</ul></div>
      <div class="panel box"><h3>Why it's "${esc(fitWord(p.fit))}" (score ${p.score})</h3>
        <ul class="reasons">${(p.reasons || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
        <p class="small muted">Great fit is 60 or more. Worth a look is 40 to 59. Houses are always Skip.</p></div>
      ${canEdit ? `<div class="panel box"><h3>Had Waller already heard about it?</h3>
        <div class="btns">${state.me.knew_how.map((v) => `<button class="btn ${m.knew?.value === v ? "on" : ""}" data-knew2="${esc(v)}">${esc(v === "New to us" ? "No, new to us" : v)}</button>`).join("")}</div>
        ${m.knew ? `<p class="small muted">Answered by ${esc(m.knew.by_name)} on ${esc(fmtDate(m.knew.at))}.</p>` : ""}</div>` : ""}
      <div class="panel box"><h3>Notes</h3>
        ${canEdit ? `<textarea id="note" placeholder="Who you talked to, what they said"></textarea><div class="btns" style="margin-top:6px"><button class="btn" id="addNote">Add note</button></div>` : ""}
        <ul class="notes">${m.notes.slice().reverse().map((n) => `<li><b>${esc(n.by_name)}</b> · ${esc(fmtDate(n.at))}<br>${esc(n.detail)}${canEdit ? ` <a href="#" data-del="${n.id}" class="small">remove</a>` : ""}</li>`).join("")}</ul></div>
      ${canEdit ? `<div class="panel box"><h3>Same job as another lead?</h3>
        ${(p.merged || []).length ? `<p class="small">Joined here: ${p.merged.map((x) => `${esc(x.name)} <a href="#" data-unmerge="${esc(x.id)}" class="small">undo</a>`).join("; ")}</p>` : ""}
        <input id="sameq" class="inp" placeholder="Type part of the other lead's name"><div id="samehits" class="btns col"></div></div>` : ""}
      ${canEdit && m.pursue ? `<p><button class="btn" id="stopChasing">Stop going after this lead</button></p>` : ""}
    </details>
  `);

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

  // Go after it -> had we heard of it? -> write the email -> look it over.
  const startWriting = async () => {
    const contact = bestContact(p);
    if (!contact) {
      state.triage = null;
      toast("On your list. It comes back to Today when research names someone.");
      return next("lead:" + p.id);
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
    await startWriting().catch((e) => {
      renderLead(p.id);
      document.getElementById("err").textContent = e.message;
    });
  })));
  document.getElementById("write")?.addEventListener("click", guard(startWriting));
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
  document.getElementById("addNote")?.addEventListener("click", guard(async () => {
    const text = document.getElementById("note").value.trim();
    if (!text) return;
    await mark(p, "note", "", text);
    renderLead(p.id);
  }));
  document.querySelectorAll("[data-del]").forEach((a) => a.addEventListener("click", guard(async (e) => {
    e.preventDefault();
    await unmark(p, m.notes.find((n) => n.id === Number(a.dataset.del)));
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

/** Inside "More details": who's been written to, what happened, and a way to write to someone else. */
function outreachHistory(p) {
  const plans = plansFor(p);
  const taken = new Set(plans.filter((x) => x.status !== "stopped").map((x) => x.contact.name.toLowerCase()));
  const all = contactsFor(p);
  const others = all.map((c, i) => ({ c, i })).filter(({ c }) => !taken.has(c.name.toLowerCase())).slice(0, 8);
  const STATUS = { draft: "Email written, not sent", active: "Going after it", done: "Finished", stopped: "Stopped" };
  if (!plans.length && !others.length) return "";
  return `<div class="panel box"><h3>Outreach</h3>
    ${plans.map((pl) => {
      const ev = state.out.events.filter((e) => e.plan_id === pl.id);
      return `<div class="hist"><b>${esc(pl.contact.name)}</b> · ${esc(STATUS[pl.status] || pl.status)}${pl.status !== "draft" && pl.plays.includes("letter") ? ` · <a href="#/letter/${pl.id}" target="_blank">letter</a>` : ""}
        ${ev.length ? `<ul class="notes">${ev.slice(0, 8).map((e) => `<li>${esc(EVENT_LABEL[e.kind] || e.kind)} · ${esc(e.by_name)} · ${esc(fmtDate(e.at))}${e.detail ? `<br><span class="small">${esc(e.detail)}</span>` : ""}</li>`).join("")}</ul>` : ""}</div>`;
    }).join("")}
    ${state.me.can_edit && others.length ? `<div class="small muted" style="margin-top:8px">Write to someone else:</div><div class="btns">${others.map(({ c, i }) => `<button class="btn" data-write="${i}">${esc(c.name)}${c.email ? " ✉" : ""}${c.phone ? " ☎" : ""}</button>`).join("")}</div>` : ""}
  </div>`;
}

// ---------- Look over an email, then send ----------

/** After an email is opened in the person's own mail app: did it go? */
function askDidItSend(messageId, key) {
  const box = document.getElementById("after");
  box.innerHTML = `<div class="ask"><div class="q">Did it send?</div><div class="bigbtns two"><button class="btn big primary" id="yesSent">Yes, it's sent</button><button class="btn big" id="notYet">Not yet</button></div>
    <p class="small muted">If your email app didn't open, copy the text above into a new email.</p></div>`;
  box.scrollIntoView({ behavior: "smooth", block: "center" });
  document.getElementById("yesSent").onclick = async () => {
    setOut(await api("/api/outreach/sent", { message_id: messageId }));
    toast("Logged as sent. A follow-up is set for a week from now.");
    next(key);
  };
  document.getElementById("notYet").onclick = () => next(key);
}

function renderReview(id) {
  const pl = planById(id);
  if (!pl) return main(`<a class="back" href="#/">← Today</a><div class="empty">That email isn't here anymore.</div>`);
  const p = projOf(pl.project_id);
  if (pl.status !== "draft") return (location.hash = p ? "#/p/" + p.id : "#/");
  const c = pl.contact;
  const d = pl.draft;
  const look = lookupFor(c.name);
  const unverified = c.email && look?.found?.email === c.email && look.found.email_status && !/verified|valid/i.test(look.found.email_status);
  const s = state.out.settings || {};
  const from = state.out.mailbox?.email || s.sender_email || "your own email";
  const after = [
    c.email ? `A follow-up goes a week later if ${firstName(c.name)} doesn't answer. You'll look at it first.` : null,
    c.phone ? `A reminder to call ${c.phone} ${c.email ? "in 3 days" : "today"}.` : null,
    c.address && !c.email ? "A letter to print and mail." : null,
    p?.next_date && p.next_date >= todayStr() && p.next_date <= addDays(todayStr(), 45) ? `A reminder about the public meeting on ${fmtDate(p.next_date)}.` : null,
  ].filter(Boolean);
  const canEdit = state.me.can_edit;
  const send = c.email ? (isOutlook() ? "Send" : "Open in my email") : c.phone ? "OK, I'll call instead" : "OK, I'll mail a letter";
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">← ${esc(p?.name || "Lead")}</a>
    <h1>${c.email ? "Email to" : c.phone ? "Call" : "Letter to"} ${esc(c.name)}</h1>
    <div class="muted">${esc([c.title, c.organization].filter(Boolean).join(", "))}</div>
    <div class="checkbox-panel">
      <div class="q">Check these before it goes</div>
      <ul>
        <li><b>To:</b> ${c.email ? `${esc(c.name)} &lt;${esc(c.email)}&gt;` : `${esc(c.name)} (no email address, so this one is a ${c.phone ? "phone call" : "letter"})`}${unverified ? ` <span class="warn">This address isn't verified.</span>` : ""}</li>
        ${c.email ? `<li><b>From:</b> ${esc(from)}</li>` : ""}
        ${c.email ? (d.checks || []).map((x) => `<li>${esc(x)}</li>`).join("") : ""}
      </ul>
      ${d.angle ? `<p class="small muted" style="margin:6px 0 0">Why ${esc(firstName(c.name))}: ${esc(d.angle)}</p>` : ""}
    </div>
    ${c.email ? `
      <label class="lbl">Subject</label><input id="subj" class="inp big" value="${esc(d.email.subject)}" ${canEdit ? "" : "disabled"}>
      <label class="lbl">Email <span class="small muted">(tap to change anything; your signature is added at the end)</span></label>
      <textarea id="body" rows="11" ${canEdit ? "" : "disabled"}>${esc(d.email.body)}</textarea>
      ${canEdit ? `<div class="btns rewrite"><span class="small muted">Make it:</span>${Object.entries({ shorter: "Shorter", friendlier: "Friendlier", direct: "More direct" }).map(([k, v]) => `<button class="btn" data-rw="${k}">${v}</button>`).join("")}</div>` : ""}`
      : c.phone ? `<div class="panel box"><b>Open with:</b> ${esc(d.call.opener)}<p class="small" style="margin:6px 0 0"><b>Voicemail:</b> ${esc(d.call.voicemail)}</p></div>`
      : `<div class="panel box"><pre class="msg">${esc(d.letter.body)}</pre></div>`}
    ${canEdit ? `
      <div class="bigbtns sendrow"><button class="btn big primary" id="send">${esc(send)}</button></div>
      ${after.length ? `<p class="small muted">After this: ${after.map(esc).join(" ")}</p>` : ""}
      ${c.email && isOutlook() ? `<p class="small muted">It waits ${state.out.hold_minutes || 10} minutes before it goes, so you can undo.</p>` : ""}
      <div class="btns"><button class="btn" id="later">Not now</button><button class="btn" id="toss">Throw it away</button></div>` : ""}
    <div id="after"></div>
    <div class="err" id="err"></div>
  `);
  const err = document.getElementById("err");
  const key = "plan:" + pl.id;
  const vals = () => ({ subject: document.getElementById("subj")?.value ?? d.email.subject, body: document.getElementById("body")?.value ?? d.email.body });
  const busy = (b, label) => { b.disabled = true; b.dataset.label = b.textContent; b.textContent = label; };
  const free = (b) => { b.disabled = false; b.textContent = b.dataset.label; };
  document.querySelectorAll("[data-rw]").forEach((b) => b.addEventListener("click", async () => {
    err.textContent = "";
    busy(b, "Rewriting…");
    try {
      setOut(await api("/api/outreach/rewrite", { plan_id: pl.id, how: b.dataset.rw, email: vals() }));
      renderReview(pl.id);
    } catch (e) {
      err.textContent = e.message;
      free(b);
    }
  }));
  document.getElementById("send")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    err.textContent = "";
    if (c.email && !vals().body.trim()) return (err.textContent = "The email is empty.");
    busy(b, "Working…");
    try {
      const v = vals();
      await api("/api/outreach/edit", { plan_id: pl.id, plays: pl.plays, draft: { email: v, follow_up: d.follow_up, letter: d.letter } });
      setOut(await api("/api/outreach/approve", { plan_id: pl.id, send: true, next_date: p?.next_date || null }));
      const msg = state.out.messages.find((m) => m.plan_id === pl.id && m.kind === "first");
      if (!c.email) {
        toast(c.phone ? `Added: call ${firstName(c.name)} today.` : "Added: print and mail the letter.");
        return next(key);
      }
      if (msg?.status === "queued") {
        toast(`Sending to ${firstName(c.name)} in ${state.out.hold_minutes || 10} minutes.`, async () => {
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
  document.getElementById("later")?.addEventListener("click", () => {
    toast("Saved. It stays on Today.");
    next(key);
  });
  document.getElementById("toss")?.addEventListener("click", async (ev) => {
    const b = ev.currentTarget;
    if (!b.dataset.sure) {
      b.dataset.sure = "1";
      b.textContent = "Throw it away? Tap again";
      return;
    }
    setOut(await api("/api/outreach/stop", { plan_id: pl.id }));
    toast("Thrown away.");
    next(key);
  });
}

/** A waiting email: a follow-up whose week is up, or a first email approved before Outlook was connected. */
function renderMsg(id) {
  const m = state.out.messages.find((x) => x.id === Number(id));
  if (!m || m.status !== "waiting") return main(`<a class="back" href="#/">← Today</a><div class="empty">${m?.status === "queued" ? "That email is on its way." : m?.status === "sent" ? "That email already went out." : "That email isn't waiting anymore."}</div>`);
  const pl = planById(m.plan_id);
  const p = projOf(m.project_id);
  const key = "msg:" + m.id;
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">← ${esc(p?.name || "Lead")}</a>
    <h1>${m.kind === "first" ? "Email" : "Follow-up"} to ${esc(pl?.contact.name || m.to_email)}</h1>
    <p class="muted">${m.kind === "first" ? "This was approved but hasn't gone out yet." : `No answer to the first email in a week. Here's a short nudge on the same project.`}</p>
    <div class="checkbox-panel"><ul><li><b>To:</b> ${esc(m.to_email)}</li><li><b>Subject:</b> ${esc(m.subject)}</li></ul></div>
    <pre class="msg big">${esc(m.body)}</pre>
    ${m.error ? `<p class="err">Outlook didn't send it last time: ${esc(m.error)}</p>` : ""}
    ${state.me.can_edit ? `<div class="bigbtns sendrow"><button class="btn big primary" id="send">${isOutlook() ? "Send" : "Open in my email"}</button></div>
      <div class="btns"><button class="btn" id="skip">Don't send this one</button></div>` : ""}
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
    toast("Skipped.");
    next(key);
  });
}

// ---------- Calls, letters, meetings, check-ins ----------

const CALL_RESULTS = [["interested", "Talked: they're interested", "primary"], ["meeting", "Meeting set"], ["not_now", "Talked: not right now"], ["voicemail", "Left a voicemail"], ["no_answer", "No answer"], ["no", "Not interested / wrong person"]];
function checkInChoices(planId) {
  const st = stageOf([planId]);
  if (st === "bid_submitted") return [["won", "We won it", "primary"], ["lost", "We lost it"], ["still", "Still waiting to hear"]];
  if (st === "bid_invite") return [["bid_submitted", "The bid is in", "primary"], ["still", "Still working on it"], ["dead", "Not bidding it after all"]];
  if (st === "meeting_set") return [["bid_invite", "Invited to bid", "primary"], ["still", "Still talking"], ["dead", "It's dead"]];
  return [["meeting", "Meeting set", "primary"], ["still", "Still talking"], ["dead", "It's dead"]];
}

function renderStep(id) {
  const st = (state.out.steps || []).find((x) => x.id === Number(id));
  if (!st) return main(`<a class="back" href="#/">← Today</a><div class="empty">That step isn't here anymore.</div>`);
  const pl = planById(st.plan_id);
  const c = pl?.contact || {};
  const d = pl?.draft || {};
  const p = projOf(st.project_id);
  const key = "step:" + st.id;
  const done = st.status !== "open";
  const can = state.me.can_edit && !done;
  const tel = (ph) => `<a class="btn big primary" href="tel:${esc(String(ph).replace(/[^\d+]/g, ""))}">Call ${esc(ph)}</a>`;
  const choices = (list) => `<div class="bigbtns">${list.map(([k, v, cls]) => `<button class="btn big ${cls || ""}" data-res="${k}">${esc(v)}</button>`).join("")}</div>`;
  let body = "";
  if (st.kind === "call") {
    body = `<h1>Call ${esc(c.name)}</h1><div class="muted">${esc([c.title, c.organization].filter(Boolean).join(", "))}</div>
      <p class="why">${esc(st.why)}</p>
      ${c.phone ? `<div class="bigbtns">${tel(c.phone)}</div>` : `<p class="warn">There's no phone number for ${esc(firstName(c.name))}.</p>`}
      ${d.call ? `<div class="panel box script"><div class="q">What to say</div><p>${esc(d.call.opener)}</p>
        <details><summary>If they have a minute</summary><ul class="who-list">${d.call.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><div class="small"><b>Ask:</b></div><ul class="who-list">${d.call.questions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>
        <details><summary>If you get voicemail</summary><p>${esc(d.call.voicemail)}</p></details>
        <details><summary>If someone else answers</summary><p>${esc(d.call.gatekeeper)}</p></details></div>` : ""}
      ${can ? `<div class="q" style="margin-top:18px">How did it go?</div><input id="note" class="inp" placeholder="Anything to remember? (optional)">${choices(CALL_RESULTS)}` : ""}`;
  } else if (st.kind === "letter") {
    body = `<h1>Mail a letter to ${esc(c.name)}</h1><p class="why">${esc(st.why)}</p>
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
      <p>${esc(c.name)}${c.organization ? `, ${esc(c.organization)}` : ""}${c.phone ? ` · <a href="tel:${esc(String(c.phone).replace(/[^\d+]/g, ""))}">${esc(c.phone)}</a>` : ""}${c.email ? ` · <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""}</p>
      ${can ? `<div class="q">Where does it stand?</div><input id="note" class="inp" placeholder="Anything to remember? (optional)">${choices(checkInChoices(st.plan_id))}` : ""}`;
  }
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">← ${esc(p?.name || "Today")}</a>
    ${done ? `<p class="banner">This one's done.</p>` : ""}
    ${body}
    ${can ? `<div class="snooze"><span class="small muted">Not today?</span> <button class="btn" data-snooze="1">Tomorrow</button><button class="btn" data-snooze="7">Next week</button><button class="btn" data-snooze="30">Next month</button></div>` : ""}
    <div class="err" id="err"></div>`);
  const err = document.getElementById("err");
  document.querySelectorAll("[data-res]").forEach((b) => b.addEventListener("click", async () => {
    err.textContent = "";
    b.disabled = true;
    try {
      setOut(await api("/api/outreach/step", { step_id: st.id, result: b.dataset.res, note: document.getElementById("note")?.value || "" }));
      const nxt = openSteps().filter((x) => x.plan_id === st.plan_id).sort((a, b2) => a.due.localeCompare(b2.due))[0];
      toast(nxt ? `Logged. Next: ${{ call: "call", letter: "letter", meeting: "meeting", check_in: "check in" }[nxt.kind]} on ${fmtDate(nxt.due)}.` : "Logged.");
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
  if (!pl) return main(`<a class="back" href="#/">← Today</a><div class="empty">That isn't here anymore.</div>`);
  const p = projOf(pl.project_id);
  const c = pl.contact;
  const key = "stuck:" + pl.id;
  const ev = state.out.events.filter((e) => e.plan_id === pl.id)[0];
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">← ${esc(p?.name || "Today")}</a>
    <h1>What's next with ${esc(c.name)}?</h1>
    <p class="why">${esc(p?.name || "")}. Nothing is planned right now.${ev ? ` Last thing that happened: ${esc((EVENT_LABEL[ev.kind] || ev.kind).toLowerCase())}, ${esc(fmtDate(ev.at))}.` : ""}</p>
    ${state.me.can_edit ? `<div class="bigbtns">
      ${c.phone ? `<button class="btn big primary" data-act="call">Call ${esc(firstName(c.name))} now</button>` : ""}
      <button class="btn big ${c.phone ? "" : "primary"}" data-act="check_in">Check in again in 2 weeks</button>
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
      toast(b.dataset.act === "close" ? "Closed out." : "Set for two weeks from now.");
      next(key);
    } catch (e) {
      document.getElementById("err").textContent = e.message;
    }
  }));
}

const REPLY_KIND = { interested: "Interested", not_now: "Not now", wrong_person: "Pointed to someone else", not_interested: "Not interested", out_of_office: "Out of office", bounce: "Bounced", other: "Other" };
function renderReply(id) {
  const r = (state.out.replies || []).find((x) => x.id === Number(id));
  if (!r) return main(`<a class="back" href="#/">← Today</a><div class="empty">That reply isn't here anymore.</div>`);
  const p = projOf(r.project_id);
  const key = "reply:" + r.id;
  const can = state.me.can_edit && r.status === "new";
  main(`
    <a class="back" href="${p ? "#/p/" + esc(p.id) : "#/"}">← ${esc(p?.name || "Today")}</a>
    <h1>${esc(planById(r.plan_id)?.contact.name || r.from_addr)} wrote back</h1>
    <div class="muted">${esc(REPLY_KIND[r.kind] || r.kind)} · ${esc(fmtDate(r.date))}</div>
    <p class="why">${esc(r.summary)}${r.refer_to ? `<br>Talk to: ${esc(r.refer_to)}` : ""}${r.when_text ? `<br>When: ${esc(r.when_text)}` : ""}</p>
    <pre class="msg big">${esc(r.text)}</pre>
    ${can ? (r.answer
      ? `<label class="lbl">Your answer</label><textarea id="ans" rows="7">${esc(r.answer)}</textarea><div class="bigbtns two"><button class="btn big primary" id="sendAns">Send this answer</button><button class="btn big" id="handled">I answered another way</button></div>`
      : `<div class="bigbtns two"><button class="btn big primary" id="draftAns">Write an answer for me</button><button class="btn big" id="handled">I answered another way</button></div>`) : ""}
    <div class="err" id="err"></div>`);
  const err = document.getElementById("err");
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

// ---------- All leads ----------

function filtered() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  let arr = state.projects.filter((p) => {
    if (!f.fits.includes(p.fit)) return false;
    if (f.county && p.county !== f.county) return false;
    if (f.use && useLabel(p.building_use) !== f.use) return false;
    const m = marksFor(p.id);
    if (f.hideNo && m.not_for_us) return false;
    if (f.onlyWatch && !m.pursue && !m.watching) return false;
    if (q) {
      const hay = [p.name, ...(p.other_names || []), p.municipality, p.county, p.address, p.owner, p.applicant, p.architect, p.engineer, ...(p.county_plan_numbers || []), ...(p.parcel_ids || [])]
        .filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const by = {
    score: (a, b) => b.score - a.score || (b.last_seen || "").localeCompare(a.last_seen || ""),
    recent: (a, b) => (b.last_seen || "").localeCompare(a.last_seen || "") || b.score - a.score,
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
    <h1>Leads</h1>
    <div class="filters">
      <input type="search" id="q" placeholder="Search a name, town or owner" value="${esc(f.q)}">
      <button class="btn" id="showFilters">${state.showFilters ? "Hide filters" : "Filters"}</button>
    </div>
    <div class="filters" ${state.showFilters ? "" : "hidden"}>
      <select id="county"><option value="">All counties</option>${counties.map((c) => `<option ${c === f.county ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
      <select id="use"><option value="">All kinds of buildings</option>${uses.map((u) => `<option ${u === f.use ? "selected" : ""}>${esc(u)}</option>`).join("")}</select>
      <select id="sort">
        <option value="score" ${f.sort === "score" ? "selected" : ""}>Best fit first</option>
        <option value="recent" ${f.sort === "recent" ? "selected" : ""}>Most recent activity</option>
        <option value="newest" ${f.sort === "newest" ? "selected" : ""}>Newest found</option>
        <option value="next" ${f.sort === "next" ? "selected" : ""}>Next meeting date</option>
      </select>
    </div>
    <div class="filters" ${state.showFilters ? "" : "hidden"}>
      <div class="chips">${FITS.map((x) => `<button class="chip ${f.fits.includes(x) ? "on" : ""}" data-fit="${esc(x)}">${esc(fitWord(x))} (${counts[x]})</button>`).join("")}</div>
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
      ${arr.length > shown.length ? `<button class="more" id="more">Show more (${arr.length - shown.length} left)</button>` : ""}`;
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
  for (const id of ["county", "use", "sort"]) document.getElementById(id).addEventListener("change", (e) => { f[id] = e.target.value; change(); });
  for (const id of ["hideNo", "onlyWatch"]) document.getElementById(id).addEventListener("change", (e) => { f[id] = e.target.checked; change(); });
  document.querySelectorAll("[data-fit]").forEach((b) =>
    b.addEventListener("click", () => {
      const x = b.dataset.fit;
      f.fits = f.fits.includes(x) ? f.fits.filter((y) => y !== x) : [...f.fits, x];
      b.classList.toggle("on");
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
const EVENT_LABEL = { ...OUTCOME_LABEL, approved: "Approved", email_sent: "First email sent", follow_up_sent: "Follow-up sent", skipped: "Skipped", stopped: "Stopped going after it", undone: "Stopped an email before it went", snoozed: "Moved a step", checked_in: "Checked in", reply: "Reply", bounced: "Email bounced", answered: "Answered a reply", reply_handled: "Reply handled" };

async function loadOutreach() {
  try {
    state.out = await api("/api/outreach");
  } catch {}
}
function setOut(data) {
  state.out = { ...state.out, ...data };
}
const plansFor = (p) => state.out.plans.filter((x) => x.project_id === p.id || (p.keys || []).includes(x.project_id));

/** Everyone we could write to for a lead: plan drawings, research, Apollo. */
function contactsFor(p) {
  const out = [];
  const add = (c) => {
    if (!c.name) return;
    c = { ...c, name: String(c.name).replace(/\s*\(.*$/, "").replace(/\s+-\s+.*$/, "").trim() };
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
  return `<h2>Who emails and letters come from</h2>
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
    </div>`;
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
  const knew = [...state.marks.entries()].filter(([, m]) => m.knew).map(([id, m]) => ({ p: state.byId.get(id), v: m.knew.value })).filter((x) => x.p);
  const newToUs = knew.filter((x) => x.v === "New to us").length;
  const how = {};
  for (const x of knew) if (x.v !== "New to us") how[x.v] = (how[x.v] || 0) + 1;
  const ev = state.out.events;
  const count = (k, days) => ev.filter((e) => e.kind === k && (!days || since(e.at, days))).length;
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
    <p class="muted">${week ? `Week ${week} of Mr. Waller's 13-week test (${fmtDate(TEST_START)} to ${fmtDate(TEST_END)}).` : `Mr. Waller's 13-week test runs ${fmtDate(TEST_START)} to ${fmtDate(TEST_END)}. Until then these numbers are a warm-up.`} At the end he decides, with these numbers, whether it works better alongside ConstructConnect and the Builders Exchange.</p>

    <h2>1. Does it find jobs Waller wouldn't have heard about?</h2>
    <div class="cards3">
      <div class="panel stat"><b>${live.length}</b><span>Great-fit and worth-a-look leads right now</span></div>
      <div class="panel stat"><b>${knew.length}</b><span>Checked: "Did Waller already know?"</span></div>
      <div class="panel stat"><b>${newToUs}</b><span>New to Waller${knew.length ? ` (${Math.round((100 * newToUs) / knew.length)}%)` : ""}</span></div>
      <div class="panel stat"><b>${withContacts}</b><span>Leads with someone to contact</span></div>
    </div>
    ${Object.keys(how).length ? `<p class="small">Already known from: ${Object.entries(how).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} ${v}`).join(" · ")}</p>` : `<p class="small muted">Fills in as leads are sorted: each "Go after it" asks whether Waller had heard of the job.</p>`}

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
      return `<h3>Why leads were marked "Not for us"</h3><p class="small">${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)}: ${v}`).join(" · ")}</p>
        <p class="small muted">If one reason keeps coming up, the scoring can be changed to rank those leads lower.</p>`;
    })()}

    <h2>2. Does the team reach the people behind them?</h2>
    ${table([
      row("Leads gone after", count("approved"), count("approved", 7)),
      row("First emails sent", count("email_sent"), count("email_sent", 7)),
      row("Follow-ups sent", count("follow_up_sent"), count("follow_up_sent", 7)),
      row("Calls: talked to someone", count("talked"), count("talked", 7)),
      row("Calls: voicemail or no answer", count("left_voicemail") + count("no_answer"), count("left_voicemail", 7) + count("no_answer", 7)),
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

    <h2>4. What it costs</h2>
    <table class="score-table"><thead><tr><th></th><th class="num">So far</th><th class="num">Last 30 days</th></tr></thead><tbody>
      ${row("Daily run: reading documents, plan drawings, research (Claude)", money(runAll), money(run30))}
      ${row("Outreach drafts (Claude)", money(drafts), money(sum(appSpend.filter((x) => x.kind === "claude" && since(x.at, 30)), (x) => x.usd)))}
      ${row("Apollo lookups", `${credits} credit${credits === 1 ? "" : "s"}`, `${sum(appSpend.filter((x) => x.kind === "apollo" && since(x.at, 30)), (x) => x.credits)}`)}
    </tbody></table>
    <p class="small muted">Not counted here: the Cloudflare and GitHub plans, and the Apollo plan itself (lookups use its monthly credits).</p>

    <h2>Recent activity</h2>
    ${state.out.events.length ? `<ul class="notes">${state.out.events.slice(0, 40).map((e) => `<li><b>${esc(EVENT_LABEL[e.kind] || e.kind)}</b> · ${projOf(e.project_id) ? `<a href="#/p/${esc(projOf(e.project_id).id)}">${esc(projOf(e.project_id).name)}</a>` : ""} · ${esc(e.by_name)} · ${esc(fmtDate(e.at))}${e.detail ? `<br><span class="small">${esc(e.detail)}</span>` : ""}</li>`).join("")}</ul>` : `<div class="empty">Nothing yet.</div>`}
  `);
}

// ---------- How it works ----------

function renderHelp() {
  main(`<div class="help">
    <h1>How it works</h1>
    <p>Every morning, this app reads the public agendas, minutes and notices from planning commissions, township boards and county offices in Washington, Allegheny, Butler, Beaver, Lawrence and Greene counties in Pennsylvania, and Ohio and Monongalia counties in West Virginia. Projects show up there months before they're put out to bid.</p>
    <p>An AI reads each document and pulls out the projects. When the same project shows up in more than one place, like a township agenda and then a county review, they're joined into one lead with a timeline.</p>
    <h2>Using it day to day</h2>
    <ol>
      <li><b>Open Today</b> (or tap the link in the morning text). Press <b>Start</b>.</li>
      <li><b>New lead:</b> read the one line and the quote from the meeting, then tap <b>Go after it</b> or <b>Not for us</b>. Going after it asks whether Waller had already heard of the job, then writes an email for you.</li>
      <li><b>Email to look over:</b> check the few facts at the top, change anything you like, and tap <b>Send</b>. You get a few minutes to undo.</li>
      <li><b>Calls, letters and meetings</b> show up on the day they're due. After a call, tap what happened; the app sets up the next step.</li>
      <li>When the list is empty, you're done for the day.</li>
    </ol>
    <h2>The labels</h2>
    <ul>
      <li><b>Great fit:</b> the kind of job Waller does well. Churches, schools, nonprofits and offices rank highest, and new buildings and additions rank above paperwork.</li>
      <li><b>Worth a look:</b> could be Waller's kind of job.</li>
      <li><b>Long shot:</b> kept just in case. Chains, utility work, public bids and jobs that already have a builder land here.</li>
      <li><b>Skip:</b> single-family houses only.</li>
    </ul>
    <p>Each lead shows why it got its label under <b>More details</b>. Only a few new leads come to Today each day, best first; the rest are under <b>Leads</b>.</p>
    ${settingsHtml()}
    <p class="small muted">Signed in as ${esc(state.me.email)} (${esc(state.me.role)}).</p>
  </div>`);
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

function route() {
  const h = location.hash || "#/";
  document.body.classList.remove("print-letter");
  if (h.startsWith("#/outreach")) return (location.hash = "#/");
  const tab = h.startsWith("#/board") || h.startsWith("#/p/") ? "board" : h.startsWith("#/help") ? "help" : h.startsWith("#/scorecard") ? "scorecard" : "today";
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === tab));
  if (!h.startsWith("#/p/")) state.openMore = false;
  if (h.startsWith("#/p/")) renderLead(decodeURIComponent(h.slice(4)));
  else if (h.startsWith("#/review/")) renderReview(h.slice(9));
  else if (h.startsWith("#/msg/")) renderMsg(h.slice(6));
  else if (h.startsWith("#/step/")) renderStep(h.slice(7));
  else if (h.startsWith("#/stuck/")) renderStuck(h.slice(8));
  else if (h.startsWith("#/reply/")) renderReply(h.slice(8));
  else if (h.startsWith("#/letter/")) renderLetter(h.slice(9));
  else if (tab === "scorecard") renderScorecard();
  else if (tab === "board") renderBoard();
  else if (tab === "help") renderHelp();
  else renderToday();
  if (!h.startsWith("#/board")) window.scrollTo(0, 0);
}

async function start() {
  try {
    const [me, projects, meta, marks, research, lookups, parties] = await Promise.all([
      api("/api/me"),
      fetch("/data/projects.json").then((r) => r.json()),
      fetch("/data/meta.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      api("/api/marks"),
      fetch("/data/research.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      api("/api/lookups").catch(() => ({ lookups: [], apollo_ready: false })),
      fetch("/data/parties.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ]);
    state.parties = parties || {};
    state.lookups = lookups.lookups || [];
    state.apolloReady = !!lookups.apollo_ready;
    state.research = research || {};
    state.me = me;
    state.rawProjects = Array.isArray(projects) ? projects : projects.projects || [];
    state.projects = state.rawProjects;
    state.byId = new Map(state.projects.map((p) => [p.id, p]));
    state.meta = meta;
    for (const p of state.projects) for (const k of [p.id, ...(p.keys || [])]) state.keyIndex.set(k, p.id);
    setMarks(marks.marks);
    document.getElementById("who").innerHTML = `<a href="#/help">${esc(me.name)} · Settings and help</a>`;
    await loadOutreach();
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
