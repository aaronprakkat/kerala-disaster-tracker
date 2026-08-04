/**
 * depth_class 1 = <1m, 2 = 1-3m, 3 and 4 (3-10m, >=10m) share a label —
 * matches the same merge used for rendering colour (see page.tsx's
 * DEPTH_CLASS_COLOR_EXPRESSION): class 4 is known to include modelling/DEM
 * artifacts, so we're not confident distinguishing it from class 3.
 */
export function depthClassLabel(depthClass: number): string {
  if (depthClass <= 1) return "< 1m";
  if (depthClass === 2) return "1-3m";
  return "3m+";
}

/** De-duplicated, ordered label for a set of crossed depth classes. */
export function depthClassesLabel(depthClasses: number[]): string {
  const order = ["< 1m", "1-3m", "3m+"];
  const present = new Set(depthClasses.map(depthClassLabel));
  return order.filter((label) => present.has(label)).join(", ");
}

export type AnimatedFloodSeverity = "1-3m" | "3m+";

/**
 * The 2-value severity used for the ambient pulse animation — reuses the
 * exact same depthClassLabel() grouping, just narrowed to the two bands
 * worth an elevated visual treatment. depth_class 1 (<1m, the shallowest,
 * lowest-signal band) is deliberately excluded, not merged into "1-3m" —
 * returns null rather than animating everything.
 */
export function animatedFloodSeverity(depthClass: number): AnimatedFloodSeverity | null {
  if (depthClass <= 1) return null;
  if (depthClass === 2) return "1-3m";
  return "3m+";
}
