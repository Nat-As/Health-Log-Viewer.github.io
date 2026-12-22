# Changelog

The version is shown in the page footer (`#appVersion` in `index.html`). Bump it on every code
change using [semantic versioning](https://semver.org/) and add an entry here:

- **PATCH** (1.4.x): bug fixes and small tweaks
- **MINOR** (1.x.0): new features, support for new log columns or formats
- **MAJOR** (x.0.0): breaking changes, such as dropping support for an older log format

Each release is tagged in git as `vX.Y.Z`.

## v3.0.0 (2026-12-22)
The outlier checks are replaced by a health check. Breaking: the Off / Low / Moderate / Extreme
control, outlier rings and *Compare with older logs* are gone.
- **Health tab**, run only when the user opens it. Results are *Problems* (faults the unit reported;
  laser diode or BBO outside 40 ± 2 °C after settling, or never reaching it; a logging gap while the
  unit kept running), *potential issues* and *info*, each in plain words with the session and time, and
  each zooms to that moment with the channels involved. Potential issues include GPS outages, slow or
  lost fixes and position jumps; a subsystem not reporting for whole sessions (and whether that
  follows quick restarts); channels that freeze together; a group of channels reading 0 together
  (board not reporting); implausible temperatures; fan off above the fan-on temperature; quick
  restart clusters; logging stalls; clock steps back; counter resets and under-counting. Also: routine
  events grouped by channel, notes about the log, and rules that couldn't run for missing columns.
- Once opened, findings can be shaded (numbered) on charts and marked on subsystem cards, the session
  strip and the session table; the report lists them.
- Known tolerances (laser diode, BBO 40 ± 2 °C) are drawn as red dashed lines on charts.
- Data: zeros are no longer dropped by value (0 °C can be real). Readings are left out only from
  context: a group of channels reading 0 together (board not reporting), a channel that is 0 whenever
  its switch is off, or a temperature at 0 for a whole session (or before its first reading).
- A backward clock step of a few seconds no longer splits a session.
- Counters (e.g. LaserLifetime_s) are drawn without one-sample glitches.
- Faster: changing the date filter no longer re-runs checks; day labels are cached.

## v2.2.0 (2026-12-22)
Plots leave out channels that don't change in the selected time range.
- Subsystem pages tick only channels that change in the range (e.g. a FanState that never switches
  that day is unticked). The defaults follow the date filter until you tick or untick a channel
  yourself; then your choice is kept. If nothing in a subsystem changes, the page says so instead
  of drawing flat lines.
- The channel table marks these "no change in this range" and counts them; the custom-plot picker
  greys them out and tags them "flat".
- GPS page state lanes and the report's figures only include channels that change in the range
  (the GPS source lane is always shown).

## v2.1.1 (2026-12-22)
- With All selected on a log that spans several days, the session strip is no longer drawn (it was
  hundreds of tiny blocks); a line says how many sessions and days there are and to pick a day.
  After picking a day or range, only its sessions are drawn.
- The page's CSS and scripts now load with `?v=<version>`, so a browser can't run cached scripts
  from an older release with a newer page (GitHub Pages caches files for 10 minutes).

## v2.1.0 (2026-12-22)
Session lists follow the date filter, for long logs with many days and hundreds of sessions.
- Picking a day, a date range or a session hides the sessions on other days, in both the session
  strip of the date bar and the overview's session table; a note says how many are hidden.
  Sessions on the selected days but outside the range stay listed, dimmed, to switch between them.
- A session that runs past midnight belongs to the day it started on.
- Days are told apart by year (labels show the year when a log spans years), the day list shows
  each day's session count, and the selected day stays highlighted.
- Fix: a "Dates…" end time that falls between sessions no longer pulls in the next session.

## v2.0.0 (2026-12-22)
Redesigned around "drop a log, see what's in it". Breaking: the column-picker page, chart-type
buttons (line / scatter / bar) and the idle-gap setting are gone; idle gaps are always collapsed.
- **Overview** after a drop: summary, subsystem cards with trend lines, a live OpenStreetMap
  preview in the GPS card, and a table of power-on sessions
- **One date filter** for every view: click a session, a day, "Last session", pick dates, or drag
  across any chart; Back / double-click returns to the previous range
- **Checks are off by default.** Low / Moderate / Extreme look for outliers against the whole log
  (Q1 − k·IQR … Q3 + k·IQR with k = 4.5 / 3 / 1.5), fault states the unit reported and (Moderate,
  Extreme) overrides and unusual medians, ignoring the first 5 / 3 / 1 min after each power-on.
  Older logs can be added as the long-term baseline
- **Subsystem pages**: channels grouped by unit in stacked panels on one time axis, states as lanes,
  a channel table (with whole-log typical ranges) and the constant settings
- **Custom plot**: any channels together (each unit its own panel, states as lanes) to line up
  patterns such as laser on vs temperature, or one channel against another (X–Y)
- **GPS page**: map, time slider, 5 s Play, state lanes that follow the slider (GPS source, ICCD
  gain, laser, ...), KML / GPX export of the selected range
- **Report**: a one-page report (key facts, sessions, auto-chosen figures, map, channel summary,
  constant settings) that prints / saves to PDF cleanly; "Copy summary text" for emails
- **Every figure** has a title, units, time range, legend and caption, and "Copy image" puts a
  titled white-background PNG (with the app version) on the clipboard for email or documents
- Print-friendly black / white / red theme; series differ by marker (and dash on sparse data) so
  printouts work in greyscale; red is reserved for flags
- Large logs: the CSV is streamed into typed columns (a 200,000-row, 88 MB log loads in about 3 s
  using under 200 MB), charts are drawn from per-pixel min/max
- CSV download of the selected range (the original rows, unchanged); BK Precision overlay kept
- Version and "Source code on Github" are always visible in the footer, on reports and on exported
  images
- Code split into `css/app.css` and `js/*.js` (plain scripts, still works when opened from disk)

## v1.6.0 (2026-12-22)
- Temperatures that read exactly 0 while all real readings are far from 0 (a sensor not reporting,
  e.g. at startup) are treated as missing instead of plotted as 0 °C; a notice names the columns
- Unitless whole-number columns named like a mode/state/status/fault/channel (e.g. a focusing mode
  logged as 0/1/2) are shown as states; states are listed in a fixed numeric/alphabetical order
- Unitless numeric columns no longer share one axis, and booleans/states get their own axis instead
  of forcing every numeric series onto the left axis
- Constant, empty and duplicate columns are hidden from the Y-axis list (a checkbox shows them)
- Sessions table: start, end, duration, rows, GPS fix % and the range of the selected series per
  power-on session; click a session to zoom the chart to it
- "Settings that never change" table listing constant values, always-0, empty and duplicate columns
- The GPS map explains that tiles can't load when the page is opened from a file on disk

## v1.5.0 (2026-12-22)
- GPS map: the track is drawn over OpenStreetMap (Leaflet), with a marker per track segment and
  dashed lines joining segments across gaps with no fix
- Time slider with a dot at the unit's position at that time (interpolated between fixes), plus a
  readout of time, fix, segment, coordinates, altitude and satellites
- Play button sweeps the slider across the whole track in 5 seconds (gaps with no fix are skipped)
- The map first frames all GPS points; after the user zooms or pans, that frame is kept until
  **Reset Zoom** is clicked
- Link to the source code on GitHub in the page header

## v1.4.1 (2026-12-21)
- Restyle accents from blue-purple to black-to-red; page background is now light gray
  around the white content card

## v1.4.0 (2026-12-21)
- Show the version in the page header in place of the subtitle
- Add this changelog and git version tags

## v1.3.0 (2026-12-21)
- Support the new health log format with GPS columns (`Latitude`, `Longitude`, `Altitude_m`,
  `Connected_Satellites`, `Source`); rows without a fix are treated as missing
- Export GPS panel: KML (Google Earth satellite view with time slider) or GPX track,
  optionally only the zoomed time range

## v1.2.0 (2026-11-12)
- Field type detection with unit-aware Y axes (up to two)
- Collapse idle gaps on the time axis
- Decimation for large logs

## v1.0.0 (2025-10-27)
- Initial release: plot health log CSVs, multiple series, shift+drag zoom, BK Precision power log overlay
