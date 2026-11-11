# Create a prior

The **New prior** page makes a new PRIOR file with one of the library's generic prior generators and puts it in your
project folder. You set the values in a form, look at a preview, and run.

## Open the page

Click **New prior...** in the project header (next to **Close project**) or in the heading of the PRIOR group in the
file list. The PRIOR heading is there even when the project has no PRIOR file yet.

The page takes the place of the file view; the file list stays. Choosing a file in the list leaves the page, but your
values, the preview and a running job are kept: **New prior...** brings the page back as you left it. **Close** returns
to the file you had open before.

## Choose a generator

Pick one in **Generator**. Each is one function of the `integrate` library; the hint is the first sentence of its
docstring.

- `prior_model_layered`: generate a prior model with layered structure (a random number of layers). The default.
- `prior_model_smooth`: a vertical regularization prior, reproducing the Aarhus Workbench Smooth model type.
- `prior_model_blocky`: blocky (L1 vertical constraint) prior.
- `prior_model_sharp`: sharp / MGS (sparse vertical jumps) prior.

The form shows only the fields of the chosen generator. When you switch generator, values that also exist in the new
one are kept; the rest take its defaults.

## Start from a preset

A preset fills the form with the values of a library example. Choose one in **Preset** and click **Apply**; the hint
names the example script it comes from. A preset never changes N, the seed or the file name. **Reset to library
defaults** undoes all changes.

## Look at the preview

The preview runs the generator with your values on **1,000 realizations** and shows the library's own figure,
`plot_prior_stats`, the same figure you see later for the finished PRIOR file. Choose a model above the figure (for
example `/M1 Resistivity` or `Number of layers`) to see its statistics.

The preview is not the run: its 1,000 realizations are not the first 1,000 of your prior. It writes nothing to your
project. With **Auto** on it updates shortly after each change; with Auto off, click **Update**.

## Run

1. Set **N**, the number of realizations, up to 2,000,000. For more, use **Copy as Python** (below) and run it yourself.
2. Check the file name. The suggestion is `PRIOR_<generator>_N<N>.h5`, for example `PRIOR_layered_N100000.h5`; you can
   change it.
3. Click **Run** (or press Ctrl+Enter).

Before the run starts you see an estimate of time, file size and memory, extrapolated from the preview. If the run will
take more than 10 seconds or the file will be larger than 1 GB, you confirm with **Run anyway** or stop with **Do not
run**. A run that needs more disk space or memory than you have is refused.

While it runs, a bar shows the progress. **Cancel** stops it; nothing is written.

## The new file

The file goes into the project folder, next to your DATA and POSTERIOR files. It never overwrites a file: if the name is
taken, the file gets `_2` (then `_3`, ...) and the message says so. It then appears in the PRIOR group with a `new`
mark. Click **Open {name}** to see it in the PRIOR file view.

If the project is open read-only, you can still preview and copy the Python, but there is no Run.

## Reproduce a prior

**Seed** is under **Advanced**. It is not a library argument: integrate-ui sets numpy's random seed with it just before
the call. The same seed, the same values and the same library version give an identical prior. A new random seed is
chosen when the page opens and after each run, unless you typed one yourself.

Every file made here carries the attribute `integrate_ui_provenance` (shown under "Root attributes" in the
PRIOR file view). It records the exact library call, all values, the seed, the `integrate` and integrate-ui versions, and the start
and end time.

**Copy as Python** copies that same call: the imports, `np.random.seed(<seed>)` and the generator call with your values
and the file name. For example:

```python
import numpy as np
import integrate

np.random.seed(2718281828)
integrate.prior_model_layered(
    lay_dist="chi2",
    NLAY_deg=4,
    RHO_min=1,
    RHO_max=3000,
    N=100000,
    f_prior_h5="PRIOR_layered_N100000.h5",
)
```

Run it in Python in the project folder, with the same library version, to make the same prior without the app.
