// =====================================================================
// Health Log Viewer: data engine
//
// Parses a health-log CSV in chunks straight into typed columns (no per-row objects, so logs with
// hundreds of thousands of rows fit in memory), detects each column's type and unit, splits the log
// into power-on sessions, finds GPS fixes and groups columns into subsystems.
// =====================================================================

const MAX_STATES = 16;            // Max distinct values for a column to be treated as a state/enum
const MISSING = new Set(['', 'nan', 'null', 'n/a', 'na']);
const SAMPLE_ROWS = 2000;         // Rows used to decide how each column is stored

// Unit inference from column-name suffixes. Columns sharing a key share a chart panel.
const UNIT_RULES = [
    { re: /(_degc|_c)$/i,        key: 'temp_c',  label: 'Temperature', symbol: '°C' },
    { re: /(_degf|_f)$/i,        key: 'temp_f',  label: 'Temperature', symbol: '°F' },
    { re: /_mv$/i,               key: 'mv',      label: 'Voltage',     symbol: 'mV' },
    { re: /_v$/i,                key: 'v',       label: 'Voltage',     symbol: 'V' },
    { re: /_ma$/i,               key: 'ma',      label: 'Current',     symbol: 'mA' },
    { re: /_a$/i,                key: 'a',       label: 'Current',     symbol: 'A' },
    { re: /_mw$/i,               key: 'mw',      label: 'Power',       symbol: 'mW' },
    { re: /_w$/i,                key: 'w',       label: 'Power',       symbol: 'W' },
    { re: /_mm$/i,               key: 'mm',      label: 'Distance',    symbol: 'mm' },
    { re: /_km$/i,               key: 'km',      label: 'Distance',    symbol: 'km' },
    { re: /_m$/i,                key: 'm',       label: 'Distance',    symbol: 'm' },
    { re: /_ms$/i,               key: 'ms',      label: 'Duration',    symbol: 'ms' },
    { re: /_s$/i,                key: 's',       label: 'Duration',    symbol: 's' },
    { re: /_khz$/i,              key: 'khz',     label: 'Frequency',   symbol: 'kHz' },
    { re: /_hz$/i,               key: 'hz',      label: 'Frequency',   symbol: 'Hz' },
    { re: /(_%|_pct|_percent)$/i, key: 'pct',    label: 'Percent',     symbol: '%' },
    { re: /^(lat|lon|lng)$|latitude|longitude/i, key: 'deg', label: 'Coordinate', symbol: '°' },
    { re: /temp(erature)?$/i,    key: 'temp',    label: 'Temperature', symbol: '' }
];
const TEMP_KEYS = new Set(['temp_c', 'temp_f', 'temp']);
// Unitless whole-number columns with these words in their name are codes (modes, states, fault
// codes), not quantities: shown as states rather than as numbers
const CODED_STATE_NAME = /mode|state|status|fault|channel|certainty|level|enable/i;

const GPS_PATTERNS = {
    lat:  /^(gps_?)?lat(itude)?(_deg(rees)?)?$/i,
    lon:  /^(gps_?)?(lon|lng|long|longitude)(_deg(rees)?)?$/i,
    alt:  /^(gps_?)?alt(itude)?(_m)?$/i,
    sats: /(^|_)(num_?)?sat(ellite)?s$/i,
    src:  /^(gps_?|fix_?|location_?)?source$/i
};
const NO_FIX_SOURCE = /^(none|no ?fix|invalid|unknown)$/i;

// Subsystems: the first matching rule wins; anything unmatched goes to "Other"
const SUBSYSTEMS = [
    { id: 'rangefinder', name: 'Rangefinder', re: /^(Range|MeasuredRange|ManualRange|SignalAmplitude|AmbientAmplitude|Rangefinder|UncalibratedRange|AutoVoltage)/i, key: /^Range_m$|Range/ },
    { id: 'motor', name: 'Focus motor', re: /^Motor/i, key: /MotorPosition/ },
    { id: 'laser', name: 'Laser', re: /^(Laser|ActiveLaser|BBODiode|Trigger)/i, key: /LaserDiodeTemp|ActiveLaserCurrent/ },
    { id: 'thermal', name: 'Thermal & TEC', re: /(tec|fan)|HeatSink|Baseplate|PeripheralBoardTemp|SpectrometerTemp|ReservedTemp|Khadas/i, key: /BaseplateTemp|HeatSink/ },
    { id: 'power', name: 'Power', re: /^(Power|TotalBoardCurrent|TargetVoltage|BK )/i, key: /TotalBoardCurrent/ },
    { id: 'energy', name: 'Energy meter', re: /^Energy/i, key: /EnergyCountA/ },
    { id: 'iccd', name: 'ICCD camera', re: /^(ICCD|AmbientLight)/i, key: /ICCDTemp/ },
    { id: 'battery', name: 'Battery', re: /^(Battery|VoltageCertainty|EstRuntime)/i, key: /BatteryCapacity|BatteryVoltage/ },
    { id: 'gps', name: 'GPS / location', re: /^(Latitude|Longitude|Lat|Lon|Lng|Connected_Satellites|Altitude|Source)$/i, key: /Satellites/ },
    { id: 'other', name: 'Other', re: /.*/, key: /./ }
];
const FAULT_NAME = /fault|error|overheat|alarm|stall/i;
const OK_VALUE = /^(ok|none|alloff|false|normal|0|off|no ?fault|motorok)$/i;
const OVERRIDE_NAME = /override/i;

// ---------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------
function isMissingStr(s) {
    return s === '' || MISSING.has(s.toLowerCase());
}

// Returns ms since epoch, or NaN. Handles M/D/YYYY h:mm:ss [AM|PM] and ISO-like formats.
function parseDateTime(raw) {
    const s = String(raw).trim();
    let m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(AM|PM)?$/i);
    if (m) {
        let month = +m[1], day = +m[2];
        if (month > 12 && day <= 12) { const t = month; month = day; day = t; } // D/M/YYYY
        let hour = +m[4];
        if (m[8]) {
            const pm = m[8].toUpperCase() === 'PM';
            if (pm && hour < 12) hour += 12;
            if (!pm && hour === 12) hour = 0;
        }
        const ms = m[7] ? Math.round(parseFloat('0.' + m[7]) * 1000) : 0;
        return new Date(+m[3], month - 1, day, hour, +m[5], m[6] ? +m[6] : 0, ms).getTime();
    }
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?$/);
    if (m) {
        if (m[8]) return Date.parse(s.replace(' ', 'T'));
        const ms = m[7] ? Math.round(parseFloat('0.' + m[7]) * 1000) : 0;
        return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, ms).getTime();
    }
    if (/[a-z]/i.test(s) && /\d{1,2}:\d{2}/.test(s)) {
        const t = Date.parse(s);
        return isNaN(t) ? NaN : t;
    }
    return NaN;
}

function inferUnit(name) {
    for (const r of UNIT_RULES) {
        if (r.re.test(name)) return { key: r.key, label: r.label, symbol: r.symbol };
    }
    return null;
}

function unitLabel(unit) {
    return unit && unit.symbol ? `${unit.label} (${unit.symbol})` : unit ? unit.label : '';
}

// ---------------------------------------------------------------------
// Column stores
//
// num:  Float32Array (Float64Array for coordinates / large values), NaN = missing
// time: Float64Array of ms since epoch
// dict: Uint32Array of codes into a dictionary of distinct strings (0 = missing)
// ---------------------------------------------------------------------
function makeStore(type, cap, wide) {
    if (type === 'dict') return { type, arr: new Uint32Array(cap), dict: [], index: new Map() };
    const Arr = type === 'time' || wide ? Float64Array : Float32Array;
    return {
        type, arr: new Arr(cap).fill(NaN),
        // running statistics used for type detection on the whole file
        count: 0, zeros: 0, minAbsNZ: Infinity, isInt: true, uniq: new Set(), bad: 0
    };
}

function growStore(st, cap) {
    const a = new st.arr.constructor(cap);
    if (st.type !== 'dict') a.fill(NaN);
    a.set(st.arr);
    st.arr = a;
}

// Decides how each column is stored from the first rows of the file
function planColumns(headers, sample) {
    return headers.map((name, j) => {
        let count = 0, isNum = true, isDate = true, dateChecked = 0, wide = /lat|lon|lng/i.test(name);
        for (const row of sample) {
            const s = (row[j] ?? '').trim();
            if (isMissingStr(s)) continue;
            count++;
            if (isNum) {
                const n = Number(s);
                if (!isFinite(n)) isNum = false;
                else if (Math.abs(n) >= 1e7 || s.replace(/[^0-9]/g, '').replace(/^0+/, '').length > 7) wide = true;
            }
            if (isDate && !isNum && dateChecked < 50) {
                if (isNaN(parseDateTime(s))) isDate = false;
                dateChecked++;
            }
        }
        if (count === 0 || isNum) return { name, type: 'num', wide };
        if (isDate && dateChecked > 0) return { name, type: 'time' };
        return { name, type: 'dict' };
    });
}

function ingestValue(st, s, i) {
    s = s === undefined ? '' : s.trim();
    if (st.type === 'dict') {
        if (isMissingStr(s)) return;
        let code = st.index.get(s);
        if (code === undefined) {
            if (st.dict.length >= 65535) { st.overflow = true; return; }
            st.dict.push(s);
            code = st.dict.length;
            st.index.set(s, code);
        }
        st.arr[i] = code;
        return;
    }
    if (isMissingStr(s)) return;
    if (st.type === 'time') {
        const t = parseDateTime(s);
        if (isFinite(t)) { st.arr[i] = t; st.count++; } else st.bad++;
        return;
    }
    const n = Number(s);
    if (!isFinite(n)) { st.bad++; return; }
    st.arr[i] = n;
    st.count++;
    if (n === 0) st.zeros++;
    else if (Math.abs(n) < st.minAbsNZ) st.minAbsNZ = Math.abs(n);
    if (st.isInt && !Number.isInteger(n)) st.isInt = false;
    if (st.uniq.size <= MAX_STATES) st.uniq.add(n);
}

// Parses the file. onProgress(fraction) is called as chunks arrive. Resolves with the log object.
function parseLog(file, onProgress) {
    return new Promise((resolve, reject) => {
        let headers = null, plan = null, stores = null, n = 0, cap = 0;
        let sample = [];

        const ensureCap = (need) => {
            if (need <= cap) return;
            const next = Math.max(need, Math.ceil(cap * 1.6), 1024);
            stores.forEach(st => growStore(st, next));
            cap = next;
        };
        const ingestRows = (rows) => {
            ensureCap(n + rows.length);
            const m = headers.length;
            for (const row of rows) {
                for (let j = 0; j < m; j++) ingestValue(stores[j], row[j], n);
                n++;
            }
        };
        const startStores = () => {
            plan = planColumns(headers, sample);
            // Rough row estimate from the bytes per row seen so far, to avoid repeated growth
            const bytes = sample.reduce((a, r) => a + r.join(',').length + 2, 0) / Math.max(1, sample.length);
            cap = Math.max(1024, Math.ceil(file.size / Math.max(8, bytes) * 1.05));
            stores = plan.map(p => makeStore(p.type, cap, p.wide));
            const rows = sample;
            sample = null;
            ingestRows(rows);
        };

        Papa.parse(file, {
            header: false,
            skipEmptyLines: 'greedy',
            delimitersToGuess: [',', '\t', '|', ';'],
            chunkSize: 2 * 1024 * 1024,
            chunk: (res) => {
                let rows = res.data;
                if (!headers) {
                    headers = (rows[0] || []).map(h => String(h).trim());
                    rows = rows.slice(1);
                }
                if (sample) {
                    sample.push(...rows);
                    if (sample.length >= SAMPLE_ROWS) startStores();
                } else {
                    ingestRows(rows);
                }
                if (onProgress && file.size) onProgress(Math.min(1, res.meta.cursor / file.size));
            },
            complete: () => {
                if (!headers || !headers.some(Boolean)) return reject(new Error('No columns found in that file.'));
                if (sample) startStores();
                if (n === 0) return reject(new Error('The file has a header row but no data.'));
                stores.forEach(st => { st.arr = st.arr.subarray(0, n); });
                try {
                    resolve(buildLog(file, headers, plan, stores, n));
                } catch (e) {
                    reject(e);
                }
            },
            error: (e) => reject(e)
        });
    });
}

// ---------------------------------------------------------------------
// Column info (type, unit, states) from the stores
// ---------------------------------------------------------------------
function finishColumn(name, st) {
    const info = {
        name, kind: 'text', unit: null, states: null, store: st,
        constant: false, constValue: null, distinct: 0, zeroIsMissing: false, hidden: null, duplicateOf: null
    };
    if (st.type === 'time') {
        info.kind = st.count ? 'datetime' : 'empty';
    } else if (st.type === 'dict') {
        const d = st.dict;
        info.distinct = d.length;
        if (!d.length) info.kind = 'empty';
        else if (d.every(s => /^(true|false)$/i.test(s))) {
            info.kind = 'boolean';
            info.states = ['False', 'True'];
            info.codeToState = Int8Array.from([-1, ...d.map(s => s.toLowerCase() === 'true' ? 1 : 0)]);
        } else if (d.length <= MAX_STATES && !st.overflow) {
            info.kind = 'enum';
            info.states = d.slice().sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            const pos = new Map(info.states.map((s, k) => [s, k]));
            info.codeToState = Int8Array.from([-1, ...d.map(s => pos.get(s))]);
        }
        if (d.length === 1) { info.constant = true; info.constValue = d[0]; }
    } else {
        info.distinct = st.uniq.size > MAX_STATES ? Infinity : st.uniq.size;
        info.badValues = st.bad;
        if (!st.count) info.kind = 'empty';
        else {
            const unit = inferUnit(name);
            if (st.isInt && !unit && st.uniq.size >= 2 && st.uniq.size <= MAX_STATES && CODED_STATE_NAME.test(name)) {
                // e.g. a focusing mode logged as 0 / 1 / 2
                info.kind = 'enum';
                info.coded = true;
                const vals = Array.from(st.uniq).sort((a, b) => a - b);
                info.states = vals.map(String);
                info.valueToState = new Map(vals.map((v, k) => [v, k]));
            } else {
                info.kind = st.isInt ? 'integer' : 'number';
                info.unit = unit;
                // A temperature that reads exactly 0 while its real readings are all far from 0 is a
                // sensor that isn't reporting (e.g. at startup), not a reading of 0 degrees
                info.zeroIsMissing = !!(unit && TEMP_KEYS.has(unit.key) && st.zeros > 0 &&
                                        st.zeros < st.count && st.minAbsNZ >= 5);
            }
            if (st.uniq.size === 1) {
                info.constant = true;
                info.constValue = String(Array.from(st.uniq)[0]);
            }
        }
    }
    info.discrete = info.kind === 'boolean' || info.kind === 'enum';
    info.numeric = info.kind === 'integer' || info.kind === 'number';
    info.plottable = info.discrete || info.numeric;
    // Shown as a state lane (instead of a line) in timelines: states, plus numbers with only a few
    // values that act like settings (e.g. a gain of 0 / 128 / 255 or a supply that is 0 V or 5 V)
    info.laneable = !info.constant && (info.discrete ||
        (info.numeric && (info.distinct === 2 || (!info.unit && info.distinct <= 6))));
    return info;
}

// Hides constant, empty and duplicate columns from pickers (they're listed in the settings table)
function markHidden(log) {
    const byHash = new Map();
    log.headers.forEach(h => {
        const info = log.info[h];
        if (h === log.timeCol) return;
        if (info.kind === 'empty') { info.hidden = 'empty'; return; }
        if (info.constant) { info.hidden = 'constant'; return; }
        if (!info.plottable) return;
        const a = info.store.arr;
        let hash = 2166136261;
        const step = Math.max(1, Math.floor(a.length / 4096));
        for (let i = 0; i < a.length; i += step) {
            const x = info.store.type === 'dict' ? (a[i] ? info.store.dict[a[i] - 1].length * 31 + a[i] : 0) : a[i];
            hash = Math.imul(hash ^ (x === x ? Math.round(x * 1000) : 7), 16777619);
        }
        const seen = byHash.get(hash) || [];
        const twin = seen.find(o => sameColumn(log.info[o], info));
        if (twin) {
            info.hidden = 'duplicate';
            info.duplicateOf = twin;
        } else {
            seen.push(h);
            byHash.set(hash, seen);
        }
    });
}

function sameColumn(a, b) {
    if (a.store.type !== b.store.type) return false;
    const x = a.store.arr, y = b.store.arr;
    if (a.store.type === 'dict') {
        for (let i = 0; i < x.length; i++) {
            const s = x[i] ? a.store.dict[x[i] - 1] : '', t = y[i] ? b.store.dict[y[i] - 1] : '';
            if (s !== t) return false;
        }
        return true;
    }
    for (let i = 0; i < x.length; i++) {
        if (x[i] !== y[i] && !(x[i] !== x[i] && y[i] !== y[i])) return false;
    }
    return true;
}

// ---------------------------------------------------------------------
// The log object
// ---------------------------------------------------------------------
function buildLog(file, headers, plan, stores, n) {
    const log = {
        file, fileName: file.name, n, headers: [], info: {}, cache: new Map(), notes: [], ext: {}
    };
    headers.forEach((h, j) => {
        if (!h) return;
        let name = h, k = 2;
        while (log.info[name]) name = `${h} (${k++})`;   // keep duplicate header names apart
        log.headers.push(name);
        log.info[name] = finishColumn(name, stores[j]);
    });

    log.timeCol = log.headers.find(h => log.info[h].kind === 'datetime') || null;
    if (log.timeCol) {
        log.times = log.info[log.timeCol].store.arr;
    } else {
        // No timestamp: plot rows in order, one second apart
        log.times = Float64Array.from({ length: n }, (_, i) => i * 1000);
        log.notes.push('No timestamp column was found, so rows are plotted in file order, one second apart.');
    }
    log.tl = buildTimeline(log.times);
    if (!log.tl) throw new Error(`No valid timestamps found in ${log.timeCol}.`);
    markHidden(log);
    log.gps = detectGps(log);
    log.subs = assignSubsystems(log);
    return log;
}

// Plottable value per row (NaN = missing): numbers as-is, booleans 0/1, states their index.
// Temperatures that read 0 while not reporting and rows without a GPS fix are missing.
function values(col) {
    const log = D;
    if (log.cache.has(col)) return log.cache.get(col);
    if (log.ext[col]) return log.ext[col].y;
    const info = log.info[col], st = info.store;
    let out;
    if (st.type === 'dict') {
        out = new Float32Array(log.n).fill(NaN);
        if (info.codeToState) {
            const map = info.codeToState, a = st.arr;
            for (let i = 0; i < log.n; i++) { const k = map[a[i]]; if (k >= 0) out[i] = k; }
        }
    } else if (info.coded) {
        out = new Float32Array(log.n).fill(NaN);
        const a = st.arr, map = info.valueToState;
        for (let i = 0; i < log.n; i++) { const k = map.get(a[i]); if (k !== undefined) out[i] = k; }
    } else {
        const masked = info.zeroIsMissing || (log.gps && log.gps.masked.has(col));
        if (!masked) return st.arr;   // no copy needed
        out = st.arr.slice();
        if (info.zeroIsMissing) for (let i = 0; i < log.n; i++) if (out[i] === 0) out[i] = NaN;
        if (log.gps && log.gps.masked.has(col)) for (let i = 0; i < log.n; i++) if (!log.gps.valid[i]) out[i] = NaN;
    }
    log.cache.set(col, out);
    return out;
}

// The text of one cell, for tables and readouts
function cellText(col, i) {
    const info = D.info[col], st = info.store;
    if (st.type === 'dict') return st.arr[i] ? st.dict[st.arr[i] - 1] : '';
    const x = st.arr[i];
    return x === x ? fmt(x) : '';
}

// ---------------------------------------------------------------------
// Sessions and the collapsed time axis
//
// A session is a run of rows with no idle gap longer than max(10 × the median sample interval,
// 30 s), or a backwards clock jump. On the time axis each session keeps its real length and the
// idle time between sessions shrinks to a small fixed gap ("virtual" time).
// ---------------------------------------------------------------------
function medianPositiveDiff(times) {
    const d = [];
    let p = NaN;
    const step = Math.max(1, Math.floor(times.length / 200000));
    for (let i = 0; i < times.length; i += step) {
        const t = times[i];
        if (!isFinite(t)) continue;
        if (isFinite(p) && t > p) d.push((t - p) / step);
        p = t;
    }
    if (!d.length) return 1000;
    d.sort((a, b) => a - b);
    return d[d.length >> 1];
}

function buildTimeline(times) {
    const n = times.length, medianDt = medianPositiveDiff(times);
    const threshold = Math.max(10 * medianDt, 30000);
    const segments = [], segOf = new Int32Array(n).fill(-1);
    let cur = null, prev = NaN;
    for (let i = 0; i < n; i++) {
        const t = times[i];
        if (!isFinite(t)) continue;
        const dt = t - prev;
        if (!cur || dt > threshold || dt < 0) {
            cur = { start: t, end: t, i0: i, i1: i, rows: 0 };
            segments.push(cur);
        } else if (t > cur.end) cur.end = t;
        cur.i1 = i;
        cur.rows++;
        segOf[i] = segments.length - 1;
        prev = t;
    }
    if (!segments.length) return null;
    let active = 0;
    segments.forEach(s => { active += s.end - s.start; });
    const gapW = segments.length > 1 ? Math.max(medianDt, active * Math.min(0.03, 0.3 / (segments.length - 1))) : 0;
    let v = segments[0].start;
    segments.forEach((s, k) => {
        s.vStart = v;
        s.vEnd = v + (s.end - s.start);
        s.idx = k;
        v = s.vEnd + gapW;
    });
    // Virtual position of every row; rows without a time take the previous row's position for
    // searching (they're never drawn), so the array is non-decreasing and can be binary searched
    const virtual = new Float64Array(n).fill(NaN), search = new Float64Array(n);
    let last = segments[0].vStart;
    for (let i = 0; i < n; i++) {
        if (segOf[i] >= 0) {
            const s = segments[segOf[i]];
            virtual[i] = s.vStart + (times[i] - s.start);
            last = virtual[i];
        }
        search[i] = last;
    }
    return { segments, segOf, virtual, search, medianDt, threshold, gapW,
             vMin: segments[0].vStart, vMax: segments[segments.length - 1].vEnd };
}

// Index of the last segment whose virtual start is <= v
function segAtVirtual(v) {
    const segs = D.tl.segments;
    let lo = 0, hi = segs.length - 1, found = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (segs[mid].vStart <= v) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
}

// Virtual axis position -> real time (NaN inside a collapsed gap)
function toReal(v) {
    const s = D.tl.segments[segAtVirtual(v)];
    if (v <= s.vEnd + 1 || s === D.tl.segments[D.tl.segments.length - 1]) return s.start + (v - s.vStart);
    return NaN;
}

// Real time -> virtual position (null inside an idle gap; clamps before the first / after the last).
// clamp: true snaps a time inside a gap forward to the next session (a range start);
// 'end' snaps it back to the end of the previous session (a range end).
function toVirtual(t, clamp) {
    const segs = D.tl.segments, tol = D.tl.medianDt;
    if (t < segs[0].start) return clamp ? segs[0].vStart : segs[0].vStart + (t - segs[0].start);
    for (let lo = 0, hi = segs.length - 1; lo <= hi;) {
        const mid = (lo + hi) >> 1, s = segs[mid];
        if (t < s.start - tol) hi = mid - 1;
        else if (t > s.end + tol) lo = mid + 1;
        else return s.vStart + Math.min(Math.max(t - s.start, 0), s.vEnd - s.vStart);
    }
    if (!clamp) return null;
    if (clamp === 'end') {
        // Inside a gap: snap back to the end of the previous session
        let prev = segs[0];
        for (const s of segs) { if (s.end < t) prev = s; else break; }
        return prev.vEnd;
    }
    // Inside a gap: snap to the start of the next session
    const next = segs.find(s => s.start > t);
    return next ? next.vStart : segs[segs.length - 1].vEnd;
}

// First row index with virtual >= v (search array is non-decreasing)
function rowAtOrAfter(v) {
    const a = D.tl.search;
    let lo = 0, hi = a.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (a[mid] < v) lo = mid + 1; else hi = mid;
    }
    return lo;
}

// First row index with virtual > v
function rowAfter(v) {
    const a = D.tl.search;
    let lo = 0, hi = a.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (a[mid] <= v) lo = mid + 1; else hi = mid;
    }
    return lo;
}

// The current time filter as a row range + virtual range
function scopeRows(sc) {
    const tl = D.tl;
    const vMin = sc ? sc.min : tl.vMin, vMax = sc ? sc.max : tl.vMax;
    const i0 = rowAtOrAfter(vMin);
    let i1 = rowAfter(vMax) - 1;
    if (i1 < i0) i1 = i0 - 1;
    return { i0, i1, vMin, vMax };
}

// Real time since the start of the row's session (for ignoring warm-up)
function sinceSessionStart(i) {
    const k = D.tl.segOf[i];
    return k < 0 ? NaN : D.times[i] - D.tl.segments[k].start;
}

// ---------------------------------------------------------------------
// GPS
// ---------------------------------------------------------------------
function detectGps(log) {
    const h = log.headers, numeric = c => c && log.info[c].numeric;
    const find = (re, needNum) => h.find(c => re.test(c.trim()) && (!needNum || numeric(c))) || null;
    const lat = find(GPS_PATTERNS.lat, true), lon = find(GPS_PATTERNS.lon, true);
    if (!lat || !lon) return null;
    const g = {
        lat, lon,
        alt: find(GPS_PATTERNS.alt, true),
        sats: find(GPS_PATTERNS.sats, true),
        src: find(GPS_PATTERNS.src, false),
        valid: new Uint8Array(log.n), count: 0
    };
    g.masked = new Set([g.lat, g.lon, g.alt].filter(Boolean));
    const la = log.info[lat].store.arr, lo = log.info[lon].store.arr;
    const srcInfo = g.src ? log.info[g.src] : null;
    const badSrc = new Set();
    if (srcInfo && srcInfo.store.type === 'dict') srcInfo.store.dict.forEach((s, k) => { if (NO_FIX_SOURCE.test(s)) badSrc.add(k + 1); });
    for (let i = 0; i < log.n; i++) {
        const a = la[i], b = lo[i];
        if (!(a === a) || !(b === b) || Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) continue;
        if (badSrc.size && badSrc.has(srcInfo.store.arr[i])) continue;
        g.valid[i] = 1;
        g.count++;
    }
    // Index of the valid fixes, for the map and the slider
    g.rows = new Int32Array(g.count);
    for (let i = 0, k = 0; i < log.n; i++) if (g.valid[i]) g.rows[k++] = i;
    return g;
}

// ---------------------------------------------------------------------
// Subsystems
// ---------------------------------------------------------------------
function assignSubsystems(log) {
    const subs = SUBSYSTEMS.map(s => ({ ...s, cols: [] }));
    log.headers.forEach(h => {
        if (h === log.timeCol) return;
        subs.find(s => s.re.test(h)).cols.push(h);
    });
    return subs.filter(s => s.cols.length);
}

// ---------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------
function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const p = (sorted.length - 1) * q, b = Math.floor(p);
    return sorted[b] + (sorted[Math.min(b + 1, sorted.length - 1)] - sorted[b]) * (p - b);
}

// Min / max / mean exactly; median and percentiles from an evenly spaced sample of at most 50k values
function columnStats(col, i0, i1, skip) {
    const v = values(col);
    let n = 0, sum = 0, min = Infinity, max = -Infinity, minI = -1, maxI = -1;
    for (let i = i0; i <= i1; i++) {
        const x = v[i];
        if (x !== x || (skip && skip(i))) continue;
        n++;
        sum += x;
        if (x < min) { min = x; minI = i; }
        if (x > max) { max = x; maxI = i; }
    }
    if (!n) return null;
    const step = Math.max(1, Math.floor((i1 - i0 + 1) / 50000));
    const sample = [];
    for (let i = i0; i <= i1; i += step) {
        const x = v[i];
        if (x === x && !(skip && skip(i))) sample.push(x);
    }
    const s = Float64Array.from(sample).sort();
    return {
        n, min, max, minI, maxI, mean: sum / n,
        med: quantile(s, 0.5), q1: quantile(s, 0.25), q3: quantile(s, 0.75),
        p05: quantile(s, 0.05), p95: quantile(s, 0.95)
    };
}

// ---------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------
function fmt(x) {
    if (x == null || !isFinite(x)) return '–';
    const a = Math.abs(x);
    if (Number.isInteger(x)) return a >= 10000 ? x.toLocaleString() : String(x);
    if (a >= 1000) return Math.round(x).toLocaleString();
    if (a >= 100) return x.toFixed(1);
    if (a >= 10) return x.toFixed(2);
    return String(parseFloat(x.toPrecision(3)));
}

function sym(col) {
    const info = D.info[col] || (D.ext[col] && D.ext[col].info);
    const u = info && info.unit;
    return u && u.symbol ? (u.symbol === '%' || u.symbol === '°' ? u.symbol : ' ' + u.symbol) : '';
}

function infoOf(col) {
    return D.info[col] || (D.ext[col] && D.ext[col].info);
}

function displayValue(col, x) {
    const info = infoOf(col);
    if (x == null || x !== x) return '–';
    return info.discrete ? info.states[x] : fmt(x) + sym(col);
}

const pad2 = n => String(n).padStart(2, '0');
const hm = t => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const hms = t => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
const fmtDay = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fmtDayShort = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fmtDateTime = t => isFinite(t) ? `${fmtDay(t)} ${hms(t)}` : '';

function formatDuration(ms) {
    if (!(ms >= 0)) return '–';
    let s = Math.round(ms / 1000);
    const d = Math.floor(s / 86400); s -= d * 86400;
    const h = Math.floor(s / 3600); s -= h * 3600;
    const m = Math.floor(s / 60); s -= m * 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
