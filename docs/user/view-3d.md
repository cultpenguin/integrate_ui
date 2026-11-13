# 3D tab

A POSTERIOR file has a **3D** tab, next to Explore and Decision. It draws a posterior statistic of one model as a block of
Voronoi columns, one column per sounding, as the library's `plot_voronoi_3d` does. The controls are in the panel to the
right of the view.

## Transparency from uncertainty

Tick **Transparency from uncertainty** to make poorly resolved cells see-through: well-resolved structure stays solid, and
cells with a large posterior uncertainty fade. It is off by default.

**How a cell fades.** Only cells inside the opaque range fade; cells outside it keep the "Opacity outside the range"
setting. A cell's opacity is

    opacity = 1 − strength × u

where u runs from 0 (certain) to 1 (most uncertain). The colours do not change, only the opacity. Slices stay opaque.

**Discrete models** (for example lithology classes) use the Entropy of the cell, which is already between 0 and 1.

**Continuous models** use one of two spreads of the realizations. A model shown on a log scale (for example resistivity)
uses LogStd, the spread on a log scale in decades, when the file has it. Other models use Std, in the model's unit. When
the file has both, a dropdown lets you switch; switching rebuilds the 3D model. Two sliders set the uncertainty range:

- **Solid below**: cells with an uncertainty at or below this value stay fully opaque (u = 0).
- **Faded above**: cells with an uncertainty at or above this value fade the most (u = 1).

In between, the fading grows evenly. The default range is the 5th to the 95th percentile of the uncertainty in the
built cells; **Default range** sets it back.

**Strength** runs from 0 (nothing fades) to 1 (the most uncertain cells disappear). The default is 0.8. The line under the
sliders says what the current setting means, for example "Solid at LogStd 0.0500 decades or less; opacity 0.20 at 0.400
decades or more."

**Cells with no uncertainty value** are never faded; they stay opaque. So an opaque cell does not by itself mean the
uncertainty is low. The line under the sliders tells you how many such cells there are, for example "12 cells have no
LogStd value and are never faded."

If the box cannot be ticked, the posterior file has no uncertainty for this model. The message under the box tells you
to run `integrate_posterior_stats` to add it.

**Keep in mind.**

- This is a display option of the app. The library's `plot_voronoi_3d` has no such option, so with it ticked the picture
  is not the library figure.
- A faded colour mixes with whatever lies behind it, so do not read values from the colour of a faded cell. Point at the
  cell instead: the readout under the view gives its value, its uncertainty and the opacity it is drawn with.
