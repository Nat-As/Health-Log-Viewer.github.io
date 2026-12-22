// =====================================================================
// Health Log Viewer: GPS
//
// The track is drawn over OpenStreetMap tiles with Leaflet: a small preview on the overview, and a
// full map on the GPS page with a time slider, a dot where the unit was, Play (sweeps the current
// time range in 5 s; idle gaps take no time) and state lanes that follow the slider. The map first
// frames the whole track; once the user zooms or pans, that frame is kept until "Reset zoom".
// Map tiles are the only thing fetched from the network; the track never leaves the browser.
// =====================================================================

const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const HOSTED_URL = 'https://nat-as.github.io/Health-Log-Viewer.github.io/';
const ON_DISK = location.protocol === 'file:';
const GPS_PLAY_MS = 5000;
const SLIDER_MAX = 10000;
const MAX_TRACK_POINTS = 40000;

let miniMap = null;
const gpsView = { map: null, layers: null, dot: null, framed: false, saved: null, fitting: false,
                  anim: null, fig: null, track: null, cursor: null };

function leafletReady() {
    return typeof L !== 'undefined';
}

function osmLayer() {
    return L.tileLayer(OSM_TILES, { maxZoom: 19, attribution: OSM_ATTR });
}

// OpenStreetMap answers tile requests that carry no referring website (a page opened from a file
// on disk) with an "Access blocked" image
function diskNoticeHtml() {
    return 'Map tiles can\'t load when this page is opened from a file on disk (OpenStreetMap blocks requests ' +
        `that don't come from a website). Use the hosted site for the map background: <a href="${HOSTED_URL}" target="_blank" rel="noopener">${HOSTED_URL.replace(/^https:\/\//, '')}</a>`;
}

function lowerBound(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; }
    return lo;
}

// Fixes inside the current time range, grouped by session (lines never bridge idle gaps)
function gpsTrack(rows) {
    const g = D.gps, la = D.info[g.lat].store.arr, lo = D.info[g.lon].store.arr;
    const a = lowerBound(g.rows, rows.i0), b = lowerBound(g.rows, rows.i1 + 1);
    const idx = g.rows.subarray(a, b);
    const step = Math.max(1, Math.ceil(idx.length / MAX_TRACK_POINTS));
    const segments = [];
    let cur = null;
    for (let k = 0; k < idx.length; k++) {
        const i = idx[k], s = D.tl.segOf[i];
        if (!cur || cur.k !== s) {
            cur = { k: s, pts: [], first: i, last: i, n: 0 };
            segments.push(cur);
        }
        if (k % step === 0 || k === idx.length - 1 || cur.n === 0) cur.pts.push([la[i], lo[i]]);
        cur.last = i;
        cur.n++;
    }
    let bounds = null;
    if (idx.length) {
        let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
        for (let k = 0; k < idx.length; k += step) {
            const i = idx[k];
            if (la[i] < s) s = la[i]; if (la[i] > n) n = la[i];
            if (lo[i] < w) w = lo[i]; if (lo[i] > e) e = lo[i];
        }
        const i = idx[idx.length - 1];
        s = Math.min(s, la[i]); n = Math.max(n, la[i]); w = Math.min(w, lo[i]); e = Math.max(e, lo[i]);
        bounds = [[s, w], [n, e]];
    }
    return { idx, segments, bounds };
}

function drawTrack(layers, track, opts) {
    const la = D.info[D.gps.lat].store.arr, lo = D.info[D.gps.lon].store.arr;
    const segs = track.segments;
    // Dashed connectors: where the unit went between sessions while it wasn't logging a fix
    for (let k = 1; k < segs.length; k++) {
        const a = segs[k - 1].last, b = segs[k].first;
        const line = L.polyline([[la[a], lo[a]], [la[b], lo[b]]], { color: '#52525B', weight: 2, opacity: 0.8, dashArray: '6 6' });
        if (opts.tooltips) line.bindTooltip(`No fix for ${formatDuration(D.times[b] - D.times[a])} (session ${segs[k - 1].k + 1} → ${segs[k].k + 1})`, { sticky: true });
        line.addTo(layers);
    }
    segs.forEach(s => L.polyline(s.pts, { color: RED, weight: opts.weight || 3, opacity: 0.9 }).addTo(layers));
    if (opts.markers) {
        segs.forEach((s, k) => {
            if (k === 0) return;
            const i = s.first;
            L.circleMarker([la[i], lo[i]], { radius: 5, color: '#fff', weight: 2, fillColor: RED, fillOpacity: 1 })
                .bindTooltip(`Session ${s.k + 1}: ${fmtDateTime(D.times[i])} (${s.n.toLocaleString()} fixes)`).addTo(layers);
        });
        const first = segs[0].first, last = segs[segs.length - 1].last;
        L.circleMarker([la[first], lo[first]], { radius: 6, color: '#fff', weight: 2, fillColor: '#16A34A', fillOpacity: 1 })
            .bindTooltip(`Start: ${fmtDateTime(D.times[first])}`).addTo(layers);
        L.circleMarker([la[last], lo[last]], { radius: 6, color: '#fff', weight: 2, fillColor: '#111111', fillOpacity: 1 })
            .bindTooltip(`End: ${fmtDateTime(D.times[last])}`).addTo(layers);
    }
}

// ---------------------------------------------------------------------
// Overview preview
// ---------------------------------------------------------------------
function renderMiniMap(el, rows) {
    if (miniMap) { miniMap.remove(); miniMap = null; }
    if (!leafletReady()) { el.innerHTML = '<p class="map-msg">The map library could not be loaded (offline?).</p>'; return; }
    const track = gpsTrack(rows);
    if (!track.idx.length) { el.innerHTML = '<p class="map-msg">No GPS fixes in this time range.</p>'; return; }
    miniMap = L.map(el, { zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false,
                          boxZoom: false, keyboard: false, touchZoom: false, tap: false });
    miniMap.attributionControl.setPrefix(false);
    osmLayer().addTo(miniMap);
    const layers = L.layerGroup().addTo(miniMap);
    drawTrack(layers, track, { weight: 2.5 });
    miniMap.fitBounds(track.bounds, { padding: [12, 12], maxZoom: 15, animate: false });
    if (ON_DISK) {
        const n = document.createElement('div');
        n.className = 'map-disk';
        n.textContent = 'Map tiles need the hosted site';
        el.appendChild(n);
    }
}

// ---------------------------------------------------------------------
// GPS page
// ---------------------------------------------------------------------
function renderGpsPage(root) {
    stopGpsPlay();
    const rows = scopeRows(scope);
    const g = D.gps;
    root.innerHTML = `
        ${ON_DISK ? `<p class="notice">${diskNoticeHtml()}</p>` : ''}
        <div class="gps-map" id="gpsMap"></div>
        <div class="gps-bar noprint">
            <button class="btn sm play-btn" id="gpsPlay">▶ Play</button>
            <input type="range" id="gpsSlider" min="0" max="${SLIDER_MAX}" step="any" value="0" aria-label="Time">
            <button class="btn ghost sm" id="gpsReset" title="Zoom back out to the whole track">Reset zoom</button>
            <div class="menu" id="gpsExportWrap">
                <button class="btn ghost sm" id="gpsExportBtn">Export ▾</button>
                <div class="menu-list hidden" id="gpsExportMenu">
                    <button data-fmt="kml">KML for Google Earth<small>Satellite view; its time slider replays the path</small></button>
                    <button data-fmt="gpx">GPX track<small>Works in most GPS and mapping tools</small></button>
                </div>
            </div>
        </div>
        <p class="gps-readout num" id="gpsReadout"></p>
        <div id="gpsLanes"></div>
        <p class="hint">${g.count.toLocaleString()} of ${D.n.toLocaleString()} rows have a GPS fix (${[g.lat, g.lon, g.alt, g.sats, g.src].filter(Boolean).join(', ')}).
            Red lines are the track; dashed lines join sessions across time with no fix. Drag on the map to look around: it keeps
            your view until you click Reset zoom. Exports cover the time range shown.</p>`;
    const track = gpsView.track = gpsTrack(rows);
    const readout = document.getElementById('gpsReadout');
    if (!leafletReady()) {
        document.getElementById('gpsMap').innerHTML = '<p class="map-msg">The map library could not be loaded (offline?).</p>';
    } else {
        if (gpsView.map) gpsView.map.remove();
        const map = gpsView.map = L.map('gpsMap');
        osmLayer().addTo(map);
        gpsView.layers = L.layerGroup().addTo(map);
        if (track.idx.length) drawTrack(gpsView.layers, track, { markers: true, tooltips: true });
        gpsView.dot = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: '#1D5FB0', fillOpacity: 1 });
        if (track.idx.length) gpsView.dot.addTo(gpsView.layers);
        // Any zoom or pan the page didn't make itself is the user's: keep their view from now on
        map.on('zoomstart movestart', () => { if (!gpsView.fitting) setGpsFramed(true); });
        map.on('moveend', () => { if (gpsView.framed) gpsView.saved = { center: map.getCenter(), zoom: map.getZoom() }; });
        map.on('resize', () => { if (!gpsView.framed) fitGpsMap(); });
        gpsView.fitting = true;
        try {
            if (gpsView.framed && gpsView.saved) map.setView(gpsView.saved.center, gpsView.saved.zoom, { animate: false });
            else if (track.bounds) map.fitBounds(track.bounds, { padding: [24, 24], maxZoom: 17, animate: false });
            else map.setView([0, 0], 1, { animate: false });
        } finally {
            gpsView.fitting = false;
        }
    }
    setGpsFramed(gpsView.framed);
    document.getElementById('gpsReset').onclick = () => { setGpsFramed(false); fitGpsMap(); };
    document.getElementById('gpsPlay').onclick = () => (gpsView.anim ? stopGpsPlay() : startGpsPlay());
    const slider = document.getElementById('gpsSlider');
    slider.oninput = () => { stopGpsPlay(); setGpsCursor(sliderToV(+slider.value), 'slider'); };
    wireMenu('gpsExportBtn', 'gpsExportMenu', b => exportGps(b.dataset.fmt));

    // State lanes under the map: the GPS source first, then other states that change in this range
    const lanes = [g.src, ...D.headers.filter(h => h !== g.src && infoOf(h).laneable && !infoOf(h).hidden && changesInScope(h))]
        .filter(h => h && infoOf(h).laneable).slice(0, 14);
    gpsView.fig = new Figure(document.getElementById('gpsLanes'), {
        title: 'States along the track', cols: [], lanes, copyable: true,
        caption: 'Click a lane to move the slider to that time.',
        onCursor: v => { stopGpsPlay(); setGpsCursor(v, 'lanes'); }
    });
    if (!track.idx.length) readout.textContent = 'No GPS fixes in this time range.';
    setGpsCursor(gpsView.cursor != null && gpsView.cursor >= rows.vMin && gpsView.cursor <= rows.vMax ? gpsView.cursor : rows.vMin);
}

function setGpsFramed(framed) {
    gpsView.framed = framed;
    if (!framed) gpsView.saved = null;
    const b = document.getElementById('gpsReset');
    if (b) b.disabled = !framed;
}

function fitGpsMap() {
    const t = gpsView.track;
    if (!gpsView.map || !t || !t.bounds) return;
    gpsView.fitting = true;
    try {
        gpsView.map.fitBounds(t.bounds, { padding: [24, 24], maxZoom: 17, animate: false });
    } finally {
        gpsView.fitting = false;
    }
}

function sliderToV(x) {
    const r = scopeRows(scope);
    return r.vMin + (x / SLIDER_MAX) * (r.vMax - r.vMin);
}

// Moves the slider, the dot and the lane cursor to virtual time v
function setGpsCursor(v, source) {
    gpsView.cursor = v;
    const r = scopeRows(scope);
    const slider = document.getElementById('gpsSlider');
    if (slider && source !== 'slider') slider.value = (v - r.vMin) / (r.vMax - r.vMin || 1) * SLIDER_MAX;
    if (gpsView.fig && source !== 'lanes-internal') gpsView.fig.setCursor(v);
    const readout = document.getElementById('gpsReadout');
    const t = gpsView.track;
    if (!t || !t.idx.length || !readout) return;
    const g = D.gps, la = D.info[g.lat].store.arr, lo = D.info[g.lon].store.arr, sv = D.tl.search;
    // Last fix at or before v, interpolated toward the next fix in the same session
    let a = 0, b = t.idx.length - 1, k = -1;
    while (a <= b) { const m = (a + b) >> 1; if (sv[t.idx[m]] <= v) { k = m; a = m + 1; } else b = m - 1; }
    const beforeFirst = k < 0;
    if (beforeFirst) k = 0;
    const i = t.idx[k], j = k + 1 < t.idx.length ? t.idx[k + 1] : -1;
    let lat = la[i], lon = lo[i];
    const sameSeg = j >= 0 && D.tl.segOf[j] === D.tl.segOf[i];
    if (sameSeg && sv[j] > sv[i] && v > sv[i]) {
        const f = Math.min(1, (v - sv[i]) / (sv[j] - sv[i]));
        lat += (la[j] - lat) * f;
        lon += (lo[j] - lon) * f;
    }
    const curSeg = segAtVirtual(v);
    const fresh = !beforeFirst && D.tl.segOf[i] === curSeg && (v - sv[i] <= 10 * D.tl.medianDt || (sameSeg && v <= sv[j]));
    if (gpsView.dot && gpsView.map) {
        gpsView.dot.setLatLng([lat, lon]);
        gpsView.dot.setStyle(fresh ? { fillColor: '#1D5FB0', fillOpacity: 1, color: '#fff' } : { fillColor: '#fff', fillOpacity: 1, color: '#71717A' });
    }
    const time = toReal(v);
    const row = Math.min(D.n - 1, rowAtOrAfter(v));
    const parts = [isFinite(time) ? fmtDateTime(time) : 'Idle gap', `session ${curSeg + 1}`];
    if (fresh) {
        parts.push(`${lat.toFixed(6)}, ${lon.toFixed(6)}`);
        if (g.src) parts.push(`source ${cellText(g.src, row) || '–'}`);
        if (g.alt && !infoOf(g.alt).constant) parts.push(`${fmt(values(g.alt)[i])} m`);
        if (g.sats && !infoOf(g.sats).constant) parts.push(`${fmt(values(g.sats)[i])} satellites`);
    } else {
        parts.push(beforeFirst ? `no GPS fix yet (first fix ${fmtDateTime(D.times[i])})` : `no GPS fix at this time (last fix ${fmtDateTime(D.times[i])})`);
    }
    readout.textContent = parts.join(' · ');
}

function startGpsPlay() {
    const slider = document.getElementById('gpsSlider');
    if (!slider) return;
    let from = +slider.value;
    if (from >= SLIDER_MAX) from = 0;
    const startedAt = performance.now() - (from / SLIDER_MAX) * GPS_PLAY_MS;
    document.getElementById('gpsPlay').textContent = '❚❚ Pause';
    const frame = now => {
        const x = Math.min(SLIDER_MAX, (now - startedAt) / GPS_PLAY_MS * SLIDER_MAX);
        slider.value = x;
        setGpsCursor(sliderToV(x), 'slider');
        if (x >= SLIDER_MAX) stopGpsPlay();
        else gpsView.anim = requestAnimationFrame(frame);
    };
    gpsView.anim = requestAnimationFrame(frame);
}

function stopGpsPlay() {
    if (gpsView.anim) cancelAnimationFrame(gpsView.anim);
    gpsView.anim = null;
    const b = document.getElementById('gpsPlay');
    if (b) b.textContent = '▶ Play';
}

// ---------------------------------------------------------------------
// KML / GPX export of the fixes in the current time range
// ---------------------------------------------------------------------
function xmlEscape(s) {
    return String(s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function isoTime(t) {
    return isFinite(t) ? new Date(t).toISOString().replace('.000Z', 'Z') : null;
}

function exportPoints() {
    const g = D.gps, rows = scopeRows(scope);
    const la = D.info[g.lat].store.arr, lo = D.info[g.lon].store.arr;
    const alt = g.alt && !infoOf(g.alt).constant ? values(g.alt) : null;
    const sats = g.sats && !infoOf(g.sats).constant ? values(g.sats) : null;
    const a = lowerBound(g.rows, rows.i0), b = lowerBound(g.rows, rows.i1 + 1);
    const segments = [];
    let cur = null;
    for (let k = a; k < b; k++) {
        const i = g.rows[k], s = D.tl.segOf[i];
        if (!cur || cur.k !== s) { cur = { k: s, pts: [] }; segments.push(cur); }
        cur.pts.push({
            lat: la[i], lon: lo[i], t: D.times[i],
            ele: alt && alt[i] === alt[i] ? alt[i] : null,
            sat: sats && sats[i] > 0 ? sats[i] : null,
            src: g.src ? cellText(g.src, i) : ''
        });
    }
    return segments.map(s => s.pts);
}

function buildGpx(segments, name) {
    const pts = segments.flat();
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    pts.forEach(p => { minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat); minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon); });
    const out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="Health Log Viewer" xmlns="http://www.topografix.com/GPX/1/1"' +
            ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
            ' xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
        '  <metadata>', `    <name>${xmlEscape(name)}</name>`,
        isoTime(pts[0].t) ? `    <time>${isoTime(pts[0].t)}</time>` : null,
        `    <bounds minlat="${minLat}" minlon="${minLon}" maxlat="${maxLat}" maxlon="${maxLon}"/>`,
        '  </metadata>', '  <trk>', `    <name>${xmlEscape(name)}</name>`
    ];
    segments.forEach(seg => {
        out.push('    <trkseg>');
        seg.forEach(p => {
            // Child order is fixed by the GPX 1.1 schema: ele, time, ..., src, ..., sat
            let s = `      <trkpt lat="${p.lat}" lon="${p.lon}">`;
            if (p.ele != null) s += `<ele>${p.ele}</ele>`;
            if (isoTime(p.t)) s += `<time>${isoTime(p.t)}</time>`;
            if (p.src) s += `<src>${xmlEscape(p.src)}</src>`;
            if (p.sat != null) s += `<sat>${Math.round(p.sat)}</sat>`;
            out.push(s + '</trkpt>');
        });
        out.push('    </trkseg>');
    });
    out.push('  </trk>', '</gpx>', '');
    return out.filter(l => l != null).join('\n');
}

function buildKml(segments, name) {
    const pts = segments.flat();
    const hasTime = pts.some(p => isFinite(p.t));
    const coord = (p, sep) => [p.lon, p.lat, p.ele != null ? p.ele : 0].join(sep);
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    pts.forEach(p => { minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat); minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon); });
    const midLat = (minLat + maxLat) / 2;
    const spanM = Math.max((maxLat - minLat) * 111320, (maxLon - minLon) * 111320 * Math.cos(midLat * Math.PI / 180));
    const out = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">',
        '<Document>', `  <name>${xmlEscape(name)} GPS track</name>`,
        `  <description>${xmlEscape(`${pts.length} GPS fixes in ${segments.length} session(s)` +
            (hasTime ? `, ${fmtDateTime(pts[0].t)} to ${fmtDateTime(pts[pts.length - 1].t)}` : ''))}</description>`,
        '  <open>1</open>',
        `  <LookAt><longitude>${(minLon + maxLon) / 2}</longitude><latitude>${midLat}</latitude>` +
            `<altitude>0</altitude><heading>0</heading><tilt>0</tilt><range>${Math.round(Math.max(spanM * 1.6, 600))}</range>` +
            '<altitudeMode>relativeToGround</altitudeMode></LookAt>',
        '  <Style id="track"><LineStyle><color>ff1c1cb9</color><width>4</width></LineStyle>' +
            '<IconStyle><scale>0.8</scale><Icon><href>http://earth.google.com/images/kml-icons/track-directional/track-0.png</href></Icon></IconStyle></Style>',
        '  <Folder>', '    <name>Track</name>', '    <open>1</open>'
    ];
    segments.forEach((seg, k) => {
        const first = seg[0], last = seg[seg.length - 1];
        out.push('    <Placemark>',
            `      <name>${xmlEscape(`Session ${k + 1}` + (isFinite(first.t) ? `: ${fmtDateTime(first.t)} to ${fmtDateTime(last.t)}` : ''))}</name>`,
            `      <description>${seg.length} fixes</description>`, '      <styleUrl>#track</styleUrl>');
        if (hasTime && seg.every(p => isFinite(p.t))) {
            // gx:Track carries a time per point: Google Earth animates it with its time slider
            out.push('      <gx:Track>', '        <altitudeMode>clampToGround</altitudeMode>');
            seg.forEach(p => out.push(`        <when>${isoTime(p.t)}</when>`));
            seg.forEach(p => out.push(`        <gx:coord>${coord(p, ' ')}</gx:coord>`));
            out.push('      </gx:Track>');
        } else {
            out.push('      <LineString>', '        <tessellate>1</tessellate>', '        <altitudeMode>clampToGround</altitudeMode>',
                `        <coordinates>${seg.map(p => coord(p, ',')).join(' ')}</coordinates>`, '      </LineString>');
        }
        out.push('    </Placemark>');
    });
    out.push('  </Folder>', '</Document>', '</kml>', '');
    return out.join('\n');
}

function exportGps(format) {
    const segments = exportPoints().filter(s => s.length);
    if (!segments.length) { toast('No GPS fixes in this time range.'); return; }
    const base = D.fileName.replace(/\.[^.]*$/, '');
    const suffix = scope ? '_range' : '';
    if (format === 'gpx') downloadBlob(new Blob([buildGpx(segments, base)], { type: 'application/gpx+xml' }), `${base}_gps${suffix}.gpx`);
    else downloadBlob(new Blob([buildKml(segments, base)], { type: 'application/vnd.google-earth.kml+xml' }), `${base}_gps${suffix}.kml`);
    toast(`Saved ${segments.flat().length.toLocaleString()} fixes. Times are written as UTC from this computer's time zone.`);
}
