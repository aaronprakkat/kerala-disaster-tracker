"use client";

const TRACK_WIDTH = 36; // px, matches w-9
const THUMB_SIZE = 16; // px, matches h-4 w-4
const THUMB_INSET = 2; // px, matches top-0.5 / left-0.5
const THUMB_TRAVEL = TRACK_WIDTH - THUMB_SIZE - THUMB_INSET * 2;

/** An on/off switch for a map layer — distinct from the type-filter chips,
 * which represent a multi-select rather than independent binary toggles. */
export default function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-xs text-text-primary">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors duration-150 ease-in-out ${
          checked ? "border-emphasis-fill bg-emphasis-fill" : "border-border bg-transparent"
        }`}
      >
        <span
          className="absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform duration-150 ease-in-out"
          style={{
            transform: checked ? `translateX(${THUMB_TRAVEL}px)` : "translateX(0)",
            backgroundColor: checked ? "var(--emphasis-text)" : "var(--text-secondary)",
          }}
        />
      </button>
    </label>
  );
}
