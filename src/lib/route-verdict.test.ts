import { describe, expect, it } from "vitest";
import { synthesizeRouteVerdict, type RouteVerdictInput } from "@/lib/route-verdict";
import type { Incident } from "@/lib/incidents";
import type { GaugeCrossing } from "@/lib/cwc-gauge";
import type { RouteCoverage } from "@/lib/coverage";
import type { RiverCrossingTrend } from "@/lib/river-discharge";

/**
 * Covers only the coverage-gating wrapper added around determineEvidenceTier
 * (the "unassessable"/"limited" logic) — not the underlying incident/gauge/
 * GloFAS tier-selection rules themselves, which already had whatever test
 * coverage they had before this file existed. All inputs are synthetic; no
 * DB or network access.
 */

function coverage(overrides: Partial<RouteCoverage> = {}): RouteCoverage {
  return { totalKm: 100, coveredKm: 100, coveredFraction: 1, uncoveredSegments: [], ...overrides };
}

function baseInput(overrides: Partial<RouteVerdictInput> = {}): RouteVerdictInput {
  return {
    flaggedIncidents: [],
    riverTrends: [],
    floodedCrossing: null,
    gaugeCrossings: [],
    coverage: coverage(),
    ...overrides,
  };
}

function confirmedSeriousIncident(): Pick<Incident, "status" | "severity"> {
  return { status: "confirmed", severity: 5 };
}

function unconfirmedIncident(): Pick<Incident, "status" | "severity"> {
  return { status: "unconfirmed", severity: 2 };
}

function dangerGauge(overrides: Partial<GaugeCrossing> = {}): GaugeCrossing {
  return {
    river_id: "river-1",
    river_name: "Test River",
    lat: 10,
    lng: 76,
    station_code: "TEST-001",
    station_name: "TESTSTATION",
    warning_level: 5,
    danger_level: 6,
    highest_flood_level: 8,
    water_level: 6.5,
    reading_time: new Date().toISOString(),
    available: true,
    dangerCrossed: true,
    warningCrossed: true,
    distance_from_crossing_m: 250,
    ...overrides,
  };
}

describe("synthesizeRouteVerdict — coverage gate", () => {
  describe("coveredFraction === 0", () => {
    it("returns unassessable with no confirmed-serious evidence", () => {
      const result = synthesizeRouteVerdict(
        baseInput({ coverage: coverage({ coveredFraction: 0, coveredKm: 0, totalKm: 50 }) })
      );

      expect(result.tier).toBe("unassessable");
      expect(result.headline).toBe("This route is outside our monitored area");
      expect(result.detail).toBe(
        "We currently have no incident, river, or hazard data for this route. We have nothing to tell you about it — good or bad."
      );
      expect(result.limited).toBeUndefined();
      expect(result.uncoveredKm).toBeUndefined();
      // Still checked at that moment — we just had nothing to check against.
      expect(result.checkedAt).toMatch(/ IST$/);
    });

    it("still returns unassessable when only warning-tier evidence exists (an unconfirmed report alone doesn't override)", () => {
      const result = synthesizeRouteVerdict(
        baseInput({
          flaggedIncidents: [unconfirmedIncident()],
          coverage: coverage({ coveredFraction: 0, coveredKm: 0, totalKm: 50 }),
        })
      );

      expect(result.tier).toBe("unassessable");
    });

    it("keeps serious when a confirmed-serious incident is present — unassessable does not override it", () => {
      const result = synthesizeRouteVerdict(
        baseInput({
          flaggedIncidents: [confirmedSeriousIncident()],
          coverage: coverage({ coveredFraction: 0, coveredKm: 0, totalKm: 50 }),
        })
      );

      expect(result.tier).toBe("serious");
      expect(result.limited).toBeUndefined();
    });

    it("keeps serious when a danger-crossing gauge reading is present — unassessable does not override it", () => {
      const result = synthesizeRouteVerdict(
        baseInput({
          gaugeCrossings: [dangerGauge()],
          coverage: coverage({ coveredFraction: 0, coveredKm: 0, totalKm: 50 }),
        })
      );

      expect(result.tier).toBe("serious");
      expect(result.limited).toBeUndefined();
    });
  });

  describe("0 < coveredFraction < 1 — limited modifier applies regardless of the underlying tier", () => {
    const partialCoverage = coverage({ coveredFraction: 0.4, coveredKm: 40, totalKm: 100 });
    const gapSentence = "60.0 km of this 100.0 km route is outside our monitored area and wasn't checked. ";

    it("none: limited true, correct uncoveredKm, detail reduces to just the gap sentence", () => {
      const result = synthesizeRouteVerdict(baseInput({ coverage: partialCoverage }));

      expect(result.tier).toBe("none");
      expect(result.limited).toBe(true);
      expect(result.uncoveredKm).toBeCloseTo(60);
      expect(result.detail).toBe(gapSentence);
      expect(result.checkedAt).toMatch(/ IST$/);
    });

    it("warning: limited true, correct uncoveredKm, gap sentence prepended to the normal finding", () => {
      const result = synthesizeRouteVerdict(
        baseInput({ flaggedIncidents: [unconfirmedIncident()], coverage: partialCoverage })
      );

      expect(result.tier).toBe("warning");
      expect(result.limited).toBe(true);
      expect(result.uncoveredKm).toBeCloseTo(60);
      expect(result.detail).toBe(`${gapSentence}1 unverified report.`);
    });

    it("serious: limited true, correct uncoveredKm, gap sentence prepended to the normal finding", () => {
      const result = synthesizeRouteVerdict(
        baseInput({ flaggedIncidents: [confirmedSeriousIncident()], coverage: partialCoverage })
      );

      expect(result.tier).toBe("serious");
      expect(result.limited).toBe(true);
      expect(result.uncoveredKm).toBeCloseTo(60);
      expect(result.detail).toBe(`${gapSentence}1 confirmed incident.`);
    });
  });

  describe("coveredFraction === 1", () => {
    it("none with empty evidence: detail is non-null and carries coverage % and the exact non-clearance sentence; checkedAt is separate", () => {
      const result = synthesizeRouteVerdict(
        baseInput({ coverage: coverage({ coveredFraction: 1, coveredKm: 75, totalKm: 75 }) })
      );

      expect(result.tier).toBe("none");
      expect(result.headline).toBe("No warnings flagged");
      expect(result.detail).not.toBeNull();
      expect(result.detail).toContain("100%");
      expect(result.detail).toContain("75.0 km");
      expect(result.detail).toContain(
        "This is not a safety clearance — conditions can change faster than our sources update."
      );
      // The timestamp is no longer embedded inline in detail — it's the
      // separate checkedAt field now, same as every other tier.
      expect(result.detail).not.toContain("checked as of");
      expect(result.checkedAt).toMatch(/ IST$/);
      expect(result.limited).toBeUndefined();
    });

    it("warning with evidence: tier/detail unchanged from evidence logic — no coverage boilerplate appended", () => {
      const result = synthesizeRouteVerdict(
        baseInput({
          flaggedIncidents: [unconfirmedIncident()],
          coverage: coverage({ coveredFraction: 1, coveredKm: 75, totalKm: 75 }),
        })
      );

      expect(result.tier).toBe("warning");
      expect(result.detail).toBe("1 unverified report.");
      expect(result.detail).not.toContain("This is not a safety clearance");
      expect(result.detail).not.toContain("Fully covered");
      expect(result.limited).toBeUndefined();
      expect(result.checkedAt).toMatch(/ IST$/);
    });

    it("serious with evidence: tier/detail unchanged from evidence logic — no coverage boilerplate appended", () => {
      const result = synthesizeRouteVerdict(
        baseInput({
          flaggedIncidents: [confirmedSeriousIncident()],
          coverage: coverage({ coveredFraction: 1, coveredKm: 75, totalKm: 75 }),
        })
      );

      expect(result.tier).toBe("serious");
      expect(result.detail).toBe("1 confirmed incident.");
      expect(result.detail).not.toContain("This is not a safety clearance");
      expect(result.detail).not.toContain("Fully covered");
      expect(result.limited).toBeUndefined();
      expect(result.checkedAt).toMatch(/ IST$/);
    });
  });

  describe("river name doubling guard", () => {
    function riverTrend(riverName: string): RiverCrossingTrend {
      return {
        river_id: "r1",
        river_name: riverName,
        lat: 9.9,
        lng: 76.5,
        discharge: 10,
        discharge_min: 8,
        discharge_max: 12,
        baseline: 5,
        trend: { direction: "rising", ratio: 2, uncertaintyTier: "tight", spreadRatio: 1.5, label: "Rising" },
      };
    }

    it("does not double up when the raw OSM name already ends in a river word", () => {
      const result = synthesizeRouteVerdict(baseInput({ riverTrends: [riverTrend("vadayattu river")] }));
      expect(result.detail).toContain("the Vadayattu River running higher than usual");
      expect(result.detail).not.toContain("River river");
    });

    it("still appends 'river' when the raw name has no river word of its own", () => {
      const result = synthesizeRouteVerdict(baseInput({ riverTrends: [riverTrend("Meenachil")] }));
      expect(result.detail).toContain("the Meenachil river running higher than usual");
    });

    it("applies the same guard to the gauge clause's river name", () => {
      const result = synthesizeRouteVerdict(
        baseInput({ gaugeCrossings: [dangerGauge({ river_name: "edakochi kayal" })] })
      );
      expect(result.detail).toContain("the Edakochi Kayal at");
      expect(result.detail).not.toContain("Kayal river");
    });
  });
});
