"use client";

import { WATER } from "@/lib/color-values";

/**
 * Dam marker: a diamond, deliberately not the pin shape IncidentPin uses, so
 * dams read as infrastructure rather than another hazard at a glance. Colour
 * comes from --water (informational, non-hazard) rather than the severity
 * ramp — a dam at 'normal' status isn't a danger signal.
 */
export default function DamMarker({ highlighted }: { highlighted: boolean }) {
  return (
    <div
      className="flex h-5 w-5 origin-center rotate-45 cursor-pointer items-center justify-center border-2 border-white transition-transform duration-150 hover:scale-125"
      style={{
        backgroundColor: WATER,
        boxShadow: highlighted ? `0 0 0 3px ${WATER}66` : undefined,
      }}
    />
  );
}
