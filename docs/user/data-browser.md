# Data browser

The data browser shows the observed data sounding by sounding. It opens when you click a DATA file in the file list,
and in the **Data** tab of a POSTERIOR file. On the left is a map of all soundings, on the right one data plot.

## See the data of one sounding

Click a dot on the map, or use the arrow keys, to choose a sounding. The data plot shows:

- the observed data with a band of ±2 standard deviations;
- for a POSTERIOR file, up to 200 posterior predicted realizations;
- behind them, up to 200 prior realizations, when a PRIOR file is chosen in "Prior data" (a POSTERIOR file uses the
  PRIOR it names). "Show prior data" hides them.

## See the data of a region

Use this to compare many soundings at once, for example along part of a line or in one area.

1. Choose **Lasso (L)** or **Box (B)** above the map (click the tool or press the key).
2. Drag a free shape (Lasso) or a rectangle (Box) around the soundings you want.
3. The same data plot now shows the region. The line under the map reads "Region: N soundings, shown in the data plot."

Before you draw, the line under the map reminds you to draw a lasso or a box.

In region mode the plot shows:

- the observed data of up to 200 of the region's soundings;
- the 5th to 95th percentile band and the median line of the observed data, computed over all soundings in the region;
- up to 200 prior and up to 200 posterior predicted realizations;
- the sounding you chose on the map, drawn on top.

Drawing a region never changes the chosen sounding. Hover a curve to see which sounding it is; click it to choose that
sounding. "Show as table", under the plot, lists the percentiles by data number.

**Change the region.** Hold Shift while you draw to add soundings, or Alt to remove them.

**Clear the region.** Double-click the map, press Delete or Escape, or click "Clear region". The plot shows the single
sounding again.
