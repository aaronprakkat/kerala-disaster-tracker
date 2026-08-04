/**
 * Single source of truth for every colour value in the app.
 *
 * These plain constants are consumed two ways:
 *  1. As raw hex by code that cannot read CSS custom properties — notably
 *     MapLibre paint properties, which are WebGL-rendered and never see CSS.
 *  2. As the CSS custom properties themselves: `themeCssText()` emits the
 *     `:root` block that the root layout injects, so the tokens in
 *     globals.css and the values here can never drift apart.
 */

/* Interface — near-monochrome */
export const SURFACE_PAGE = "#0f1214";
export const SURFACE_PANEL = "#171b1e";
export const SURFACE_RAISED = "#1f2529";
export const BORDER = "#2a2f33";
export const BORDER_STRONG = "#3a4147";
export const TEXT_PRIMARY = "#e8ebed";
export const TEXT_SECONDARY = "#b3b9bd";
export const TEXT_MUTED = "#6b7378";

/* Emphasis — primary interactive elements. Neutral by design: this is NOT a
   hazard colour, so it must never be used to signal danger or severity. */
export const EMPHASIS_FILL = "#e8ebed";
export const EMPHASIS_TEXT = "#14181a";

/* Hazard — the only saturated colours, reserved for danger/severity */
export const HAZARD_CRITICAL = "#E24B4A"; // severity 4-5
export const HAZARD_SEVERE = "#EF9F27"; // severity 3
export const HAZARD_WATCH = "#EACb37"; // severity 1-2
export const HAZARD_CALM = "#1D9E75"; // resolved / safe / below-warning
export const ROUTE_LINE = "#2DD4BF"; // checked route + flagged incidents

/* Geography — informational map features with no hazard meaning of their
   own. Muted and desaturated relative to the hazard ramp and route line, so
   these never compete with them for attention, but still distinct from the
   neutral --border-strong used for plain UI chrome/dividers. */
export const WATER = "#4A7FBF"; // rivers

/* Informational — model-derived metadata (confidence, provenance, trend),
   deliberately a different hue from everything above: not a hazard signal
   (must never imply severity the way the hazard ramp does), not water
   geometry, not the route/emphasis neutrals. Used for the GloFAS discharge
   trend surfaced at river crossings during route-check. */
export const TREND_INFO = "#9B8CF0";

/* A second, more saturated shade in the SAME violet family as --trend-info,
   for the ambient map's "critical" river-rise state — deliberately not a
   hue shift into the hazard ramp (this is still modeled, unconfirmed data,
   see the note above), just a stronger version of the same "this is model
   metadata" signal for the small subset of rivers that are both confidently
   read AND genuinely far above their own baseline. */
export const TREND_INFO_CRITICAL = "#7B4FE0";

/* Verdict — the app's own synthesized judgment (route-check's "No warnings
   flagged" / "Warning signs" / "Serious hazards"), a different visual
   category from everything above: not a hazard-severity rating (the red/
   orange/yellow ramp stays reserved for assessed depth-class/severity), and
   not model-trend metadata (--trend-info). A rose/magenta hue with no
   existing claim in this palette — clearly its own identity, not adjacent
   to hazard-critical's red or trend-info's violet. One tier ("none") is
   rendered without this colour at all (nothing to signal), the other two
   scale its opacity rather than shifting hue, same pattern already used for
   the discharge-trend map layer. */
export const VERDICT = "#E0619C";

/** Maps each CSS custom property to its value. */
export const COLOR_TOKENS: Record<string, string> = {
  "--surface-page": SURFACE_PAGE,
  "--surface-panel": SURFACE_PANEL,
  "--surface-raised": SURFACE_RAISED,
  "--border": BORDER,
  "--border-strong": BORDER_STRONG,
  "--text-primary": TEXT_PRIMARY,
  "--text-secondary": TEXT_SECONDARY,
  "--text-muted": TEXT_MUTED,
  "--emphasis-fill": EMPHASIS_FILL,
  "--emphasis-text": EMPHASIS_TEXT,
  "--hazard-critical": HAZARD_CRITICAL,
  "--hazard-severe": HAZARD_SEVERE,
  "--hazard-watch": HAZARD_WATCH,
  "--hazard-calm": HAZARD_CALM,
  "--route-line": ROUTE_LINE,
  "--water": WATER,
  "--trend-info": TREND_INFO,
  "--trend-info-critical": TREND_INFO_CRITICAL,
  "--verdict": VERDICT,
};

/** The `:root` declaration block, injected once by the root layout. */
export function themeCssText(): string {
  const body = Object.entries(COLOR_TOKENS)
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  return `:root{${body}}`;
}
