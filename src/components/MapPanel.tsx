"use client";

import PlaceAutocomplete, { type PlaceValue } from "@/components/PlaceAutocomplete";
import ToggleSwitch from "@/components/ToggleSwitch";
import VerdictCard from "@/components/VerdictCard";
import CoveragePanel, { type DistrictCoverageData } from "@/components/CoveragePanel";
import { SEVERITY_BANDS, severityLabel, typeLabel, type Incident } from "@/lib/incidents";
import { LAYER_REGISTRY, type LayerDefinition, type LayerId, type LayerVisibility } from "@/lib/layers";
import { depthClassesLabel } from "@/lib/flood-hazard";
import { RIVER_TREND_SOURCE_ATTRIBUTION, type RiverCrossingTrend } from "@/lib/river-discharge";
import { titleCase } from "@/lib/river-names";
import type { RouteVerdict } from "@/lib/route-verdict";

export interface FilterState {
  /** Enum values currently enabled. */
  types: string[];
  minSeverity: number;
}

/**
 * Trip = the Route-check section only. Explore = everything else in the
 * panel (Filters, Layers, Legend). Purely a presentational split of this
 * panel's own content — map rendering, popups, and the layer toggles'
 * effect on the map are unaffected by mode; a user in Trip mode still sees
 * whatever ambient layers were already switched on.
 */
export type PanelMode = "trip" | "explore";

interface RouteCheckSummary {
  distance_m: number;
  duration_s: number;
  verdict: RouteVerdict;
  flagged_incidents: Incident[];
  flooded_crossings: {
    depth_classes: number[];
    total_crossing_meters: number;
  } | null;
  river_trends: RiverCrossingTrend[];
}

/** Hairline divider between sections — thinner than any border elsewhere. */
function SectionDivider() {
  return <div className="border-t-[0.5px] border-border" />;
}

/**
 * The map's single top-left panel: route check, incident filters, and the
 * severity legend, as three sections of one container rather than three
 * separately-boxed floating panels.
 */
export default function MapPanel({
  mode,
  onModeChange,
  origin,
  onOriginChange,
  destination,
  onDestinationChange,
  loading,
  errorMessage,
  routeResult,
  onCheckRoute,
  availableTypes,
  filters,
  onFiltersChange,
  shownCount,
  totalCount,
  layerVisibility,
  onLayerVisibilityChange,
  districts,
  onDistrictHover,
}: {
  mode: PanelMode;
  onModeChange: (mode: PanelMode) => void;
  origin: PlaceValue;
  onOriginChange: (v: PlaceValue) => void;
  destination: PlaceValue;
  onDestinationChange: (v: PlaceValue) => void;
  loading: boolean;
  errorMessage: string | null;
  routeResult: RouteCheckSummary | null;
  onCheckRoute: () => void;
  availableTypes: string[];
  filters: FilterState;
  onFiltersChange: (next: FilterState) => void;
  shownCount: number;
  totalCount: number;
  layerVisibility: LayerVisibility;
  onLayerVisibilityChange: (id: LayerId, visible: boolean) => void;
  districts: DistrictCoverageData[];
  onDistrictHover: (name: string | null) => void;
}) {
  function toggleType(type: string) {
    const next = filters.types.includes(type)
      ? filters.types.filter((t) => t !== type)
      : [...filters.types, type];
    onFiltersChange({ ...filters, types: next });
  }

  return (
    <div className="absolute z-10 top-2 left-2 max-h-[calc(100vh-1rem)] w-[calc(100vw-1rem)] max-w-80 overflow-y-auto rounded-xl bg-surface-panel/80 text-text-primary backdrop-blur sm:top-4 sm:left-4 sm:max-h-[calc(100vh-2rem)]">
      {/* Mode switch — desktop only for this pass, same as the rest of the
          panel; no separate mobile treatment exists yet either. */}
      <div className="p-3">
        <div className="flex rounded-lg border border-border p-0.5" role="tablist" aria-label="Panel mode">
          {(["trip", "explore"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => onModeChange(m)}
              className={
                "flex-1 rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors duration-150 ease-in-out " +
                (mode === m
                  ? "bg-emphasis-fill text-emphasis-text"
                  : "text-text-secondary hover:text-text-primary")
              }
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <SectionDivider />

      {/* Route check */}
      {mode === "trip" && (
        <div className="p-4">
          <h1 className="mb-3 text-sm font-medium uppercase tracking-wide text-text-primary">
            Route check
          </h1>
          <div className="flex flex-col gap-2">
            <PlaceAutocomplete
              placeholder="Origin (e.g. Kuttikanam)"
              value={origin}
              onChange={onOriginChange}
            />
            <PlaceAutocomplete
              placeholder="Destination (e.g. Kottayam)"
              value={destination}
              onChange={onDestinationChange}
            />
            <button
              onClick={onCheckRoute}
              disabled={loading || !origin.name || !destination.name}
              className="rounded-xl bg-emphasis-fill px-3 py-2 text-sm font-medium text-emphasis-text transition-colors duration-150 ease-in-out hover:bg-emphasis-fill/90 disabled:cursor-not-allowed disabled:bg-surface-raised disabled:text-text-muted"
            >
              {loading ? "Checking..." : "Check route"}
            </button>
          </div>

          {errorMessage && <p className="mt-3 text-sm text-hazard-critical">{errorMessage}</p>}

          {routeResult && (
            <div className="mt-3">
              <VerdictCard
                tier={routeResult.verdict.tier}
                headline={routeResult.verdict.headline}
                detail={routeResult.verdict.detail}
                checkedAt={routeResult.verdict.checkedAt}
              />

              <p className="mt-2 text-sm text-text-secondary">
                {(routeResult.distance_m / 1000).toFixed(1)} km ·{" "}
                {Math.round(routeResult.duration_s / 60)} min
              </p>

              <details className="group mt-2">
                <summary className="cursor-pointer list-none text-xs font-medium tracking-wide text-text-secondary uppercase select-none hover:text-text-primary">
                  Why this verdict
                  <span className="ml-1 inline-block transition-transform duration-150 ease-in-out group-open:rotate-90">
                    ▸
                  </span>
                </summary>

                <div className="mt-2 text-sm text-text-primary">
                  <p>
                    {routeResult.flagged_incidents.length === 0
                      ? "No incidents flagged near this route."
                      : `${routeResult.flagged_incidents.length} incident(s) flagged near this route.`}
                  </p>
                  {routeResult.flooded_crossings && (
                    <p className="mt-1 text-hazard-critical">
                      Crosses a flood-hazard zone (depth:{" "}
                      {depthClassesLabel(routeResult.flooded_crossings.depth_classes)}) for ~
                      {(routeResult.flooded_crossings.total_crossing_meters / 1000).toFixed(1)} km.
                    </p>
                  )}
                  {routeResult.river_trends.length > 0 && (
                    <div className="mt-1">
                      {routeResult.river_trends.map((rt) => (
                        <p
                          key={rt.river_id}
                          className={rt.trend ? "text-trend-info" : "text-text-secondary"}
                        >
                          {titleCase(rt.river_name)}: {rt.trend ? rt.trend.label : "no model data"}
                        </p>
                      ))}
                      <p className="mt-0.5 text-[10px] text-text-muted">
                        {RIVER_TREND_SOURCE_ATTRIBUTION}
                      </p>
                    </div>
                  )}
                </div>
              </details>
            </div>
          )}
        </div>
      )}

      {/* Explore: Filters, Layers, Legend */}
      {mode === "explore" && (
        <>
          <div className="p-4">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-medium uppercase tracking-wide text-text-primary">
                Filters
              </h2>
              <span data-testid="incident-count" className="text-xs text-text-secondary">
                Showing {shownCount} of {totalCount} incidents
              </span>
            </div>

            <div className="mb-3">
              <p className="mb-1.5 text-xs text-text-secondary">Type</p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by incident type">
                {availableTypes.map((type) => {
                  const active = filters.types.includes(type);
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => toggleType(type)}
                      aria-pressed={active}
                      className={
                        "rounded-full border px-3 py-1 text-xs transition-colors duration-150 ease-in-out " +
                        (active
                          ? "border-emphasis-fill bg-emphasis-fill text-emphasis-text"
                          : "border-border bg-transparent text-text-secondary hover:border-border-strong hover:text-text-primary")
                      }
                    >
                      {typeLabel(type)}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="block text-xs text-text-secondary">
              <span className="mb-1.5 block">
                Minimum severity:{" "}
                <span className="text-text-primary">
                  {filters.minSeverity} ({severityLabel(filters.minSeverity)})
                </span>
              </span>
              <input
                type="range"
                min={1}
                max={5}
                step={1}
                value={filters.minSeverity}
                onChange={(e) => onFiltersChange({ ...filters, minSeverity: Number(e.target.value) })}
                className="w-full accent-emphasis-fill"
              />
            </label>
          </div>

          <SectionDivider />

          <div className="p-4">
            <h2 className="mb-2 text-[10px] font-medium uppercase tracking-wide text-text-secondary">
              Layers
            </h2>

            <div className="mb-3">
              <CoveragePanel districts={districts} onDistrictHover={onDistrictHover} />
            </div>

            <div className="flex flex-col gap-2">
              {(Object.keys(LAYER_REGISTRY) as LayerId[]).map((id) => {
                const def: LayerDefinition = LAYER_REGISTRY[id];
                return (
                  <div key={id}>
                    <ToggleSwitch
                      label={def.label}
                      checked={layerVisibility[id]}
                      onChange={(next) => onLayerVisibilityChange(id, next)}
                    />
                    {def.caption && (
                      <p className="mt-1 text-[10px] leading-snug text-text-muted">{def.caption}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <SectionDivider />

          <div className="p-4">
            <h2 className="mb-2 text-[10px] font-medium uppercase tracking-wide text-text-secondary">
              Severity
            </h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-text-primary">
              {SEVERITY_BANDS.map((band) => (
                <span key={band.range} className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-white/40"
                    style={{ backgroundColor: band.color }}
                  />
                  <span className="tabular-nums text-text-secondary">{band.range}</span>
                  <span>{band.label}</span>
                </span>
              ))}
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border-2 border-white bg-route-line" />
                <span>Near route</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 shrink-0 rotate-45 border-2 border-white bg-water" />
                <span>Dam (seeded data)</span>
              </span>
            </div>

            <p className="mt-3 mb-1.5 text-[10px] uppercase tracking-wide text-text-secondary">
              Flood hazard depth (JRC, 100-yr)
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-text-primary">
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 shrink-0 border border-white/40 bg-hazard-watch" />
                <span>{"< 1m"}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 shrink-0 border border-white/40 bg-hazard-severe" />
                <span>1-3m</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 shrink-0 border border-white/40 bg-hazard-critical" />
                <span>3m+</span>
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
