import { SEVERITY_BANDS, type Incident } from "@/lib/incidents";
import type { RiverCrossingTrend } from "@/lib/river-discharge";

export type VerdictTier = "none" | "warning" | "serious";

export interface RouteVerdict {
  tier: VerdictTier;
  /** Exact locked wording — never edit ad hoc at a call site. */
  headline: string;
  /** Plain-language, jargon-free. Null only for the "none" tier, where the
   * headline alone is the whole story. */
  detail: string | null;
}

const NONE_HEADLINE = "No warnings flagged";
const WARNING_HEADLINE = "Warning signs on this route";
const SERIOUS_HEADLINE = "Serious hazards flagged";

// Reuses the existing "Severe / Critical" severity band rather than a new
// magic number — same threshold the incident legend and marker pulse
// already use.
const SERIOUS_SEVERITY_THRESHOLD = SEVERITY_BANDS[0].min;

export interface FloodedCrossingInput {
  depth_classes: number[];
  total_crossing_meters: number;
}

export interface RouteVerdictInput {
  flaggedIncidents: Pick<Incident, "status" | "severity">[];
  riverTrends: RiverCrossingTrend[];
  floodedCrossing: FloodedCrossingInput | null;
}

function joinWithAnd(parts: string[]): string {
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Turns the tier's underlying signals into one plain-language clause — no
 * "severity 3", "GloFAS", "depth class", or uncertainty-tier jargon.
 * "Confirmed" and "unverified" are plain English, not internal terms, and
 * are exactly the honesty distinction the whole feature exists to surface.
 */
function buildDetail(input: {
  confirmedCount: number;
  unconfirmedCount: number;
  risingRivers: RiverCrossingTrend[];
  hasFloodCrossing: boolean;
}): string | null {
  const parts: string[] = [];

  if (input.confirmedCount > 0) {
    parts.push(pluralize(input.confirmedCount, "confirmed incident"));
  }
  if (input.unconfirmedCount > 0) {
    parts.push(pluralize(input.unconfirmedCount, "unverified report"));
  }
  if (input.risingRivers.length === 1) {
    parts.push(`the ${input.risingRivers[0].river_name} river running higher than usual`);
  } else if (input.risingRivers.length > 1) {
    parts.push(`${input.risingRivers.length} rivers running higher than usual`);
  }
  if (input.hasFloodCrossing) {
    parts.push("a stretch of mapped flood risk");
  }

  if (parts.length === 0) return null;
  return `${joinWithAnd(parts)}.`;
}

/**
 * The single place tier selection happens — never duplicate this logic in
 * the route handler or a UI component.
 *
 * CONFIDENCE CAP (do not weaken): river trends are always a model estimate
 * (never "confirmed" in the sense this function cares about) and a
 * flood-hazard-zone crossing is a static historical hazard classification,
 * not a live confirmed event — so neither one, no matter how extreme (a
 * "volatile" river, a deep flood-hazard class), can alone push the verdict
 * past "warning". Only incidents with status "confirmed" and severity at
 * or above the existing Severe/Critical band can unlock "serious".
 */
export function synthesizeRouteVerdict(input: RouteVerdictInput): RouteVerdict {
  const confirmed = input.flaggedIncidents.filter((i) => i.status === "confirmed");
  const unconfirmed = input.flaggedIncidents.filter((i) => i.status !== "confirmed");
  const confirmedSerious = confirmed.filter((i) => i.severity >= SERIOUS_SEVERITY_THRESHOLD);
  const risingRivers = input.riverTrends.filter((r) => r.trend?.direction === "rising");
  const hasFloodCrossing = (input.floodedCrossing?.depth_classes.length ?? 0) > 0;

  if (confirmedSerious.length > 0) {
    return {
      tier: "serious",
      headline: SERIOUS_HEADLINE,
      detail: buildDetail({
        confirmedCount: confirmed.length,
        unconfirmedCount: unconfirmed.length,
        risingRivers,
        hasFloodCrossing,
      }),
    };
  }

  const hasWarningSignal =
    confirmed.length > 0 || unconfirmed.length > 0 || risingRivers.length > 0 || hasFloodCrossing;

  if (hasWarningSignal) {
    return {
      tier: "warning",
      headline: WARNING_HEADLINE,
      detail: buildDetail({
        confirmedCount: confirmed.length,
        unconfirmedCount: unconfirmed.length,
        risingRivers,
        hasFloodCrossing,
      }),
    };
  }

  return { tier: "none", headline: NONE_HEADLINE, detail: null };
}
