"use client";

import { useState } from "react";
import { EMERGENCY_CONTACTS } from "@/lib/emergency-contacts";

/**
 * Collapsible emergency directory pinned to the bottom-right of the map.
 *
 * Starts collapsed so it never covers the map or the route-check panel, and
 * each entry is a `tel:` link with a large tap target — this is expected to
 * be used one-handed on a phone, so dialling has to be a single tap.
 */
export default function EmergencyContacts() {
  const [open, setOpen] = useState(false);

  return (
    // Sits clear of MapLibre's attribution bar, which wraps to two lines on
    // narrow screens and must stay legible for OSM licensing.
    <div className="absolute bottom-16 right-2 z-20 flex max-w-[calc(100vw-1rem)] flex-col items-end gap-2 sm:bottom-10 sm:right-4">
      {open && (
        <ul className="w-72 max-w-full overflow-hidden rounded-lg border border-border-strong bg-surface-panel/90 shadow-xl backdrop-blur">
          {EMERGENCY_CONTACTS.map((contact) => (
            <li key={contact.number} className="border-b border-border last:border-b-0">
              <a
                href={`tel:${contact.number}`}
                className="flex items-center justify-between gap-3 px-4 py-3 transition-colors duration-150 ease-in-out hover:bg-surface-raised active:bg-surface-raised"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-text-primary">{contact.label}</span>
                  <span className="block text-xs text-text-secondary">{contact.description}</span>
                </span>
                <span className="shrink-0 rounded bg-hazard-critical px-2.5 py-1 text-sm font-medium tabular-nums text-white">
                  {contact.number}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="rounded-full bg-hazard-critical px-4 py-2.5 text-sm font-medium text-white shadow-lg transition-colors duration-150 ease-in-out hover:bg-hazard-critical/90 active:bg-hazard-critical/80"
      >
        {open ? "Close" : "Emergency numbers"}
      </button>
    </div>
  );
}
