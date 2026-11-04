// The section panel of Explore (docs/design/explore-profile.md §3, §5, §7): the header controls (source, x axis, buffer,
// gap threshold, Show line, Clear profile), the section itself, the colour scale and its source, and the library call with
// Copy as Python. The source (drawn profile or flight line) is read from the one selection; x axis and gap threshold are
// view state of this tab, never selection.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  clearProfile,
  Colorbar,
  DEFAULT_GAP_THRESHOLD,
  DEFAULT_PROFILE_BUFFER,
  polylineLength,
  SectionView,
  sectionHasXY,
  setProfile,
  type ColourMeta,
  type MapArray,
  type Profile,
  type SectionXAxis,
} from "../viz";
import { LoadingBadge } from "../ui/loading";
import { profileCaption, type Caption } from "./profileCaption";
import type { ExploreApi } from "./useExplore";

/** The buffer is sent this long after the last valid change (§3). */
export const BUFFER_DEBOUNCE_MS = 300;
const MAX_METRES = 1e7;

export const EMPTY_HINT = "Click a sounding on the map to see its flight line, or draw a profile with the Profile tool (D).";
export const XY_DISABLED_HINT = "Easting and northing need a drawn profile for now.";
const COPIED_TEXT = "Copied.";

/** A length in metres as typed: a finite number above 0 (and within the backend's range), else null. */
export function parseMetres(text: string): number | null {
  const t = text.trim();
  if (t === "") return null;
  const v = Number(t);
  return Number.isFinite(v) && v > 0 && v <= MAX_METRES ? v : null;
}

const metres = (v: number): string => String(Number(v.toPrecision(6)));

/**
 * Which PRIOR file gave the colours (and depths), said under the colour bar so a wrong PRIOR cannot be picked silently:
 * `PRIOR {file}`, or, when the backend found it by file name rather than by the path the POST refers to, that warning.
 * Null when the meta names no PRIOR file (none found, or a server that does not send `prior_file` yet).
 */
export function priorText(meta: object): string | null {
  const m = meta as { priorFile?: unknown; priorFoundBy?: unknown };
  const file = typeof m.priorFile === "string" && m.priorFile !== "" ? m.priorFile : null;
  if (file === null) return null;
  return m.priorFoundBy === "name" ? `PRIOR ${file} found by file name; the POST refers to another path` : `PRIOR ${file}`;
}

/** LINE id of file sounding `i`, read from the map (point p is file sounding `p * stride`); null when unknown. */
export function lineOfMap(map: MapArray): (fileIndex: number) => number | null {
  const stride = map.meta.stride;
  return (i) => {
    if (!Number.isInteger(i) || i < 0 || i % stride !== 0) return null;
    const v = map.line[i / stride];
    return v !== undefined && Number.isFinite(v) ? v : null;
  };
}

export function sourceText(profile: Profile | null, line: number | null): string | null {
  if (profile !== null) {
    return `Profile: ${profile.polyline.length} points, ${Math.round(polylineLength(profile.polyline))} m, buffer ${metres(profile.buffer)} m`;
  }
  return line === null ? null : `Flight line ${line}`;
}

interface Props {
  explore: ExploreApi;
  /** The map shown next to the section: its stride (the region's grid) and the LINE of each sounding. */
  map: MapArray | null;
  /** The file has LINE information (else only a drawn profile gives a section). */
  hasLines: boolean;
}

export function ExploreSection({ explore, map, hasLines }: Props) {
  const ids = { buffer: useId(), bufferErr: useId(), gap: useId(), gapErr: useId(), gapOff: useId(), xyHint: useId(), caption: useId() };
  const { profile, line, focus, colour } = explore;
  const [xAxis, setXAxis] = useState<SectionXAxis>("distance");
  const [gapText, setGapText] = useState(String(DEFAULT_GAP_THRESHOLD));
  const [gap, setGap] = useState(DEFAULT_GAP_THRESHOLD);
  const [gapOff, setGapOff] = useState(false);

  // The buffer field: its text follows the selection's buffer; a valid edit is sent after a pause.
  const [bufferText, setBufferText] = useState(metres(profile?.buffer ?? DEFAULT_PROFILE_BUFFER));
  const bufferTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const selectedBuffer = profile?.buffer;
  useEffect(() => {
    if (selectedBuffer === undefined) return;
    setBufferText((t) => (parseMetres(t) === selectedBuffer ? t : metres(selectedBuffer)));
  }, [selectedBuffer]);
  useEffect(
    () => () => {
      if (bufferTimer.current !== null) clearTimeout(bufferTimer.current);
    },
    [],
  );
  const onBuffer = (text: string) => {
    setBufferText(text);
    if (bufferTimer.current !== null) clearTimeout(bufferTimer.current);
    bufferTimer.current = null;
    const value = parseMetres(text);
    if (value === null) return;
    bufferTimer.current = setTimeout(() => {
      bufferTimer.current = null;
      const current = profileRef.current; // the profile at the time of sending (it may have been redrawn)
      if (current !== null && current.buffer !== value) setProfile(current.polyline, value);
    }, BUFFER_DEBOUNCE_MS);
  };
  const bufferInvalid = profile !== null && parseMetres(bufferText) === null;
  const gapInvalid = !gapOff && parseMetres(gapText) === null;

  const isProfile = profile !== null;
  const loaded = isProfile ? explore.profileSection : explore.section;
  const sectionData = loaded.data;
  const hasXY = sectionData !== null && sectionHasXY(sectionData);
  const shownAxis: SectionXAxis = hasXY ? xAxis : "distance";
  const gapThreshold = gapOff ? null : gap;
  const along = isProfile ? "Distance along the profile" : "Distance along the line";
  const source = sourceText(profile, line);
  const lineOf = useMemo(() => (map === null ? undefined : lineOfMap(map)), [map]);
  // The section's readout (hover, else focus), placed below the caption (§3); SectionView reports it through onReadout.
  const [readout, setReadout] = useState("");
  const showSection = sectionData !== null && (isProfile || line !== null);
  useEffect(() => {
    if (!showSection) setReadout(""); // no section, no readout left over from the last one
  }, [showSection]);
  const meta: ColourMeta | null = sectionData?.meta ?? null;
  const model = explore.summary.data?.models.find((m) => m.index === colour?.model);
  const caption =
    colour !== null && (isProfile || line !== null)
      ? profileCaption({
          path: explore.path ?? "",
          model: colour.model,
          stat: colour.stat,
          discrete: model?.is_discrete ?? false,
          profile,
          line,
          xAxis: shownAxis,
          gapThreshold,
          // the profile route's rows are in chainage order: the order the distance axis shows
          chainageOrder: isProfile && sectionData !== null && sectionHasXY(sectionData) ? sectionData.soundingIndex : null,
        })
      : null;
  const prior = meta === null ? null : priorText(meta);
  const empty = isProfile && sectionData !== null && sectionData.n === 0;

  return (
    <div className="explore-view explore-section">
      <div className="explore-section-controls">
        {source !== null && <p className="explore-source">{source}</p>}
        <fieldset className="explore-axis">
          <legend>X axis</legend>
          <label className="check">
            <input type="radio" name={`${ids.caption}-xaxis`} checked={shownAxis === "distance"} onChange={() => setXAxis("distance")} />
            {along}
          </label>
          <label className="check">
            <input
              type="radio"
              name={`${ids.caption}-xaxis`}
              checked={shownAxis === "x"}
              disabled={!hasXY}
              aria-describedby={isProfile ? undefined : ids.xyHint}
              onChange={() => setXAxis("x")}
            />
            Easting (X)
          </label>
          <label className="check">
            <input
              type="radio"
              name={`${ids.caption}-xaxis`}
              checked={shownAxis === "y"}
              disabled={!hasXY}
              aria-describedby={isProfile ? undefined : ids.xyHint}
              onChange={() => setXAxis("y")}
            />
            Northing (Y)
          </label>
          {!isProfile && (
            <span id={ids.xyHint} className="hint">
              {XY_DISABLED_HINT}
            </span>
          )}
        </fieldset>
        {isProfile && (
          <div className="field field--row">
            <label htmlFor={ids.buffer}>Buffer [m]</label>
            <input
              id={ids.buffer}
              type="text"
              inputMode="decimal"
              className="explore-number"
              value={bufferText}
              onChange={(e) => onBuffer(e.target.value)}
              aria-invalid={bufferInvalid}
              aria-describedby={bufferInvalid ? ids.bufferErr : undefined}
            />
            {bufferInvalid && (
              <span id={ids.bufferErr} className="field-error">
                Enter a buffer above 0 m.
              </span>
            )}
          </div>
        )}
        <div className="field field--row">
          <label htmlFor={ids.gap}>Blank gaps wider than [m]</label>
          <input
            id={ids.gap}
            type="text"
            inputMode="decimal"
            className="explore-number"
            value={gapText}
            disabled={gapOff}
            onChange={(e) => {
              setGapText(e.target.value);
              const v = parseMetres(e.target.value);
              if (v !== null) setGap(v);
            }}
            aria-invalid={gapInvalid}
            aria-describedby={gapInvalid ? ids.gapErr : undefined}
          />
          <label className="check" htmlFor={ids.gapOff}>
            <input id={ids.gapOff} type="checkbox" checked={gapOff} onChange={(e) => setGapOff(e.target.checked)} />
            Off
          </label>
          {gapInvalid && (
            <span id={ids.gapErr} className="field-error">
              Enter a width above 0 m.
            </span>
          )}
        </div>
        {isProfile && (
          <div className="button-row">
            {focus !== null && line !== null && (
              // The store already holds the focus's line: dropping the profile shows it and keeps the focus.
              <button type="button" className="button" onClick={clearProfile}>
                {`Show line ${line}`}
              </button>
            )}
            <button type="button" className="button" onClick={clearProfile}>
              Clear profile
            </button>
          </div>
        )}
      </div>

      {loaded.status === "loading" && sectionData === null && (
        <p role="status" aria-live="polite" className="hint">
          {isProfile ? "Loading the profile..." : "Loading the section..."}
        </p>
      )}
      <LoadingBadge active={loaded.status === "loading" && sectionData !== null} label={isProfile ? "Loading the profile…" : "Loading the section…"} />
      {loaded.error !== null && (
        <p role="alert" className="viz-notice">
          {loaded.error}
        </p>
      )}
      {!isProfile && line === null && <p className="hint">{hasLines ? EMPTY_HINT : "No line information in this file: draw a profile with the Profile tool (D) to see a section."}</p>}
      {/* §3 order: the section (summary and the empty-profile notice owned by viz), the scale, its source, the call, the readout. */}
      {showSection && (
        <SectionView
          section={sectionData}
          mapStride={map?.meta.stride ?? 1}
          xAxis={shownAxis}
          gapThreshold={gapThreshold}
          onReadout={setReadout}
          {...(lineOf === undefined ? {} : { lineOf })}
        />
      )}
      {showSection && !empty && (
        <>
          <Colorbar meta={sectionData.meta} />
          {meta !== null && (meta.colourSource !== "" || prior !== null) && (
            <p className="hint explore-colour-source">
              {meta.colourSource !== "" && (
                <>
                  Colour scale: <code>{meta.colourSource}</code>
                  {prior !== null ? ". " : ""}
                </>
              )}
              {prior}
            </p>
          )}
          {caption !== null &&
            (caption.kind === "call" ? (
              <CallCaption id={ids.caption} caption={caption} />
            ) : (
              <p className="hint explore-caption">{caption.text}</p>
            ))}
          {/* Like SectionView's own readout: plain text, not live (hover would flood a screen reader; the summary is live). */}
          {readout !== "" && <p className="viz-readout">{readout}</p>}
        </>
      )}
    </div>
  );
}

function CallCaption({ id, caption }: { id: string; caption: Extract<Caption, { kind: "call" }> }) {
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState<string | null>(null);
  useEffect(() => {
    setStatus("");
    setFallback(null);
  }, [caption.full]);
  const copy = async () => {
    try {
      if (navigator.clipboard === undefined) throw new Error("no clipboard");
      await navigator.clipboard.writeText(caption.full);
      setFallback(null);
      setStatus(COPIED_TEXT);
    } catch {
      setStatus("");
      setFallback(caption.full);
    }
  };
  return (
    <div className="explore-caption">
      <pre id={id} className="hint explore-call" aria-label="Library call">
        {caption.short}
      </pre>
      {caption.note !== null && <p className="hint explore-note">{caption.note}</p>}
      <div className="button-row">
        <button type="button" className="button" aria-describedby={id} onClick={() => void copy()}>
          Copy as Python
        </button>
        <span role="status" aria-live="polite" className="hint">
          {status}
        </span>
      </div>
      {fallback !== null && (
        <label className="field">
          The clipboard is not available: copy the Python from here.
          <textarea readOnly rows={8} value={fallback} className="explore-fallback" />
        </label>
      )}
    </div>
  );
}
