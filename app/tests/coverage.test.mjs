// What the "Where we look" map shows, worked out from the source list. Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { WATCH, buildCoverage, coverageFromRepo } from "../scripts/coverage.mjs";

// Outlines only need ids and names here; the shapes themselves aren't used to work out coverage.
const geo = {
  meta: { year: 2025 },
  objects: {
    counties: { geometries: [
      { id: "42019", properties: { name: "Butler", st: "PA" } },
      { id: "42125", properties: { name: "Washington", st: "PA" } },
      { id: "54069", properties: { name: "Ohio", st: "WV" } },
      { id: "54009", properties: { name: "Brooke", st: "WV" } },
      { id: "39081", properties: { name: "Jefferson", st: "OH" } },
    ] },
    towns: { geometries: [
      { id: "t-cran", properties: { c: "42019", name: "Cranberry", kind: "township" } },
      { id: "t-butler-city", properties: { c: "42019", name: "Butler", kind: "city" } },
      { id: "t-butler-twp", properties: { c: "42019", name: "Butler", kind: "township" } },
      { id: "t-cecil", properties: { c: "42125", name: "Cecil", kind: "township" } },
    ] },
    places: { geometries: [{ id: "p-wheeling", properties: { c: "54069", name: "Wheeling", kind: "city" } }] },
  },
};
const territory = {
  office: { name: "Waller", lat: 40.17, lon: -80.28 },
  counties: [
    { name: "Butler", state: "PA", miles: 54, leads: true, news: "Butler" },
    { name: "Washington", state: "PA", miles: 1, leads: true, news: "Washington" },
    { name: "Ohio", state: "WV", miles: 20, leads: true },
    { name: "Brooke", state: "WV", miles: 19, leads: true },
    { name: "Jefferson", state: "OH", miles: 31 },
  ],
};
const src = (id, extra) => ({ id, name: id, url: "https://example.org/" + id, kind: "town_agenda", county: "Butler", state: "PA", ...extra });
const ok = { failures_in_row: 0, last_ok: "2026-12-11T03:39:22+00:00", last_run: "2026-12-11T03:39:22+00:00", error: null };
const build = (sources, health = {}) => buildCoverage({ sources, territory, health, newsLast: "2026-12-10T21:11:55+00:00", geo });
const county = (cov, name, st) => cov.counties.find((c) => c.name === name && c.st === st);

test("a town's own source shades that town; a county list shades the county", () => {
  const cov = build([
    src("cranberry", { town: "Cranberry Township" }),
    src("butler-county", { kind: "county_plan_list" }),
    src("cecil", { town: "Cecil Township", county: "Washington" }),
  ], { cranberry: ok, "butler-county": ok, cecil: ok });
  assert.deepEqual(cov.towns["t-cran"].sources, ["cranberry"]);
  assert.equal(county(cov, "Butler", "PA").watch, WATCH.county);
  assert.equal(county(cov, "Butler", "PA").towns, 1);
  // Washington County has a town read directly but no county list: the county itself is only covered by the news.
  assert.equal(county(cov, "Washington", "PA").watch, WATCH.news);
  assert.deepEqual(cov.towns["t-cecil"].sources, ["cecil"]);
  assert.equal(county(cov, "Jefferson", "OH").watch, WATCH.none);
  assert.deepEqual(cov.notes, []);
  assert.deepEqual(cov.summary, { counties: 5, towns_direct: 2, county_lists: 1, news_counties: 2, not_watched: 3 });
});

test("a statewide list counts only in that state's counties marked leads: true", () => {
  const cov = build([src("wv-schools", { kind: "state_funding", county: "Statewide", state: "WV" })], { "wv-schools": ok });
  assert.equal(county(cov, "Brooke", "WV").watch, WATCH.news);
  assert.deepEqual(county(cov, "Brooke", "WV").state_sources, ["wv-schools"]);
  assert.deepEqual(county(cov, "Butler", "PA").state_sources, []);
  assert.equal(county(cov, "Jefferson", "OH").watch, WATCH.none);
});

test("a places-only state (West Virginia) still places a city", () => {
  const cov = build([src("wheeling", { town: "Wheeling", county: "Ohio", state: "WV" })], { wheeling: ok });
  assert.deepEqual(cov.towns["p-wheeling"].sources, ["wheeling"]);
});

test("a source that can't be placed is left off and explained", () => {
  const cov = build([
    src("no-town-line"),
    src("typo", { town: "Cranbery Township" }),
    src("either", { town: "Butler" }),
    src("two", { town: "Cranberry Township and Butler Township" }),
    src("far-away", { town: "Erie", county: "Erie" }),
  ]);
  assert.equal(Object.keys(cov.towns).length, 0);
  assert.equal(cov.notes.length, 5);
  assert.match(cov.notes[0], /needs a town: line/);
  assert.match(cov.notes[1], /doesn't match a town/);
  assert.match(cov.notes[2], /could be Butler city or Butler township/);
  assert.match(cov.notes[3], /names more than one town/);
  assert.match(cov.notes[4], /isn't in territory\.yaml/);
  // None of them shade a whole county by mistake.
  assert.equal(county(cov, "Butler", "PA").sources.length, 0);
});

test("paused sources don't count; broken and new ones are flagged", () => {
  const cov = build([
    src("paused", { town: "Cranberry Township", active: false }),
    src("broken", { kind: "county_plan_list" }),
    src("new", { town: "Butler Township" }),
  ], { paused: ok, broken: { ...ok, failures_in_row: 2, error: "HTTPError: 404" } });
  const by = Object.fromEntries(cov.sources.map((s) => [s.id, s.status]));
  assert.deepEqual(by, { paused: "paused", broken: "broken", new: "new" });
  assert.equal(cov.towns["t-cran"], undefined, "a paused source doesn't make its town read directly");
  assert.equal(county(cov, "Butler", "PA").watch, WATCH.county, "a broken source still counts, with a warning");
  assert.deepEqual(cov.towns["t-butler-twp"].sources, ["new"]);
});

test("a county in territory.yaml with no outline yet is reported", () => {
  const cov = buildCoverage({ sources: [], territory: { counties: [{ name: "Erie", state: "PA" }] }, geo });
  assert.equal(cov.counties[0].id, null);
  assert.match(cov.notes[0], /Refresh map boundaries/);
});

test("the real files: every source is on the map and every county has an outline", () => {
  const cov = coverageFromRepo(new URL("../..", import.meta.url).pathname);
  assert.deepEqual(cov.notes, []);
  assert.ok(cov.counties.every((c) => c.id), "every county in territory.yaml is in the outline file");
  assert.ok(cov.sources.every((s) => s.scope), "every source is placed");
  assert.equal(cov.summary.counties, cov.counties.length);
});
