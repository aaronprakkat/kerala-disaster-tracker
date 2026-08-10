import { describe, expect, it } from "vitest";
import { nearestStation, distanceMeters, type StationRow } from "@/lib/cwc-gauge";

/**
 * Covers only the nearest-station selection added for rivers with more than
 * one CWC gauge (Manimala, Meenachil, and Pamba all have 2-3 in real Kerala
 * data — see getGaugeCrossings's own doc comment). All inputs are
 * synthetic; no DB or network access, matching route-verdict.test.ts's
 * convention.
 */

function station(overrides: Partial<StationRow> = {}): StationRow {
  return {
    station_code: "TEST",
    river_name: "Test River",
    station_name: "Test Station",
    latitude: 9.5,
    longitude: 76.5,
    warning_level: 5,
    danger_level: 6,
    highest_flood_level: null,
    water_level: null,
    reading_time: null,
    ...overrides,
  };
}

describe("nearestStation", () => {
  // A synthetic crossing point, plus two stations at known, verifiably
  // different distances from it — NEAR sits ~1km due north, FAR sits
  // ~50km due north, so which one distanceMeters ranks closer is
  // unambiguous (1 degree of latitude is ~111km, so 0.009°/0.45° apart
  // gives ~1km/~50km respectively).
  const crossingLat = 9.5;
  const crossingLng = 76.5;
  const near = station({ station_code: "NEAR", station_name: "Near Station", latitude: 9.509, longitude: 76.5 });
  const far = station({ station_code: "FAR", station_name: "Far Station", latitude: 9.95, longitude: 76.5 });

  it("sanity-checks the distances themselves are roughly what's claimed (~1km vs ~50km)", () => {
    const nearDistance = distanceMeters(crossingLat, crossingLng, near.latitude, near.longitude);
    const farDistance = distanceMeters(crossingLat, crossingLng, far.latitude, far.longitude);
    expect(nearDistance).toBeGreaterThan(900);
    expect(nearDistance).toBeLessThan(1100);
    expect(farDistance).toBeGreaterThan(48000);
    expect(farDistance).toBeLessThan(52000);
  });

  it("picks the nearer of two candidate stations, not the first in the list", () => {
    const result = nearestStation(crossingLat, crossingLng, [near, far]);
    expect(result.station.station_code).toBe("NEAR");
    expect(result.distanceM).toBeGreaterThan(900);
    expect(result.distanceM).toBeLessThan(1100);
  });

  it("picks the same nearer station regardless of candidate order — not silently 'last wins'", () => {
    const result = nearestStation(crossingLat, crossingLng, [far, near]);
    expect(result.station.station_code).toBe("NEAR");
  });

  it("handles three candidates (Manimala's real case) by picking the closest of all three", () => {
    const middle = station({ station_code: "MIDDLE", latitude: 9.7, longitude: 76.5 }); // ~22km
    const result = nearestStation(crossingLat, crossingLng, [far, near, middle]);
    expect(result.station.station_code).toBe("NEAR");
  });

  it("still returns a real distance for a single-candidate river (the common case)", () => {
    const result = nearestStation(crossingLat, crossingLng, [far]);
    expect(result.station.station_code).toBe("FAR");
    expect(result.distanceM).toBeGreaterThan(48000);
    expect(result.distanceM).toBeLessThan(52000);
  });
});
