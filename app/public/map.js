// "Where we look": a map of every county in Waller's range and every town the app reads, shaded by how closely each
// one is watched. Loaded only when someone opens the page.
//
// It draws from two files, so nobody redraws it by hand:
//   /geo/territory.json   the outlines, from the Census Bureau (scripts/geo.mjs builds it)
//   /data/coverage.json   which sources cover which place and how each did on its last run (scripts/coverage.mjs)
// Leads are counted in the page, from the same list the Leads tab shows.
import { matchTowns } from "/places.js";

const STATE_NAME = { PA: "Pennsylvania", OH: "Ohio", WV: "West Virginia" };
// How closely a place is watched, closest first. The numbers match WATCH in scripts/coverage.mjs.
const LEVELS = [
  { watch: 3, label: "Town read directly" },
  { watch: 2, label: "County plan list" },
  { watch: 1, label: "News or state list" },
  { watch: 0, label: "Not watched yet" },
];
const levelLabel = (w) => LEVELS.find((l) => l.watch === w).label;
const WIDTH = 1000; // the whole area is this many units wide; every shape is drawn in the same units
const ASPECT = 0.8; // the map panel's width divided by its height: a little taller than wide, like the watched area
const GOOD = new Set(["Strong", "Maybe"]);

let ctx = null; // helpers and data handed over by app.js
let geo = null; // decoded once: counties, towns, the state lines, the outer edge
let cov = null; // /data/coverage.json
let sources = new Map(); // source id -> its row in coverage.json
let leads = null; // the leads found in each county and town
let leadsOf = null; // the list of leads those were counted from
let view = { county: null, town: null, all: false };
let box = null; // the part of the map on screen now, in map units
let tween = 0;

// ---------- Loading and decoding ----------

async function load() {
  const [coverage, topo] = await Promise.all([
    fetch("/data/coverage.json").then((r) => (r.ok ? r.json() : { error: `coverage.json: ${r.status}` })),
    fetch("/geo/territory.json").then((r) => (r.ok ? r.json() : null)),
  ]);
  if (!topo) throw new Error("The map's outlines didn't load.");
  if (coverage.error) throw new Error(coverage.error);
  cov = coverage;
  geo = decode(topo);
  const info = new Map(cov.counties.map((c) => [c.id, c]));
  for (const shape of geo.counties.values()) {
    shape.info = info.get(shape.id) || { id: shape.id, name: shape.name, st: shape.st, miles: null, leads: false, news: false, watch: 0, sources: [], state_sources: [], towns: 0 };
  }
  sources = new Map(cov.sources.map((s) => [s.id, s]));
}

/** Turns the compact outline file into shapes ready to draw. */
function decode(topo) {
  const [kx, ky] = topo.transform.scale;
  const [dx, dy] = topo.transform.translate;
  const lonlat = topo.arcs.map((arc) => {
    let x = 0, y = 0;
    return arc.map(([a, b]) => [(x += a) * kx + dx, (y += b) * ky + dy]);
  });
  let lon0 = Infinity, lon1 = -Infinity, lat0 = Infinity, lat1 = -Infinity;
  for (const arc of lonlat) for (const [lon, lat] of arc) {
    if (lon < lon0) lon0 = lon;
    if (lon > lon1) lon1 = lon;
    if (lat < lat0) lat0 = lat;
    if (lat > lat1) lat1 = lat;
  }
  // A plain map projection that keeps shapes true at this latitude: fine for an area a few hundred miles across.
  const squeeze = Math.cos((((lat0 + lat1) / 2) * Math.PI) / 180);
  const scale = WIDTH / ((lon1 - lon0) * squeeze);
  const project = (lon, lat) => [(lon - lon0) * squeeze * scale, (lat1 - lat) * scale];
  const arcs = lonlat.map((arc) => arc.map(([lon, lat]) => project(lon, lat)));
  const arcPath = (i) => "M" + arcs[i].map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L");

  const ring = (indexes) => {
    const pts = [];
    for (const i of indexes) {
      const arc = i < 0 ? arcs[~i].slice().reverse() : arcs[i];
      for (let k = pts.length ? 1 : 0; k < arc.length; k++) pts.push(arc[k]);
    }
    return pts;
  };
  const shapeOf = (g, layer) => {
    const polys = g.type === "Polygon" ? [g.arcs] : g.arcs;
    let d = "";
    const bbox = [Infinity, Infinity, -Infinity, -Infinity];
    const rings = [];
    for (const poly of polys) for (const indexes of poly) {
      const pts = ring(indexes);
      rings.push(pts);
      d += "M" + pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L") + "Z";
      for (const [x, y] of pts) {
        if (x < bbox[0]) bbox[0] = x;
        if (y < bbox[1]) bbox[1] = y;
        if (x > bbox[2]) bbox[2] = x;
        if (y > bbox[3]) bbox[3] = y;
      }
    }
    return { id: g.id, layer, name: g.properties.name, kind: g.properties.kind || "", st: g.properties.st || "", county: g.properties.c || null, d, bbox, rings };
  };

  const counties = new Map();
  const use = new Map(); // arc -> the counties that share it
  for (const g of topo.objects.counties.geometries) {
    const s = shapeOf(g, "county");
    s.towns = [];
    counties.set(s.id, s);
    const polys = g.type === "Polygon" ? [g.arcs] : g.arcs;
    for (const poly of polys) for (const indexes of poly) for (const i of indexes) {
      const k = i < 0 ? ~i : i;
      if (!use.has(k)) use.set(k, []);
      use.get(k).push(s.st);
    }
  }
  const towns = new Map();
  for (const layer of ["towns", "places"]) {
    for (const g of topo.objects[layer].geometries) {
      const s = shapeOf(g, layer === "towns" ? "town" : "place");
      towns.set(s.id, s);
      counties.get(s.county)?.towns.push(s);
    }
  }
  for (const c of counties.values()) c.towns.sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
  // Lines between two states, and the outer edge of Waller's range.
  let stateLines = "", edge = "";
  for (const [k, sts] of use) {
    if (sts.length === 1) edge += arcPath(k);
    else if (new Set(sts).size > 1) stateLines += arcPath(k);
  }
  const height = (lat1 - lat0) * scale;
  return { counties, towns, stateLines, edge, project, bbox: [0, 0, WIDTH, height], year: topo.meta?.year };
}

/** Good spots for a label or a mark, best first: points inside the shape, the ones farthest from its edges first. */
function spots(shape) {
  if (shape.spots) return shape.spots;
  const [x0, y0, x1, y1] = shape.bbox;
  const inside = (x, y) => {
    let hit = false;
    for (const pts of shape.rings) {
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
      }
    }
    return hit;
  };
  const found = [];
  const N = 14;
  for (let a = 1; a < N; a++) for (let b = 1; b < N; b++) {
    const x = x0 + ((x1 - x0) * a) / N, y = y0 + ((y1 - y0) * b) / N;
    if (!inside(x, y)) continue;
    let d = Infinity;
    for (const pts of shape.rings) for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[j], [bx, by] = pts[i];
      const len = (bx - ax) ** 2 + (by - ay) ** 2;
      const k = len ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len)) : 0;
      const q = (ax + k * (bx - ax) - x) ** 2 + (ay + k * (by - ay) - y) ** 2;
      if (q < d) d = q;
    }
    found.push([x, y, d]);
  }
  found.sort((p, q) => q[2] - p[2]);
  if (!found.length) found.push([(x0 + x1) / 2, (y0 + y1) / 2, 0]);
  return (shape.spots = found);
}
const anchor = (shape) => spots(shape)[0];

// ---------- What the numbers say ----------

function countLeads() {
  const byCounty = new Map(), byTown = new Map();
  const countyByName = new Map([...geo.counties.values()].map((c) => [`${c.name}|${c.st}`, c]));
  const add = (map, id, p) => {
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(p);
  };
  for (const p of ctx.state.projects) {
    if (p.manual) continue; // leads added by hand didn't come from watching a place
    const c = countyByName.get(`${p.county}|${p.state}`);
    if (!c) continue;
    add(byCounty, c.id, p);
    if (p.municipality) for (const id of matchTowns(p.municipality, c.towns)) add(byTown, id, p);
  }
  const sort = (m) => { for (const arr of m.values()) arr.sort((a, b) => b.score - a.score); return m; };
  return { byCounty: sort(byCounty), byTown: sort(byTown) };
}

const townWatch = (t) => (cov.towns[t.id] ? 3 : geo.counties.get(t.county).info.watch);
const broken = (ids) => ids.map((id) => sources.get(id)).filter((s) => s && s.status === "broken");
const kindWord = (t) => (t.kind ? t.kind[0].toUpperCase() + t.kind.slice(1) : "");
/** "Cecil Township", "City of Pittsburgh": the way people say it. */
const townName = (t) => (t.kind === "city" ? `City of ${t.name}` : `${t.name} ${kindWord(t)}`.trim());
const countyName = (c) => `${c.name} County, ${c.st}`;
const plural = (n, one, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// ---------- The page ----------

/** `countyId` is a county's id, "all" for Waller's whole range, or nothing for the part the app watches. */
export async function renderMap(context, countyId, townId) {
  ctx = context;
  const { esc, main, state } = ctx;
  if (!geo) {
    try {
      await load();
    } catch (err) {
      main(`<a class="back" href="#/help">← Settings and help</a><h1>Where we look</h1>
        <div class="empty">The map couldn't be drawn this time. Everything else in the app works as usual.${state.me.role === "owner" ? `<br><span class="small">${esc(err.message)}</span>` : ""}</div>`);
      return;
    }
  }
  if (leadsOf !== state.projects) {
    leads = countLeads();
    leadsOf = state.projects;
  }
  view = { county: geo.counties.has(countyId) ? countyId : null, town: null, all: countyId === "all" };
  if (view.county && geo.towns.get(townId)?.county === view.county) view.town = townId;

  const fresh = !document.getElementById("wlmap");
  if (fresh) {
    const s = cov.summary;
    const anyBroken = cov.sources.some((x) => x.status === "broken");
    main(`
      <a class="back" href="#/help">← Settings and help</a>
      <h1>Where we look</h1>
      <p class="muted" style="margin-top:0">Every morning the app reads ${plural(s.towns_direct, "town")} directly and ${plural(s.county_lists, "county plan list")}, and once a week it searches the news in ${plural(s.news_counties, "county", "counties")}. <b>${s.not_watched} of the ${s.counties} counties in Waller's range aren't watched yet.</b></p>
      <div class="maplayout" id="maplayout">
        <div>
          <ul class="maplegend" aria-label="What the colors mean">
            ${LEVELS.map((l) => `<li><span class="sw m-w${l.watch}"></span>${esc(l.label)}</li>`).join("")}
            <li><span class="sw-pin"></span>Waller's office</li>
            ${anyBroken ? `<li><span class="sw-warn">!</span>Stopped working</li>` : ""}
          </ul>
          <div class="panel mapbox" id="mapbox">
            <a class="btn mapout" id="mapout" href="#/map" hidden>← Zoom out</a>
            <svg id="wlmap" role="img" aria-label="Map of the counties and towns the app reads. The same information is in the lists below."></svg>
            <div class="maptip" id="maptip" hidden></div>
          </div>
          <p class="small muted maphint" id="maphint"></p>
        </div>
        <div id="mapcard" class="mapcard" aria-live="polite"></div>
      </div>
      <div id="maplist"></div>
      ${cov.notes.length && state.me.role === "owner" ? `<div class="banner warnbox"><b>Not on the map yet</b><ul>${cov.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
      <p class="small muted">County and town outlines: U.S. Census Bureau${geo.year ? `, ${geo.year}` : ""}. Lead counts leave out leads added by hand.</p>
    `);
    wire();
    drawList();
  }
  document.getElementById("maphint").innerHTML = view.county
    ? "Tap a town, or a county next door."
    : view.all
      ? `All ${cov.summary.counties} counties in Waller's range. <a href="#/map">Back to the part we watch</a>`
      : `Tap a county, then a town. <a href="#/map/all">See Waller's whole range</a>`;
  drawCard();
  drawMap(!fresh);
  // After a tap, bring the map and the card under it into view together.
  if (!fresh && view.county) {
    const layout = document.getElementById("maplayout");
    const sideBySide = getComputedStyle(layout).display === "grid";
    (sideBySide ? layout : document.getElementById("mapbox")).scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
}

function wire() {
  const svg = document.getElementById("wlmap");
  svg.addEventListener("click", (e) => {
    const el = e.target.closest("[data-t],[data-c]");
    if (!el) return;
    const t = el.dataset.t && geo.towns.get(el.dataset.t);
    const next = t ? `#/map/${t.county}/${t.id}` : `#/map/${el.dataset.c}`;
    if (location.hash !== next) location.hash = next;
  });
  // A name under the pointer, for people using a mouse. Taps open the card instead.
  const tip = document.getElementById("maptip");
  svg.addEventListener("pointermove", (e) => {
    const el = e.pointerType === "mouse" ? e.target.closest("[data-t],[data-c]") : null;
    if (!el) return (tip.hidden = true);
    const t = el.dataset.t && geo.towns.get(el.dataset.t);
    const c = geo.counties.get(t ? t.county : el.dataset.c);
    tip.textContent = t ? `${townName(t)}: ${levelLabel(townWatch(t)).toLowerCase()}` : `${c.name} County: ${levelLabel(c.info.watch).toLowerCase()}`;
    const r = document.getElementById("mapbox").getBoundingClientRect();
    tip.hidden = false;
    tip.style.left = `${Math.max(4, Math.min(e.clientX - r.left + 12, r.width - tip.offsetWidth - 6))}px`;
    tip.style.top = `${Math.max(e.clientY - r.top - 34, 4)}px`;
  });
  svg.addEventListener("pointerleave", () => (tip.hidden = true));
  let last = svg.clientWidth;
  new ResizeObserver(() => {
    if (!document.body.contains(svg) || svg.clientWidth === last) return;
    last = svg.clientWidth;
    drawMap(false);
  }).observe(svg);
}

// ---------- Drawing the map ----------

/**
 * The part of the map to show so an outline [x0, y0, x1, y1] fits the panel, with a little room around it.
 * `top` is extra room at the top, as a share of the panel's height, for the button that sits there.
 */
function frame([x0, y0, x1, y1], top = 0) {
  let w = (x1 - x0) * 1.12, h = ((y1 - y0) * 1.12) / (1 - top);
  if (w / h > ASPECT) h = w / ASPECT;
  else w = h * ASPECT;
  const room = h * top;
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - (h + room) / 2, w, h };
}

/** The outline around every county the app watches in some way: the view the page opens on. */
function watchedBox() {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of geo.counties.values()) {
    if (!c.info.watch && !c.info.towns) continue;
    b[0] = Math.min(b[0], c.bbox[0]);
    b[1] = Math.min(b[1], c.bbox[1]);
    b[2] = Math.max(b[2], c.bbox[2]);
    b[3] = Math.max(b[3], c.bbox[3]);
  }
  return b[0] === Infinity ? geo.bbox : b;
}

function drawMap(animate) {
  const svg = document.getElementById("wlmap");
  if (!svg) return;
  const sel = view.county ? geo.counties.get(view.county) : null;
  const px = svg.clientWidth || 360;
  const target = sel ? frame(sel.bbox, 56 / (px / ASPECT)) : view.all ? frame(geo.bbox) : frame(watchedBox());
  document.getElementById("mapout").hidden = !sel;
  cancelAnimationFrame(tween);
  const still = !animate || !box || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const from = box;
  const paint = (b) => svg.setAttribute("viewBox", `${b.x.toFixed(1)} ${b.y.toFixed(1)} ${b.w.toFixed(1)} ${b.h.toFixed(1)}`);
  const finish = () => {
    box = target;
    paint(target);
    svg.innerHTML = shapes(sel, target, target.w / px);
  };
  if (still) return finish();
  // Glide from the old view to the new one. Names and marks come back when it lands.
  svg.querySelector(".m-names")?.remove();
  svg.querySelector(".m-marks")?.remove();
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / 280);
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    paint({ x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, w: from.w + (target.w - from.w) * e, h: from.h + (target.h - from.h) * e });
    if (k < 1) tween = requestAnimationFrame(step);
    else finish();
  };
  tween = requestAnimationFrame(step);
}

/**
 * Everything inside the <svg>. `b` is the part of the map on screen; `unit` is how many map units one screen
 * pixel covers, so names and dots come out the same size at any zoom.
 */
function shapes(sel, b, unit) {
  const { esc } = ctx;
  const out = [];
  // Counties. With one picked, its neighbors fade back but can still be tapped.
  out.push(`<g class="m-counties">`);
  for (const c of geo.counties.values()) {
    out.push(`<path d="${c.d}" class="m-w${c.info.watch}${sel && c !== sel ? " m-dim" : ""}" data-c="${c.id}"/>`);
  }
  out.push(`</g><g class="m-towns">`);
  // Towns: every town of the picked county, plus the ones read directly anywhere.
  const direct = Object.keys(cov.towns).map((id) => geo.towns.get(id)).filter(Boolean);
  const towns = sel ? [...sel.towns, ...direct.filter((t) => t.county !== sel.id)] : direct;
  const order = [...towns].sort((a, c) => (a.layer === "place") - (c.layer === "place"));
  for (const t of order) {
    out.push(`<path d="${t.d}" class="m-w${townWatch(t)}${sel && t.county !== sel.id ? " m-dim" : ""}" data-t="${t.id}" data-c="${t.county}"/>`);
  }
  out.push(`</g><path class="m-edge" d="${geo.edge}"/><path class="m-states" d="${geo.stateLines}"/>`);
  if (sel) out.push(`<path class="m-pick" d="${sel.d}"/>`);
  const picked = view.town && geo.towns.get(view.town);
  if (picked) out.push(`<path class="m-pick2" d="${picked.d}"/><path class="m-pick3" d="${picked.d}"/>`);

  // Names step aside for each other, for the office dot and for the towns read directly: first come, first placed.
  const taken = []; // everything a name should stay off
  const marks = []; // the office dot and warnings: a name never covers these, even one that must be placed
  const clear = (r, of) => !of.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]);
  const onScreen = (x, y) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h;
  const names = [];
  const size = view.all ? 10 : 11; // the whole range is crowded, so its names are a touch smaller
  /** Tries each spot in turn and returns true once the name is placed. With `force`, the first spot is used anyway. */
  const place = (text, tries, cls = "", force = false) => {
    const w = (text.length * size * 0.56 + 6) * unit, h = (size + 3) * unit;
    const put = ([x, y]) => {
      taken.push([x - w / 2, y - h / 2, x + w / 2, y + h / 2]);
      names.push(`<text x="${x.toFixed(1)}" y="${(y + size * 0.36 * unit).toFixed(1)}"${cls ? ` class="${cls}"` : ""}>${esc(text)}</text>`);
      return true;
    };
    const rect = ([x, y]) => [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
    const shown = (r) => r[0] >= b.x && r[2] <= b.x + b.w && r[1] >= b.y && r[3] <= b.y + b.h;
    const spot = tries.find((t) => shown(rect(t)) && clear(rect(t), taken)) || (force && (tries.find((t) => clear(rect(t), marks)) || tries[0]));
    return spot ? put(spot) : false;
  };

  // Marks: Waller's office, and a warning on any place whose source stopped working.
  out.push(`<g class="m-marks">`);
  const dot = cov.office && geo.project(cov.office.lon, cov.office.lat);
  if (dot) {
    out.push(`<circle class="m-office" cx="${dot[0].toFixed(1)}" cy="${dot[1].toFixed(1)}" r="${(4.5 * unit).toFixed(2)}" stroke-width="${(2 * unit).toFixed(2)}"/>`);
    marks.push([dot[0] - 8 * unit, dot[1] - 8 * unit, dot[0] + 8 * unit, dot[1] + 8 * unit]);
  }
  const warn = (shape) => {
    const [x, y] = anchor(shape);
    out.push(`<circle class="m-warn" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(8 * unit).toFixed(2)}" stroke-width="${(1.5 * unit).toFixed(2)}"/><text class="m-warn-t" x="${x.toFixed(1)}" y="${(y + 4 * unit).toFixed(1)}" font-size="${(12 * unit).toFixed(2)}">!</text>`);
    marks.push([x - 10 * unit, y - 10 * unit, x + 10 * unit, y + 10 * unit]);
  };
  for (const [id, t] of Object.entries(cov.towns)) {
    const shape = geo.towns.get(id);
    if (shape && broken(t.sources).length && (!sel || shape.county === sel.id)) warn(shape);
  }
  if (!sel) for (const c of geo.counties.values()) if (broken(c.info.sources).length) warn(c);
  out.push(`</g>`);
  taken.push(...marks);

  if (sel) {
    // One county: name the picked town and the towns read directly. A name that would land on another moves up or
    // down a line.
    const lines = (t) => [0, 13, -13, 26, -26].map((dy) => [anchor(t)[0], anchor(t)[1] + dy * unit]);
    if (picked && picked.county === sel.id) place(picked.name, lines(picked), "", true);
    for (const t of sel.towns) {
      if (cov.towns[t.id] && t !== picked) place(t.name, lines(t));
    }
  } else {
    // Many counties: keep names off the towns read directly, then name watched counties first, nearest first.
    for (const t of direct) taken.push(t.bbox);
    const all = [...geo.counties.values()].filter((c) => onScreen(...anchor(c)));
    const rank = (c) => (c.info.watch >= 2 || c.info.towns ? 0 : c.info.watch ? 1 : 2);
    all.sort((p, q) => rank(p) - rank(q) || (p.info.miles ?? 999) - (q.info.miles ?? 999));
    for (const c of all) {
      const text = c.name === "Ohio" ? "Ohio Co." : c.name;
      // A county with a plan list or a town of its own always gets its name, even if it has to sit on something.
      place(text, spots(c).slice(0, 40), rank(c) === 2 ? "m-quiet" : "", rank(c) === 0);
    }
  }
  out.push(`<g class="m-names" font-size="${(size * unit).toFixed(2)}" stroke-width="${(3 * unit).toFixed(2)}">${names.join("")}</g>`);
  return out.join("");
}

// ---------- The card: what a tap shows ----------

function sourceRow(s, note = "") {
  const { esc, safeUrl, fmtDate } = ctx;
  const when =
    s.status === "broken" ? `<span class="warn">Stopped working${s.last_ok ? `. Last worked ${esc(fmtDate(s.last_ok))}` : ""}</span>`
    : s.status === "paused" ? "Paused"
    : s.status === "new" ? "Just added. Its first check is the next morning run."
    : `Last checked ${esc(fmtDate(s.last_ok))}`;
  return `<li><a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener">${esc(s.name)}</a>${note ? ` <span class="tag">${esc(note)}</span>` : ""}<div class="small muted">${when}</div></li>`;
}

function newsRow() {
  const { esc, fmtDate } = ctx;
  return `<li>Weekly news search <span class="tag">every Monday</span><div class="small muted">${cov.news.last ? `Last ran ${esc(fmtDate(cov.news.last))}` : "Hasn't run yet"}. Local news, and church, school and nonprofit websites.</div></li>`;
}

function leadsBlock(list, where) {
  const { row } = ctx;
  if (!list.length) return `<p class="muted">No leads from ${where} yet.</p>`;
  const good = list.filter((p) => GOOD.has(p.fit)).length;
  return `<p><b>${plural(list.length, "lead")}</b> so far from ${where}${good ? `, ${good} of them a great fit or worth a look` : ""}.</p>
    <div class="rows" id="mapleads">${list.slice(0, 3).map((p) => row(p)).join("")}</div>
    ${list.length > 3 ? `<button class="more" id="mapmore">Show more (${list.length - 3} left)</button>` : ""}`;
}

function drawCard() {
  const { esc } = ctx;
  const card = document.getElementById("mapcard");
  const c = view.county && geo.counties.get(view.county);
  const t = view.town && geo.towns.get(view.town);
  const by = sources;
  let list = [];
  if (!c) {
    card.innerHTML = `<div class="empty">Tap a county on the map, or pick one from the list below, to see what the app reads there and how many leads it has found.</div>`;
    return;
  }
  const info = c.info;
  const countySources = info.sources.map((id) => by.get(id)).filter(Boolean);
  const stateSources = info.state_sources.map((id) => by.get(id)).filter(Boolean);
  if (t) {
    const own = (cov.towns[t.id]?.sources || []).map((id) => by.get(id)).filter(Boolean);
    const w = townWatch(t);
    list = leads.byTown.get(t.id) || [];
    const also = [...countySources.map((s) => sourceRow(s, "whole county")), ...(info.news ? [newsRow()] : []), ...stateSources.map((s) => sourceRow(s, "statewide list"))];
    card.innerHTML = `
      <a class="back" href="#/map/${c.id}">← ${esc(countyName(c))}</a>
      <h2 style="margin-top:0">${esc(townName(t))}</h2>
      <p class="maplevel"><span class="sw m-w${w}"></span><b>${esc(w === 3 ? "Read directly: the app reads this town's own planning pages." : w === 2 ? "Not read directly. Plans here show up on the county's plan list." : w === 1 ? "Not read directly. Only what's listed below covers it, so early plans here can be missed." : "Not watched yet. Nothing is read here.")}</b></p>
      ${own.length ? `<ul class="mapsrc">${own.map((s) => sourceRow(s)).join("")}</ul>` : ""}
      ${also.length ? `<h3>${own.length ? "Also covered by" : "Covered by"}</h3><ul class="mapsrc">${also.join("")}</ul>` : ""}
      ${w === 0 ? "" : leadsBlock(list, esc(townName(t)))}`;
  } else {
    const direct = c.towns.filter((x) => cov.towns[x.id]);
    list = leads.byCounty.get(c.id) || [];
    const rows = [...countySources.map((s) => sourceRow(s)), ...(info.news ? [newsRow()] : []), ...stateSources.map((s) => sourceRow(s, "statewide list"))];
    const what =
      info.watch === 2 ? "The app reads the county planning commission's papers, which name building plans from around the county."
      : info.watch === 1 && info.news ? `No county plan list is read here yet. ${direct.length ? "Outside the towns read directly, only" : "Only"} what's listed below covers this county, so early plans can be missed.`
      : info.watch === 1 ? "Only a statewide list is read here. Nothing local, so most plans here are missed."
      : `Nothing is read here, so no leads come from this county.${info.miles != null ? ` It's about ${info.miles} miles from the office.` : ""}`;
    card.innerHTML = `
      <h2 style="margin-top:0">${esc(c.name)} County, ${esc(STATE_NAME[c.st] || c.st)}</h2>
      <p class="maplevel"><span class="sw m-w${info.watch}"></span><b>${esc(levelLabel(info.watch))}</b></p>
      <p>${what}</p>
      ${rows.length ? `<ul class="mapsrc">${rows.join("")}</ul>` : ""}
      ${c.towns.length ? `<h3>${direct.length ? `${direct.length} of ${c.towns.length} towns read directly` : `None of the ${c.towns.length} towns read directly`}</h3>
        ${direct.length ? `<div class="maprows">${direct.map((x) => townRow(c, x)).join("")}</div>` : ""}
        <details class="maptowns"><summary>All ${c.towns.length} towns</summary><div class="maprows">${c.towns.map((x) => townRow(c, x)).join("")}</div></details>` : ""}
      ${info.watch === 0 && !direct.length ? "" : `<h3>Leads</h3>${leadsBlock(list, esc(`${c.name} County`))}`}`;
  }
  let shown = 3;
  document.getElementById("mapmore")?.addEventListener("click", (e) => {
    shown += 10;
    document.getElementById("mapleads").innerHTML = list.slice(0, shown).map((p) => ctx.row(p)).join("");
    if (shown >= list.length) e.target.remove();
    else e.target.textContent = `Show more (${list.length - shown} left)`;
  });
}

function townRow(c, t) {
  const { esc } = ctx;
  const n = (leads.byTown.get(t.id) || []).length;
  return `<a class="maprow" href="#/map/${c.id}/${t.id}"><span class="sw m-w${townWatch(t)}"></span><span class="grow">${esc(townName(t))}</span><span class="small muted">${n ? plural(n, "lead") : ""}</span></a>`;
}

// ---------- The list under the map: the same information without the map ----------

function drawList() {
  const { esc } = ctx;
  const all = [...geo.counties.values()];
  const watched = all.filter((c) => c.info.watch > 0 || c.info.towns).sort((a, b) => b.info.watch - a.info.watch || b.info.towns - a.info.towns || a.name.localeCompare(b.name));
  const rest = all.filter((c) => !watched.includes(c)).sort((a, b) => (a.info.miles ?? 999) - (b.info.miles ?? 999));
  const line = (c) => {
    const n = (leads.byCounty.get(c.id) || []).length;
    const bits = [levelLabel(c.info.watch), c.info.towns ? `${plural(c.info.towns, "town")} read directly` : "", n ? plural(n, "lead") : ""].filter(Boolean);
    return `<a class="maprow" href="#/map/${c.id}"><span class="sw m-w${c.info.watch}"></span><span class="grow"><b>${esc(countyName(c))}</b><span class="small muted block">${esc(bits.join(" · "))}</span></span></a>`;
  };
  document.getElementById("maplist").innerHTML = `
    <h2>Counties the app watches</h2>
    <div class="maprows">${watched.map(line).join("")}</div>
    <details class="maptowns"><summary>Not watched yet: ${rest.length} counties, nearest first</summary>
      <div class="maprows">${rest.map((c) => `<a class="maprow" href="#/map/${c.id}"><span class="sw m-w0"></span><span class="grow"><b>${esc(countyName(c))}</b></span><span class="small muted">${c.info.miles != null ? `${c.info.miles} miles` : ""}</span></a>`).join("")}</div>
    </details>`;
}
