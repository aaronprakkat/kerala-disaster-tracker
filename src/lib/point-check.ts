import { typeLabel } from "@/lib/incidents";
import { depthClassLabel } from "@/lib/flood-hazard";

export interface PointCheckIncident {
  id: string;
  type: string;
  severity: number;
  description: string | null;
  lat: number;
  lng: number;
  distance_m: number;
}

export interface PointCheckResult {
  district: { name: string; current_alert_level: string } | null;
  flood_hazard: { depth_class: number } | null;
  nearest_incidents: PointCheckIncident[];
  nearest_river: { name: string; distance_m: number } | null;
}

function formatDistance(meters: number): string {
  return meters < 1000 ? `${Math.round(meters)}m` : `${(meters / 1000).toFixed(1)}km`;
}

/**
 * One readable sentence-per-fact summary of a clicked point, e.g.
 * "Kottayam district (orange alert). Inside a flood hazard zone (1-3m
 * depth). Nearest incident: Landslide (severity 4), 3.2km away." Falls
 * back to a plain "no hazards" line rather than an empty popup when every
 * check comes back negative.
 */
export function synthesizePointCheckSummary(result: PointCheckResult): string {
  const parts: string[] = [];

  if (result.district) {
    parts.push(`${result.district.name} district (${result.district.current_alert_level} alert)`);
  }

  if (result.flood_hazard) {
    parts.push(`Inside a flood hazard zone (${depthClassLabel(result.flood_hazard.depth_class)} depth)`);
  }

  if (result.nearest_incidents.length > 0) {
    const nearest = result.nearest_incidents[0];
    const extra = result.nearest_incidents.length - 1;
    parts.push(
      `Nearest incident: ${typeLabel(nearest.type)} (severity ${nearest.severity}), ` +
        `${formatDistance(nearest.distance_m)} away` +
        (extra > 0 ? ` (+${extra} more nearby)` : "")
    );
  }

  if (result.nearest_river) {
    parts.push(`Nearest river: ${result.nearest_river.name}, ${formatDistance(result.nearest_river.distance_m)} away`);
  }

  if (parts.length === 0) {
    return "No hazards detected near this location.";
  }

  return parts.join(". ") + ".";
}
