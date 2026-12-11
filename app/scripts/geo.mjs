// Builds public/geo/territory.json: the county and town outlines the app's "Where we look" map draws.
//
// The outlines are the U.S. Census Bureau's cartographic boundary files (1:500,000, free to use). They change
// rarely (a borough merges, a city annexes land), so the built file is saved in the repository, and this script
// runs only when the list of counties (collectors/territory.yaml) changes or someone asks for it:
//
//   On GitHub:  Actions tab, "Refresh map boundaries", Run workflow.
//   By hand:    cd app && npm install --no-save mapshaper@0.8.21 && node scripts/geo.mjs
//               node scripts/geo.mjs --from <a folder holding the Census .zip files>
//
// Each state cuts its land up differently, so each takes different files:
//   Pennsylvania   county subdivisions: every township, borough and city, with no gaps and no overlaps.
//   Ohio           county subdivisions (townships, and the cities and villages that stand apart from any township)
//                  plus places (the cities and villages that sit inside a township).
//   West Virginia  places only (cities, towns and villages). Its county subdivisions are magisterial districts,
//                  which elect county officials and run nothing, so they aren't drawn.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TERRITORY = resolve(APP, "../collectors/territory.yaml");
const OUT = resolve(APP, "public/geo/territory.json");
const BASE = "https://www2.census.gov/geo/tiger";
const YEARS = [2025, 2024]; // newest first; the first year that downloads is used for every file
const FIPS = { PA: "42", OH: "39", WV: "54" };
const TOWN_FILES = { PA: ["cousub"], OH: ["cousub", "place"], WV: ["place"] };
// How much detail to keep. The page draws a county at most a few hundred pixels wide, so most of it can go.
const SIMPLIFY = process.env.GEO_SIMPLIFY || "30%";
const QUANTIZATION = process.env.GEO_QUANTIZATION || "40000";

const args = process.argv.slice(2);
const from = args.includes("--from") ? resolve(args[args.indexOf("--from") + 1]) : null;

function mapshaper(...cmd) {
  let bin;
  try {
    bin = createRequire(import.meta.url).resolve("mapshaper/bin/mapshaper");
  } catch {
    throw new Error("mapshaper isn't installed. Run: npm install --no-save mapshaper@0.8.21");
  }
  execFileSync(process.execPath, [bin, ...cmd, "-quiet"], { stdio: ["ignore", "inherit", "inherit"] });
}

async function download(url, to) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "waller-leads map build (github.com/20scanlonm/waller-leads)" } });
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      writeFileSync(to, Buffer.from(await res.arrayBuffer()));
      return true;
    } catch (err) {
      if (attempt === 3) throw new Error(`Couldn't download ${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
}

/** The .zip for one layer ("us"/"county", "42"/"cousub", ...), downloaded unless --from points at a folder of them. */
async function censusFile(work, year, area, layer) {
  const name = `cb_${year}_${area}_${layer}_500k.zip`;
  if (from) return existsSync(join(from, name)) ? join(from, name) : null;
  const to = join(work, name);
  return (await download(`${BASE}/GENZ${year}/shp/${name}`, to)) ? to : null;
}

const readGeo = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeGeo = (path, features) => writeFileSync(path, JSON.stringify({ type: "FeatureCollection", features }));
// "Cecil township" minus "Cecil" = "township". The Census Bureau writes the kind after the name in these states.
const KIND = 'NAMELSAD.indexOf(NAME) === 0 ? NAMELSAD.slice(NAME.length).trim() : ""';

async function main() {
  const territory = parse(readFileSync(TERRITORY, "utf8"));
  const wanted = territory.counties.map((c) => ({ name: c.name, state: c.state }));
  const states = [...new Set(wanted.map((c) => c.state))];
  for (const st of states) if (!FIPS[st]) throw new Error(`geo.mjs doesn't know the state "${st}" yet: add it to FIPS and TOWN_FILES.`);

  const work = mkdtempSync(join(tmpdir(), "waller-geo-"));
  try {
    // The first year whose county file is there sets the year for everything.
    let year = null;
    let countyZip = null;
    for (const y of YEARS) {
      countyZip = await censusFile(work, y, "us", "county");
      if (countyZip) { year = y; break; }
    }
    if (!countyZip) throw new Error(`No county boundary file found for ${YEARS.join(" or ")}.`);

    // 1. Counties in Waller's range.
    const byState = {};
    for (const c of wanted) (byState[FIPS[c.state]] ||= []).push(c.name);
    const countiesPath = join(work, "counties.json");
    mapshaper("-i", countyZip,
      "-filter", `(${JSON.stringify(byState)}[STATEFP] || []).indexOf(NAME) > -1`,
      "-each", `id = GEOID, name = NAME, st = ${JSON.stringify(Object.fromEntries(Object.entries(FIPS).map(([k, v]) => [v, k])))}[STATEFP]`,
      "-filter-fields", "id,name,st",
      "-o", countiesPath, "format=geojson");
    const counties = readGeo(countiesPath).features;
    const have = new Set(counties.map((f) => `${f.properties.name}|${f.properties.st}`));
    const missing = wanted.filter((c) => !have.has(`${c.name}|${c.state}`));
    if (missing.length) throw new Error(`The Census file has no county named: ${missing.map((c) => `${c.name}, ${c.state}`).join("; ")}. Check the spelling in collectors/territory.yaml.`);
    if (counties.length !== wanted.length) throw new Error(`Expected ${wanted.length} counties, got ${counties.length}.`);
    const countyIds = counties.map((f) => f.properties.id);

    // 2. Towns, state by state.
    const towns = [];
    const places = [];
    for (const st of states) {
      const fips = FIPS[st];
      const subCodes = new Set();
      for (const layer of TOWN_FILES[st]) {
        const zip = await censusFile(work, year, fips, layer);
        if (!zip) throw new Error(`No ${layer} boundary file for ${st} in ${year}.`);
        const out = join(work, `${layer}_${fips}.json`);
        if (layer === "cousub") {
          mapshaper("-i", zip,
            // "00000" is water with no town (Lake Erie).
            "-filter", `${JSON.stringify(countyIds)}.indexOf(STATEFP + COUNTYFP) > -1 && COUSUBFP !== "00000"`,
            "-each", `id = GEOID, c = STATEFP + COUNTYFP, name = NAME, kind = ${KIND}, fp = COUSUBFP`,
            "-filter-fields", "id,c,name,kind,fp",
            "-o", out, "format=geojson");
          for (const f of readGeo(out).features) {
            subCodes.add(f.properties.fp);
            delete f.properties.fp;
            towns.push(f);
          }
        } else {
          mapshaper("-i", zip,
            // Census designated places (CDPs) are neighborhoods with a name, not towns with a government.
            "-filter", "!/ CDP$/.test(NAMELSAD)",
            // Which county is it in? The one it overlaps most. Places outside Waller's range match none and drop out.
            "-join", countiesPath, "largest-overlap", "fields=id", "prefix=county_",
            "-filter", "county_id != null",
            "-each", `id = GEOID, c = county_id, name = NAME, kind = ${KIND}, fp = PLACEFP`,
            "-filter-fields", "id,c,name,kind,fp",
            "-o", out, "format=geojson");
          for (const f of readGeo(out).features) {
            // A city that stands apart from any township is already in the county subdivisions, under the same code.
            if (subCodes.has(f.properties.fp)) continue;
            delete f.properties.fp;
            places.push(f);
          }
        }
      }
    }

    // 3. One small file: shared borders stored once, detail cut down, coordinates rounded.
    const inputs = [countiesPath];
    if (towns.length) { writeGeo(join(work, "towns.json"), towns); inputs.push(join(work, "towns.json")); }
    if (places.length) { writeGeo(join(work, "places.json"), places); inputs.push(join(work, "places.json")); }
    const topoPath = join(work, "territory.json");
    mapshaper("-i", ...inputs, "combine-files",
      "-simplify", SIMPLIFY, "keep-shapes", "target=*",
      "-o", topoPath, "format=topojson", `quantization=${QUANTIZATION}`, "id-field=id", "target=*");
    const topo = readGeo(topoPath);
    for (const layer of ["counties", "towns", "places"]) {
      topo.objects[layer] ||= { type: "GeometryCollection", geometries: [] };
      // Each shape's id sits beside its properties already.
      for (const g of topo.objects[layer].geometries) delete g.properties.id;
    }
    topo.meta = { source: "U.S. Census Bureau cartographic boundary files, 1:500,000", year };
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(topo));

    const n = (k) => topo.objects[k].geometries.length;
    console.log(`Wrote ${OUT}`);
    console.log(`  ${n("counties")} counties, ${n("towns")} county subdivisions, ${n("places")} places; Census year ${year}`);
    console.log(`  ${(statSync(OUT).size / 1024).toFixed(0)} KB (simplify ${SIMPLIFY}, quantization ${QUANTIZATION})`);
    for (const st of states) {
      const ids = new Set(counties.filter((f) => f.properties.st === st).map((f) => f.properties.id));
      console.log(`  ${st}: ${ids.size} counties, ${towns.filter((f) => ids.has(f.properties.c)).length} county subdivisions, ${places.filter((f) => ids.has(f.properties.c)).length} places`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
