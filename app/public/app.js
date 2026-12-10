// Waller Leads front end: Today, All leads, and the lead card. Plain JavaScript, no build step.

const state = {
  me: null,
  projects: [],
  byId: new Map(),
  meta: null,
  lookups: [], // Apollo lookups already paid for
  apolloReady: false,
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

function setMarks(rows) {
  state.marksRaw = rows;
  state.marks.clear();
  for (const r of rows) {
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
          <div class="err" id="err"></div>
        </div>
      </div>
    </div>
  `);

  const err = document.getElementById("err");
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
    <p class="small muted">Signed in as ${esc(state.me.email)} (${esc(state.me.role)}).</p>
  </div>`);
}

// ---------- Shell ----------

function main(html) {
  document.getElementById("main").innerHTML = html;
}

function route() {
  const h = location.hash || "#/";
  const tab = h.startsWith("#/board") ? "board" : h.startsWith("#/help") ? "help" : h.startsWith("#/p/") ? "board" : "today";
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === tab));
  if (h.startsWith("#/p/")) renderLead(decodeURIComponent(h.slice(4)));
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
    state.projects = Array.isArray(projects) ? projects : projects.projects || [];
    state.byId = new Map(state.projects.map((p) => [p.id, p]));
    state.meta = meta;
    for (const p of state.projects) for (const k of [p.id, ...(p.keys || [])]) state.keyIndex.set(k, p.id);
    setMarks(marks.marks);
    document.getElementById("who").textContent = `${me.name} · ${me.role === "owner" ? "Owner" : me.role === "member" ? "Member" : "Viewer"}`;
    window.addEventListener("hashchange", route);
    route();
  } catch (e) {
    main(`<div class="empty">Couldn't load the leads: ${esc(e.message)}. Try reloading the page.</div>`);
  }
}

start();
