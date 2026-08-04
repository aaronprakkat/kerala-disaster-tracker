import { VERDICT, BORDER_STRONG } from "@/lib/color-values";
import type { VerdictTier } from "@/lib/route-verdict";

// Opacity, not hue, carries tier — same pattern already used for the
// discharge-trend map layer. "None" renders with no verdict colour at all
// (the plain neutral border): there's no judgment to signal, so nothing is
// dressed up to look like one, same honesty rule already applied to "no
// model data" elsewhere in this app.
const TIER_ACCENT_OPACITY: Record<VerdictTier, number> = {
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
 * The lead result of a route check — large, alone, first. Plain-language
 * only; no "severity N"/"GloFAS"/"depth class" here, that detail lives in
 * the expandable section beneath this card.
 */
export default function VerdictCard({
  tier,
  headline,
  detail,
}: {
  tier: VerdictTier;
  headline: string;
  detail: string | null;
}) {
  const accentOpacity = TIER_ACCENT_OPACITY[tier];
  const accentColor = accentOpacity === 0 ? BORDER_STRONG : withAlpha(VERDICT, accentOpacity);

  return (
    <div
      className="rounded-xl border border-l-4 bg-surface-raised px-3.5 py-3"
      style={{ borderColor: BORDER_STRONG, borderLeftColor: accentColor }}
    >
      <p className="text-lg leading-snug font-medium text-text-primary">{headline}</p>
      {detail && <p className="mt-1 text-sm leading-snug text-text-secondary">{detail}</p>}
    </div>
  );
}
