/**
 * All 14 Kerala districts by name. Most have no row in the `districts`
 * table at all — only Idukki and Kottayam do (real boundary polygons from
 * the geohacker/kerala GeoJSON). This list exists so the coverage panel's
 * API can name every district honestly, including the ones with a live CWC
 * gauge but no boundary row (Pathanamthitta, Ernakulam), rather than only
 * the 2 that happen to have a database row.
 */
export const KERALA_DISTRICTS = [
  "Alappuzha",
  "Ernakulam",
  "Idukki",
  "Kannur",
  "Kasaragod",
  "Kollam",
  "Kottayam",
  "Kozhikode",
  "Malappuram",
  "Palakkad",
  "Pathanamthitta",
  "Thiruvananthapuram",
  "Thrissur",
  "Wayanad",
] as const;
