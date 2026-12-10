// Writes public/data/meta.json: when this copy of the data was built, from the last data commit's date if git has it.
import { execSync } from "node:child_process";
import { writeFileSync, statSync } from "node:fs";
let updated = null;
try {
  updated = execSync("git log -1 --format=%cI -- ../data/projects.json", { encoding: "utf8" }).trim() || null;
} catch {}
if (!updated) updated = statSync("../data/projects.json").mtime.toISOString();
writeFileSync("public/data/meta.json", JSON.stringify({ data_updated: updated, built: new Date().toISOString() }));
console.log("data updated", updated);
