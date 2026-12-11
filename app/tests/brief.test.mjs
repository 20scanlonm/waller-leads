import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { latestRecord, standing, plainReasons, pieces, dialable, endCleanly, FLAG_WORDS } from "../public/brief.js";

test("where it stands comes from the newest record, and minutes beat an agenda on the same day", () => {
  const p = { timeline: [
    { date: "2026-06-17", doc_type: "agenda", source: "Board of Zoning Appeals", action: "pending Board hearing (continued from previous page)" },
    { date: "2026-08-19", doc_type: "agenda", source: "Board of Zoning Appeals", action: "agenda item listed; variance request for sign illumination standards" },
    { date: "2026-08-19", doc_type: "minutes", source: "Board of Zoning Appeals", action: "approved with standard condition (variance granted 3-0-0)", url: "https://example.org/m.pdf" },
  ] };
  assert.equal(latestRecord(p).doc_type, "minutes");
  const s = standing(p);
  assert.equal(s.text, "Approved with standard condition (variance granted 3-0-0).");
  assert.equal(s.flag, null);
  assert.equal(s.read, false);
  assert.equal(s.date, "2026-08-19");
});

test("turned down, withdrawn and put off are flagged", () => {
  const one = (action, doc_type = "minutes") => standing({ timeline: [{ date: "2026-11-23", doc_type, source: "Council", action }] });
  assert.equal(one("denied by Council on 2026-11-23", "notice").flag, "turned_down");
  assert.equal(one("denied by Council on 2026-11-23", "notice").read, true, "a notice's date is the day it was read");
  assert.equal(one("denied 2-0-1").flag, "turned_down");
  assert.equal(one("application withdrawn by the applicant").flag, "withdrawn");
  assert.equal(one("tabled until the January meeting").flag, "put_off");
  assert.equal(one("comments released to municipality").flag, null);
  // A date written the records' way is put in words.
  assert.equal(one("approved by Planning Commission on 2026-10-08", "notice").text, "Approved by Planning Commission on Oct 8, 2026.");
  assert.equal(one("denied by Council on 2026-11-23", "notice").text, "Denied by Council on Nov 23, 2026.");
  assert.equal(one("letter dated 10-27-2026 included in backup").text, "Letter dated 10-27-2026 included in backup.");
  // "continued from previous page" is how a long agenda line is stitched together, not a postponement.
  assert.equal(one("Staff does not object to transfer of ownership (continued from previous page)").flag, null);
  assert.equal(one("Staff does not object to transfer of ownership (continued from previous page)").text, "Staff does not object to transfer of ownership.");
  for (const k of ["turned_down", "withdrawn", "put_off"]) assert.ok(FLAG_WORDS[k]);
});

test("a record with only a quote is shown as a quote; no records means nothing to say", () => {
  const s = standing({ timeline: [{ date: "2026-11-12", doc_type: "agenda", source: "County", quote: "AMG Titanium – Neshannock Township" }] });
  assert.equal(s.text, "“AMG Titanium – Neshannock Township.”");
  assert.equal(standing({ timeline: [] }), null);
  assert.equal(standing({}), null);
  assert.equal(standing({ timeline: [{ date: "2026-01-01", action: "", quote: "" }] }), null);
});

test("the scoring reasons read as plain words, good and bad apart", () => {
  const p = { reasons: ["+30 church building", "+30 new building", "+10 church, school or nonprofit owner (Waller's niche)", "+10 about $4.2M: Waller's usual size", "+8 stage: sketch", "+10 active in the last 4 months", "+5 seen in 2 sources", "-10 public job, goes to the low bidder (public school (Mars Area School District))"] };
  const r = plainReasons(p, "New building, church");
  assert.deepEqual(r.good, [
    "New building, church: the kind of job Waller builds",
    "A church, school or nonprofit owner: Waller's kind of client",
    "About $4.2M: Waller's usual size",
    "Early: still at the sketch plan",
    "In the public records in the last 4 months",
    "Shows up in 2 different sources",
  ]);
  assert.deepEqual(r.bad, ["A public job: it goes to the low bidder"]);
});

test("the kind-of-job line shows only when both the building and the work count for it", () => {
  // An unknown building (8 points) isn't a reason by itself.
  assert.deepEqual(plainReasons({ reasons: ["+8 unknown building", "+30 new building"] }, "New building").good, []);
  // Paperwork at a known kind of building.
  const r = plainReasons({ reasons: ["+30 church building", "-5 paperwork so far, but at a church, school or nonprofit (often comes before a building)", "+3 lot line revision"] }, "Lot line change, church");
  assert.deepEqual(r.good, []);
  assert.equal(r.bad.length, 1);
  assert.match(r.bad[0], /^Only paperwork so far, but at a church/);
});

test("the cautions", () => {
  const r = plainReasons({ reasons: ["+20 retail building", "+30 new building", "-20 national chain (often brings its own builder)", "-5 stage: permit", "-15 builder already named: Shields Paving", "-5 no news in 10 months", "-10 small: about $420K", "-10 about $55.0M: bigger than Waller usually bonds", "-20 one trade's work (roof, HVAC, paving): usually goes to a specialty contractor", "-20 utility work"] }, "New building, retail");
  assert.deepEqual(r.bad, [
    "A national chain: they often bring their own builder",
    "Already at the permit stage, when a builder is often picked",
    "A builder is already named: Shields Paving",
    "Nothing new in the records for 10 months",
    "Small: about $420K",
    "About $55.0M: bigger than Waller usually bonds",
    "One trade's work (roof, HVAC, paving): usually goes to a specialty contractor",
    "Utility work",
  ]);
  assert.deepEqual(plainReasons({ reasons: ["House lots, not a job for a commercial builder"] }).bad, ["House lots, not a job for a commercial builder"]);
  assert.deepEqual(plainReasons({}), { good: [], bad: [] });
});

test("every reason on every real lead comes out as words", () => {
  const file = new URL("../../data/projects.json", import.meta.url);
  if (!existsSync(file)) return;
  const projects = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(projects.length > 100);
  let withStanding = 0;
  for (const p of projects) {
    const r = plainReasons(p, "New building, church");
    for (const t of [...r.good, ...r.bad]) {
      assert.ok(t && t.length > 3 && t.length < 160, `${p.name}: "${t}"`);
      assert.ok(!/^[+-]\d+\s/.test(t) && !/^\d+ [a-z]/.test(t), `${p.name}: points leaked into "${t}"`);
      assert.ok(!/undefined|null|stage:/.test(t), `${p.name}: "${t}"`);
      assert.equal(t[0], t[0].toUpperCase(), `${p.name}: "${t}" starts with a capital`);
    }
    const s = standing(p);
    if (s) {
      withStanding++;
      assert.ok(s.text.length > 3 && s.text.length <= 262, `${p.name}: "${s.text}"`);
      assert.ok(/[.!?…”]$/.test(s.text), `${p.name}: "${s.text}" ends like a sentence`);
    }
  }
  assert.ok(withStanding > projects.length * 0.9, "nearly every lead has a newest record to quote");
});

test("phone numbers, emails and links in the research text become tappable", () => {
  const got = pieces("Call NIRA at 412.262.3970 and ask for Trant, or Butler County at (724) 284-5100. Email bwalker@freeport.k12.pa.us, or see https://www.peterstownship.com/DocumentCenter/View/6845/Waterdam-Plaza---Rite-Aid-Conversion-PDF).");
  assert.deepEqual(got.filter((x) => x.tel).map((x) => [x.text, x.tel]), [["412.262.3970", "+14122623970"], ["(724) 284-5100", "+17242845100"]]);
  assert.deepEqual(got.filter((x) => x.email).map((x) => x.email), ["bwalker@freeport.k12.pa.us"]);
  assert.deepEqual(got.filter((x) => x.url).map((x) => x.url), ["https://www.peterstownship.com/DocumentCenter/View/6845/Waterdam-Plaza---Rite-Aid-Conversion-PDF"]);
  // Nothing is lost or changed: the pieces put back together are the text.
  for (const t of ["", "No numbers here.", "Dates like 2026-11-18 and plan #26129 and ZIP 15301-1234 are left alone.", "Ends with a number 724-555-0100"]) {
    assert.equal(pieces(t).map((x) => x.text).join(""), t);
  }
  assert.equal(pieces("Dates like 2026-11-18 and plan #26129 and ZIP 15301-1234 are left alone.").filter((x) => x.tel).length, 0);
});

test("research text that was cut off says so", () => {
  assert.equal(endCleanly("The owner is St. Anne Parish. Call the office at 724-555-0100."), "The owner is St. Anne Parish. Call the office at 724-555-0100.");
  assert.equal(endCleanly("remains under appeal per December 2026 agenda,"), "remains under appeal per December 2026 agenda…");
  assert.equal(endCleanly("and the civil engineer is Gibson-Th"), "and the civil engineer is Gibson-Th…");
  assert.equal(endCleanly("ask for the plan (county #26129)"), "ask for the plan (county #26129)");
  assert.equal(endCleanly(""), "");
  assert.equal(endCleanly(null), "");
});

test("numbers a phone can dial or text", () => {
  assert.equal(dialable("724-555-0100"), "+17245550100");
  assert.equal(dialable("(724) 555-0100"), "+17245550100");
  assert.equal(dialable("1-724-555-0100"), "+17245550100");
  assert.equal(dialable("724-586-5022 ×3202"), "+17245865022");
  assert.equal(dialable("412-429-1555 ext. 28"), "+14124291555");
  assert.equal(dialable("555-0100"), null);
  assert.equal(dialable(""), null);
});
