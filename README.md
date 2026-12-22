# Health-Log-Viewer
Visualize system health log csv files

Website available at: [https://nat-as.github.io/Health-Log-Viewer.github.io/](https://nat-as.github.io/Health-Log-Viewer.github.io/)

# Versioning
The current version is shown in the page header. **Bump it on every code change**: edit
`<p id="appVersion">` in `index.html` using [semver](https://semver.org/) (PATCH = fixes, MINOR = features,
MAJOR = breaking changes), add an entry to [CHANGELOG.md](CHANGELOG.md), and tag the release `vX.Y.Z`.

# Features
+ Graph Health Log CSVs with auto scaling
+ Select multiple series to plot simultaneously
+ Added zoom feature - shift + click to select zoom area
+ Automatic field type detection (timestamp, boolean, state/enum, integer, numeric) with units inferred from column suffixes (`_C`, `_V`, `_A`, `_W`, `_m`, `_s`, `_%`, ...)
+ Y axes labeled by unit (e.g. `Temperature (°C)`), up to two axes; booleans/states plot as step lines with the lowest state 10% above the bottom and the highest 10% below the top
+ Idle gaps (system off / no data) are collapsed on the time axis so each startup gets its own space; dashed lines and labels mark each discontinuity and its duration. Threshold is automatic or selectable
+ Handles large logs: min/max decimation and no per-point markers on dense series
+ GPS support: when `Latitude`/`Longitude` (or `Lat`/`Lon`) columns are present, rows without a fix (`0, 0` or `Source = None`) are treated as missing, and an **Export GPS** panel at the bottom of the page saves the path as:
  + **KML**: opens in Google Earth on satellite imagery, with a time slider to replay the path
  + **GPX**: the universal GPS track format (time-stamped, split into segments at logging gaps)
  + Optionally only the currently zoomed time range. Files are generated in the browser; nothing is uploaded
+ Cleans up common log quirks: temperatures that read exactly 0 while the sensor isn't reporting are treated as missing; mode/state columns logged as numbers are shown as states; constant, empty and duplicate columns are hidden from the column list
+ Sessions table (one row per power-on session; click to zoom) and a list of the settings that never change
+ GPS map: the track is drawn on an [OpenStreetMap](https://www.openstreetmap.org/) map in the page
  + A time slider moves a dot to where the unit was at that time; **Play** sweeps the whole track in 5 seconds
  + The map starts framed on all GPS points; once you zoom or pan, it keeps your view until you click **Reset Zoom**
  + The track stays in the browser; only the map tiles for the area in view are downloaded from OpenStreetMap
