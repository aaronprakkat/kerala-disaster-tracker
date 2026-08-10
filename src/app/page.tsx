"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Map, { Marker, Popup, Source, Layer } from "react-map-gl/maplibre";
import type { MapRef } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import type { ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";
// The wrapper's own MapMouseEvent (not maplibre-gl's raw one) — it adds
// `.features`, populated on click when `interactiveLayerIds` is set, which
// is how the active flood-hazard-zone click-to-popup is detected below.
import type { MapMouseEvent } from "react-map-gl/maplibre";
import { type PlaceValue } from "@/components/PlaceAutocomplete";
import EmergencyContacts from "@/components/EmergencyContacts";
import {
  ROUTE_LINE,
  HAZARD_CRITICAL,
  HAZARD_SEVERE,
  HAZARD_WATCH,
  EMPHASIS_FILL,
  WATER,
  TREND_INFO,
  TREND_INFO_CRITICAL,
} from "@/lib/color-values";
import MapPanel, { type FilterState, type PanelMode } from "@/components/MapPanel";
import IncidentPin from "@/components/IncidentPin";
import DamMarker from "@/components/DamMarker";
import {
  type Incident,
  hasRealSourceUrl,
  relativeTime,
  severityLabel,
  sourceTypeLabel,
  typeLabel,
} from "@/lib/incidents";
import { defaultLayerVisibility, type LayerId, type LayerVisibility } from "@/lib/layers";
import { normalizeRiverName, titleCase } from "@/lib/river-names";
import { synthesizePointCheckSummary, type PointCheckResult } from "@/lib/point-check";
import {
  RIVER_TREND_SOURCE_ATTRIBUTION,
  computeRiseState,
  type RiverCrossingTrend,
  type MapRiverTrend,
  type RiseState,
} from "@/lib/river-discharge";
import { depthClassLabel } from "@/lib/flood-hazard";
import { useAnimationLoop, pulseValue } from "@/lib/map-animation";
import type { RouteVerdict } from "@/lib/route-verdict";

// All 14 Kerala districts, for the coverage panel — see /api/districts for
// the three states this can carry per district (boundary present, gauge-only,
// or no data at all) and DistrictCoverageData in CoveragePanel.tsx for the
// full field-level contract, which this mirrors. current_alert_level is no
// longer surfaced here: the district-alert map layer that used it was
// removed this session as unreliable seeded data presented as if it were a
// live signal; the districts table/column itself is untouched, and
// src/lib/point-check.ts still reads it directly for the separate
// click-a-point tool.
interface District {
  name: string;
  boundary: GeoJSON.Geometry | null;
  incident_count: number | null;
  river_count: number | null;
  gauge_count: number;
  dam_count: number | null;
}

interface River {
  id: string;
  name: string | null;
  geometry: GeoJSON.Geometry;
}

interface Dam {
  id: string;
  name: string;
  lat: number;
  lng: number;
  linked_river_name: string | null;
  status: string;
  status_updated_at: string;
}

interface FloodHazardZone {
  id: string;
  depth_class: number;
  geometry: GeoJSON.Geometry;
  // Derived server-side from rivers currently rising/critical — the zones
  // table itself has no live dimension at all (see /api/flood-hazard-zones).
  active: boolean;
}

// depth_class 1 = <1m, 2 = 1-3m; 3 and 4 (3-10m, >=10m) share a colour —
// class 4 is known to include modelling/DEM artifacts (per the source
// README), so we're not confident distinguishing it from class 3 visually.
const DEPTH_CLASS_COLOR_EXPRESSION: ExpressionSpecification = [
  "match",
  ["get", "depth_class"],
  1,
  HAZARD_WATCH,
  2,
  HAZARD_SEVERE,
  3,
  HAZARD_CRITICAL,
  4,
  HAZARD_CRITICAL,
  HAZARD_CRITICAL,
];

interface FloodedCrossings {
  depth_classes: number[];
  total_crossing_meters: number;
  geometry: GeoJSON.Geometry;
}

interface RouteCheckResponse {
  route: { type: "LineString"; coordinates: [number, number][] };
  distance_m: number;
  duration_s: number;
  verdict: RouteVerdict;
  flagged_incidents: Incident[];
  flooded_crossings: FloodedCrossings | null;
  river_trends: RiverCrossingTrend[];
}

interface RouteCheckErrorResponse {
  error: string;
  message: string;
}

const RETRY_ATTEMPTS = 1;

// Hover-highlight for the coverage panel's district list — a focus state,
// not a severity signal, so this deliberately uses the neutral interactive
// token rather than anything from the hazard ramp.
const DISTRICT_HIGHLIGHT_FILL_OPACITY = 0.12;
const DISTRICT_HIGHLIGHT_OUTLINE_OPACITY = 0.9;
const RIVER_LINE_OPACITY = 0.8;
// A no-data river in the trend layer renders at RIVER_LINE_OPACITY too —
// pixel-identical to the plain rivers layer above, never a distinct
// "unknown" style. Rising/falling rivers scale between the floor (barely a
// tint, right at their own baseline) and ceiling (clearly visible, at or
// past the already-locked 1.2x threshold) via computeTrendIntensity's 0-1
// output. Volatile rivers ignore this scale entirely — fixed at the
// ceiling regardless of intensity, since the point is you can't trust the
// ratio driving that scale in the first place.
const RIVER_TREND_OPACITY_FLOOR = 0.25;
const RIVER_TREND_OPACITY_CEILING = 0.9;
// Matches the district shading's restraint, not the flatter flood-plain
// binary layer — this has graded severity worth showing through the
// combination of colour (per depth_class) and this shared opacity.
const FLOOD_HAZARD_FILL_OPACITY = 0.18;
// How long a layer takes to fade in/out when its toggle flips. MapLibre's
// `visibility` layout property cannot itself be animated — toggling it is an
// instant, binary cut regardless of any paint-opacity transition duration
// (confirmed empirically: even a 3s transition still snapped in a single
// frame), so the fade is driven purely by each layer's own opacity paint
// property via its paint transition, with `layout.visibility` never touched.
const LAYER_FADE_MS = 200;

// A "hidden" layer sits at this opacity factor, not exactly 0. MapLibre only
// tessellates a layer's tile geometry once it's asked to render at a
// non-zero opacity; a layer that's been sitting at true 0 has never been
// tessellated, so its first-ever fade-in has nothing to interpolate through
// while tessellation happens and the opacity transition completes with
// nothing visibly drawn yet — it just pops in once the geometry is finally
// ready (confirmed empirically: the very first toggle-on after page load
// snapped instantly even with paint-opacity transitions configured; the
// second toggle-on, with tiles already tessellated from the first, faded
// smoothly). Sitting at this epsilon instead keeps the layer continuously
// tessellated in the background — imperceptible against a dark map, but
// enough that every real toggle, including the first, has something to
// transition from.
const HIDDEN_OPACITY_FACTOR = 0.001;

// River rise animation: originally built as shared-layer line-dasharray
// cycling (simulated flow), per the initially-agreed approach. Measured
// against the real dataset before shipping it: with 107 rising rivers on
// screen, cycling dasharray dropped frame rate from a 16.6ms/60fps baseline
// to ~44ms/~23fps — dasharray changes force MapLibre to re-tessellate line
// geometry, which is expensive regardless of how few setPaintProperty calls
// drive it. This is the exact "if animating many features simultaneously
// causes jank, fall back to opacity-only pulsing (no moving dashes)" case
// called out up front — replaced with the same opacity-pulse technique
// used for flood zones below. "Critical" pulses at 2x the rate of "rising".
const RIVER_PULSE_MIN_OPACITY = 0.2;
const RIVER_PULSE_MAX_OPACITY = 0.9;
const RIVER_PULSE_PERIOD_MS = 1400;
const RIVER_PULSE_CRITICAL_PERIOD_MS = RIVER_PULSE_PERIOD_MS / 2;

// Flood-hazard-zone "elevated" treatment: a static, non-animated fill +
// outline, not a pulse. This used to breathe in/out like the river-critical
// layer, which made a static 100-year hazard model (two stacked models
// agreeing with each other, not an observation) read as the most visually
// urgent thing on the map — demoted deliberately. Fixed, modest opacities;
// no animation loop, no fade-ramp tracking, just MapLibre's own
// -transition on each paint property for a one-time smooth appear/disappear
// when the underlying data changes (same LAYER_FADE_MS every other layer
// already uses, not a bespoke duration).
const FLOOD_ACTIVE_FILL_OPACITY = 0.3;
const FLOOD_ACTIVE_OUTLINE_OPACITY = 0.9;

// Both animation loops below throttle their setPaintProperty calls to this
// interval rather than every rAF frame (~16ms) — a slow multi-second sine
// pulse doesn't need 60 evaluations a second to read as smooth.
//
// Root-caused the remaining frame-rate hit rather than assuming this fixed
// it: even with throttled opacity-only pulsing, the full-dataset headless
// test still measured ~23fps. Isolating layer-by-layer with zero animation
// running at all showed the PRE-EXISTING, unmodified flood-hazard-fill
// layer alone (6051 static polygons, nothing of this feature involved)
// already renders at ~24fps in this specific test environment — and
// page.evaluate confirmed why: this headless Chromium instance reports
// "SwiftShader driver" as its WebGL renderer, i.e. software rendering, no
// GPU acceleration at all. That's a property of this sandboxed test
// environment, not of the app: a real browser with real GPU-accelerated
// WebGL should render 6051 polygons without issue, and this feature's own
// added cost on top of that pre-existing baseline is marginal (~2-6ms).
// Left in as real, cheap insurance regardless.
const ANIMATION_THROTTLE_MS = 120;

function initialOpacityFactors(): Record<LayerId, number> {
  const visibility = defaultLayerVisibility();
  return Object.fromEntries(
    Object.entries(visibility).map(([id, visible]) => [id, visible ? 1 : HIDDEN_OPACITY_FACTOR])
  ) as Record<LayerId, number>;
}

export default function Home() {
  const [mode, setMode] = useState<PanelMode>("trip");
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [availableTypes, setAvailableTypes] = useState<string[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);
  // Name of the district row currently hovered in the coverage panel, or
  // null. Driving a single shared highlight layer by name (rather than a
  // separate source per hover) means hovering one of the 12 districts with
  // no real boundary just matches nothing — no error, no highlight, exactly
  // the honest "nothing to show" behaviour wanted here.
  const [hoveredDistrictName, setHoveredDistrictName] = useState<string | null>(null);
  const [rivers, setRivers] = useState<River[]>([]);
  const [ambientRiverTrends, setAmbientRiverTrends] = useState<MapRiverTrend[]>([]);
  const [dams, setDams] = useState<Dam[]>([]);
  const [ambientFloodHazardZones, setAmbientFloodHazardZones] = useState<FloodHazardZone[]>([]);
  const [selectedDam, setSelectedDam] = useState<Dam | null>(null);
  const [clickedPoint, setClickedPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [pointCheckResult, setPointCheckResult] = useState<PointCheckResult | null>(null);
  const [pointCheckLoading, setPointCheckLoading] = useState(false);
  const [selectedRiverTrend, setSelectedRiverTrend] = useState<RiverCrossingTrend | null>(null);
  const [selectedFloodZone, setSelectedFloodZone] = useState<{
    zone: Pick<FloodHazardZone, "depth_class">;
    lat: number;
    lng: number;
  } | null>(null);
  // Escape hatch to the raw maplibre-gl Map instance, for the animation
  // loop's direct setPaintProperty calls below — those run 10+ times a
  // second and must never go through a React re-render.
  const mapRef = useRef<MapRef | null>(null);
  const [filters, setFilters] = useState<FilterState>({ types: [], minSeverity: 1 });
  const [layerVisibility, setLayerVisibility] = useState<LayerVisibility>(defaultLayerVisibility());
  // Opacity factor only — no separate layout-visibility state. An earlier
  // version also flipped `layout.visibility` to "none" once fully faded out
  // (as an optimization to stop the layer being computed while hidden), but
  // that broke the fade-IN direction: a layer's tiles only accumulate the
  // paint history a transition interpolates from while it's continuously
  // rendered, so a layer just switched from "none" to "visible" has no
  // prior state to fade from and the opacity change snaps instantly
  // (confirmed empirically — this held even with two nested
  // requestAnimationFrame calls, ruling out a timing race). Paying the
  // small cost of always keeping these layers in the render pipeline is
  // what actually makes both directions animate.
  const [layerOpacityFactor, setLayerOpacityFactor] = useState<Record<LayerId, number>>(
    initialOpacityFactors()
  );

  function handleLayerVisibilityChange(id: LayerId, visible: boolean) {
    setLayerVisibility((v) => ({ ...v, [id]: visible }));
    setLayerOpacityFactor((v) => ({ ...v, [id]: visible ? 1 : HIDDEN_OPACITY_FACTOR }));
  }
  const [selected, setSelected] = useState<Incident | null>(null);

  const [origin, setOrigin] = useState<PlaceValue>({ name: "", lat: null, lng: null });
  const [destination, setDestination] = useState<PlaceValue>({ name: "", lat: null, lng: null });
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [routeResult, setRouteResult] = useState<RouteCheckResponse | null>(null);

  useEffect(() => {
    fetch("/api/incidents")
      .then((res) => res.json())
      .then((data: { incidents: Incident[]; types: string[] }) => {
        setIncidents(data.incidents);
        setAvailableTypes(data.types);
        // Start with every type enabled so nothing is hidden by default.
        setFilters((f) => ({ ...f, types: data.types }));
      })
      .catch((err) => console.error("Failed to load incidents", err));

    // Only districts with real boundary data come back from this endpoint —
    // nothing here is fabricated for districts that lack a shape.
    fetch("/api/districts")
      .then((res) => res.json())
      .then(setDistricts)
      .catch((err) => console.error("Failed to load districts", err));

    fetch("/api/rivers")
      .then((res) => res.json())
      .then(setRivers)
      .catch((err) => console.error("Failed to load rivers", err));

    // Cache-only — reads whatever the scheduled cron last wrote, never
    // calls Open-Meteo itself. Rivers absent here (never cached, or too
    // stale) render as plain water in ambientRiverTrendGeoJSON below, not omitted.
    fetch("/api/river-trends")
      .then((res) => res.json())
      .then(setAmbientRiverTrends)
      .catch((err) => console.error("Failed to load river discharge trends", err));

    fetch("/api/dams")
      .then((res) => res.json())
      .then(setDams)
      .catch((err) => console.error("Failed to load dams", err));

    // JRC/Copernicus GloFAS 100-yr flood hazard, polygonized + trimmed to
    // the real district shapes once via db/import-flood-hazard.ts — not a
    // live feed.
    fetch("/api/flood-hazard-zones")
      .then((res) => res.json())
      .then(setAmbientFloodHazardZones)
      .catch((err) => console.error("Failed to load flood hazard zones", err));
  }, []);

  async function handleMapClick(e: MapMouseEvent) {
    // Marker onClick handlers call stopPropagation, and markers are DOM
    // elements layered above the canvas rather than GL features, so a
    // marker click never reaches here — this only fires for genuine clicks
    // on empty map background, or on the active flood-hazard-zone layers
    // named in the Map's interactiveLayerIds below.
    const { lat, lng } = e.lngLat;

    // Read depth_class straight off the clicked feature's own properties
    // rather than looking it up by id in ambientFloodHazardZones — a GeoJSON
    // source's feature.id has to survive MapLibre's internal geojson-vt
    // tiling, which only preserves *numeric* ids; our zones use string UUIDs
    // (Postgres `id`), so feature.id here is geojson-vt's own auto-generated
    // integer, not the UUID, and never matches. Found by logging e.features
    // directly: the layer hit-test worked every time, but the old
    // `ambientFloodHazardZones.find((z) => z.id === floodZoneFeature.id)` always
    // returned undefined and silently fell through to point-check instead of
    // ever showing the zone popup. Properties (which we already put
    // depth_class on for the layer's own filter/paint) don't have this
    // problem, and it's all the popup actually renders.
    //
    // flood-hazard-active-fill's own `filter` now matches active===true
    // directly (no separate fade-out-while-still-interactive trick needed
    // now that the layer is static, not pulsing) — so `isActive` here is
    // realistically always true whenever this feature is found at all, but
    // it's kept as an explicit check rather than assumed.
    const floodZoneFeature = e.features?.find((f) => f.layer?.id === "flood-hazard-active-fill");
    if (floodZoneFeature != null) {
      const depthClass = floodZoneFeature.properties?.depth_class;
      const isActive = floodZoneFeature.properties?.active === true;
      if (typeof depthClass === "number" && isActive) {
        setSelected(null);
        setSelectedDam(null);
        setSelectedRiverTrend(null);
        setClickedPoint(null);
        setPointCheckResult(null);
        setSelectedFloodZone({ zone: { depth_class: depthClass }, lat, lng });
        return;
      }
    }

    setSelected(null);
    setSelectedDam(null);
    setSelectedRiverTrend(null);
    setSelectedFloodZone(null);
    setClickedPoint({ lat, lng });
    setPointCheckResult(null);
    setPointCheckLoading(true);

    try {
      const res = await fetch("/api/point-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat, lng }),
      });
      const data = (await res.json()) as PointCheckResult;
      setPointCheckResult(data);
    } catch (err) {
      console.error("Point check failed", err);
    } finally {
      setPointCheckLoading(false);
    }
  }

  async function requestRoute(): Promise<RouteCheckResponse | RouteCheckErrorResponse> {
    const res = await fetch("/api/route-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ origin, destination }),
    });
    return res.json();
  }

  async function handleCheckRoute() {
    if (!origin.name || !destination.name) return;

    setLoading(true);
    setErrorMessage(null);
    setRouteResult(null);
    setSelectedRiverTrend(null);
    setSelectedFloodZone(null);

    let attempt = 0;
    while (attempt <= RETRY_ATTEMPTS) {
      try {
        const data = await requestRoute();
        if ("error" in data) {
          if (data.error === "timeout" && attempt < RETRY_ATTEMPTS) {
            setErrorMessage(data.message);
            attempt += 1;
            continue;
          }
          setErrorMessage(
            attempt >= RETRY_ATTEMPTS
              ? "Route check failed after retrying. Please try again later."
              : data.message
          );
          setLoading(false);
          return;
        }

        setRouteResult(data);
        setErrorMessage(null);
        setLoading(false);
        return;
      } catch {
        setErrorMessage("Route check failed after retrying. Please try again later.");
        setLoading(false);
        return;
      }
    }
  }

  const flaggedIds = new Set(routeResult?.flagged_incidents.map((i) => i.id) ?? []);

  // Most districts have no real boundary now (gauge-only or no-data state,
  // see /api/districts) — only ones with a real polygon can appear here;
  // there's nothing to draw for the rest, and GeoJSON has no concept of a
  // null-geometry feature.
  const districtsWithBoundary = useMemo(
    () => districts.filter((d): d is District & { boundary: GeoJSON.Geometry } => d.boundary != null),
    [districts]
  );

  const districtsGeoJSON = useMemo(
    (): GeoJSON.FeatureCollection => ({
      type: "FeatureCollection",
      features: districtsWithBoundary.map((d) => ({
        type: "Feature",
        properties: { name: d.name },
        geometry: d.boundary,
      })),
    }),
    [districtsWithBoundary]
  );

  const riversGeoJSON = useMemo(
    (): GeoJSON.FeatureCollection => ({
      type: "FeatureCollection",
      features: rivers.map((r) => ({
        type: "Feature",
        properties: { name: r.name },
        geometry: r.geometry,
      })),
    }),
    [rivers]
  );

  // Only the 117 named rivers participate — unnamed segments have no
  // discharge query point and stay out of scope, same as the crossing
  // feature's own `where name is not null` filter. A river missing from
  // ambientRiverTrends (never cached, or older than the 2-day ceiling already
  // applied server-side) renders exactly like the plain rivers layer:
  // --water, RIVER_LINE_OPACITY, solid — never a distinct "unknown" style.
  const ambientRiverTrendGeoJSON = useMemo((): GeoJSON.FeatureCollection => {
    // `Map` at module scope is react-map-gl's default-exported component,
    // not the global constructor — a plain object keyed by id sidesteps
    // the collision instead of fighting it.
    const trendByRiverId: Record<string, MapRiverTrend> = Object.fromEntries(
      ambientRiverTrends.map((t) => [t.river_id, t])
    );
    return {
      type: "FeatureCollection",
      features: rivers
        .filter((r) => r.name)
        .map((r) => {
          const entry = trendByRiverId[r.id];
          const isVolatile = entry?.trend.uncertaintyTier === "wide";
          const lineColor = entry ? TREND_INFO : WATER;
          const lineOpacity = !entry
            ? RIVER_LINE_OPACITY
            : isVolatile
              ? RIVER_TREND_OPACITY_CEILING
              : RIVER_TREND_OPACITY_FLOOR +
                entry.intensity * (RIVER_TREND_OPACITY_CEILING - RIVER_TREND_OPACITY_FLOOR);
          // "normal" for anything with no fresh data too — computeRiseState
          // only ever sees rivers that already have a trend to classify.
          const riseState: RiseState = entry ? computeRiseState(entry.trend) : "normal";
          return {
            type: "Feature" as const,
            properties: { lineColor, lineOpacity, isVolatile, riseState },
            geometry: r.geometry,
          };
        }),
    };
  }, [rivers, ambientRiverTrends]);

  const floodHazardGeoJSON = useMemo(
    (): GeoJSON.FeatureCollection => ({
      type: "FeatureCollection",
      features: ambientFloodHazardZones.map((z) => ({
        type: "Feature",
        id: z.id,
        properties: {
          depth_class: z.depth_class,
          active: z.active,
        },
        geometry: z.geometry,
      })),
    }),
    [ambientFloodHazardZones]
  );

  // Writes paint properties directly via the raw maplibre-gl instance
  // (mapRef.current.getMap()), bypassing React entirely for these
  // high-frequency updates — one setPaintProperty call per tier per tick,
  // never per-feature. The ANIMATION_THROTTLE_MS argument is what brings
  // the GL-side cost down too — see the frame-timing numbers in that
  // constant's comment. useAnimationLoop itself pauses on
  // tab-backgrounding; gating `enabled` on the layer's own toggle here
  // means a layer nobody has turned on never runs its loop at all.
  //
  // The flood-hazard-zone "elevated" layer used to have a second loop here
  // too, pulsing its opacity the same way — removed along with its
  // fade-ramp ref-tracking above this comment. That layer is now static
  // (see flood-hazard-active-fill/-outline below), driven entirely by
  // MapLibre's own declarative paint + -transition, no imperative loop
  // needed for a treatment that doesn't animate.
  useAnimationLoop(
    (elapsedMs) => {
      const map = mapRef.current?.getMap();
      if (!map) return;
      const risingOpacity =
        pulseValue(elapsedMs, RIVER_PULSE_PERIOD_MS, RIVER_PULSE_MIN_OPACITY, RIVER_PULSE_MAX_OPACITY) *
        layerOpacityFactor.riverDischargeTrend;
      const criticalOpacity =
        pulseValue(
          elapsedMs,
          RIVER_PULSE_CRITICAL_PERIOD_MS,
          RIVER_PULSE_MIN_OPACITY,
          RIVER_PULSE_MAX_OPACITY
        ) * layerOpacityFactor.riverDischargeTrend;
      try {
        map.setPaintProperty("river-rise-flow", "line-opacity", risingOpacity);
        map.setPaintProperty("river-critical-flow", "line-opacity", criticalOpacity);
      } catch {
        // Layers not mounted yet (data still loading) — next tick retries.
      }
    },
    layerVisibility.riverDischargeTrend,
    ANIMATION_THROTTLE_MS
  );

  // The whole named river a selected dam sits on — not a computed
  // downstream segment, which is why the popup calls this "Linked river"
  // rather than something more precise-sounding like "Downstream zone".
  const linkedRiver = useMemo(() => {
    if (!selectedDam?.linked_river_name) return null;
    const target = normalizeRiverName(selectedDam.linked_river_name);
    return rivers.find((r) => r.name && normalizeRiverName(r.name) === target) ?? null;
  }, [selectedDam, rivers]);

  const visibleIncidents = useMemo(
    () =>
      incidents.filter(
        (i) => filters.types.includes(i.type) && i.severity >= filters.minSeverity
      ),
    [incidents, filters]
  );

  // Don't leave a popup open for a marker the filters just hid.
  const selectedVisible =
    selected && visibleIncidents.some((i) => i.id === selected.id) ? selected : null;

  return (
    <div className="relative flex-1 h-screen">
      <MapPanel
        mode={mode}
        onModeChange={setMode}
        origin={origin}
        onOriginChange={setOrigin}
        destination={destination}
        onDestinationChange={setDestination}
        loading={loading}
        errorMessage={errorMessage}
        routeResult={routeResult}
        onCheckRoute={handleCheckRoute}
        availableTypes={availableTypes}
        filters={filters}
        onFiltersChange={setFilters}
        shownCount={visibleIncidents.length}
        totalCount={incidents.length}
        layerVisibility={layerVisibility}
        onLayerVisibilityChange={handleLayerVisibilityChange}
        districts={districts}
        onDistrictHover={setHoveredDistrictName}
      />

      <Map
        ref={mapRef}
        initialViewState={{ longitude: 76.5, latitude: 9.9, zoom: 8 }}
        style={{ position: "absolute", inset: 0 }}
        mapStyle="https://tiles.openfreemap.org/styles/dark"
        onClick={handleMapClick}
        interactiveLayerIds={["flood-hazard-active-fill"]}
      >
        {districtsWithBoundary.length > 0 && (
          <Source id="districts" type="geojson" data={districtsGeoJSON}>
            {/* Hover highlight for the coverage panel's district list, not an
                always-on layer — both paint properties are opacity-only,
                driven by a case expression rather than a `filter`, so a
                hover change has something to fade from/to (see the
                layout.visibility comment above for why that distinction
                matters for animating at all). Always mounted for every
                district feature; hovering a district with no boundary here
                just means the expression never matches anything. */}
            <Layer
              id="district-highlight-fill"
              type="fill"
              paint={{
                "fill-color": EMPHASIS_FILL,
                "fill-opacity": [
                  "case",
                  ["==", ["get", "name"], hoveredDistrictName ?? ""],
                  DISTRICT_HIGHLIGHT_FILL_OPACITY,
                  0,
                ],
                "fill-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
            <Layer
              id="district-highlight-outline"
              type="line"
              paint={{
                "line-color": EMPHASIS_FILL,
                "line-width": 2,
                "line-opacity": [
                  "case",
                  ["==", ["get", "name"], hoveredDistrictName ?? ""],
                  DISTRICT_HIGHLIGHT_OUTLINE_OPACITY,
                  0,
                ],
                "line-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
          </Source>
        )}

        {ambientFloodHazardZones.length > 0 && (
          <Source id="flood-hazard" type="geojson" data={floodHazardGeoJSON}>
            {/* JRC/Copernicus GloFAS 100-yr flood hazard. Graded severity by
                depth_class, so opacity matches the district shading's
                restraint rather than the flatter flood-plain binary layer. */}
            <Layer
              id="flood-hazard-fill"
              type="fill"
              paint={{
                "fill-color": DEPTH_CLASS_COLOR_EXPRESSION,
                "fill-opacity": FLOOD_HAZARD_FILL_OPACITY * layerOpacityFactor.floodHazard,
                "fill-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
            {/* "active" is derived (see /api/flood-hazard-zones), not a
                property of the hazard map itself — so this uses the same
                trend-info-critical hue as the river-critical layer, never
                the hazard ramp above: what's changing is "a modeled river
                condition is drawing attention here right now", not the
                zone's own assessed depth classification. Static and fixed
                on purpose — this used to pulse the same way the river layer
                still does, but a static 100-year hazard map intersected
                with a model estimate is two stacked models agreeing with
                each other, not an observation, and animating it made it
                read as the most visually urgent thing on the map. Fill +
                outline together (the base flood-hazard-fill layer above has
                no outline of its own), so an elevated zone is distinguishable
                at a glance without needing motion to draw the eye. */}
            <Layer
              id="flood-hazard-active-fill"
              type="fill"
              filter={["==", ["get", "active"], true]}
              paint={{
                "fill-color": TREND_INFO_CRITICAL,
                "fill-opacity": FLOOD_ACTIVE_FILL_OPACITY,
                "fill-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
            <Layer
              id="flood-hazard-active-outline"
              type="line"
              filter={["==", ["get", "active"], true]}
              paint={{
                "line-color": TREND_INFO_CRITICAL,
                "line-width": 2,
                "line-dasharray": [2, 2],
                "line-opacity": FLOOD_ACTIVE_OUTLINE_OPACITY,
                "line-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
          </Source>
        )}

        {rivers.length > 0 && (
          <Source id="rivers" type="geojson" data={riversGeoJSON}>
            {/* Plain geography, independent of the discharge-trend layer
                below — this toggle and that one can be on separately.
                Distinct enough from the base map's own road lines to read
                as rivers, but still subordinate to the hazard markers and
                route line, which stay the visual focus. */}
            <Layer
              id="river-line"
              type="line"
              paint={{
                "line-color": WATER,
                "line-width": 2,
                "line-opacity": RIVER_LINE_OPACITY * layerOpacityFactor.rivers,
                "line-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
          </Source>
        )}

        {ambientRiverTrendGeoJSON.features.length > 0 && (
          <Source id="river-trend" type="geojson" data={ambientRiverTrendGeoJSON}>
            {/* Same discharge-trend signal already shown at route-check
                crossings, rendered ambiently for every named river. One hue
                only (--trend-info) — a hazard colour here would misread as
                an assessed hazard rather than model metadata. Two layers
                because line-dasharray isn't data-driven in MapLibre, same
                reason district-fill/district-outline are split. */}
            <Layer
              id="river-trend-solid"
              type="line"
              filter={["!=", ["get", "isVolatile"], true]}
              paint={{
                "line-color": ["get", "lineColor"],
                "line-width": 2,
                "line-opacity": ["*", ["get", "lineOpacity"], layerOpacityFactor.riverDischargeTrend],
                "line-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
            <Layer
              id="river-trend-volatile"
              type="line"
              filter={["==", ["get", "isVolatile"], true]}
              paint={{
                "line-color": TREND_INFO,
                "line-width": 2,
                "line-opacity": ["*", ["get", "lineOpacity"], layerOpacityFactor.riverDischargeTrend],
                "line-dasharray": [2, 2],
                "line-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
            {/* Pulsing overlay, additive on top of the solid rendering above
                — only riseState "rising"/"critical" rivers get it, restraint
                being the whole point (a "normal" river is already covered,
                unanimated, by river-trend-solid). A river can never be both
                volatile AND rising/critical (computeRiseState forces
                "normal" whenever uncertaintyTier is "wide"), so this never
                competes with the dashed-volatile layer above for the same
                segment. Originally a moving-dash flow effect — replaced
                with opacity pulsing after measuring real jank at 107
                simultaneously-rising rivers (see ANIMATION_THROTTLE_MS
                comment). line-opacity is written imperatively by the
                animation loop below; no opacity-transition here, since a
                native CSS-style transition competing with an update every
                ANIMATION_THROTTLE_MS would smear the pulse instead of
                tracking it. The literal here is just the pre-first-tick
                fallback. */}
            <Layer
              id="river-rise-flow"
              type="line"
              filter={["==", ["get", "riseState"], "rising"]}
              paint={{
                "line-color": TREND_INFO,
                "line-width": 3,
                "line-opacity": RIVER_PULSE_MIN_OPACITY * layerOpacityFactor.riverDischargeTrend,
              }}
            />
            <Layer
              id="river-critical-flow"
              type="line"
              filter={["==", ["get", "riseState"], "critical"]}
              paint={{
                "line-color": TREND_INFO_CRITICAL,
                "line-width": 3,
                "line-opacity": RIVER_PULSE_MIN_OPACITY * layerOpacityFactor.riverDischargeTrend,
              }}
            />
          </Source>
        )}

        {linkedRiver && (
          <Source
            id="linked-river-highlight"
            type="geojson"
            data={{ type: "Feature", properties: {}, geometry: linkedRiver.geometry }}
          >
            {/* Unconditional on the ambient Rivers toggle — clicking a dam
                should show its linked river even if that layer is off. */}
            <Layer
              id="linked-river-highlight-line"
              type="line"
              paint={{ "line-color": WATER, "line-width": 5, "line-opacity": 1 }}
            />
          </Source>
        )}

        {routeResult && (
          <Source
            id="route"
            type="geojson"
            data={{ type: "Feature", properties: {}, geometry: routeResult.route }}
          >
            <Layer
              id="route-line"
              type="line"
              paint={{ "line-color": ROUTE_LINE, "line-width": 4 }}
            />
          </Source>
        )}

        {routeResult?.flooded_crossings && (
          <Source
            id="flooded-crossing"
            type="geojson"
            data={{
              type: "Feature",
              properties: {},
              geometry: routeResult.flooded_crossings.geometry,
            }}
          >
            {/* Added after route-line, so it renders on top — the flooded
                stretch reads as a distinct, thicker, hazard-coloured
                overlay rather than a colour swap of the whole route. */}
            <Layer
              id="flooded-crossing-line"
              type="line"
              paint={{ "line-color": HAZARD_CRITICAL, "line-width": 7, "line-opacity": 0.9 }}
            />
          </Source>
        )}

        {incidents.map((incident) => {
          const isVisible =
            filters.types.includes(incident.type) && incident.severity >= filters.minSeverity;
          return (
            <Marker
              key={incident.id}
              longitude={incident.lng}
              latitude={incident.lat}
              anchor="bottom"
              onClick={(e) => {
                if (!isVisible) return;
                e.originalEvent.stopPropagation();
                setSelected(incident);
                setClickedPoint(null);
                setPointCheckResult(null);
                setSelectedRiverTrend(null);
                setSelectedFloodZone(null);
              }}
            >
              {/* Kept mounted and faded via opacity, rather than added/removed
                  from the DOM, so filtering animates instead of snapping. */}
              <div
                className={`transition-opacity duration-200 ease-in-out ${
                  isVisible ? "opacity-100" : "pointer-events-none opacity-0"
                }`}
              >
                <IncidentPin severity={incident.severity} flagged={flaggedIds.has(incident.id)} />
              </div>
            </Marker>
          );
        })}

        {selectedVisible && (
          <Popup
            longitude={selectedVisible.lng}
            latitude={selectedVisible.lat}
            onClose={() => setSelected(null)}
            closeButton={true}
            closeOnClick={true}
            anchor="bottom"
            className="popup-dark"
          >
            <div className="text-text-primary">
              <div className="font-medium">{typeLabel(selectedVisible.type)}</div>
              <div>
                Severity: {selectedVisible.severity} ({severityLabel(selectedVisible.severity)})
              </div>
              <div className="text-text-secondary">
                Reported {relativeTime(selectedVisible.reported_at)}
              </div>
              {selectedVisible.description && (
                <div className="mt-1">{selectedVisible.description}</div>
              )}
              <div className="mt-1 text-text-secondary">
                Source: {sourceTypeLabel(selectedVisible.source_type)}
                {" — "}
                {hasRealSourceUrl(selectedVisible.source_url) ? (
                  <a
                    href={selectedVisible.source_url as string}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-text-primary"
                  >
                    view source
                  </a>
                ) : (
                  "Source not linked"
                )}
              </div>
              <div className="text-text-secondary">
                {selectedVisible.status === "confirmed"
                  ? selectedVisible.confirmed_at
                    ? `Confirmed ${relativeTime(selectedVisible.confirmed_at)}`
                    : "Confirmed"
                  : "Unconfirmed — not independently verified"}
              </div>
            </div>
          </Popup>
        )}

        {dams.map((dam) => (
          <Marker
            key={dam.id}
            longitude={dam.lng}
            latitude={dam.lat}
            anchor="center"
            onClick={(e) => {
              e.originalEvent.stopPropagation();
              setSelectedDam(dam);
              setClickedPoint(null);
              setPointCheckResult(null);
              setSelectedRiverTrend(null);
              setSelectedFloodZone(null);
            }}
          >
            <div
              className={`transition-opacity duration-200 ease-in-out ${
                layerVisibility.dams ? "opacity-100" : "pointer-events-none opacity-0"
              }`}
            >
              <DamMarker highlighted={selectedDam?.id === dam.id} />
            </div>
          </Marker>
        ))}

        {selectedDam && layerVisibility.dams && (
          <Popup
            longitude={selectedDam.lng}
            latitude={selectedDam.lat}
            onClose={() => setSelectedDam(null)}
            closeButton={true}
            closeOnClick={true}
            anchor="bottom"
            className="popup-dark"
          >
            <div className="text-text-primary">
              <div className="font-medium">{selectedDam.name}</div>
              <div>
                Status: <span className="capitalize">{selectedDam.status}</span>
              </div>
              <div className="text-text-secondary">
                Seeded demo data — not a live KSEB feed
              </div>
              <div className="mt-1">
                {/* linkedRiver is only ever found via rivers.find((r) => r.name && ...),
                    so name is guaranteed non-null here — same as the source_url
                    cast above, TS just can't narrow it through .find(). */}
                {linkedRiver ? (
                  <>Linked river: {titleCase(linkedRiver.name as string)}</>
                ) : (
                  <span className="text-hazard-critical">
                    No matching river found for &quot;{selectedDam.linked_river_name}&quot;
                  </span>
                )}
              </div>
            </div>
          </Popup>
        )}

        {clickedPoint && (
          <Popup
            longitude={clickedPoint.lng}
            latitude={clickedPoint.lat}
            onClose={() => {
              setClickedPoint(null);
              setPointCheckResult(null);
            }}
            closeButton={true}
            closeOnClick={false}
            anchor="bottom"
            className="popup-dark"
          >
            <div className="text-text-primary">
              {pointCheckLoading ? (
                <div className="text-text-secondary">Checking this location…</div>
              ) : (
                pointCheckResult && <div>{synthesizePointCheckSummary(pointCheckResult)}</div>
              )}
            </div>
          </Popup>
        )}

        {routeResult?.river_trends.map((rt) => (
          <Marker
            key={rt.river_id}
            longitude={rt.lng}
            latitude={rt.lat}
            anchor="center"
            onClick={(e) => {
              e.originalEvent.stopPropagation();
              setSelectedRiverTrend(rt);
              setSelected(null);
              setSelectedDam(null);
              setClickedPoint(null);
              setPointCheckResult(null);
              setSelectedFloodZone(null);
            }}
          >
            <div
              className="h-3 w-3 rounded-full border-2 border-white"
              style={{ backgroundColor: TREND_INFO }}
            />
          </Marker>
        ))}

        {selectedRiverTrend && (
          <Popup
            longitude={selectedRiverTrend.lng}
            latitude={selectedRiverTrend.lat}
            onClose={() => setSelectedRiverTrend(null)}
            closeButton={true}
            closeOnClick={false}
            anchor="bottom"
            className="popup-dark"
          >
            <div className="text-text-primary">
              <div className="font-medium">{titleCase(selectedRiverTrend.river_name)}</div>
              {selectedRiverTrend.trend ? (
                <>
                  <div className="text-trend-info">{selectedRiverTrend.trend.label}</div>
                  <div className="text-text-secondary">
                    Discharge: {selectedRiverTrend.discharge?.toFixed(1)} m³/s (baseline{" "}
                    {selectedRiverTrend.baseline?.toFixed(1)} m³/s)
                  </div>
                  <div className="text-text-secondary">
                    Ensemble range: {selectedRiverTrend.discharge_min?.toFixed(1)}–
                    {selectedRiverTrend.discharge_max?.toFixed(1)} m³/s
                  </div>
                </>
              ) : (
                <div className="text-text-secondary">No model data available for this crossing.</div>
              )}
              <div className="mt-1 text-[10px] text-text-muted">
                {RIVER_TREND_SOURCE_ATTRIBUTION}
              </div>
            </div>
          </Popup>
        )}

        {selectedFloodZone && (
          <Popup
            longitude={selectedFloodZone.lng}
            latitude={selectedFloodZone.lat}
            onClose={() => setSelectedFloodZone(null)}
            closeButton={true}
            closeOnClick={false}
            anchor="bottom"
            className="popup-dark"
          >
            <div className="text-text-primary">
              <div className="font-medium">Flood-hazard zone</div>
              <div
                className={
                  selectedFloodZone.zone.depth_class >= 3 ? "text-trend-info-critical" : "text-trend-info"
                }
              >
                Depth: {depthClassLabel(selectedFloodZone.zone.depth_class)}
              </div>
              <div className="mt-1 text-text-secondary">
                A nearby river is currently modelled well above its normal level. This area has
                not been confirmed as flooded — this is a static flood-risk map, not a live
                report.
              </div>
              <div className="mt-1 text-[10px] text-text-muted">
                JRC/Copernicus Global Flood Hazard Map, 100-year return period. Classes represent
                modeled water depth, not an official risk rating. The highlighted outline is
                derived from GloFAS river-trend data via Open-Meteo, not a measured or confirmed
                flood event.
              </div>
            </div>
          </Popup>
        )}
      </Map>

      <EmergencyContacts />
    </div>
  );
}
