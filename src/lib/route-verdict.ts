import { SEVERITY_BANDS, type Incident } from "@/lib/incidents";
import type { RiverCrossingTrend } from "@/lib/river-discharge";
import type { GaugeCrossing } from "@/lib/cwc-gauge";
import type { RouteCoverage } from "@/lib/coverage";
import { titleCase, riverWordSuffix } from "@/lib/river-names";

export type VerdictTier = "none" | "warning" | "serious" | "unassessable";

export interface RouteVerdict {
  tier: VerdictTier;
  /** Exact locked wording — never edit ad hoc at a call site. */
  headline: string;
  /** Plain-language, jargon-free. Null only for the "none" tier, where the
   * headline alone is the whole story. */
  detail: string | null;
  /** True when part (but not all) of the route falls outside
   * districts.boundary coverage — the tier above still reflects whatever
   * evidence exists, this just flags that the picture is incomplete. */
  limited?: boolean;
  /** Only set alongside limited: true — how much of the route's length
   * wasn't checked. */
  uncoveredKm?: number;
  /** Plain-language "Checked as of ..." timestamp (server time, IST) —
   * present on every tier, including "unassessable". A route with no data
   * still got checked at that moment; we just had nothing to check it
   * against. Never embedded inline in `detail` — always this separate
   * field, so the UI can render it as its own line consistently across
   * tiers instead of "none" alone burying it mid-sentence. */
  checkedAt: string;
}

const NONE_HEADLINE = "No warnings flagged";
const WARNING_HEADLINE = "Warning signs on this route";
const SERIOUS_HEADLINE = "Serious hazards flagged";
const UNASSESSABLE_HEADLINE = "This route is outside our monitored area";
const UNASSESSABLE_DETAIL =
  "We currently have no incident, river, or hazard data for this route. We have nothing to tell you about it — good or bad.";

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
  gaugeCrossings: GaugeCrossing[];
  coverage: RouteCoverage;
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

function formatIstTime(isoString: string): string {
  const formatted = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(isoString));
  return `${formatted} IST`;
}

function formatIstTimestamp(date: Date): string {
  const formatted = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
  return `${formatted} IST`;
}

/**
 * The mandatory, non-null "none" detail at full (100%) coverage — a "none"
 * verdict here means real absence of findings against real coverage, which
 * reads very differently from "unassessable" (no data to judge from at
 * all), so it says so explicitly rather than leaving detail null the way
 * an uncovered "none" used to. The closing sentence is exact, locked
 * wording — never edit ad hoc at a call site.
 *
 * No inline "checked as of" here anymore — that used to be embedded
 * mid-sentence for this tier only; now every tier gets the same timestamp
 * via the separate RouteVerdict.checkedAt field instead, so it doesn't
 * appear twice for "none" while every other tier has just the one line.
 */
function buildFullCoverageNoneDetail(totalKm: number): string {
  return (
    `Nothing flagged along this route. Fully covered by our monitored area (100%, ${totalKm.toFixed(1)} km). ` +
    `This is not a safety clearance — conditions can change faster than our sources update.`
  );
}

/**
 * A gauge crossing's clause names real numbers (water level, threshold,
 * reading time) rather than the vague "running higher than usual" phrasing
 * used for GloFAS river trends — deliberate: this signal is a measured
 * value against a published government threshold, not a model estimate, so
 * the "why" should show its work rather than compress it away.
 */
function buildGaugeClause(gauge: GaugeCrossing): string {
  const level = gauge.dangerCrossed ? "danger" : "warning";
  const threshold = gauge.dangerCrossed ? gauge.danger_level : gauge.warning_level;
  const time = gauge.reading_time ? ` (as of ${formatIstTime(gauge.reading_time)})` : "";
  const riverName = titleCase(gauge.river_name);
  return (
    `the ${riverName}${riverWordSuffix(riverName)} at ${titleCase(gauge.station_name)} reading ${gauge.water_level}m, ` +
    `above its ${level} level of ${threshold}m${time}`
  );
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
  gaugeCrossings: GaugeCrossing[];
}): string | null {
  const parts: string[] = [];

  if (input.confirmedCount > 0) {
    parts.push(pluralize(input.confirmedCount, "confirmed incident"));
  }
  if (input.unconfirmedCount > 0) {
    parts.push(pluralize(input.unconfirmedCount, "unverified report"));
  }
  for (const gauge of input.gaugeCrossings) {
    parts.push(buildGaugeClause(gauge));
  }
  if (input.risingRivers.length === 1) {
    const riverName = titleCase(input.risingRivers[0].river_name);
    parts.push(`the ${riverName}${riverWordSuffix(riverName)} running higher than usual`);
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
 * CONFIDENCE CAP (do not weaken): river trends are always a model estimate
 * (never "confirmed" in the sense this function cares about) and a
 * flood-hazard-zone crossing is a static historical hazard classification,
 * not a live confirmed event — so neither one, no matter how extreme (a
 * "volatile" river, a deep flood-hazard class), can alone push the verdict
 * past "warning". Only incidents with status "confirmed" and severity at
 * or above the existing Severe/Critical band can unlock "serious".
 *
 * As of 2026-08-05, one additional path can reach "serious" without a
 * confirmed incident: a live CWC gauge reading at or above its own
 * published Danger Level for a river the route crosses, subject to a
 * 3-hour freshness ceiling (see getGaugeCrossings in cwc-gauge.ts). This is
 * a real physical measurement against a real published government
 * threshold, not a model output — it is categorically different from the
 * GloFAS/JRC signals this cap was written to constrain, which remain
 * capped exactly as before.
 *
 * Not part of the cap itself, but reuses its "confirmed hazard" carve-out:
 * synthesizeRouteVerdict (below) requires real districts.boundary coverage
 * as a precondition for "none" — a route we never actually checked cannot
 * be called clear. Whatever this function returns for serious/warning/none
 * assumes that precondition already holds; it says nothing about coverage
 * itself.
 */
function determineEvidenceTier(
  input: Pick<RouteVerdictInput, "flaggedIncidents" | "riverTrends" | "floodedCrossing" | "gaugeCrossings">
): Omit<RouteVerdict, "checkedAt"> {
  const confirmed = input.flaggedIncidents.filter((i) => i.status === "confirmed");
  const unconfirmed = input.flaggedIncidents.filter((i) => i.status !== "confirmed");
  const confirmedSerious = confirmed.filter((i) => i.severity >= SERIOUS_SEVERITY_THRESHOLD);
  const risingRivers = input.riverTrends.filter((r) => r.trend?.direction === "rising");
  const hasFloodCrossing = (input.floodedCrossing?.depth_classes.length ?? 0) > 0;
  const dangerGauges = input.gaugeCrossings.filter((g) => g.dangerCrossed);
  const warningGauges = input.gaugeCrossings.filter((g) => g.warningCrossed);

  if (confirmedSerious.length > 0 || dangerGauges.length > 0) {
    return {
      tier: "serious",
      headline: SERIOUS_HEADLINE,
      detail: buildDetail({
        confirmedCount: confirmed.length,
        unconfirmedCount: unconfirmed.length,
        risingRivers,
        hasFloodCrossing,
        gaugeCrossings: dangerGauges,
      }),
    };
  }

  const hasWarningSignal =
    confirmed.length > 0 ||
    unconfirmed.length > 0 ||
    risingRivers.length > 0 ||
    hasFloodCrossing ||
    warningGauges.length > 0;

  if (hasWarningSignal) {
    return {
      tier: "warning",
      headline: WARNING_HEADLINE,
      detail: buildDetail({
        confirmedCount: confirmed.length,
        unconfirmedCount: unconfirmed.length,
        risingRivers,
        hasFloodCrossing,
        gaugeCrossings: warningGauges,
      }),
    };
  }

  return { tier: "none", headline: NONE_HEADLINE, detail: null };
}

/**
 * The single place tier selection happens — never duplicate this logic in
 * the route handler or a UI component.
 *
 * COVERAGE GATE (added alongside the confidence cap above, same spirit):
 * coverage is a precondition for "none", not just another signal. Zero
 * districts.boundary coverage produces "unassessable" regardless of what
 * determineEvidenceTier() would otherwise have concluded — a route with no
 * data is not the same claim as a route we checked and found clear, and
 * this function must never conflate the two. The one exception is the same
 * one the confidence cap already carves out: a confirmed-serious incident
 * or a danger-crossing gauge reading is real regardless of what we
 * generally monitor there, so it still wins even at zero coverage. Partial
 * coverage (0 < coveredFraction < 1) doesn't change the tier at all — it
 * runs the same evidence logic and attaches a limited/uncoveredKm modifier
 * so both the finding and the gap are visible together.
 */
export function synthesizeRouteVerdict(input: RouteVerdictInput): RouteVerdict {
  // Computed once, attached to every return below — server time at
  // generation, same for whichever tier this call resolves to.
  const checkedAt = formatIstTimestamp(new Date());

  const { coveredFraction, totalKm, coveredKm } = input.coverage;
  const uncoveredKm = totalKm - coveredKm;

  const confirmedSerious = input.flaggedIncidents.filter(
    (i) => i.status === "confirmed" && i.severity >= SERIOUS_SEVERITY_THRESHOLD
  );
  const dangerGauges = input.gaugeCrossings.filter((g) => g.dangerCrossed);
  const hasConfirmedSeriousEvidence = confirmedSerious.length > 0 || dangerGauges.length > 0;

  if (coveredFraction === 0 && !hasConfirmedSeriousEvidence) {
    return { tier: "unassessable", headline: UNASSESSABLE_HEADLINE, detail: UNASSESSABLE_DETAIL, checkedAt };
  }

  const base = determineEvidenceTier(input);

  if (coveredFraction === 0) {
    // Only reachable with hasConfirmedSeriousEvidence true (see above) — a
    // confirmed hazard is a confirmed hazard regardless of coverage, so
    // this returns as-is with no coverage modifier attached.
    return { ...base, checkedAt };
  }

  if (coveredFraction >= 1) {
    if (base.tier !== "none") return { ...base, checkedAt };
    return { ...base, detail: buildFullCoverageNoneDetail(totalKm), checkedAt };
  }

  // 0 < coveredFraction < 1 — same tier as determineEvidenceTier decided,
  // but prepended with the coverage gap so the finding and the gap are
  // never shown one without the other. For a "none" base (detail: null),
  // this correctly reduces to just the gap sentence on its own.
  const gapSentence = `${uncoveredKm.toFixed(1)} km of this ${totalKm.toFixed(1)} km route is outside our monitored area and wasn't checked. `;
  return {
    ...base,
    detail: `${gapSentence}${base.detail ?? ""}`,
    limited: true,
    uncoveredKm,
    checkedAt,
  };
}
