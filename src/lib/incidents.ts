export interface Incident {
  id: string;
  type: string;
  severity: number;
  description: string | null;
  reported_at: string;
  lat: number;
  lng: number;
}

/**
 * Severity colours, resolved from the hazard tokens in globals.css so the
 * markers, legend and popups can't drift apart from the design system.
 */
export const SEVERITY_BANDS = [
  { min: 4, max: 5, color: "var(--hazard-critical)", label: "Severe / Critical", range: "4-5" },
  { min: 3, max: 3, color: "var(--hazard-severe)", label: "Moderate", range: "3" },
  { min: 1, max: 2, color: "var(--hazard-watch)", label: "Minor", range: "1-2" },
] as const;

export function severityColor(severity: number): string {
  if (severity >= 4) return "var(--hazard-critical)";
  if (severity === 3) return "var(--hazard-severe)";
  return "var(--hazard-watch)";
}

export function severityLabel(severity: number): string {
  if (severity >= 5) return "Critical";
  if (severity === 4) return "Severe";
  if (severity === 3) return "Moderate";
  return "Minor";
}

/** "landslide" -> "Landslide", "road_block" -> "Road block". */
export function typeLabel(type: string): string {
  const spaced = type.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const MINUTE = 60;
const HOUR = MINUTE * 60;
const DAY = HOUR * 24;

/** e.g. "Reported 3 hours ago". Falls back to a date past ~30 days. */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const seconds = Math.floor((now.getTime() - new Date(iso).getTime()) / 1000);

  if (seconds < 0) return "just now";
  if (seconds < MINUTE) return "just now";

  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

  if (seconds < HOUR) return plural(Math.floor(seconds / MINUTE), "minute");
  if (seconds < DAY) return plural(Math.floor(seconds / HOUR), "hour");
  if (seconds < DAY * 30) return plural(Math.floor(seconds / DAY), "day");

  return new Date(iso).toLocaleDateString();
}
