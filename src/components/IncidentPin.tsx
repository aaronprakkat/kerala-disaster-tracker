"use client";

import { severityColor } from "@/lib/incidents";

/**
 * Map pin for a single incident.
 *
 * Scales up on hover so it reads as interactive before you click it. The
 * scale is applied to this inner wrapper rather than the marker element
 * itself, because MapLibre owns the marker's own transform for positioning.
 */
export default function IncidentPin({
  severity,
  flagged,
}: {
  severity: number;
  flagged: boolean;
}) {
  if (flagged) {
    return (
      <div className="relative flex h-8 w-8 origin-center cursor-pointer items-center justify-center transition-transform duration-150 ease-in-out hover:scale-125">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-route-line opacity-75" />
        <span className="relative inline-flex h-5 w-5 rounded-full border-2 border-white bg-route-line" />
      </div>
    );
  }

  return (
    <div className="origin-bottom cursor-pointer transition-transform duration-150 ease-in-out hover:scale-125">
      <div className={severity >= 4 ? "animate-severity-pulse" : undefined}>
        <svg width="27" height="41" viewBox="0 0 27 41" display="block">
          {/* Fill goes through `style`, not the `fill` attribute: var() does not
              resolve reliably in SVG presentation attributes. */}
          <path
            d="M27,13.5 C27,19.074644 20.250001,27.000002 14.75,34.500002 C14.016665,35.500004 12.983335,35.500004 12.25,34.500002 C6.7499993,27.000002 0,19.222562 0,13.5 C0,6.0441559 6.0441559,0 13.5,0 C20.955844,0 27,6.0441559 27,13.5 Z"
            style={{ fill: severityColor(severity) }}
          />
          <circle cx="13.5" cy="13.5" r="5.5" fill="#ffffff" />
        </svg>
      </div>
    </div>
  );
}
