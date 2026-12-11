// Town names, the way documents write them, matched to the Census Bureau's towns. Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchTowns, nameKey, splitTowns } from "../public/places.js";

// A county with the awkward cases: a city and a township with one name, a borough whose name ends in "City".
const butler = () => [
  { id: "city", name: "Butler", kind: "city" },
  { id: "twp", name: "Butler", kind: "township" },
  { id: "evans", name: "Evans City", kind: "borough" },
  { id: "zelie", name: "Zelienople", kind: "borough" },
  { id: "muddy", name: "Muddy Creek", kind: "township" },
  { id: "adams", name: "Adams", kind: "township" },
  { id: "cran", name: "Cranberry", kind: "township" },
  { id: "midd", name: "Middlesex", kind: "township" },
  { id: "usc", name: "Upper St. Clair", kind: "township" },
];
const m = (text) => matchTowns(text, butler());

test("spelling differences don't matter", () => {
  assert.equal(nameKey("Muddycreek"), nameKey("Muddy Creek"));
  assert.equal(nameKey("Upper St. Clair"), nameKey("Upper Saint Clair"));
  assert.equal(nameKey("Mt. Lebanon"), nameKey("Mount Lebanon"));
  assert.notEqual(nameKey("Stowe"), nameKey("Saint Owe"));
});

test("a list of towns is split, and a plural at the end names the kind of each", () => {
  assert.deepEqual(splitTowns("Adams and Cranberry Townships").map((x) => [x.base, x.kind]), [["Adams", "township"], ["Cranberry", "township"]]);
  assert.deepEqual(splitTowns("Harrisville Borough / Mercer Township").map((x) => [x.base, x.kind]), [["Harrisville", "borough"], ["Mercer", "township"]]);
  assert.deepEqual(splitTowns("City of Butler").map((x) => [x.base, x.kind]), [["Butler", "city"]]);
  assert.deepEqual(splitTowns("Pittsburgh (West End)").map((x) => x.base), ["Pittsburgh"]);
  assert.deepEqual(splitTowns(null), []);
});

test("the kind decides between a city and a township with the same name", () => {
  assert.deepEqual(m("Butler Township"), ["twp"]);
  assert.deepEqual(m("Butler City"), ["city"]);
  assert.deepEqual(m("City of Butler"), ["city"]);
  assert.deepEqual(m("Butler"), [], "could be either, so it's neither");
});

test("a town whose name ends in a kind word is found by its whole name", () => {
  assert.deepEqual(m("Evans City"), ["evans"]);
  assert.deepEqual(m("Evans City Borough"), ["evans"]);
});

test("the wrong kind still finds the town when only one has the name", () => {
  assert.deepEqual(m("Zelienople Township"), ["zelie"]);
  assert.deepEqual(m("Zelienople"), ["zelie"]);
  assert.deepEqual(m("Muddycreek Township"), ["muddy"]);
  assert.deepEqual(m("Upper Saint Clair Twp"), ["usc"]);
});

test("several towns in one line each count, once", () => {
  assert.deepEqual(m("Adams Township / Middlesex Township"), ["adams", "midd"]);
  assert.deepEqual(m("Adams and Cranberry Townships"), ["adams", "cran"]);
  assert.deepEqual(m("Adams Township and Adams Township"), ["adams"]);
});

test("things that aren't towns match nothing", () => {
  assert.deepEqual(m("North Allegheny School District"), []);
  assert.deepEqual(m("Butler County"), []);
  assert.deepEqual(m("City"), []);
  assert.deepEqual(m(""), []);
});
