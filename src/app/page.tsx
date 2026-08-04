"use client";

import { useEffect, useMemo, useState } from "react";
import Map, { Marker, Popup, Source, Layer } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import type { ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";
import type { MapMouseEvent } from "maplibre-gl";
import { type PlaceValue } from "@/components/PlaceAutocomplete";
import EmergencyContacts from "@/components/EmergencyContacts";
import {
  ROUTE_LINE,
  HAZARD_CRITICAL,
  HAZARD_SEVERE,
  HAZARD_WATCH,
  HAZARD_CALM,
  WATER,
  TREND_INFO,
} from "@/lib/color-values";
import MapPanel, { type FilterState } from "@/components/MapPanel";
import IncidentPin from "@/components/IncidentPin";
import DamMarker from "@/components/DamMarker";
import {
  type Incident,
  relativeTime,
  severityLabel,
  sourceTypeLabel,
  typeLabel,
} from "@/lib/incidents";
import { defaultLayerVisibility, type LayerId, type LayerVisibility } from "@/lib/layers";
import { normalizeRiverName } from "@/lib/river-names";
import { synthesizePointCheckSummary, type PointCheckResult } from "@/lib/point-check";
import {
  RIVER_TREND_SOURCE_ATTRIBUTION,
  type RiverCrossingTrend,
  type MapRiverTrend,
} from "@/lib/river-discharge";
import type { RouteVerdict } from "@/lib/route-verdict";

interface District {
  name: string;
  current_alert_level: string;
  boundary: GeoJSON.Geometry;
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
}

// alert_level enum values -> the hazard token for that level.
const ALERT_LEVEL_COLOR_EXPRESSION: ExpressionSpecification = [
  "match",
  ["get", "current_alert_level"],
  "red",
  HAZARD_CRITICAL,
  "orange",
  HAZARD_SEVERE,
  "yellow",
  HAZARD_WATCH,
  "green",
  HAZARD_CALM,
  HAZARD_CALM,
];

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

const DISTRICT_FILL_OPACITY = 0.18;
const DISTRICT_OUTLINE_OPACITY = 0.7;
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

function initialOpacityFactors(): Record<LayerId, number> {
  const visibility = defaultLayerVisibility();
  return Object.fromEntries(
    Object.entries(visibility).map(([id, visible]) => [id, visible ? 1 : HIDDEN_OPACITY_FACTOR])
  ) as Record<LayerId, number>;
}

export default function Home() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [availableTypes, setAvailableTypes] = useState<string[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);
  const [rivers, setRivers] = useState<River[]>([]);
  const [riverTrends, setRiverTrends] = useState<MapRiverTrend[]>([]);
  const [dams, setDams] = useState<Dam[]>([]);
  const [floodHazardZones, setFloodHazardZones] = useState<FloodHazardZone[]>([]);
  const [selectedDam, setSelectedDam] = useState<Dam | null>(null);
  const [clickedPoint, setClickedPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [pointCheckResult, setPointCheckResult] = useState<PointCheckResult | null>(null);
  const [pointCheckLoading, setPointCheckLoading] = useState(false);
  const [selectedRiverTrend, setSelectedRiverTrend] = useState<RiverCrossingTrend | null>(null);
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
    // stale) render as plain water in riverTrendGeoJSON below, not omitted.
    fetch("/api/river-trends")
      .then((res) => res.json())
      .then(setRiverTrends)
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
      .then(setFloodHazardZones)
      .catch((err) => console.error("Failed to load flood hazard zones", err));
  }, []);

  async function handleMapClick(e: MapMouseEvent) {
    // Marker onClick handlers call stopPropagation, and markers are DOM
    // elements layered above the canvas rather than GL features, so a
    // marker click never reaches here — this only fires for genuine clicks
    // on empty map background.
    const { lat, lng } = e.lngLat;
    setSelected(null);
    setSelectedDam(null);
    setSelectedRiverTrend(null);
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

  const districtsGeoJSON = useMemo(
    (): GeoJSON.FeatureCollection => ({
      type: "FeatureCollection",
      features: districts.map((d) => ({
        type: "Feature",
        properties: { current_alert_level: d.current_alert_level },
        geometry: d.boundary,
      })),
    }),
    [districts]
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
  // riverTrends (never cached, or older than the 2-day ceiling already
  // applied server-side) renders exactly like the plain rivers layer:
  // --water, RIVER_LINE_OPACITY, solid — never a distinct "unknown" style.
  const riverTrendGeoJSON = useMemo((): GeoJSON.FeatureCollection => {
    // `Map` at module scope is react-map-gl's default-exported component,
    // not the global constructor — a plain object keyed by id sidesteps
    // the collision instead of fighting it.
    const trendByRiverId: Record<string, MapRiverTrend> = Object.fromEntries(
      riverTrends.map((t) => [t.river_id, t])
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
          return {
            type: "Feature" as const,
            properties: { lineColor, lineOpacity, isVolatile },
            geometry: r.geometry,
          };
        }),
    };
  }, [rivers, riverTrends]);

  const floodHazardGeoJSON = useMemo(
    (): GeoJSON.FeatureCollection => ({
      type: "FeatureCollection",
      features: floodHazardZones.map((z) => ({
        type: "Feature",
        properties: { depth_class: z.depth_class },
        geometry: z.geometry,
      })),
    }),
    [floodHazardZones]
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
      />

      <Map
        initialViewState={{ longitude: 76.5, latitude: 9.9, zoom: 8 }}
        style={{ position: "absolute", inset: 0 }}
        mapStyle="https://tiles.openfreemap.org/styles/dark"
        onClick={handleMapClick}
      >
        {districts.length > 0 && (
          <Source id="districts" type="geojson" data={districtsGeoJSON}>
            {/* Ambient background context — kept low-opacity and added before
                the route layer so it never competes with the route line or
                the incident pins (which, as DOM markers, are always above
                the canvas regardless of GL layer order). */}
            <Layer
              id="district-fill"
              type="fill"
              paint={{
                "fill-color": ALERT_LEVEL_COLOR_EXPRESSION,
                "fill-opacity": DISTRICT_FILL_OPACITY * layerOpacityFactor.districtAlerts,
                "fill-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
            <Layer
              id="district-outline"
              type="line"
              paint={{
                "line-color": ALERT_LEVEL_COLOR_EXPRESSION,
                "line-width": 1,
                "line-opacity": DISTRICT_OUTLINE_OPACITY * layerOpacityFactor.districtAlerts,
                "line-opacity-transition": { duration: LAYER_FADE_MS },
              }}
            />
          </Source>
        )}

        {floodHazardZones.length > 0 && (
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

        {riverTrendGeoJSON.features.length > 0 && (
          <Source id="river-trend" type="geojson" data={riverTrendGeoJSON}>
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
                {selectedVisible.source_url && (
                  <>
                    {" — "}
                    <a
                      href={selectedVisible.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-text-primary"
                    >
                      view source
                    </a>
                  </>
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
                {linkedRiver ? (
                  <>Linked river: {linkedRiver.name}</>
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
              <div className="font-medium">{selectedRiverTrend.river_name}</div>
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
      </Map>

      <EmergencyContacts />
    </div>
  );
}
