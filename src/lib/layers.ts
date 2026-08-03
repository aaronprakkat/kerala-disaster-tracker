/**
 * Registry of toggleable map layers.
 *
 * To add a new layer later: add one entry here, then wire its visibility
 * state (from useLayerVisibility) to that layer's actual MapLibre paint/
 * layout properties wherever it's declared. Nothing else in this system
 * needs to change shape for a new entry.
 */
export interface LayerDefinition {
  label: string;
  defaultVisible: boolean;
  /** Shown under the toggle — for layers that need a source/accuracy disclaimer. */
  caption?: string;
}

export const LAYER_REGISTRY = {
  districtAlerts: { label: "District alerts", defaultVisible: true },
  // Off by default: new and unverified — the user opts in rather than
  // having it appear unannounced on top of everything else.
  rivers: { label: "Rivers", defaultVisible: false },
  dams: { label: "Dams", defaultVisible: false },
  floodHazard: {
    label: "Flood hazard (JRC, 100-yr)",
    defaultVisible: false,
    caption:
      "JRC/Copernicus Global Flood Hazard Map, 100-year return period. Classes represent modeled water depth, not an official risk rating.",
  },
} as const satisfies Record<string, LayerDefinition>;

export type LayerId = keyof typeof LAYER_REGISTRY;

export type LayerVisibility = Record<LayerId, boolean>;

export function defaultLayerVisibility(): LayerVisibility {
  return Object.fromEntries(
    Object.entries(LAYER_REGISTRY).map(([id, def]) => [id, def.defaultVisible])
  ) as LayerVisibility;
}
