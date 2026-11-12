import { useId, useState } from "react";
import {
  Colorbar,
  MapView,
  NotInvertedStatus,
  RegionPanel,
  SoundingView,
  describeValue,
  notInvertedFocus,
  setLine,
  useMapToolControl,
  type NotInverted,
} from "../viz";
import { safeText } from "./format";
import { LoadingBadge } from "../ui/loading";
import { ExploreSection } from "./ExploreSection";
import { useThreeColumns } from "./exploreLayout";
import { postNameOf, useNotInverted } from "./notInverted";
import { defaultClass, defaultStat, type Colour, type ExploreApi } from "./useExplore";

const STAT_LABEL: Record<string, string> = {
  Mode: "Mode (most probable class)",
  P: "Probability of class",
};

function depthText(z: number[] | null, layer: number): string {
  const value = z?.[layer];
  return value === undefined ? "depth unknown" : `depth ${Number(value.toPrecision(5))} m`;
}

/**
 * The linked map, section and sounding of a posterior (POST file), left to right when there is room (map | section |
 * sounding), the Region block below them. All selection state lives in the viz store.
 */
export default function ExplorePanel({ explore }: { explore: ExploreApi }) {
  const ids = { colour: useId(), model: useId(), stat: useId(), cls: useId(), layer: useId(), line: useId() };
  const { summary, colour, map } = explore;
  const data = summary.data;
  // One tool control for the map and the Region block's draw buttons (docs/design/explore-region.md §2).
  const mapTool = useMapToolControl();
  // The Region block summarises the Explore model; Colour.model is kept while the map shows a scalar (§1).
  const regionModel = colour !== null && (data?.models.length ?? 0) > 0 ? colour.model : null;
  const mapLayer = mapLayerOf(data, colour);
  // The POST's soundings not inverted in this run (design inversion-rejection §8), built once for every view here.
  const ni = useNotInverted(data, explore.path);
  // Shorter sounding panels only while the three views share one row (design explore-profile.md, panel height).
  const [viewsEl, setViewsEl] = useState<HTMLDivElement | null>(null);
  const threeColumns = useThreeColumns(viewsEl);

  return (
    <section className="explore" aria-label="Explore the posterior">
      <NotInvertedStatus notInverted={ni} />
      <h3 className="inspection-subheading">Explore</h3>
      {summary.status === "loading" && (
        <p role="status" aria-live="polite" className="app-status">
          Loading the posterior summary...
        </p>
      )}
      {summary.error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {summary.error}
        </p>
      )}
      {data !== null && !data.has_geometry && (
        <p className="app-status">
          {data.models.length === 0 ? "This file has no posterior statistics and no coordinates (UTMX, UTMY)" : "This file has no coordinates (UTMX, UTMY)"}
          : there is no map to show. The library figure is below.
        </p>
      )}
      {data !== null && data.has_geometry && data.models.length === 0 && (
        <p className="app-status">
          This file has no posterior statistics (only per-sounding scalars
          {data.scalars.length > 0 ? `: ${data.scalars.map((s) => safeText(s, 30)).join(", ")}` : ""}).
          {data.scalars.length > 0 ? " The map is coloured by a scalar." : ""}
        </p>
      )}
      {data !== null && explore.available && colour !== null && (
        <>
          <div className="explore-controls">
            <div className="field field--row">
              <label htmlFor={ids.colour}>Colour by</label>
              <select
                id={ids.colour}
                value={colour.mode === "stat" ? "__stat__" : `s:${colour.scalar}`}
                onChange={(e) => {
                  const v = e.target.value;
                  explore.setColour(v === "__stat__" ? { mode: "stat" } : { mode: "scalar", scalar: v.slice(2) });
                }}
              >
                {data.models.length > 0 && <option value="__stat__">Model statistic</option>}
                {data.scalars.map((s) => (
                  <option key={s} value={`s:${s}`}>
                    {safeText(s, 30)}
                  </option>
                ))}
              </select>
            </div>
            {colour.mode === "stat" && (
              <ModelControls explore={explore} ids={ids} />
            )}
            {data.lines.length > 0 && (
              <div className="field field--row">
                <label htmlFor={ids.line}>Line</label>
                <select
                  id={ids.line}
                  value={explore.line ?? ""}
                  onChange={(e) => setLine(e.target.value === "" ? null : Number(e.target.value))}
                >
                  {explore.line === null && <option value="">(none)</option>}
                  {data.lines.map((l) => (
                    <option key={l.id} value={l.id}>
                      {`${l.id} (${l.count} soundings)`}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {data.lines_truncated && <p className="hint">Only the first lines are listed.</p>}
          {/* DOM order = visual and keyboard order: map, section, sounding (docs/design/explore-profile.md). */}
          <div ref={setViewsEl} className={`explore-views${data.models.length > 0 ? " explore-views--linked" : ""}`}>
            <div className="explore-view">
              {map.status === "loading" && map.data === null && (
                <p role="status" aria-live="polite" className="hint">
                  Loading the map...
                </p>
              )}
              <LoadingBadge active={map.status === "loading" && map.data !== null} label="Loading the map…" />
              {map.error !== null && (
                <p role="alert" className="app-status app-status--unavailable">
                  {map.error}
                </p>
              )}
              {map.data !== null && (
                <>
                  <MapView map={map.data} profilePoints={explore.profilePoints} toolControl={mapTool} notInverted={ni} />
                  <Colorbar meta={map.data.meta} notInverted={ni && { count: ni.count, swatch: "ring" }} />
                  <FocusLine explore={explore} notInverted={ni} />
                </>
              )}
            </div>
            {data.models.length > 0 && (
              <ExploreSection explore={explore} map={map.data} hasLines={data.lines.length > 0} notInverted={ni} />
            )}
            <SoundingBlock explore={explore} height={threeColumns ? SOUNDING_PANEL_HEIGHT_COLUMN : undefined} />
          </div>
          {map.data !== null && (
            <RegionPanel map={map.data} path={explore.path} model={regionModel} mapLayer={mapLayer} toolControl={mapTool} notInverted={ni} />
          )}
        </>
      )}
    </section>
  );
}

/** The layer the map shows (0-based) when it is coloured by a model statistic, else null (a scalar map has no layer). */
function mapLayerOf(data: ExploreApi["summary"]["data"], colour: Colour | null): number | null {
  if (data === null || colour === null || colour.mode !== "stat") return null;
  const nLayers = data.models.find((m) => m.index === colour.model)?.n_layers ?? 1;
  return Math.max(0, Math.min(colour.layer, nLayers - 1));
}

/** Panel height (px) of the sounding in its column next to the map and the section: shorter, so the stacked panels fit. */
const SOUNDING_PANEL_HEIGHT_COLUMN = 240;

/** The data and the model realizations of the focus sounding (keyed on the one selection's focus); the third view. */
function SoundingBlock({ explore, height }: { explore: ExploreApi; height: number | undefined }) {
  const { focus, sounding, map, colour } = explore;
  const section = explore.profile !== null ? explore.profileSection : explore.section;
  const models = (explore.summary.data?.models.length ?? 0) > 0;
  if (!models) return null;
  const log = section.data?.meta.log ?? (colour?.mode === "stat" ? map.data?.meta.log : undefined) ?? true;
  const meta = sounding.data?.meta;
  return (
    <div className="explore-view explore-sounding">
      <h4 className="inspection-subheading">Sounding</h4>
      {focus === null ? (
        <p className="hint">Click a dot on the map or a sounding in the section to see its data and models.</p>
      ) : (
        <>
          <SoundingView
            data={sounding.data}
            loading={sounding.status === "loading"}
            error={sounding.error}
            log={log}
            height={height}
            title={`Sounding #${focus}`}
            postName={explore.path === null ? null : postNameOf(explore.path)}
          />
          {meta !== undefined && !meta.dataFound && (
            <p className="hint">
              The DATA file named in this posterior was not found in the project: observed and predicted data are not shown.
            </p>
          )}
          {meta !== undefined && !meta.priorFound && (
            <p className="hint">
              The PRIOR file named in this posterior was not found in the project: predicted data and model realizations are not shown.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function ModelControls({ explore, ids }: { explore: ExploreApi; ids: { model: string; stat: string; cls: string; layer: string } }) {
  const data = explore.summary.data;
  const colour = explore.colour;
  if (data === null || colour === null) return null;
  const model = data.models.find((m) => m.index === colour.model) ?? data.models[0];
  if (model === undefined) return null;
  const layer = Math.min(colour.layer, model.n_layers - 1);
  return (
    <>
      {data.models.length > 1 && (
        <div className="field field--row">
          <label htmlFor={ids.model}>Model</label>
          <select
            id={ids.model}
            value={model.index}
            onChange={(e) => {
              const next = data.models.find((m) => m.index === Number(e.target.value));
              if (next === undefined) return;
              const stat =
                next.is_discrete === model.is_discrete && next.stats.includes(colour.stat) ? colour.stat : defaultStat(next);
              explore.setColour({
                model: next.index,
                stat,
                classId: next.class_ids.includes(colour.classId ?? NaN) ? colour.classId : defaultClass(next, stat),
                layer: Math.min(colour.layer, next.n_layers - 1),
              });
            }}
          >
            {data.models.map((m) => (
              <option key={m.index} value={m.index}>
                {`M${m.index}${m.name === null ? "" : ` ${safeText(m.name, 60)}`}`}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field field--row">
        <label htmlFor={ids.stat}>Statistic</label>
        <select
          id={ids.stat}
          value={colour.stat}
          onChange={(e) => {
            const stat = e.target.value;
            explore.setColour({
              stat,
              classId: stat === "P" ? (model.class_ids.includes(colour.classId ?? NaN) ? colour.classId : defaultClass(model, stat)) : null,
            });
          }}
        >
          {model.stats.map((s) => (
            <option key={s} value={s}>
              {safeText(STAT_LABEL[s] ?? s, 40)}
            </option>
          ))}
        </select>
      </div>
      {model.is_discrete && colour.stat === "P" && (
        <div className="field field--row">
          <label htmlFor={ids.cls}>Class</label>
          <select
            id={ids.cls}
            value={colour.classId ?? ""}
            onChange={(e) => explore.setColour({ classId: Number(e.target.value) })}
          >
            {model.class_ids.map((id, i) => (
              <option key={id} value={id}>
                {`${id} ${safeText(model.class_names[i] ?? "", 60)}`.trim()}
              </option>
            ))}
          </select>
        </div>
      )}
      {model.is_discrete && model.class_source === "assumed" && (
        <p className="hint explore-note">Class names and colours are assumed: the PRIOR file was not found.</p>
      )}
      <div className="field field--row explore-layer">
        <label htmlFor={ids.layer}>Depth layer</label>
        <input
          id={ids.layer}
          type="range"
          min={0}
          max={Math.max(0, model.n_layers - 1)}
          step={1}
          value={layer}
          onChange={(e) => explore.setColour({ layer: Number(e.target.value) })}
          onPointerUp={explore.commitLayer}
          onKeyUp={explore.commitLayer}
          onBlur={explore.commitLayer}
          aria-valuetext={`layer ${layer}, ${depthText(model.depth.z, layer)}`}
        />
        <span>{`layer ${layer}, ${depthText(model.depth.z, layer)}`}</span>
      </div>
    </>
  );
}

/** The focus sounding: index, line, x, y and the value of the coloured quantity (from the map already loaded). */
function FocusLine({ explore, notInverted }: { explore: ExploreApi; notInverted: NotInverted | null }) {
  const map = explore.map.data;
  const focus = explore.focus;
  if (map === null || focus === null) return null;
  const p = Math.round(focus / map.meta.stride);
  if (p >= map.n) return <p className="hint">{`Focus sounding #${focus} is not drawn (the map shows every ${map.meta.stride}th).`}</p>;
  const fmt = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? "-" : String(Number(v.toPrecision(6))));
  const value = map.value[p];
  // A sounding the run did not invert (§8): the readout in place of a value it does not have; the tooltip is announced.
  const skipped = notInvertedFocus(notInverted, focus);
  const shown = skipped !== null ? skipped.readout : value === undefined ? "-" : describeValue(map.meta, value, fmt);
  return (
    <p className="explore-focus" aria-live="polite" title={skipped?.tooltip}>
      {`Focus: sounding #${focus}, line ${explore.line ?? "-"}, x ${fmt(map.x[p])} m, y ${fmt(map.y[p])} m, ${safeText(map.meta.label, 80)}: ${shown}`}
      {skipped !== null && <span className="visually-hidden">{`. ${skipped.tooltip}`}</span>}
    </p>
  );
}
