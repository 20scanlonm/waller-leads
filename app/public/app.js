// Waller Leads front end: Today, All leads, and the lead card. Plain JavaScript, no build step.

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
  const kind = [workLabel(p.work_type), useLabel(p.building_use)].filter((x) => x !== "Not sure yet").join(" · ");
  return `<a class="row${m.not_for_us ? " dim" : ""}" href="#/p/${esc(p.id)}">
    <div class="score ${fitClass(p.fit)}"><b>${p.score}</b><span>${esc(p.fit)}</span></div>
    <div>
      <div class="name">${esc(p.name)}</div>
      <div class="meta">${esc(place(p))}${kind ? " · " + esc(kind) : ""}</div>
      <div>${markTags(p.id)}</div>
    </div>
    <div class="side">${side ?? (p.last_seen ? "Last seen " + fmtDate(p.last_seen) : "")}</div>
  </a>`;
}

// ---------- Today ----------

function renderToday() {
  const today = todayStr();
  const live = state.projects.filter((p) => p.fit !== "Skip" && !marksFor(p.id).not_for_us);
  const upcoming = live
    .filter((p) => p.next_date && p.next_date >= today && p.next_date <= addDays(today, 21) && p.fit !== "Long shot")
    .sort((a, b) => a.next_date.localeCompare(b.next_date) || b.score - a.score);
  const newOnes = live
    .filter((p) => (p.fit === "Strong" || p.fit === "Maybe") && p.first_seen && p.first_seen >= addDays(today, -30))
    .sort((a, b) => b.score - a.score);
  const watching = state.projects.filter((p) => marksFor(p.id).watching).sort((a, b) => (b.last_seen || "").localeCompare(a.last_seen || ""));
  const unanswered = live.filter((p) => p.fit === "Strong" && !marksFor(p.id).knew).sort((a, b) => b.score - a.score);
  const strong = live.filter((p) => p.fit === "Strong").length;
  const maybe = live.filter((p) => p.fit === "Maybe").length;

  const list = (arr, side, emptyText, cap = 12) =>
    arr.length
      ? `<div class="rows">${arr.slice(0, cap).map((p) => row(p, side?.(p))).join("")}</div>${arr.length > cap ? `<p class="small muted">${arr.length - cap} more on <a href="#/board">All leads</a>.</p>` : ""}`
      : `<div class="empty">${emptyText}</div>`;

  const updated = state.meta?.data_updated ? new Date(state.meta.data_updated) : null;
  main(`
    <h1>Today</h1>
    <p class="muted small">${updated ? `Leads last updated ${updated.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${updated.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}. ` : ""}New meetings are collected every morning.</p>
    <div class="cards3">
      <a class="panel stat" href="#/board" data-preset="strong" style="text-decoration:none;color:inherit"><b>${strong}</b><span>Strong leads</span></a>
      <a class="panel stat" href="#/board" data-preset="maybe" style="text-decoration:none;color:inherit"><b>${maybe}</b><span>Maybe leads</span></a>
      <div class="panel stat"><b>${upcoming.length}</b><span>Meetings in the next 3 weeks</span></div>
      <div class="panel stat"><b>${newOnes.length}</b><span>New in the last 30 days</span></div>
    </div>

    ${(() => {
      const w = state.out.messages.filter((m) => m.status === "waiting").length;
      const d = state.out.plans.filter((x) => x.status === "draft").length;
      return w || d ? `<div class="panel box" style="margin-top:14px"><b>Outreach waiting on you:</b> ${w} email${w === 1 ? "" : "s"} to send, ${d} draft${d === 1 ? "" : "s"} to approve. <a href="#/outreach">Open Outreach</a></div>` : "";
    })()}
    <h2>Coming up: meetings where these projects are on the agenda</h2>
    <p class="small muted">A good time to call the owner or architect, or to show up and introduce Waller.</p>
    ${list(upcoming, (p) => `<b>${fmtDate(p.next_date)}</b>${p.next_date === today ? " (today)" : ` · in ${daysBetween(today, p.next_date)} days`}`, "No Strong or Maybe projects have a meeting in the next three weeks.")}

    <h2>New in the last 30 days</h2>
    ${list(newOnes, (p) => "First seen " + fmtDate(p.first_seen), "No new Strong or Maybe projects in the last 30 days.")}

    <h2>Strong leads nobody has checked yet</h2>
    <p class="small muted">Open each one and answer "Did Waller already know about this?" That answer is how we prove this finds jobs earlier.</p>
    ${list(unanswered, null, "Every Strong lead has been checked. Nice.", 8)}

    <h2>Watching</h2>
    ${list(watching, null, 'Nothing yet. Press "Watch this" on a lead to keep it here.')}
  `);
  document.querySelectorAll("[data-preset]").forEach((a) =>
    a.addEventListener("click", () => {
      state.filters.fits = a.dataset.preset === "strong" ? ["Strong"] : ["Maybe"];
      state.filters.onlyWatch = false;
      saveFilters();
    }),
  );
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
    if (f.onlyWatch && !m.watching) return false;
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
    <h1>All leads</h1>
    <div class="filters">
      <input type="search" id="q" placeholder="Search a name, town, owner, plan or parcel number" value="${esc(f.q)}">
      <select id="county"><option value="">All counties</option>${counties.map((c) => `<option ${c === f.county ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
      <select id="use"><option value="">All kinds of buildings</option>${uses.map((u) => `<option ${u === f.use ? "selected" : ""}>${esc(u)}</option>`).join("")}</select>
      <select id="sort">
        <option value="score" ${f.sort === "score" ? "selected" : ""}>Best fit first</option>
        <option value="recent" ${f.sort === "recent" ? "selected" : ""}>Most recent activity</option>
        <option value="newest" ${f.sort === "newest" ? "selected" : ""}>Newest found</option>
        <option value="next" ${f.sort === "next" ? "selected" : ""}>Next meeting date</option>
      </select>
    </div>
    <div class="filters">
      <div class="chips">${FITS.map((x) => `<button class="chip ${f.fits.includes(x) ? "on" : ""}" data-fit="${esc(x)}">${esc(x)} (${counts[x]})</button>`).join("")}</div>
      <label class="small"><input type="checkbox" id="hideNo" ${f.hideNo ? "checked" : ""}> Hide "Not for us"</label>
      <label class="small"><input type="checkbox" id="onlyWatch" ${f.onlyWatch ? "checked" : ""}> Only what I'm watching</label>
    </div>
    <div id="list"></div>
  `);
  const draw = () => {
    const arr = filtered();
    const shown = arr.slice(0, state.shown);
    document.getElementById("list").innerHTML = `
      <div class="count">${arr.length} project${arr.length === 1 ? "" : "s"}</div>
      ${arr.length ? `<div class="rows">${shown.map((p) => row(p, f.sort === "next" && p.next_date ? "Next meeting " + fmtDate(p.next_date) : null)).join("")}</div>` : `<div class="empty">Nothing matches. Try turning on more of Strong, Maybe, Long shot or Skip.</div>`}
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
  return ` · <button class="btn small-btn" data-find="${i}">Find email</button>`;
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

// ---------- Lead card ----------

function renderLead(id) {
  const p = state.byId.get(id);
  if (!p) return main(`<a class="back" href="#/board">← All leads</a><div class="empty">This project isn't in today's list. It may have been merged into another one.</div>`);
  const m = marksFor(p.id);
  const canEdit = state.me?.can_edit;
  const facts = [
    ["Work", workLabel(p.work_type)],
    ["Building", useLabel(p.building_use)],
    ["Size", sizeText(p) || p.size_text],
    ["Address", p.address],
    ["County plan #", (p.county_plan_numbers || []).join(", ")],
    ["Parcel", (p.parcel_ids || []).join(", ")],
    ["First seen", fmtDate(p.first_seen)],
    ["Last seen", fmtDate(p.last_seen)],
    ["Next meeting", fmtDate(p.next_date)],
    ["Found in", (p.sources || []).join("; ")],
  ].filter((x) => x[1]);
  const timeline = [...(p.timeline || [])].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const sel = (on) => (on ? "btn on" : "btn");
  const dis = canEdit ? "" : "disabled";

  main(`
    <a class="back" href="javascript:history.back()">← Back</a>
    <div class="lead-head">
      <div>
        <h1>${esc(p.name)}</h1>
        <div class="where">${esc(place(p))}</div>
        <div style="margin-top:6px">${markTags(p.id)}</div>
      </div>
      <div class="score ${fitClass(p.fit)}"><b>${p.score}</b><span>${esc(p.fit)}</span></div>
    </div>

    <div class="grid2">
      <div>
        <div class="panel box">
          <h3>What we know</h3>
          <dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
          ${(p.other_names || []).length ? `<p class="small muted" style="margin:10px 0 0">Also called: ${esc(p.other_names.slice(0, 6).join("; "))}</p>` : ""}
        </div>

        <div class="panel box" style="margin-top:16px">
          <h3>Who's behind it</h3>
          ${whoPanel(p)}
        </div>

        <div class="panel box" style="margin-top:16px">
          <h3>Every time it came up (newest first)</h3>
          <ul class="timeline">${timeline.map((t) => `
            <li>
              <div class="when">${esc(fmtDate(t.date) || "Date unknown")} · ${esc(STAGE_LABEL[t.stage] || "Mentioned")}</div>
              <div class="src">${esc(t.source)} · <a href="${esc(safeUrl(t.url))}" target="_blank" rel="noopener">${esc(DOC_LABEL[t.doc_type] || "Document")}</a></div>
              ${t.action ? `<div>${esc(t.action)}</div>` : ""}
              ${t.next_date && t.next_date !== t.date ? `<div class="small">Next date mentioned: <b>${esc(fmtDate(t.next_date))}</b></div>` : ""}
              ${t.quote ? `<blockquote>${esc(t.quote)}</blockquote>` : ""}
            </li>`).join("")}</ul>
        </div>
      </div>

      <div>
        <div class="panel box">
          <h3>Why it scored ${p.score}</h3>
          <ul class="reasons">${(p.reasons || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
          <p class="small muted" style="margin:10px 0 0">Strong is 60 or more. Maybe is 40 to 59. Houses are always Skip.</p>
        </div>

        <div style="margin-top:16px">${outreachPanel(p)}</div>
        <div class="actions" style="margin-top:16px">
          <div class="panel act">
            <div class="q">Did Waller already know about this?</div>
            <div class="btns">${state.me.knew_how.map((v) => `<button class="${sel(m.knew?.value === v)}" data-knew="${esc(v)}" ${dis}>${esc(v === "New to us" ? "No, new to us" : v)}</button>`).join("")}</div>
            ${m.knew ? `<p class="small muted" style="margin:6px 0 0">Answered by ${esc(m.knew.by_name)} on ${esc(fmtDate(m.knew.at))}.</p>` : ""}
          </div>

          <div class="panel act">
            <div class="q">Worth chasing?</div>
            <div class="btns">
              <button class="${m.watching ? "btn on" : "btn primary"}" id="watch" ${dis}>${m.watching ? "Watching ✓" : "Watch this"}</button>
            </div>
            <div class="small muted" style="margin:8px 0 4px">Not for us because:</div>
            <div class="btns">${state.me.not_for_us_why.map((v) => `<button class="${sel(m.not_for_us?.value === v)}" data-no="${esc(v)}" ${dis}>${esc(v)}</button>`).join("")}</div>
            ${m.not_for_us ? `<p class="small muted" style="margin:6px 0 0">Marked by ${esc(m.not_for_us.by_name)}. <a href="#" id="undoNo">Undo</a></p>` : ""}
          </div>

          <div class="panel act">
            <div class="q">Notes</div>
            ${canEdit ? `<textarea id="note" placeholder="Who you talked to, what they said, what's next"></textarea>
            <div class="btns" style="margin-top:6px"><button class="btn primary" id="addNote">Add note</button></div>` : ""}
            <ul class="notes">${m.notes.slice().reverse().map((n) => `<li><b>${esc(n.by_name)}</b> · ${esc(fmtDate(n.at))}<br>${esc(n.detail)}${canEdit ? ` <a href="#" data-del="${n.id}" class="small">remove</a>` : ""}</li>`).join("")}</ul>
          </div>
          <div class="panel act">
            <div class="q">Same job as another lead?</div>
            ${(p.merged || []).length ? `<p class="small" style="margin:0 0 6px">Joined here: ${p.merged.map((x) => `${esc(x.name)}${canEdit ? ` <a href="#" data-unmerge="${esc(x.id)}" class="small">undo</a>` : ""}`).join("; ")}</p>` : ""}
            ${canEdit ? `<input id="sameq" class="inp" placeholder="Type part of the other lead's name">
              <div id="samehits" class="btns" style="flex-direction:column;align-items:stretch"></div>` : ""}
          </div>
          <div class="err" id="err"></div>
        </div>
      </div>
    </div>
  `);

  const err = document.getElementById("err");
  wireOutreach(p, () => renderLead(p.id));
  const send = async (path, body) => {
    err.textContent = "";
    try {
      const { marks } = await api(path, body);
      const mine = new Set(p.keys || [p.id]);
      mine.add(p.id);
      const changed = new Set(marks.map((r) => r.project_id));
      setMarks([...state.marksRaw.filter((r) => !mine.has(r.project_id) && !changed.has(r.project_id)), ...marks]);
      renderLead(p.id);
    } catch (e) {
      err.textContent = e.message;
    }
  };
  const remove = (mark) => mark && send("/api/marks/remove", { id: mark.id });
  const also_ids = (p.keys || []).filter((k) => k !== p.id);

  document.querySelectorAll("[data-find]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!b.dataset.sure) {
        b.dataset.sure = "1";
        b.textContent = "Spend 1 Apollo credit?";
        b.classList.add("primary");
        return;
      }
      const r = researchFor(p);
      const x = r.people[Number(b.dataset.find)];
      b.disabled = true;
      b.textContent = "Looking…";
      err.textContent = "";
      try {
        const { lookup } = await api("/api/lookup", { project_id: p.id, name: x.name, organization: x.organization || r.owner?.name || "", domain: personDomain(r, x) || "" });
        state.lookups = [...state.lookups.filter((l) => l.key !== lookup.key), lookup];
        renderLead(p.id);
      } catch (e) {
        err.textContent = e.message;
        b.disabled = false;
        b.textContent = "Find email";
        delete b.dataset.sure;
      }
    }),
  );
  const sameq = document.getElementById("sameq");
  if (sameq) {
    sameq.addEventListener("input", () => {
      const q = sameq.value.trim().toLowerCase();
      const hits = q.length < 3 ? [] : state.projects
        .filter((x) => x.id !== p.id && [x.name, ...(x.other_names || [])].join(" ").toLowerCase().includes(q))
        .sort((a, b) => (b.county === p.county) - (a.county === p.county) || b.score - a.score)
        .slice(0, 6);
      const box = document.getElementById("samehits");
      box.innerHTML = hits.map((x) => `<button class="btn" data-same="${esc(x.id)}" style="text-align:left">${esc(x.name)} <span class="small muted">· ${esc(place(x))} · ${esc(x.fit)}</span></button>`).join("");
      box.querySelectorAll("[data-same]").forEach((b) =>
        b.addEventListener("click", () => {
          if (!b.dataset.sure) { b.dataset.sure = "1"; b.classList.add("primary"); b.insertAdjacentText("afterbegin", "Join? "); return; }
          send("/api/marks", { project_id: p.id, also_ids, kind: "same_as", value: b.dataset.same });
        }),
      );
    });
  }
  document.querySelectorAll("[data-unmerge]").forEach((a) =>
    a.addEventListener("click", async (e) => {
      e.preventDefault();
      const other = state.rawProjects.find((x) => x.id === a.dataset.unmerge);
      const otherKeys = new Set([other.id, ...(other.keys || [])]);
      const links = state.marksRaw.filter((r) => r.kind === "same_as" && (otherKeys.has(r.project_id) || otherKeys.has(r.value)));
      for (const r of links) await api("/api/marks/remove", { id: r.id }).catch(() => null);
      setMarks(state.marksRaw.filter((r) => !links.includes(r)));
      renderLead(p.id);
    }),
  );
  document.querySelectorAll("[data-knew]").forEach((b) =>
    b.addEventListener("click", () => (m.knew?.value === b.dataset.knew ? remove(m.knew) : send("/api/marks", { project_id: p.id, also_ids, kind: "knew", value: b.dataset.knew }))),
  );
  document.querySelectorAll("[data-no]").forEach((b) =>
    b.addEventListener("click", () => (m.not_for_us?.value === b.dataset.no ? remove(m.not_for_us) : send("/api/marks", { project_id: p.id, also_ids, kind: "not_for_us", value: b.dataset.no }))),
  );
  document.getElementById("undoNo")?.addEventListener("click", (e) => { e.preventDefault(); remove(m.not_for_us); });
  document.getElementById("watch")?.addEventListener("click", () => (m.watching ? remove(m.watching) : send("/api/marks", { project_id: p.id, also_ids, kind: "watching" })));
  document.getElementById("addNote")?.addEventListener("click", () => {
    const text = document.getElementById("note").value.trim();
    if (text) send("/api/marks", { project_id: p.id, kind: "note", detail: text });
  });
  document.querySelectorAll("[data-del]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      remove(m.notes.find((n) => n.id === Number(a.dataset.del)));
    }),
  );
}


// ---------- Outreach ----------

const OUTCOME_LABEL = {
  talked: "Talked to them", left_voicemail: "Left a voicemail", no_answer: "No answer", replied_interested: "Replied: interested",
  replied_not_now: "Replied: not now", wrong_person: "Wrong person", not_interested: "Not interested", meeting_set: "Meeting set",
  letter_mailed: "Letter mailed", went_to_meeting: "Went to the public meeting", bid_invite: "Invited to bid", bid_submitted: "Bid submitted",
  won: "Won the job", lost: "Lost the job",
};
const EVENT_LABEL = { ...OUTCOME_LABEL, approved: "Plan approved", email_sent: "First email sent", follow_up_sent: "Follow-up sent", skipped: "Skipped", stopped: "Plan stopped" };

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

function planHtml(pl, p) {
  const c = pl.contact;
  const d = pl.draft;
  const editable = pl.status === "draft" && state.me.can_edit;
  const ta = (id, v, rows = 7) => (editable ? `<textarea id="${id}" rows="${rows}">${esc(v)}</textarea>` : `<pre class="msg">${esc(v)}</pre>`);
  const inp = (id, v) => (editable ? `<input id="${id}" class="inp" value="${esc(v)}">` : `<b>${esc(v)}</b>`);
  const plays = ["email", "call", "letter", "meeting"];
  const can = { email: !!c.email, call: !!c.phone, letter: !!c.address, meeting: !!p.next_date };
  const playLabel = { email: "Email", call: "Call", letter: "Mailed letter", meeting: `Go to the ${p.next_date ? fmtDate(p.next_date) : "next"} meeting` };
  const events = state.out.events.filter((e) => e.plan_id === pl.id);
  const msgs = state.out.messages.filter((m) => m.plan_id === pl.id);
  return `<div class="panel box plan" data-plan="${pl.id}">
    <div class="plan-head"><div><b>${esc(c.name)}</b>${c.title ? ", " + esc(c.title) : ""}${c.organization ? ", " + esc(c.organization) : ""}
      <div class="small muted">${[c.email, c.phone, c.address].filter(Boolean).map(esc).join(" · ") || "No email, phone or address yet"}</div></div>
      <span class="tag ${pl.status === "active" ? "watch" : pl.status === "draft" ? "" : "no"}">${esc({ draft: "Draft: needs approval", active: "Approved", done: "Done", stopped: "Stopped" }[pl.status] || pl.status)}</span></div>
    <p class="small" style="margin:8px 0"><b>Why:</b> ${esc(d.angle)}</p>
    <div class="small muted">Plays</div>
    <div class="btns" style="margin:4px 0 10px">${plays.map((k) => `<label class="small play"><input type="checkbox" data-play="${k}" ${pl.plays.includes(k) ? "checked" : ""} ${!editable || !can[k] ? "disabled" : ""}> ${esc(playLabel[k])}${can[k] ? "" : " (missing)"}</label>`).join("")}</div>
    <details ${pl.status === "draft" ? "open" : ""}><summary>First email</summary>${inp("subj-" + pl.id, d.email.subject)}${ta("body-" + pl.id, d.email.body)}</details>
    <details><summary>Follow-up, a week later if no answer</summary>${inp("fsubj-" + pl.id, d.follow_up.subject)}${ta("fbody-" + pl.id, d.follow_up.body, 5)}</details>
    <details><summary>Call card</summary>
      <p><b>Open with:</b> ${esc(d.call.opener)}</p>
      <p class="small"><b>If they have a minute:</b></p><ul class="who-list">${d.call.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <p class="small"><b>Ask:</b></p><ul class="who-list">${d.call.questions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <p class="small"><b>Voicemail:</b> ${esc(d.call.voicemail)}</p>
      <p class="small"><b>If someone else answers:</b> ${esc(d.call.gatekeeper)}</p></details>
    <details><summary>Letter</summary>${ta("letter-" + pl.id, d.letter.body, 9)}${pl.status !== "draft" ? `<p><a href="#/letter/${pl.id}" target="_blank">Open the letter to print</a></p>` : ""}</details>
    ${editable ? `<div class="btns" style="margin-top:10px"><button class="btn" data-save="${pl.id}">Save edits</button><button class="btn primary" data-approve="${pl.id}">Approve this plan</button><button class="btn" data-stop="${pl.id}">Discard</button></div>
      <p class="small muted" style="margin:6px 0 0">Approving puts the first email in the Outreach list for one tap, adds the call and letter to the to-do list, and sends the follow-up a week later only if nobody answers.</p>` : ""}
    ${pl.status === "active" && state.me.can_edit ? `<div class="btns" style="margin-top:10px;align-items:center">
        <select id="oc-${pl.id}" class="inp" style="width:auto">${Object.entries(OUTCOME_LABEL).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select>
        <input id="ocn-${pl.id}" class="inp" style="flex:1;min-width:160px" placeholder="Note (optional)">
        <button class="btn primary" data-outcome="${pl.id}">Log result</button><button class="btn" data-stop="${pl.id}">Stop plan</button></div>` : ""}
    ${msgs.length || events.length ? `<ul class="notes">${[...msgs.filter((m) => m.status === "scheduled").map((m) => `<li>Follow-up scheduled for ${esc(fmtDate(m.due_at))}</li>`), ...events.map((e) => `<li><b>${esc(EVENT_LABEL[e.kind] || e.kind)}</b> · ${esc(e.by_name)} · ${esc(fmtDate(e.at))}${e.detail ? `<br><span class="small">${esc(e.detail)}</span>` : ""}</li>`)].join("")}</ul>` : ""}
  </div>`;
}

function outreachPanel(p) {
  const plans = plansFor(p);
  const contacts = contactsFor(p);
  const r = researchFor(p);
  const taken = new Set(plans.filter((x) => x.status !== "stopped").map((x) => x.contact.name.toLowerCase()));
  const pick = contacts.filter((c) => !taken.has(c.name.toLowerCase()));
  const warn = r?.builder_already_chosen ? `<p class="err">A page says a builder is already picked. Check before reaching out.</p>` : "";
  const est = `about ${Math.max(1, Math.round((state.out.draft_estimate_usd || 0.03) * 100))}¢`;
  return `<div class="panel box">
    <h3>Reach out</h3>${warn}
    ${plans.map((pl) => planHtml(pl, p)).join("")}
    ${state.me.can_edit && pick.length ? `<div class="small muted" style="margin:8px 0 4px">Write outreach to:</div>
      <div class="btns">${pick.slice(0, 8).map((c, i) => `<button class="btn" data-write="${i}">${esc(c.name)}${c.email ? " ✉" : ""}${c.phone ? " ☎" : ""}</button>`).join("")}</div>
      <p class="small muted" style="margin:6px 0 0">Claude writes the email, follow-up, call card and letter (${est} each). Nothing is sent until someone approves it.</p>` : ""}
    ${!pick.length && !plans.length ? `<p class="small muted" style="margin:0">No contacts yet. They'll show up here once research or the plan drawings name someone.</p>` : ""}
  </div>`;
}

function wireOutreach(p, rerender) {
  const err = document.getElementById("err");
  const run = async (path, body, btn) => {
    err.textContent = "";
    if (btn) { btn.disabled = true; btn.textContent = "Working…"; }
    try {
      setOut(await api(path, body));
      rerender();
    } catch (e) {
      err.textContent = e.message;
      if (btn) btn.disabled = false;
    }
  };
  const contacts = contactsFor(p).filter((c) => !new Set(plansFor(p).filter((x) => x.status !== "stopped").map((x) => x.contact.name.toLowerCase())).has(c.name.toLowerCase()));
  document.querySelectorAll("[data-write]").forEach((b) =>
    b.addEventListener("click", () => {
      if (!b.dataset.sure) {
        b.dataset.sure = "1";
        b.classList.add("primary");
        b.textContent = `Write to ${contacts[Number(b.dataset.write)].name}? (${Math.max(1, Math.round((state.out.draft_estimate_usd || 0.03) * 100))}¢)`;
        return;
      }
      run("/api/outreach/draft", { project_id: p.id, contact: contacts[Number(b.dataset.write)] }, b);
    }),
  );
  const edits = (id) => {
    const v = (k) => document.getElementById(k + id)?.value;
    const plays = [...document.querySelectorAll(`[data-plan="${id}"] [data-play]`)].filter((x) => x.checked).map((x) => x.dataset.play);
    return { plan_id: Number(id), plays, draft: { email: { subject: v("subj-"), body: v("body-") }, follow_up: { subject: v("fsubj-"), body: v("fbody-") }, letter: { body: v("letter-") } } };
  };
  document.querySelectorAll("[data-save]").forEach((b) => b.addEventListener("click", () => run("/api/outreach/edit", edits(b.dataset.save), b)));
  document.querySelectorAll("[data-approve]").forEach((b) =>
    b.addEventListener("click", async () => {
      err.textContent = "";
      b.disabled = true;
      try {
        await api("/api/outreach/edit", edits(b.dataset.approve));
        setOut(await api("/api/outreach/approve", { plan_id: Number(b.dataset.approve) }));
        rerender();
      } catch (e) {
        err.textContent = e.message;
        b.disabled = false;
      }
    }),
  );
  document.querySelectorAll("[data-stop]").forEach((b) => b.addEventListener("click", () => run("/api/outreach/stop", { plan_id: Number(b.dataset.stop) }, b)));
  document.querySelectorAll("[data-outcome]").forEach((b) =>
    b.addEventListener("click", () => run("/api/outreach/outcome", { plan_id: Number(b.dataset.outcome), kind: document.getElementById("oc-" + b.dataset.outcome).value, note: document.getElementById("ocn-" + b.dataset.outcome).value }, b)),
  );
}

function mailto(m) {
  return `mailto:${encodeURIComponent(m.to_email)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
}

function renderOutreach() {
  const proj = (id) => state.byId.get(state.keyIndex.get(id) || id);
  const waiting = state.out.messages.filter((m) => m.status === "waiting");
  const active = state.out.plans.filter((x) => x.status === "active");
  const calls = active.filter((x) => x.plays.includes("call") && !state.out.events.some((e) => e.plan_id === x.id && ["talked", "not_interested", "wrong_person", "meeting_set", "replied_interested"].includes(e.kind)));
  const letters = active.filter((x) => x.plays.includes("letter") && !state.out.events.some((e) => e.plan_id === x.id && e.kind === "letter_mailed"));
  const meetings = active.filter((x) => x.plays.includes("meeting") && proj(x.project_id)?.next_date >= todayStr() && !state.out.events.some((e) => e.plan_id === x.id && e.kind === "went_to_meeting"));
  const drafts = state.out.plans.filter((x) => x.status === "draft");
  const lead = (x) => { const p = proj(x.project_id); return p ? `<a href="#/p/${esc(p.id)}">${esc(p.name)}</a>` : "a lead"; };
  const empty = (t) => `<div class="empty">${t}</div>`;
  main(`
    <h1>Outreach</h1>
    <p class="small muted">${state.out.mailbox_connected ? `Emails go out from ${esc(state.out.mailbox.email)}. Replies are read every hour${state.out.settings.auto_first_emails === "on" ? ", and approved emails send on their own on weekdays, 8 to 5 Eastern" : ""}.` : "Waller's mailbox isn't connected yet, so <b>Send</b> opens the email in your own mail app, ready to go. Press <b>I sent it</b> after, so the follow-up gets scheduled."}</p>

    ${(() => {
      const open = (state.out.replies || []).filter((r) => r.status === "new");
      if (!state.out.mailbox_connected && !open.length) return "";
      const KIND = { interested: "Interested", not_now: "Not now", wrong_person: "Pointed to someone else", not_interested: "Not interested", out_of_office: "Out of office", bounce: "Bounced", other: "Other" };
      return `<h2>Replies to answer (${open.length})</h2>
        ${state.out.mailbox_connected && state.me.can_edit ? `<p><button class="btn" id="syncNow">Check for replies now</button></p>` : ""}
        ${open.length ? open.map((r) => `<div class="panel box" style="margin-bottom:8px">
          <div class="small muted">${esc(KIND[r.kind] || r.kind)} · ${esc(r.from_addr)} · ${esc(fmtDate(r.date))} · ${lead(r)}</div>
          <p style="margin:6px 0"><b>${esc(r.summary)}</b>${r.refer_to ? `<br>Talk to: ${esc(r.refer_to)}` : ""}${r.when_text ? `<br>When: ${esc(r.when_text)}` : ""}</p>
          <pre class="msg">${esc(r.text)}</pre>
          ${state.me.can_edit ? (r.answer
            ? `<textarea id="ans-${r.id}" rows="6">${esc(r.answer)}</textarea><div class="btns"><button class="btn primary" data-sendans="${r.id}">Send this answer</button><button class="btn" data-handled="${r.id}">Handled another way</button></div>`
            : `<div class="btns"><button class="btn primary" data-draftans="${r.id}">Draft an answer (about ${Math.max(1, Math.round((state.out.answer_estimate_usd || 0.02) * 100))}¢)</button><button class="btn" data-handled="${r.id}">Handled another way</button></div>`) : ""}
        </div>`).join("") : empty("No replies waiting.")}`;
    })()}

    <h2>Emails waiting for your tap (${waiting.length})</h2>
    ${waiting.length ? waiting.map((m) => `<div class="panel box" style="margin-bottom:8px">
        <div class="small muted">${m.kind === "first" ? "First email" : "Follow-up"} for ${lead(m)} · to ${esc(m.to_email)}</div>
        <b>${esc(m.subject)}</b><pre class="msg">${esc(m.body)}</pre>
        ${m.error ? `<p class="err">Outlook didn't send it: ${esc(m.error)}</p>` : ""}
        ${state.me.can_edit ? (state.out.mailbox_connected
          ? `<div class="btns"><button class="btn primary" data-sendnow="${m.id}">Send from ${esc(state.out.mailbox.email)}</button><button class="btn" data-skipm="${m.id}">Skip</button></div>`
          : `<div class="btns"><a class="btn primary" href="${esc(mailto(m))}" data-open="${m.id}">Send</a><button class="btn" data-sent="${m.id}">I sent it</button><button class="btn" data-skipm="${m.id}">Skip</button></div>`) : ""}
      </div>`).join("") : empty("Nothing waiting. Approve a plan on a lead to add one.")}

    <h2>Calls to make (${calls.length})</h2>
    ${calls.length ? calls.map((x) => `<div class="panel box" style="margin-bottom:8px"><b>${esc(x.contact.name)}</b> · <a href="tel:${esc(String(x.contact.phone).replace(/[^\d+]/g, ""))}">${esc(x.contact.phone)}</a> · ${lead(x)}
        <p style="margin:6px 0"><b>Open with:</b> ${esc(x.draft.call.opener)}</p><p class="small" style="margin:0"><b>Voicemail:</b> ${esc(x.draft.call.voicemail)}</p>
        <p class="small muted" style="margin:6px 0 0">Log what happened on the lead's page.</p></div>`).join("") : empty("No calls waiting.")}

    <h2>Letters to mail (${letters.length})</h2>
    ${letters.length ? letters.map((x) => `<div class="panel box" style="margin-bottom:8px"><b>${esc(x.contact.name)}</b> · ${esc(x.contact.address)} · ${lead(x)} · <a href="#/letter/${x.id}" target="_blank">Print the letter</a></div>`).join("") : empty("No letters waiting.")}

    <h2>Public meetings to attend (${meetings.length})</h2>
    ${meetings.length ? meetings.map((x) => `<div class="panel box" style="margin-bottom:8px">${lead(x)} · <b>${esc(fmtDate(proj(x.project_id)?.next_date))}</b> · introduce Waller to ${esc(x.contact.name)}</div>`).join("") : empty("No meetings on the list.")}

    <h2>Drafts waiting for approval (${drafts.length})</h2>
    ${drafts.length ? drafts.map((x) => `<div class="panel box" style="margin-bottom:8px">${lead(x)} · ${esc(x.contact.name)} · by ${esc(x.created_by)}</div>`).join("") : empty("No drafts.")}

    <h2>Recent activity</h2>
    ${state.out.events.length ? `<ul class="notes">${state.out.events.slice(0, 30).map((e) => `<li><b>${esc(EVENT_LABEL[e.kind] || e.kind)}</b> · ${lead(e)} · ${esc(e.by_name)} · ${esc(fmtDate(e.at))}${e.detail ? `<br><span class="small">${esc(e.detail)}</span>` : ""}</li>`).join("")}</ul>` : empty("Nothing yet.")}
    <div class="err" id="err"></div>
  `);
  const err = document.getElementById("err");
  const run = async (path, body) => {
    try {
      setOut(await api(path, body));
      renderOutreach();
    } catch (e) {
      err.textContent = e.message;
    }
  };
  document.querySelectorAll("[data-sent]").forEach((b) => b.addEventListener("click", () => run("/api/outreach/sent", { message_id: Number(b.dataset.sent) })));
  const busy = (b, f) => async () => { b.disabled = true; b.textContent = "Working…"; await f(); };
  document.querySelectorAll("[data-sendnow]").forEach((b) => b.addEventListener("click", busy(b, () => run("/api/outreach/send", { message_id: Number(b.dataset.sendnow) }))));
  document.querySelectorAll("[data-draftans]").forEach((b) => b.addEventListener("click", busy(b, () => run("/api/outreach/answer", { reply_id: Number(b.dataset.draftans) }))));
  document.querySelectorAll("[data-sendans]").forEach((b) => b.addEventListener("click", busy(b, () => run("/api/outreach/answer/send", { reply_id: Number(b.dataset.sendans), body: document.getElementById("ans-" + b.dataset.sendans).value }))));
  document.querySelectorAll("[data-handled]").forEach((b) => b.addEventListener("click", () => run("/api/outreach/reply/done", { reply_id: Number(b.dataset.handled) })));
  const sync = document.getElementById("syncNow");
  if (sync) sync.addEventListener("click", busy(sync, () => run("/api/outreach/sync", {})));
  document.querySelectorAll("[data-skipm]").forEach((b) => b.addEventListener("click", () => run("/api/outreach/skip", { message_id: Number(b.dataset.skipm) })));
}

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
      ${f("weekly_to", "Weekly summary goes to (Monday 7 a.m., once Outlook is connected)", "name@wallercorporation.com")}
      <div class="btns"><button class="btn primary" id="saveSettings">Save</button><button class="btn" id="previewWeekly">Preview the weekly email</button><span class="small muted" id="savedNote"></span></div>
      <pre class="msg" id="weeklyPreview" style="display:none"></pre>
    </div>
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
    <h1>Scorecard</h1>
    <p class="muted">${week ? `Week ${week} of Mr. Waller's 13-week test (${fmtDate(TEST_START)} to ${fmtDate(TEST_END)}).` : `Mr. Waller's 13-week test runs ${fmtDate(TEST_START)} to ${fmtDate(TEST_END)}. Until then these numbers are a warm-up.`} At the end he decides, with these numbers, whether it works better alongside ConstructConnect and the Builders Exchange.</p>

    <h2>1. Does it find jobs Waller wouldn't have heard about?</h2>
    <div class="cards3">
      <div class="panel stat"><b>${live.length}</b><span>Strong and Maybe leads right now</span></div>
      <div class="panel stat"><b>${knew.length}</b><span>Checked: "Did Waller already know?"</span></div>
      <div class="panel stat"><b>${newToUs}</b><span>New to Waller${knew.length ? ` (${Math.round((100 * newToUs) / knew.length)}%)` : ""}</span></div>
      <div class="panel stat"><b>${withContacts}</b><span>Leads with someone to contact</span></div>
    </div>
    ${Object.keys(how).length ? `<p class="small">Already known from: ${Object.entries(how).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} ${v}`).join(" · ")}</p>` : `<p class="small muted">Answer "Did Waller already know?" on each Strong lead to fill this in.</p>`}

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
      row("Outreach plans approved", count("approved"), count("approved", 7)),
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
  `);
}

// ---------- How it works ----------

function renderHelp() {
  main(`<div class="help">
    <h1>How it works</h1>
    <p>Every morning, this app reads the public agendas, minutes and notices from planning commissions, township boards and county offices in Washington, Allegheny, Butler, Beaver, Lawrence and Greene counties in Pennsylvania, and Ohio and Monongalia counties in West Virginia. Projects show up there months before they're put out to bid.</p>
    <p>An AI reads each document and pulls out the projects. When the same project shows up in more than one place, like a township agenda and then a county review, they're joined into one lead with a timeline.</p>
    <h2>The score</h2>
    <ul>
      <li><b>Strong (60 or more):</b> the kind of job Waller does well. Churches, schools, nonprofits and offices score highest, and new buildings and additions score more than paperwork.</li>
      <li><b>Maybe (40 to 59):</b> worth a look.</li>
      <li><b>Long shot:</b> kept on the list in case, but ranked low. Chains, utility work, public bids and jobs that already have a builder land here.</li>
      <li><b>Skip:</b> single-family houses only.</li>
    </ul>
    <p>Every lead shows exactly why it got its score.</p>
    <h2>The buttons on each lead</h2>
    <ul>
      <li><b>Did Waller already know about this?</b> This is the most important button. If we keep finding jobs Waller hadn't heard of yet, the app is earning its keep.</li>
      <li><b>Watch this</b> puts it on the Today page.</li>
      <li><b>Not for us</b> hides it and says why, so the scoring can learn what to rank lower.</li>
      <li><b>Notes</b> are shared with everyone who has a login.</li>
    </ul>
    <h2>Coming next</h2>
    <p>Finding the owner and architect for each lead, suggested calls, emails and letters, and a weekly summary email.</p>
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
  document.getElementById("saveSettings")?.addEventListener("click", async () => {
    const body = {};
    document.querySelectorAll("[data-set]").forEach((x) => (body[x.dataset.set] = x.value));
    try {
      const { settings } = await api("/api/settings", body);
      state.out.settings = settings;
      document.getElementById("savedNote").textContent = "Saved.";
    } catch (e) {
      document.getElementById("savedNote").textContent = e.message;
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
  const tab = h.startsWith("#/board") ? "board" : h.startsWith("#/help") ? "help" : h.startsWith("#/p/") ? "board" : h.startsWith("#/outreach") || h.startsWith("#/letter/") ? "outreach" : h.startsWith("#/scorecard") ? "scorecard" : "today";
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === tab));
  if (h.startsWith("#/p/")) renderLead(decodeURIComponent(h.slice(4)));
  else if (h.startsWith("#/letter/")) renderLetter(h.slice(9));
  else if (tab === "outreach") renderOutreach();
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
    document.getElementById("who").textContent = `${me.name} · ${me.role === "owner" ? "Owner" : me.role === "member" ? "Member" : "Viewer"}`;
    await loadOutreach();
    window.addEventListener("hashchange", route);
    route();
  } catch (e) {
    main(`<div class="empty">Couldn't load the leads: ${esc(e.message)}. Try reloading the page.</div>`);
  }
}

start();
