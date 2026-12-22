# Health-Log-Viewer
Visualize system health log CSV files in the browser. Logs are never uploaded; only OpenStreetMap map tiles are fetched.

Website available at: [https://nat-as.github.io/Health-Log-Viewer.github.io/](https://nat-as.github.io/Health-Log-Viewer.github.io/)

# Using it
Drop a health log CSV on the page (or anywhere, any time, to open another).
+ **Overview**: what's in the log, one card per subsystem (rangefinder, motor, laser, thermal, power, ...), a live map preview, and the power-on sessions
+ **Date filter** (top of every page): click a session or a day, pick dates, or drag across any chart. Double-click a chart (or Back) for the previous range
+ **Checks** (overview, off by default): Low / Moderate / Extreme flag outliers against the whole log (and any older logs added with *More → Compare with older logs*), fault states the unit reported and overrides. The first 5 / 3 / 1 minutes after each power-on are ignored
+ **Subsystem pages**: click a card. Channels are grouped by unit on a shared time axis, states drawn as lanes; tick channels in the table to add them
+ **Custom plot**: put any channels together (e.g. `LaserOutput` with `LaserDiodeTemp_C`) or plot one channel against another
+ **GPS**: map with a time slider, Play (sweeps the range in 5 s) and state lanes that follow the slider; the map keeps your zoom until *Reset zoom*. Export KML (Google Earth) or GPX
+ **Report**: one printable page with key facts, sessions, figures and a channel summary. *Print / save PDF*, or *Copy summary text* for an email
+ **Copy image** on any figure puts a titled PNG on the clipboard to paste into an email or document
+ *More* menu: BK Precision power-supply overlay, CSV of the selected time range, GPS export, print

Data handling: field types and units are detected from the column names (`_C`, `_V`, `_A`, `_W`, `_m`, `_s`, `_%`, ...). Temperatures reading exactly 0 while a sensor isn't reporting are treated as missing; mode/state/fault columns logged as numbers are shown as states; constant, empty and duplicate columns are listed as settings instead of being plotted; rows without a GPS fix (`0, 0` or `Source = None`) are skipped. Large logs (hundreds of thousands of rows) are streamed into compact columns.

Map tiles only load on the hosted site: OpenStreetMap blocks tile requests from a page opened as a file on disk.

# Code
`index.html` (markup), `css/app.css`, and plain scripts in `js/`: `data.js` (parsing, types, sessions, GPS), `checks.js`, `charts.js` (figures and image export), `gps.js`, `views.js` (pages and router), `app.js` (loading, menus). No build step.

# Versioning
The current version is shown in the page footer. **Bump it on every code change**: edit
`<p id="appVersion">` in `index.html` using [semver](https://semver.org/) (PATCH = fixes, MINOR = features,
MAJOR = breaking changes), set the same `?v=X.Y.Z` on the `css/` and `js/` links in `index.html` (so browsers
never run cached old scripts with a new page), add an entry to [CHANGELOG.md](CHANGELOG.md), and tag the
release `vX.Y.Z`.
