// Copies the data files into public/data and writes meta.json: when this copy of the data was made.
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
mkdirSync("public/data", { recursive: true });
copyFileSync("../data/projects.json", "public/data/projects.json");
// Research arrives after the first research run; until then the app shows an empty list.
if (existsSync("../data/research.json")) copyFileSync("../data/research.json", "public/data/research.json");
else writeFileSync("public/data/research.json", "{}");
let updated = null;
try {
  updated = execSync("git log -1 --format=%cI -- ../data/projects.json", { encoding: "utf8" }).trim() || null;
} catch {}
if (!updated) updated = statSync("../data/projects.json").mtime.toISOString();
writeFileSync("public/data/meta.json", JSON.stringify({ data_updated: updated, built: new Date().toISOString() }));
console.log("data updated", updated);
