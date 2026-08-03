"use client";

import { useEffect, useRef, useState } from "react";

const PHOTON_URL = "https://photon.komoot.io/api/";
const DEBOUNCE_MS = 300;
const MIN_QUERY_LENGTH = 3;
const SUGGESTION_LIMIT = 5;

// Bias results toward Kerala so "Munnar" doesn't match a same-named place
// on the other side of the world.
const BIAS_LAT = 9.9;
const BIAS_LON = 76.6;

export interface PlaceValue {
  /** What's shown in the input. */
  name: string;
  /** Set only when the user picked a suggestion; null means free text. */
  lat: number | null;
  lng: number | null;
}

interface PhotonFeature {
  properties: {
    name?: string;
    state?: string;
    county?: string;
    city?: string;
    country?: string;
  };
  geometry: { coordinates: [number, number] };
}

interface Suggestion {
  label: string;
  lat: number;
  lng: number;
}

/** e.g. "Munnar, Devikulam" — falls back through county/city/state. */
function toLabel(feature: PhotonFeature): string {
  const p = feature.properties;
  const name = p.name ?? "";
  const region = p.county ?? p.city ?? p.state;
  return region && region !== name ? `${name}, ${region}` : name;
}

export default function PlaceAutocomplete({
  placeholder,
  value,
  onChange,
}: {
  placeholder: string;
  value: PlaceValue;
  onChange: (next: PlaceValue) => void;
}) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);

  // Monotonic request id: only the newest in-flight response may apply,
  // so a slow earlier request can't overwrite a newer one's results.
  const latestRequestId = useRef(0);
  // True right after a suggestion is picked, so we don't immediately
  // re-open the dropdown for the text we just wrote into the input.
  const justSelected = useRef(false);

  const query = value.name;
  const queryTooShort = query.trim().length < MIN_QUERY_LENGTH;

  useEffect(() => {
    if (justSelected.current) {
      justSelected.current = false;
      return;
    }

    // Nothing to fetch yet. Any previously fetched suggestions stay in state
    // but are gated out of the render below, so no setState is needed here.
    if (queryTooShort) return;

    const controller = new AbortController();
    const requestId = ++latestRequestId.current;

    const timer = setTimeout(async () => {
      try {
        const url = `${PHOTON_URL}?q=${encodeURIComponent(
          query
        )}&limit=${SUGGESTION_LIMIT}&lat=${BIAS_LAT}&lon=${BIAS_LON}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return;

        const data = (await res.json()) as { features: PhotonFeature[] };

        // A newer keystroke already fired — discard this stale response.
        if (requestId !== latestRequestId.current) return;

        setSuggestions(
          data.features.map((f) => ({
            label: toLabel(f),
            lng: f.geometry.coordinates[0],
            lat: f.geometry.coordinates[1],
          }))
        );
        setOpen(true);
      } catch {
        // Aborted or network error — nothing to show.
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, queryTooShort]);

  const showDropdown = open && !queryTooShort && suggestions.length > 0;

  function selectSuggestion(s: Suggestion) {
    justSelected.current = true;
    latestRequestId.current++; // invalidate anything still in flight
    onChange({ name: s.label, lat: s.lat, lng: s.lng });
    setSuggestions([]);
    setOpen(false);
  }

  return (
    <div className="relative">
      <input
        type="text"
        placeholder={placeholder}
        value={value.name}
        onChange={(e) => onChange({ name: e.target.value, lat: null, lng: null })}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => e.key === "Enter" && setOpen(false)}
        className="w-full rounded-xl border border-border-strong bg-surface-raised px-3 py-2 text-sm outline-none transition-colors duration-150 ease-in-out focus:border-text-muted"
      />

      {value.lat !== null && (
        <span className="absolute right-2 top-2.5 text-xs text-hazard-calm">✓ resolved</span>
      )}

      {showDropdown && (
        <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-border-strong bg-surface-raised shadow-lg">
          {suggestions.map((s, i) => (
            <li key={`${s.label}-${s.lat}-${s.lng}-${i}`}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => selectSuggestion(s)}
                className="block w-full px-3 py-2 text-left text-sm text-text-primary transition-colors duration-150 ease-in-out hover:bg-surface-panel"
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
