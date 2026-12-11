import test from "node:test";
import assert from "node:assert/strict";
import { PLANS, planById, hasExtension, canDo, stepsFor, plansFor, suggestPlan, workday, isHoliday, addDays, expectedDates, stepName, planInWords, fallbackText, fallbackClosing } from "../public/campaigns.js";

const everything = { name: "Jim Hart", email: "jim@example.org", phone: "724-555-0100", address: "1 Main St, Butler, PA" };
const kinds = (steps) => steps.map((s) => s.kind + (s.piece ? ":" + s.piece : ""));
const days = (steps) => {
  let d = 0;
  return steps.map((s) => (d += s.wait));
};

test("every plan is well formed", () => {
  const ids = new Set();
  for (const p of PLANS) {
    assert.ok(p.id && p.name && p.blurb, `${p.id} has a name and a blurb`);
    assert.ok(!ids.has(p.id), `${p.id} is used once`);
    ids.add(p.id);
    assert.ok(p.steps.length >= 2, `${p.id} has steps`);
    let last = -1;
    for (const s of p.steps) {
      assert.ok(["email", "call", "text", "letter"].includes(s.kind), `${p.id}: ${s.kind} is a kind of step the app knows`);
      assert.ok(Number.isInteger(s.day) && s.day >= last, `${p.id}: days never go backwards`);
      last = s.day;
      if (s.kind === "email") assert.ok(["email", "follow_up", "closing"].includes(s.piece), `${p.id}: an email step says which email`);
    }
    // A text only ever follows a call on the same day: it's the "I just tried you" note, never a cold text.
    p.steps.forEach((s, i) => {
      if (s.kind !== "text") return;
      assert.equal(p.steps[i - 1]?.kind, "call", `${p.id}: a text comes right after a call`);
      assert.equal(p.steps[i - 1].day, s.day, `${p.id}: on the same day`);
    });
    assert.equal(p.steps[0].day, 0, `${p.id} starts on day 0`);
  }
  assert.equal(planById("standard").name, "Email first");
  // The names sit two across on a phone, so they stay short.
  for (const p of PLANS) assert.ok(p.name.length <= 14, p.name);
  assert.equal(planById("nope"), null);
});

test("the usual plan, for someone with an email and a phone", () => {
  const steps = stepsFor(planById("standard"), everything);
  assert.deepEqual(kinds(steps), ["email:email", "call", "text:after_call", "email:follow_up", "call", "email:closing"]);
  assert.deepEqual(days(steps), [0, 3, 3, 7, 11, 18]);
});

test("steps that can't be done are left out, and the rest keep their days", () => {
  const emailOnly = stepsFor(planById("standard"), { name: "A", email: "a@example.org" });
  assert.deepEqual(kinds(emailOnly), ["email:email", "email:follow_up", "email:closing"]);
  assert.deepEqual(days(emailOnly), [0, 7, 18]);

  // An office line with an extension can be called but not texted.
  const office = stepsFor(planById("standard"), { name: "A", email: "a@example.org", phone: "724-586-5022 ×3202" });
  assert.deepEqual(kinds(office), ["email:email", "call", "email:follow_up", "call", "email:closing"]);
  assert.deepEqual(days(office), [0, 3, 7, 11, 18]);
});

test("call first: a letter only when there's no email", () => {
  assert.deepEqual(kinds(stepsFor(planById("phone"), everything)), ["call", "text:after_call", "email:email", "call", "email:follow_up", "call"]);
  const noEmail = stepsFor(planById("phone"), { name: "A", phone: "724-555-0100", address: "1 Main St" });
  assert.deepEqual(kinds(noEmail), ["call", "text:after_call", "letter", "call", "call"]);
  assert.deepEqual(days(noEmail), [0, 0, 1, 5, 14]);
  const phoneOnly = stepsFor(planById("phone"), { name: "A", phone: "724-555-0100" });
  assert.deepEqual(kinds(phoneOnly), ["call", "text:after_call", "call", "call"]);
});

test("the first step is always today, even when earlier steps were left out", () => {
  for (const p of PLANS) for (const c of [everything, { email: "a@b.org" }, { phone: "724-555-0100" }, { address: "1 Main St" }]) {
    const steps = stepsFor(p, c);
    if (steps.length) assert.equal(steps[0].wait, 0, `${p.id}`);
  }
  assert.deepEqual(stepsFor(planById("standard"), { name: "Nobody" }), []);
  assert.deepEqual(stepsFor(null, everything), []);
});

test("which plans are offered, and which one is suggested", () => {
  assert.deepEqual(plansFor(everything).map((p) => p.id), ["standard", "phone", "light", "mail"]);
  assert.deepEqual(plansFor({ email: "a@b.org" }).map((p) => p.id), ["standard", "light"]);
  assert.deepEqual(plansFor({ phone: "724-555-0100" }).map((p) => p.id), ["phone"]);
  assert.deepEqual(plansFor({ address: "1 Main St" }).map((p) => p.id), ["mail"]);
  assert.deepEqual(plansFor({ name: "Nobody" }), []);
  assert.equal(suggestPlan(everything), "standard");
  assert.equal(suggestPlan({ phone: "724-555-0100", address: "1 Main St" }), "phone");
  assert.equal(suggestPlan({ address: "1 Main St" }), "mail");
  assert.equal(suggestPlan({ name: "Nobody" }), null);
  // The suggested plan is always one of the offered ones.
  for (const c of [everything, { email: "a@b.org" }, { phone: "1" }, { address: "x" }]) assert.ok(plansFor(c).some((p) => p.id === suggestPlan(c)));
});

test("extensions", () => {
  for (const p of ["724-586-5022 ×3202", "412-429-1555 ext. 28", "412-429-1555 x28", "724 555 0100 Ext 4"]) assert.ok(hasExtension(p), p);
  for (const p of ["724-555-0100", "(724) 555-0100", "", null]) assert.ok(!hasExtension(p), String(p));
  assert.deepEqual(canDo({ phone: "724-586-5022 x12" }), { email: false, call: true, text: false, letter: false });
});

test("no step lands on a weekend", () => {
  assert.equal(workday("2026-12-11"), "2026-12-11"); // a Friday
  assert.equal(workday("2026-12-12"), "2026-12-14"); // Saturday -> Monday
  assert.equal(workday("2026-12-13"), "2026-12-14"); // Sunday -> Monday
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  const steps = stepsFor(planById("standard"), everything);
  // Started Friday Dec 11: day 3 is Monday; the follow-up 4 days later is Friday; the next call 4 days on is a Tuesday.
  assert.deepEqual(expectedDates(steps, "2026-12-11"), ["2026-12-11", "2026-12-14", "2026-12-14", "2026-12-18", "2026-12-22", "2026-12-29"]);
  // Every plan, started on every day of two years: after the first step, nothing falls on a weekend or a holiday.
  for (const p of PLANS) for (let i = 0; i < 730; i++) {
    const start = addDays("2026-01-01", i);
    for (const d of expectedDates(stepsFor(p, everything), start).slice(1)) {
      // A text right after a first-day call is for that day, whatever day it is.
      if (d === start) continue;
      assert.ok(![0, 6].includes(new Date(d + "T12:00:00Z").getUTCDay()) && !isHoliday(d), `${p.id} from ${start}: ${d}`);
    }
  }
});

test("no step lands on a holiday", () => {
  assert.equal(workday("2026-12-25"), "2026-12-28"); // Christmas, a Friday -> Monday
  assert.equal(workday("2026-12-24"), "2026-12-28"); // Christmas Eve -> past Christmas and the weekend
  assert.equal(workday("2026-11-26"), "2026-11-30"); // Thanksgiving -> past the Friday after and the weekend
  assert.equal(workday("2026-11-27"), "2026-11-30");
  assert.equal(workday("2026-11-19"), "2026-11-19"); // the third Thursday is an ordinary day
  assert.equal(workday("2026-07-04"), "2026-07-06"); // July 4 on a Saturday
  assert.equal(workday("2027-07-04"), "2027-07-05"); // on a Sunday: Monday (the 5th is a plain Monday to this list)
  assert.equal(workday("2027-01-01"), "2027-01-04"); // New Year's Day, a Friday
  assert.equal(workday("2026-09-07"), "2026-09-08"); // Labor Day
  assert.equal(workday("2026-09-14"), "2026-09-14"); // the second Monday of September isn't
  assert.equal(workday("2027-05-31"), "2027-06-01"); // Memorial Day
  assert.equal(workday("2026-05-25"), "2026-05-26");
  assert.equal(workday("2026-05-18"), "2026-05-18");
  // Started Dec 11, 2026, "Call first" would put its last call on Christmas Day: it moves to the 28th.
  const phone = stepsFor(planById("phone"), { phone: "724-555-0100" });
  assert.deepEqual(expectedDates(phone, "2026-12-11"), ["2026-12-11", "2026-12-11", "2026-12-16", "2026-12-28"]);
});

test("what each step is called", () => {
  const steps = stepsFor(planById("standard"), everything);
  assert.deepEqual(steps.map((_, i) => stepName(steps, i, "Jim")), ["Email Jim", "Call Jim", "Text Jim if there's no answer", "Follow-up email", "Call Jim again", "Last email"]);
  const phone = stepsFor(planById("phone"), everything);
  assert.equal(stepName(phone, 2, "Jim"), "Email Jim");
  // The third call of a plan is the last one, and says so.
  assert.deepEqual(phone.map((_, i) => stepName(phone, i, "Jim")), ["Call Jim", "Text Jim if there's no answer", "Email Jim", "Call Jim again", "Follow-up email", "Call Jim one last time"]);
  assert.equal(planInWords(phone), "Call and a text, email, another call, follow-up email, a last call");
  assert.equal(stepName(stepsFor(planById("mail"), everything), 0, "Jim"), "Mail Jim a letter");
  assert.equal(planInWords(steps), "Email, call and a text, follow-up email, another call, last email");
  assert.equal(planInWords(stepsFor(planById("light"), { email: "a@b.org" })), "Email, follow-up email");
});

test("the stand-in words follow the house rules", () => {
  for (const t of [fallbackText("Jim", "Louis"), fallbackClosing("Jim"), fallbackText("", ""), fallbackClosing("")]) {
    assert.ok(!/[–—!]/.test(t), "no dashes or exclamation points");
    assert.ok(!/undefined|null/.test(t));
  }
  assert.ok(fallbackText("Jim", "Louis").length <= 200, "a text stays short");
  assert.match(fallbackText("Jim", "Louis"), /^Hi Jim, this is Louis with Waller Corporation/);
  assert.match(fallbackClosing("Jim"), /no problem at all/);
});
