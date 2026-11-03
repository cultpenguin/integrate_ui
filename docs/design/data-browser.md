# Data browser (observed data with prior and posterior data)

Status: slice 1 implemented 2026-11-03 (plan `docs/superpowers/plans/2026-11-03-data-browser.md`). Owner request: browse the
OBSERVED data sounding by sounding, with the prior's data behind and the posterior's predicted data on top, to see the fit.

## Where

- **DATA file** in the file list: the browser replaces the plain figure. A "Prior data" picker lists the PRIOR files of the
  project (default none; remembered per DATA file for the session). The library figure (`plot_data`) stays below, collapsed,
  and opens by itself when there is nothing to browse.
- **POST file**: the "Data" tab (Explore | Data | Decision | 3D). DATA and PRIOR are the files the POST names (`f5_data`,
  `f5_prior`).

## Layout

Controls row: Prior data (DATA only) · Data type (`D{id}` with label and number of values; "not used in the inversion" from the
POST's `id_use`) · Colour the map by (observed data | ELEVATION | CHI2, T, EV... of a POST) · Data number slider · Line.
Below, two columns (one column under 900 px): **left** the map (all soundings, focus ring with its label, selected line),
colour bar and the focus readout ("Sounding #i, line L, x, y, value; T, CHI2"); **right** the data plot of the focus.

## Data plot

The library's `plot_data_prior_post` panel, drawn by the sounding view's `drawDataPanel`, back to front: prior sample (100 random
realizations of `/D{id_prior}`, dim, PRIOR colour), posterior predicted data (`PRIOR/D{id_prior}[i_use[i, :100]]`, grey),
`d_obs` ± 2·`d_std` band (dashed edges), `d_obs`. y log, x "data number" (0-based, as the library). A data type with ONE value
(flight altitude) is drawn as the library does: density histograms of prior and posterior, the observed value as a vertical
line with dashed ±2σ lines. "Show prior data" hides the prior sample.

## Selection and keys (one selection model, AGENT.md rule 6)

- Click a dot: focus and its line (as in Explore). The browser starts on sounding 0, so the plot is never empty.
- Arrow keys move the focus in their screen direction. The main axis of the focus sounding's line (east-west or north-south)
  decides: the two arrows of that axis step along the line (Shift: 10), the other two jump to the nearest sounding of another
  line within ±60° of the arrow. Page Up/Down: 100 along the line; Home/End: line ends. Ctrl + arrows pan the map. The map
  recentres on the focus when it comes within 10 % of an edge (`followFocus`).
- The keys work while the map or the plot has keyboard focus (the handler sits on the element around both); sliders and
  selects keep their own keys.

## Speed

Observed data of the whole selected line is fetched once (`/data/line`, LRU of 8 lines): stepping along a line costs no
request. The prior sample is the same for every sounding (fetched once per data type). Only the posterior's predicted data is
fetched per sounding, 120 ms after the last step (the last focus wins; earlier requests are aborted). Measured on the 155,820 ×
37 example: summary 28 ms, map 26 ms, sounding 15 ms, prior 11 ms (backend test); first map with focus 0.15 s in the browser.

## Colours

The map coloured by observed data follows `plot_data_xy` (viridis); limits are the 1st–99th percentile of the values shown,
log when positive over ≥ 2 decades (`colour_rule: data_percentiles`, said in the colour bar caption). Scalars keep the explore
rules (`plot_T_EV`). Plot colours are the tokens `--color-kind-prior` (prior), `--color-text` (posterior), `--color-kind-data`
(observed).

## Next slices

2. Line and polygon: data along the selected line (curves per data number against distance, prior p5–p95 band, posterior
   median; image mode with the normalized residual), polygon = the lasso region (p5/p50/p95 of the data inside), optional
   "Follow mouse" preview.
3. Drawn profile: polyline with a corridor width.
Also open: the Tier-1 figure `plot_data_prior_post(i_plot=focus)` under the Data tab (render worker needs the PRIOR linked).
