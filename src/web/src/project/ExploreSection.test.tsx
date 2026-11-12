import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clear, clearProfile, getSelection, setFocus, setProfile } from "../viz";
import ExplorePanel from "./ExplorePanel";
import { makeProfile, profileBody as profileFixtureBody, profileMetaJson, type ProfileSpec } from "../viz/testUtils";
import { priorText } from "./ExploreSection";
import { NO_LIBRARY_CALL } from "./profileCaption";
import { deferred, errorResponse, json, stubBackend, type Handler, type Recorded } from "./testBackend";
import { PROFILE_INVALID, useExplore } from "./useExplore";

// Canvas is not available in jsdom: the views are labelled stand-ins that print the props this panel decides.
vi.mock("../viz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../viz")>();
  const { useEffect } = await import("react");
  type Props = Parameters<typeof actual.SectionView>[0];
  function StandIn({ section, xAxis, gapThreshold, lineOf, onReadout }: Props) {
    // Like the real view: the readout (here the first sounding) goes to the parent when it asks for it.
    const readout = `Sounding #${section.soundingIndex[0]}, readout of ${section.meta.label}`;
    useEffect(() => onReadout?.(readout), [onReadout, readout]);
    return (
      <div
        role="img"
        aria-label={`section: ${section.meta.label}`}
        data-line-prop={lineOf === undefined ? "absent" : "given"}
        data-row-2-line={"lineOf" in section ? String(section.lineOf(2)) : "-"}
      >
        {`${"buffer" in section.meta ? "profile" : "line"} n=${section.n} x=${xAxis ?? "-"} gap=${gapThreshold === null ? "off" : (gapThreshold ?? "-")}`}
        {onReadout === undefined && <p>{readout}</p>}
      </div>
    );
  }
  return {
    ...actual,
    MapView: ({ map, profilePoints }: { map: { meta: { label: string } }; profilePoints?: { n: number } | null }) => (
      <div role="img" aria-label={`map: ${map.meta.label}`} data-corridor={profilePoints === null || profilePoints === undefined ? "none" : profilePoints.n} />
    ),
    // An empty profile renders the real view: it only writes its notice (no canvas), and the text must appear once.
    SectionView: (props: Props) => (props.section.n === 0 ? <actual.SectionView {...props} /> : <StandIn {...props} />),
    RegionPanel: () => null,
    SoundingView: () => null,
    Colorbar: ({ meta }: { meta: { label: string } }) => <div>{`colourbar ${meta.label}`}</div>,
  };
});

const LUT = Array.from({ length: 256 }, (_, i) => `#${i.toString(16).padStart(2, "0")}0000`);
const DEFAULT_SOURCE = "get_colormap_and_limits('default'), range of the values";

function colourMeta(label: string) {
  return {
    dtype: "float32",
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    clim: [10, 500],
    log: true,
    cmap: "jet",
    lut: LUT,
    label,
    colour_source: DEFAULT_SOURCE,
    kind: "continuous",
    classes: null,
  };
}

const bytes = (values: number[]) => new Uint8Array(new Float32Array(values).buffer.slice(0));

function mapResponse(label: string): Response {
  const n = 3;
  const values = [500000, 500010, 500020, 6100000, 6100010, 6100020, 20, 21, 22, 100, 100, 200];
  const meta = { ...colourMeta(label), shape: [4, n], columns: ["x", "y", "value", "line_id"], stride: 1, n_total: n };
  return new Response(bytes(values), { headers: { "X-Array-Meta": JSON.stringify(meta) } });
}

function sectionResponse(label: string, line: number): Response {
  const values = [0, 5, 0, 20, 21, 10, 5, 1, 22, 23];
  const meta = {
    ...colourMeta(label),
    shape: [2, 5],
    columns: ["distance", "elevation", "sounding_index"],
    line,
    n_layers: 2,
    z: [0, 5],
    z_source: "prior",
  };
  return new Response(bytes(values), { headers: { "X-Array-Meta": JSON.stringify(meta) } });
}

/** The current 7-column profile (`line_id`, x / y relative to `origin`), built by viz's fixture helpers. */
function profileSpec(label: string, n: number, buffer: number, extra: Partial<ProfileSpec> = {}): ProfileSpec {
  const rows = Array.from({ length: n }, (_, i) => i);
  return {
    distance: rows.map((i) => i * 10),
    x: rows.map((i) => 500000 + i),
    y: rows.map((i) => 6100000 + i),
    origin: [500000, 6100000],
    elevation: rows.map(() => 30),
    soundingIndex: rows,
    offset: rows.map(() => 1),
    lineId: rows.map((i) => (i < 2 ? 100 : 200)),
    values: rows.map((i) => [20 + i, 30 + i]),
    nLayers: 2,
    z: [0, 5],
    clim: [10, 500],
    log: true,
    label,
    colourSource: DEFAULT_SOURCE,
    buffer,
    polylineLength: 141.4,
    nVertices: 2,
    ...extra,
  };
}

function profileResponse(label: string, n: number, buffer: number, extra: Partial<ProfileSpec> = {}): Response {
  const spec = profileSpec(label, n, buffer, extra);
  return new Response(profileFixtureBody(spec), { headers: { "X-Array-Meta": JSON.stringify(profileMetaJson(spec)) } });
}

const summary = {
  n_soundings: 3,
  has_geometry: true,
  extent: { xmin: 500000, xmax: 500020, ymin: 6100000, ymax: 6100020 },
  lines: [
    { id: 100, count: 2 },
    { id: 200, count: 1 },
  ],
  lines_truncated: false,
  scalars: [],
  f5_prior_found: false,
  models: [
    {
      index: 1,
      name: "resistivity",
      n_layers: 2,
      stats: ["Median", "Mean", "Std"],
      is_discrete: false,
      class_ids: [],
      class_names: [],
      class_colours: [],
      class_source: "none",
      depth: { z: [0, 5], source: "prior" },
    },
  ],
};

interface ProfileBody {
  path: string;
  model: number;
  stat: string;
  class_id?: number;
  polyline: [number, number][];
  buffer: number;
}

const profileBody = (c: Recorded) => JSON.parse(c.body) as ProfileBody;

function backend(overrides: Record<string, Handler> = {}) {
  return stubBackend({
    "GET /api/project/explore/summary": () => json(summary),
    "GET /api/project/explore/map": (c) => mapResponse(`${c.query.get("stat")} M${c.query.get("model")}`),
    "GET /api/project/explore/section": (c) => sectionResponse(`${c.query.get("stat")} line`, Number(c.query.get("line"))),
    "POST /api/project/explore/profile": (c) => {
      const b = profileBody(c);
      return profileResponse(`${b.stat} profile ${b.buffer}`, 3, b.buffer);
    },
    ...overrides,
  });
}

const profileCalls = (calls: Recorded[]) => calls.filter((c) => c.path === "/api/project/explore/profile");
const sectionCalls = (calls: Recorded[]) => calls.filter((c) => c.path === "/api/project/explore/section");

function Harness({ path }: { path: string | null }) {
  return <ExplorePanel explore={useExplore(path)} />;
}

const POLYLINE: [number, number][] = [
  [500000, 6100000],
  [500100, 6100100],
];

async function openWithLine() {
  render(<Harness path="post.h5" />);
  await screen.findByRole("img", { name: "section: Median line" });
}

async function drawProfile(buffer = 100) {
  act(() => setProfile(POLYLINE, buffer));
  return screen.findByRole("img", { name: `section: Median profile ${buffer}` });
}

describe("Explore section: drawn profile and flight line", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    clear();
    vi.unstubAllGlobals();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("shows the flight line with its source, the call caption and X/Y disabled with a reason", async () => {
    const { calls } = backend();
    await openWithLine();
    expect(screen.getByText("Flight line 100")).toBeTruthy();
    expect(screen.getByText("line n=2 x=distance gap=100")).toBeTruthy();
    expect(screen.getByRole("img", { name: "map: Median M1" }).getAttribute("data-corridor")).toBe("none");
    expect((screen.getByRole("radio", { name: "Distance along the line" }) as HTMLInputElement).checked).toBe(true);
    const easting = screen.getByRole("radio", { name: "Easting (X)" }) as HTMLInputElement;
    expect(easting.disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "Northing (Y)" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Easting and northing need a drawn profile for now.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Buffer [m]" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear profile" })).toBeNull();
    // ADR-0016: only the function is visible; the full snippet (what is copied) is behind a closed Show Python.
    expect(screen.getByText(/^Library call:/).textContent).toBe("Library call: integrate.plot_profile");
    const fold = screen.getByLabelText("Python").closest("details") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.getAttribute("aria-label")).toBe("Show Python for the section");
    expect(screen.getByLabelText("Python").textContent).toContain(
      "f_post_h5 = 'post.h5'",
    );
    expect(screen.getByLabelText("Python").textContent).toContain(
      "ii = np.where(LINE == 100)[0]\nig.plot_profile(f_post_h5, ii=ii, im=1, xaxis='index', gap_threshold=100, panels=['value'], key='Median')",
    );
    expect(screen.getByText(/the library spaces them evenly/)).toBeTruthy();
    // The library-default fallback (no PRIOR) is visible under the colour bar.
    expect(screen.getByText(DEFAULT_SOURCE)).toBeTruthy();
    expect(profileCalls(calls)).toEqual([]);
  });

  it("with no line and no profile says how to get a section", async () => {
    backend({ "GET /api/project/explore/summary": () => json({ ...summary, lines: [] }) });
    render(<Harness path="post.h5" />);
    expect(
      await screen.findByText("No line information in this file: draw a profile with the Profile tool (D) to see a section."),
    ).toBeTruthy();
  });

  it("says how to start when lines exist but none is chosen", async () => {
    backend();
    await openWithLine();
    act(() => clear());
    expect(await screen.findByText("Click a sounding on the map to see its flight line, or draw a profile with the Profile tool (D).")).toBeTruthy();
  });

  it("a drawn profile is POSTed with the colour choice and replaces the line section", async () => {
    const { calls } = backend();
    await openWithLine();
    await drawProfile();
    const posts = profileCalls(calls);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.method).toBe("POST");
    expect(posts[0]?.contentType).toMatch(/^application\/json/);
    expect(profileBody(posts[0] as Recorded)).toEqual({ path: "post.h5", model: 1, stat: "Median", polyline: POLYLINE, buffer: 100 });
    expect(screen.getByText("profile n=3 x=distance gap=100")).toBeTruthy();
    expect(screen.getByText("Profile: 2 points, 141 m, buffer 100 m")).toBeTruthy();
    // The corridor soundings go to the map; a click in the profile stores the sounding's LINE from the profile's own
    // `line_id` column (no map lookup is passed).
    expect(screen.getByRole("img", { name: "map: Median M1" }).getAttribute("data-corridor")).toBe("3");
    const section = screen.getByRole("img", { name: "section: Median profile 100" });
    expect(section.getAttribute("data-row-2-line")).toBe("200");
    expect(section.getAttribute("data-line-prop")).toBe("absent");
    expect(screen.getByRole("radio", { name: "Distance along the profile" })).toBeTruthy();
    expect(screen.getByLabelText("Python").textContent).toContain(
      "ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=[500000, 500100], Yl=[6100000, 6100100], tolerance=100)",
    );

    // A change of statistic re-fetches the profile, not the line.
    const lineRequests = sectionCalls(calls).length;
    fireEvent.change(screen.getByRole("combobox", { name: "Statistic" }), { target: { value: "Mean" } });
    await screen.findByRole("img", { name: "section: Mean profile 100" });
    expect(profileBody(profileCalls(calls)[1] as Recorded).stat).toBe("Mean");
    // A click on a dot moves the focus (and its line) but the section stays on the profile.
    act(() => setFocus(2, 200));
    expect(screen.getByRole("img", { name: "section: Mean profile 100" })).toBeTruthy();
    expect(sectionCalls(calls).length).toBe(lineRequests);
  });

  it("places the section readout below the caption (design §3), once and not live", async () => {
    backend();
    await openWithLine();
    await drawProfile();
    const readout = await screen.findByText("Sounding #0, readout of Median profile 100");
    expect(screen.getAllByText(/^Sounding #0, readout of/)).toHaveLength(1);
    expect(readout.className).toBe("viz-readout");
    expect(readout.closest("[aria-live]")).toBeNull();
    const copy = screen.getByRole("button", { name: "Copy as Python" });
    const caption = screen.getByLabelText("Python");
    expect(caption.compareDocumentPosition(readout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(copy.compareDocumentPosition(readout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    act(() => clear()); // no section: no readout left behind
    await waitFor(() => expect(screen.queryByText(/readout of/)).toBeNull());
  });

  it("x axis and gap threshold change the view and the caption, never the request", async () => {
    const { calls } = backend();
    await openWithLine();
    await drawProfile();
    fireEvent.click(screen.getByRole("radio", { name: "Easting (X)" }));
    expect(screen.getByText("profile n=3 x=x gap=100")).toBeTruthy();
    expect(screen.getByLabelText("Python").textContent).toContain("xaxis='x', gap_threshold=100");
    expect(screen.queryByText(/the library spaces them evenly/)).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Blank gaps wider than [m]" }), { target: { value: "250" } });
    expect(screen.getByText("profile n=3 x=x gap=250")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Blank gaps wider than [m]" }), { target: { value: "-1" } });
    expect(screen.getByText("Enter a width above 0 m.")).toBeTruthy();
    expect(screen.getByText("profile n=3 x=x gap=250")).toBeTruthy(); // the last valid width stays
    fireEvent.click(screen.getByRole("checkbox", { name: "Off" }));
    expect(screen.getByText("profile n=3 x=x gap=off")).toBeTruthy();
    expect(screen.getByLabelText("Python").textContent).toContain("gap_threshold=None");
    expect(profileCalls(calls)).toHaveLength(1);
  });

  it("a buffer edit is sent once, after the pause; an invalid one is flagged and not sent", async () => {
    const { calls } = backend();
    await openWithLine();
    await drawProfile();
    const box = screen.getByRole("textbox", { name: "Buffer [m]" }) as HTMLInputElement;
    expect(box.value).toBe("100");
    fireEvent.change(box, { target: { value: "0" } });
    expect(screen.getByText("Enter a buffer above 0 m.")).toBeTruthy();
    expect(box.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(box, { target: { value: "2" } });
    fireEvent.change(box, { target: { value: "25" } });
    fireEvent.change(box, { target: { value: "250" } });
    await screen.findByRole("img", { name: "section: Median profile 250" });
    expect(profileCalls(calls).map((c) => profileBody(c).buffer)).toEqual([100, 250]);
    expect(screen.getByText("Profile: 2 points, 141 m, buffer 250 m")).toBeTruthy();
  });

  it("an answer for a profile the user already replaced is not shown", async () => {
    const first = deferred<Response>();
    let n = 0;
    backend({
      "POST /api/project/explore/profile": (c) => {
        n += 1;
        const b = profileBody(c);
        return n === 1 ? first.promise : profileResponse(`Median profile ${b.buffer}`, 3, b.buffer);
      },
    });
    await openWithLine();
    act(() => setProfile(POLYLINE, 100));
    await screen.findByText("Loading the profile...");
    await drawProfile(300);
    first.resolve(profileResponse("Median profile 100", 3, 100));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("img", { name: "section: Median profile 100" })).toBeNull();
    expect(screen.getByRole("img", { name: "section: Median profile 300" })).toBeTruthy();
  });

  it("no sounding in the corridor is the empty state, not an error", async () => {
    backend({ "POST /api/project/explore/profile": () => profileResponse("Median profile 100", 0, 100) });
    await openWithLine();
    act(() => setProfile(POLYLINE, 100));
    const text = "No soundings within 100 m of the profile. Widen the buffer or draw the profile closer to the soundings.";
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getAllByText(text)).toHaveLength(1); // viz writes it; the panel does not repeat it
    expect(screen.queryByRole("img", { name: /^section/ })).toBeNull();
    expect(screen.queryByText(/^colourbar Median profile/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy as Python" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("img", { name: "map: Median M1" }).getAttribute("data-corridor")).toBe("0");
  });

  it("a refused profile shows a constant text, never the server's", async () => {
    backend({ "POST /api/project/explore/profile": () => errorResponse(422) });
    await openWithLine();
    act(() => setProfile(POLYLINE, 100));
    expect((await screen.findByRole("alert")).textContent).toBe(PROFILE_INVALID);
    expect(screen.queryByText(/server text/)).toBeNull();
  });

  it("Show line and Clear profile go back to the flight line", async () => {
    const { calls } = backend();
    await openWithLine();
    await drawProfile();
    expect(screen.queryByRole("button", { name: /^Show line/ })).toBeNull(); // no focus yet
    act(() => setFocus(2, 200));
    fireEvent.click(screen.getByRole("button", { name: "Show line 200" }));
    await screen.findByText("Flight line 200");
    // Show line drops only the profile: the focus (and its line) stay.
    expect(getSelection().profile).toBeUndefined();
    expect(getSelection().focus).toBe(2);
    expect(getSelection().line).toBe(200);
    await waitFor(() => expect(sectionCalls(calls).at(-1)?.query.get("line")).toBe("200"));
    expect(screen.queryByRole("button", { name: "Clear profile" })).toBeNull();

    await drawProfile();
    fireEvent.click(screen.getByRole("button", { name: "Clear profile" }));
    await screen.findByText("Flight line 200");
    expect(screen.queryByRole("textbox", { name: "Buffer [m]" })).toBeNull();
  });

  it("a statistic with no library profile panel gets a sentence, not a call", async () => {
    backend();
    await openWithLine();
    await drawProfile();
    fireEvent.change(screen.getByRole("combobox", { name: "Statistic" }), { target: { value: "Std" } });
    await screen.findByRole("img", { name: "section: Std profile 100" });
    expect(screen.getByText(NO_LIBRARY_CALL)).toBeTruthy();
    expect(screen.queryByLabelText("Python")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy as Python" })).toBeNull();
  });

  it("on the distance axis the copied ii is in the section's (chainage) order", async () => {
    backend();
    await openWithLine();
    await drawProfile();
    expect(screen.getByLabelText("Python").textContent).toContain("ii = np.array([0, 1, 2])  # the same soundings in chainage order");
    fireEvent.click(screen.getByRole("radio", { name: "Easting (X)" }));
    expect(screen.getByLabelText("Python").textContent).not.toContain("np.array");
  });

  it("clearing a profile over an unchanged line choice shows the kept line section without a request", async () => {
    const { calls } = backend();
    await openWithLine();
    const before = sectionCalls(calls).length;
    await drawProfile();
    act(() => clearProfile());
    await screen.findByRole("img", { name: "section: Median line" });
    expect(sectionCalls(calls).length).toBe(before);
  });

  it("a profile drawn during a line request does not leave the line section loading", async () => {
    const pending = deferred<Response>();
    let n = 0;
    const { calls } = backend({
      "GET /api/project/explore/section": (c) => {
        n += 1;
        return n === 1 ? pending.promise : sectionResponse("Median line", Number(c.query.get("line")));
      },
    });
    const { result } = renderHook(() => useExplore("post.h5"));
    await waitFor(() => expect(result.current.section.status).toBe("loading"));
    act(() => setProfile(POLYLINE, 100));
    await waitFor(() => expect(result.current.profileSection.status).toBe("ok"));
    expect(result.current.section.status).toBe("idle");
    pending.resolve(sectionResponse("Median line", 100)); // the aborted answer is never applied
    act(() => clearProfile());
    await waitFor(() => expect(result.current.section.status).toBe("ok"));
    expect(sectionCalls(calls)).toHaveLength(2);
  });

  it("the map outlines the corridor only for the profile version on screen", async () => {
    const next = deferred<Response>();
    backend({
      "POST /api/project/explore/profile": (c) => {
        const b = profileBody(c);
        return b.buffer === 100 ? profileResponse(`Median profile ${b.buffer}`, 3, b.buffer) : next.promise;
      },
    });
    await openWithLine();
    await drawProfile();
    const corridor = () => screen.getByRole("img", { name: "map: Median M1" }).getAttribute("data-corridor");
    expect(corridor()).toBe("3");
    act(() => setProfile(POLYLINE, 250));
    await waitFor(() => expect(corridor()).toBe("none")); // the old profile's soundings are not outlined for the new one
    expect(screen.getByRole("img", { name: "section: Median profile 100" })).toBeTruthy(); // the section stays meanwhile
    next.resolve(profileResponse("Median profile 250", 2, 250));
    await screen.findByRole("img", { name: "section: Median profile 250" });
    expect(corridor()).toBe("2");
  });

  it("names the PRIOR from the parsed meta and warns when it was found by file name", () => {
    const parsed = (extra: Partial<ProfileSpec>) => makeProfile(profileSpec("Median profile 100", 3, 100, extra)).meta; // through parseProfile
    expect(priorText(parsed({ priorFile: "PRIOR.h5", priorFoundBy: "reference" }))).toBe("PRIOR PRIOR.h5");
    expect(priorText(parsed({ priorFile: "sub/PRIOR_b.h5", priorFoundBy: "name" }))).toBe(
      "PRIOR sub/PRIOR_b.h5 found by file name; the POST refers to another path",
    );
    expect(priorText(parsed({ priorFile: null, priorFoundBy: null }))).toBeNull();
  });

  it("shows the by-name PRIOR warning under the colour bar of a fetched profile", async () => {
    backend({
      "POST /api/project/explore/profile": () =>
        profileResponse("Median profile 100", 3, 100, { priorFile: "sub/PRIOR_b.h5", priorFoundBy: "name" }),
    });
    await openWithLine();
    await drawProfile();
    const line = screen.getByText(/PRIOR sub\/PRIOR_b\.h5 found by file name; the POST refers to another path/);
    expect(line.className).toContain("explore-colour-source");
    expect(line.textContent).toBe(`Colour scale: ${DEFAULT_SOURCE}. PRIOR sub/PRIOR_b.h5 found by file name; the POST refers to another path`);
  });

  it("Copy as Python (inside Show Python) copies the full snippet; without a clipboard the snippet is selected", async () => {
    backend();
    await openWithLine();
    await drawProfile();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const fold = screen.getByLabelText("Python").closest("details") as HTMLDetailsElement;
    fireEvent.click(fold.querySelector("summary") as HTMLElement);
    expect(fold.open).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect(await screen.findByText("Copied.")).toBeTruthy();
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain("X, Y, LINE, ELEVATION = ig.get_geometry(f_data_h5)");
    expect(text).toContain("ig.plot_profile(f_post_h5, ii=ii, im=1, xaxis='index', gap_threshold=100, panels=['value'], key='Median')");

    expect(screen.getByLabelText("Python").textContent).toBe(text); // shown is what is copied

    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const button = screen.getByRole("button", { name: "Copy as Python" });
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByText(/^The clipboard is not available: the Python is selected, press (Ctrl|Cmd)\+C to copy\.$/)).toBeTruthy();
    expect(window.getSelection()?.toString()).toContain("find_points_along_line_segments");
    expect(document.activeElement).toBe(button);
    expect(fold.open).toBe(true);
  });
});
