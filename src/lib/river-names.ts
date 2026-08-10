/**
 * Same normalization used when merging river segments in db/fetch-rivers.ts
 * (duplicated there since that script is a standalone one-off, not part of
 * the app bundle). Strips a trailing generic "river"/"stream" word so e.g.
 * a dam's linked_river_name of "Periyar" matches a river named "Periyar
 * River", without touching names that fuse a native word for river into one
 * token (e.g. "Muvattupuzha").
 */
export function normalizeRiverName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+(river|stream)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * "vadayattu river" -> "Vadayattu River", "VANDIPERIYAR" -> "Vandiperiyar".
 * rivers.name is raw OSM data — inconsistently cased (some all-caps, some
 * already-clean, some all-lowercase) since it's never been through any
 * formatting step. This is display-only: never write the result back to
 * the database, and never feed it into normalizeRiverName's matching (that
 * already lowercases its own input, so casing doesn't matter there).
 */
export function titleCase(name: string): string {
  return name
    .toLowerCase()
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

// Generic river/channel words that sometimes appear as the raw OSM name's
// own trailing word — not fused into one token the way "Periyar" or
// "Muvattupuzha" are, but written out separately: "Thodupuzha River",
// "Edakochi Kayal", "valormangalam thodu" are all real names seen in this
// app's data. "stream" isn't confirmed in real data but matches
// normalizeRiverName's own trailing-word list above, kept consistent here.
const GENERIC_WATERWAY_WORDS = ["river", "stream", "thodu", "kayal"];

/**
 * " river" if titleCasedName doesn't already end in one of
 * GENERIC_WATERWAY_WORDS (case-insensitive, whole trailing word only), so a
 * sentence template that appends its own "river" after a name doesn't
 * double up into "Vadayattu River river" or "Edakochi Kayal river". Returns
 * "" when the name already carries its own river word — the caller's
 * template already has the right spacing on both sides for that case.
 */
export function riverWordSuffix(titleCasedName: string): string {
  const lastWord = titleCasedName.trim().split(/\s+/).pop()?.toLowerCase() ?? "";
  return GENERIC_WATERWAY_WORDS.includes(lastWord) ? "" : " river";
}
