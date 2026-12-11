// Works out what the "Where we look" map shows: for every county in Waller's range and every town with a source of
// its own, which sources cover it and how each one did on its last run.
//
// It reads the same files the collectors read (collectors/sources.yaml and collectors/territory.yaml) plus the
// daily run's health check (state/health.json), so the map changes when they change and nobody redraws it.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { matchTowns, nameKey } from "../public/places.js";

/** How closely a place is watched. Higher is closer. */
export const WATCH = { none: 0, news: 1, county: 2, town: 3 };
/** A source that failed this many runs in a row is flagged (the same number wl/run.py uses for its alerts). */
const ALERT_AFTER = 2;

export function buildCoverage({ sources, territory, health = {}, newsLast = null, geo }) {
  const notes = []; // things the person who looks after the app should fix, in plain words
  const geoCounty = new Map(geo.objects.counties.geometries.map((g) => [`${g.properties.name}|${g.properties.st}`, g.id]));
  const townsIn = {};
  for (const layer of ["towns", "places"]) {
    for (const g of geo.objects[layer].geometries) (townsIn[g.properties.c] ||= []).push({ id: g.id, name: g.properties.name, kind: g.properties.kind });
  }

  const counties = territory.counties.map((c) => {
    const id = geoCounty.get(`${c.name}|${c.state}`) || null;
    if (!id) notes.push(`${c.name} County, ${c.state} is in territory.yaml but not in the map's outlines yet. On GitHub: Actions, "Refresh map boundaries", Run workflow.`);
    return { id, name: c.name, st: c.state, miles: c.miles ?? null, leads: !!c.leads, news: !!c.news, watch: WATCH.none, sources: [], state_sources: [] };
  });
  const countyOf = (name, st) => counties.find((c) => c.name === name && c.st === st);

  const towns = {}; // town id -> { name, kind, county, sources: [...] }, only towns with a source of their own
  const out = [];
  for (const src of sources) {
    const h = health[src.id];
    const active = src.active !== false;
    const row = {
      id: src.id, name: src.name, kind: src.kind || "", url: String(src.url || "").replace("{year}", String(new Date().getFullYear())),
      status: !active ? "paused" : !h ? "new" : (h.failures_in_row || 0) >= ALERT_AFTER ? "broken" : "ok",
      last_ok: h?.last_ok || null, last_run: h?.last_run || null, error: h?.error || null,
      scope: null,
    };
    const statewide = src.county === "Statewide" || /^state/.test(row.kind);
    const county = statewide ? null : countyOf(src.county, src.state);
    if (statewide) {
      row.scope = "state";
      row.state = src.state;
    } else if (!county || !county.id) {
      notes.push(`"${src.name}" isn't on the map: ${src.county} County, ${src.state} isn't in territory.yaml${county ? "'s outlines yet" : ""}.`);
    } else if (src.town) {
      const ids = matchTowns(src.town, townsIn[county.id] || []);
      if (ids.length === 1) {
        const t = townsIn[county.id].find((x) => x.id === ids[0]);
        row.scope = "town";
        row.county = county.id;
        row.town = t.id;
        towns[t.id] ||= { name: t.name, kind: t.kind, county: county.id, sources: [] };
      } else {
        const same = (townsIn[county.id] || []).filter((x) => nameKey(x.name) === nameKey(src.town));
        const why = ids.length ? "names more than one town, and a source takes one"
          : same.length > 1 ? `could be ${same.map((x) => `${x.name} ${x.kind}`).join(" or ")}, so say which`
          : "doesn't match a town";
        notes.push(`"${src.name}" isn't on the map: its town: line ("${src.town}") ${why} in ${county.name} County. Write it the way the Census Bureau does, like "Cecil Township" or "City of Butler".`);
      }
    } else if (/^town/.test(row.kind)) {
      notes.push(`"${src.name}" isn't on the map: it's a town's own page, so it needs a town: line in sources.yaml.`);
    } else {
      row.scope = "county";
      row.county = county.id;
    }
    out.push(row);
  }

  // A paused source is listed but doesn't count as watching.
  const live = out.filter((s) => s.status !== "paused");
  for (const s of live) {
    if (s.scope === "town") towns[s.town].sources.push(s.id);
    if (s.scope === "county") counties.find((c) => c.id === s.county).sources.push(s.id);
  }
  for (const id of Object.keys(towns)) if (!towns[id].sources.length) delete towns[id];
  for (const c of counties) {
    // A statewide list only turns into leads in the counties marked leads: true.
    if (c.leads) c.state_sources = live.filter((s) => s.scope === "state" && s.state === c.st).map((s) => s.id);
    c.watch = c.sources.length ? WATCH.county : c.news || c.state_sources.length ? WATCH.news : WATCH.none;
    c.towns = Object.values(towns).filter((t) => t.county === c.id).length;
  }

  return {
    office: territory.office || null,
    geo: geo.meta || null,
    counties,
    towns,
    sources: out,
    news: { last: newsLast },
    summary: {
      counties: counties.length,
      towns_direct: Object.keys(towns).length,
      county_lists: counties.filter((c) => c.watch === WATCH.county).length,
      news_counties: counties.filter((c) => c.news).length,
      not_watched: counties.filter((c) => c.watch === WATCH.none && !c.towns).length,
    },
    notes,
  };
}

/** The same, read from the repository's files. `root` is the repository folder. */
export function coverageFromRepo(root) {
  const read = (p) => readFileSync(resolve(root, p), "utf8");
  const has = (p) => existsSync(resolve(root, p));
  const sources = parse(read("collectors/sources.yaml")).sources || [];
  const territory = parse(read("collectors/territory.yaml"));
  const health = has("state/health.json") ? JSON.parse(read("state/health.json")) : {};
  // When the weekly news sweep last ran: the daily run logs a line each time it pays for one.
  let newsLast = null;
  if (has("data/spend.jsonl")) {
    for (const line of read("data/spend.jsonl").split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row.step === "news sweep" && row.at > (newsLast || "")) newsLast = row.at;
      } catch {}
    }
  }
  const geo = JSON.parse(read("app/public/geo/territory.json"));
  return buildCoverage({ sources, territory, health, newsLast, geo });
}
