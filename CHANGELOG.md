# Changelog

The version is shown in the page header (`#appVersion` in `index.html`). Bump it on every code
change using [semantic versioning](https://semver.org/) and add an entry here:

- **PATCH** (1.4.x): bug fixes and small tweaks
- **MINOR** (1.x.0): new features, support for new log columns or formats
- **MAJOR** (x.0.0): breaking changes, such as dropping support for an older log format

Each release is tagged in git as `vX.Y.Z`.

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
