/**
 * Which areas we actually have real data for — replaces the old district
 * alert map layer, which shaded every district by a seeded, never-updated
 * alert level as if it were a live signal. This panel says the honest thing
 * instead, in one of three states per district (see DistrictCoverageData):
 * fully tracked, gauge-only, or no data — never collapsing the middle case
 * into either of the other two.
 *
 * Written for someone who might be opening this app for the first time
 * during an actual emergency — full sentences, no abbreviations without
 * spelling them out, no jargon like "monitored"/"assessed".
 */

export interface DistrictCoverageData {
  name: string;
  /** Null for every district except Idukki and Kottayam, the only ones
   * with a real boundary row. */
  boundary: GeoJSON.Geometry | null;
  /** Null (not 0) when there's no districts row — these are FK-joined
   * counts that are structurally impossible without one, not "counted and
   * found zero". Only meaningful together with a non-null boundary. */
  incident_count: number | null;
  river_count: number | null;
  dam_count: number | null;
  /** Always a real number, 0 if none — matched by the CWC gauge's own
   * free-text district name, independent of whether a districts row
   * exists. The one count that can be non-zero even without a boundary. */
  gauge_count: number;
}

function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function coverageSentence(d: DistrictCoverageData): string {
  return [
    pluralize(d.incident_count ?? 0, "problem report"),
    `${pluralize(d.river_count ?? 0, "river")} being watched`,
    pluralize(d.gauge_count, "water-level gauge"),
    pluralize(d.dam_count ?? 0, "dam"),
  ].join(", ");
}

export default function CoveragePanel({
  districts,
  onDistrictHover,
}: {
  districts: DistrictCoverageData[];
  onDistrictHover: (name: string | null) => void;
}) {
  return (
    <details className="group">
      <summary className="cursor-pointer list-none text-xs font-medium tracking-wide text-text-secondary uppercase select-none hover:text-text-primary">
        Where we have real data
        <span className="ml-1 inline-block transition-transform duration-150 ease-in-out group-open:rotate-90">
          ▸
        </span>
      </summary>

      <p className="mt-2 text-[10px] leading-snug text-text-muted">
        Kerala has 14 districts. Right now we have full records — problem reports, rivers,
        government water-level gauges (a national network called the CWC), and dams — for 2 of
        them. A few more districts have at least a water-level gauge even without full records.
        Every number below comes straight from our own data, not a guess.
      </p>

      <ul className="mt-2 flex flex-col gap-1.5">
        {districts.map((d) => {
          const gaugeOnly = !d.boundary && d.gauge_count > 0;
          return (
            <li
              key={d.name}
              onMouseEnter={() => onDistrictHover(d.name)}
              onMouseLeave={() => onDistrictHover(null)}
              className="rounded-lg px-1.5 py-1 text-xs transition-colors duration-150 ease-in-out hover:bg-surface-raised"
            >
              <p className="font-medium text-text-primary">{d.name}</p>
              {d.boundary ? (
                <>
                  <p className="text-text-secondary">We&apos;re tracking this area.</p>
                  <p className="text-text-secondary">{coverageSentence(d)}.</p>
                </>
              ) : gaugeOnly ? (
                <p className="text-text-secondary">
                  {pluralize(d.gauge_count, "water-level gauge")} here — we don&apos;t have road or
                  river reports for this area yet.
                </p>
              ) : (
                <p className="text-text-muted">We don&apos;t have data for this area yet.</p>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
