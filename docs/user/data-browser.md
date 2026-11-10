# Data browser

The data browser shows the observed data sounding by sounding. It opens when you click a DATA file in the file list,
and in the **Data** tab of a POSTERIOR file. On the left is a map of all soundings, on the right the data of the
focused sounding. Click a dot on the map, or use the arrow keys, to change the focused sounding.

## See all data of a region

Use this to compare many soundings at once, for example along part of a line or in one area.

1. Choose **Lasso (L)** or **Box (B)** above the map (click the tool or press the key).
2. Drag a free shape (Lasso) or a rectangle (Box) around the soundings you want.
3. The **Region data** panel opens below the map and the page scrolls to it.

Before you draw, a hint under the map and a dashed frame below it show where the region data will appear.

The panel plots the data of every sounding in the region:

- the observed data curves (at most 1,000 drawn) and their 5th to 95th percentile band, with the median;
- the noise as error bars (when the data have a standard deviation);
- the prior data band, when a PRIOR file is chosen in "Prior data" (a POSTERIOR file uses the PRIOR it names);
- for a POSTERIOR file, the band of the posterior predicted data.

Each layer has a button to show or hide it. Hover a curve to see which sounding it is; click it to focus that sounding.
"Show as table" lists the numbers, and "Copy as Python" gives the code that makes the same plot with the library.

**Change the region.** Hold Shift while you draw to add soundings, or Alt to remove them. The page does not scroll
then, so the map stays in view.

**Go back to the plot.** The line under the map, "Region: N soundings — data below ↓", jumps to the panel (click it,
or Tab to it and press Enter).

**Clear the region.** Double-click the map, press Delete or Escape, or click "Clear region". The hint comes back.
