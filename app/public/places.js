// Matching a town's name, the way people and documents write it, to the Census Bureau's name for that town.
// Used twice: when the app is built (each source's "town:" line is placed on the map) and in the page (each lead's
// town is counted on the map). No page or build code in here, so both can load it.

const KIND = {
  township: "township", townships: "township", twp: "township", "twp.": "township", twsp: "township",
  borough: "borough", boroughs: "borough", boro: "borough",
  city: "city", cities: "city", town: "town", village: "village", villages: "village", municipality: "municipality",
};

/** "Muddy Creek" and "Muddycreek" are one name; so are "St. Clair" and "Saint Clair", "Mt." and "Mount". */
export function nameKey(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\bst\.\s*|\bst\s+(?=[a-z])/g, "saint ")
    .replace(/\bmt\.\s*|\bmt\s+(?=[a-z])/g, "mount ")
    .replace(/[^a-z0-9]/g, "");
}

/** "Adams and Cranberry Townships" -> [{ full: "Adams", base: "Adams", kind: "township" }, { ... "Cranberry" ... }]. */
export function splitTowns(text) {
  const whole = String(text || "").replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
  if (!whole) return [];
  // A plural at the very end ("... Townships") names the kind of every town in the list.
  const last = whole.split(" ").at(-1).toLowerCase();
  const shared = /s$/.test(last) && KIND[last] ? KIND[last] : "";
  const out = [];
  for (let part of whole.split(/\s*(?:\/|&|;|,|\band\b)\s*/i)) {
    part = part.trim();
    if (!part) continue;
    let base = part;
    let kind = "";
    const lead = /^(city|borough|township|town|village|municipality)\s+of\s+(.+)$/i.exec(part);
    if (lead) {
      kind = KIND[lead[1].toLowerCase()];
      base = lead[2];
      part = base;
    } else {
      const words = part.split(" ");
      const tail = KIND[words.at(-1).toLowerCase()];
      if (tail && words.length > 1) {
        kind = tail;
        base = words.slice(0, -1).join(" ");
        // "Jackson Townships" is a list of one; the full name to try is without the plural.
        if (/s$/.test(words.at(-1).toLowerCase())) part = base;
      }
    }
    out.push({ full: part, base, kind: kind || shared });
  }
  return out;
}

/**
 * The towns a piece of text names, out of one county's towns ([{ id, name, kind }]). Returns their ids.
 * Nothing is guessed: "Butler" in Butler County could be the city or the township, so it matches neither.
 */
export function matchTowns(text, towns) {
  const ids = [];
  const keyOf = (t) => (t.key ??= nameKey(t.name)); // worked out once per town
  for (const { full, base, kind } of splitTowns(text)) {
    // 1. The whole name as written: "Evans City" is a borough called Evans City, not a city called Evans.
    const fullKey = nameKey(full);
    let hit = towns.filter((t) => keyOf(t) === fullKey);
    // Two towns share that name (Butler city and Butler township): the kind decides, if one was written.
    if (hit.length > 1 && kind && full === base) hit = hit.filter((t) => t.kind === kind);
    if (hit.length !== 1 && base !== full) {
      // 2. The name without its kind word, and the kind has to agree: "Butler Township".
      const baseKey = nameKey(base);
      const named = towns.filter((t) => keyOf(t) === baseKey);
      const agree = named.filter((t) => t.kind === kind);
      // 3. The document got the kind wrong ("Zelienople Township" is a borough) but only one town has the name.
      hit = agree.length === 1 ? agree : named.length === 1 ? named : [];
    }
    if (hit.length === 1 && !ids.includes(hit[0].id)) ids.push(hit[0].id);
  }
  return ids;
}
