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
