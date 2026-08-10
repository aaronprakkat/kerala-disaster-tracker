import { VERDICT, BORDER_STRONG, TEXT_MUTED } from "@/lib/color-values";
import type { VerdictTier } from "@/lib/route-verdict";

// Opacity, not hue, carries tier for the three evidence-based tiers — same
// pattern already used for the discharge-trend map layer. "None" renders
// with no verdict colour at all (the plain neutral border): there's no
// judgment to signal, so nothing is dressed up to look like one, same
// honesty rule already applied to "no model data" elsewhere in this app.
// "unassessable" deliberately has no entry here — it isn't a point on this
// hazard-opacity scale at all (see the tier === "unassessable" branch
// below), so folding it in as another opacity value would misrepresent it
// as "calmer than warning" rather than "we didn't look".
const TIER_ACCENT_OPACITY: Record<Exclude<VerdictTier, "unassessable">, number> = {
  none: 0,
  warning: 0.65,
  serious: 1,
};

function withAlpha(hex: string, alpha: number): string {
  const a = Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0");
  return `${hex}${a}`;
}

/**
 * "We didn't check" glyph for the unassessable tier — deliberately a bare
 * question mark, not a checkmark/cross/triangle: those all read as a
 * judgment (safe / unsafe / caution) having been made, and unassessable is
 * specifically the absence of one.
 */
function UnassessableIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" className="mt-0.5 shrink-0" aria-hidden="true">
      <circle cx="10" cy="10" r="9" fill="none" stroke={TEXT_MUTED} strokeWidth="1.5" />
      <text x="10" y="14.5" textAnchor="middle" fontSize="12" fontWeight="600" fill={TEXT_MUTED}>
        ?
      </text>
    </svg>
  );
}

/**
 * The lead result of a route check — large, alone, first. Plain-language
 * only; no "severity N"/"GloFAS"/"depth class" here, that detail lives in
 * the expandable section beneath this card.
 *
 * "unassessable" gets its own visual identity rather than reusing "none"'s
 * (opacity 0, plain neutral border): both render with no hazard colour, but
 * "none" means "checked, found clear" and unassessable means "not checked
 * at all" — collapsing them to the same look would make a monitoring gap
 * look reassuring. Muted grey (TEXT_MUTED) rather than the calm-green end
 * of the hazard ramp or the verdict rose, plus a question-mark glyph, so
 * the difference from "none" reads at a glance without implying a hazard
 * finding either.
 */
export default function VerdictCard({
  tier,
  headline,
  detail,
  checkedAt,
}: {
  tier: VerdictTier;
  headline: string;
  detail: string | null;
  checkedAt: string;
}) {
  const accentColor =
    tier === "unassessable"
      ? TEXT_MUTED
      : TIER_ACCENT_OPACITY[tier] === 0
        ? BORDER_STRONG
        : withAlpha(VERDICT, TIER_ACCENT_OPACITY[tier]);

  return (
    <div
      className="rounded-xl border border-l-4 bg-surface-raised px-3.5 py-3"
      style={{
        borderColor: BORDER_STRONG,
        borderLeftColor: accentColor,
        backgroundColor: tier === "unassessable" ? withAlpha(TEXT_MUTED, 0.08) : undefined,
      }}
    >
      <div className="flex items-start gap-2">
        {tier === "unassessable" && <UnassessableIcon />}
        <div>
          <p className="text-lg leading-snug font-medium text-text-primary">{headline}</p>
          {/* Same line for every tier, including unassessable — a route with
              no data still got checked at that moment, we just had nothing
              to check it against. Never folded into `detail`'s prose, so it
              reads the same way regardless of which tier this is. */}
          <p className="mt-0.5 text-xs text-text-muted">Checked as of {checkedAt}</p>
          {detail && <p className="mt-1 text-sm leading-snug text-text-secondary">{detail}</p>}
        </div>
      </div>
    </div>
  );
}
