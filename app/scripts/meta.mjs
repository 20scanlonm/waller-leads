// Copies the data files into public/data and writes meta.json: when this copy of the data was made.
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
mkdirSync("public/data", { recursive: true });
copyFileSync("../data/projects.json", "public/data/projects.json");
// Research arrives after the first research run; until then the app shows an empty list.
if (existsSync("../data/research.json")) copyFileSync("../data/research.json", "public/data/research.json");
else writeFileSync("public/data/research.json", "{}");
// Names printed on posted plan drawings, grouped by lead.
const parties = {};
if (existsSync("../data/plansets.json")) {
  const plans = JSON.parse(readFileSync("../data/plansets.json", "utf8"));
  for (const [url, v] of Object.entries(plans)) {
    if (!v.project_id || !(v.parties || []).length) continue;
    (parties[v.project_id] ||= []).push({ url, link_text: v.link_text, project_name: v.project_name, building: v.building || null, address: v.address || null, parties: v.parties });
  }
}
writeFileSync("public/data/parties.json", JSON.stringify(parties));
// What the daily run spent (reader, plan drawings, research), one row per step per run.
const spend = existsSync("../data/spend.jsonl")
  ? readFileSync("../data/spend.jsonl", "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l))
  : [];
writeFileSync("public/data/spend.json", JSON.stringify(spend));
let updated = null;
try {
  updated = execSync("git log -1 --format=%cI -- ../data/projects.json", { encoding: "utf8" }).trim() || null;
} catch {}
if (!updated) updated = statSync("../data/projects.json").mtime.toISOString();
// What broke in the last daily run (wl/alert.py): shown on Results and in the Monday summary.
let problems = [];
let problemsChecked = null;
if (existsSync("../state/problems.json")) {
  try {
    const p = JSON.parse(readFileSync("../state/problems.json", "utf8"));
    problems = p.problems || [];
    problemsChecked = p.checked_at || null;
  } catch {}
}
writeFileSync("public/data/meta.json", JSON.stringify({ data_updated: updated, built: new Date().toISOString(), problems, problems_checked: problemsChecked }));
console.log("data updated", updated);
// The "Where we look" map: which sources cover which county and town (scripts/coverage.mjs). The map is extra, so a
// problem here must never stop the app from being built; the page says the map couldn't be drawn.
try {
  const { coverageFromRepo } = await import("./coverage.mjs");
  const coverage = coverageFromRepo("..");
  writeFileSync("public/data/coverage.json", JSON.stringify(coverage));
  console.log("map:", JSON.stringify(coverage.summary));
  for (const note of coverage.notes) console.warn("map note:", note);
} catch (err) {
  writeFileSync("public/data/coverage.json", JSON.stringify({ error: String(err?.message || err) }));
  console.warn("map: couldn't be built:", err?.message || err);
}
