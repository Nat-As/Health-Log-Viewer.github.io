# Changelog

The version is shown in the page header (`#appVersion` in `index.html`). Bump it on every code
change using [semantic versioning](https://semver.org/) and add an entry here:

- **PATCH** (1.4.x): bug fixes and small tweaks
- **MINOR** (1.x.0): new features, support for new log columns or formats
- **MAJOR** (x.0.0): breaking changes, such as dropping support for an older log format

Each release is tagged in git as `vX.Y.Z`.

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
