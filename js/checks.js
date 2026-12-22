// =====================================================================
// Health Log Viewer: checks (off unless the user picks a level)
//
// Nothing is flagged by default. A check level looks for:
//   - fault states the unit reported (a fault-named column in a non-OK state)
//   - statistical outliers: readings outside Q1 − k·IQR … Q3 + k·IQR of the whole log (plus any older
//     logs added for comparison). Only channels with many distinct values and some spread are checked.
//   - (Moderate / Extreme) overrides switched on, and a time range whose median is far from the log's
// The first minutes after each power-on (warm-up) are ignored at every level.
// =====================================================================

const CHECK_LEVELS = {
    off:      null,
    low:      { id: 'low',      label: 'Low',      k: 4.5, warmup: 5 * 60e3, overrides: false, shift: false },
    moderate: { id: 'moderate', label: 'Moderate', k: 3,   warmup: 3 * 60e3, overrides: true,  shift: true },
    extreme:  { id: 'extreme',  label: 'Extreme',  k: 1.5, warmup: 1 * 60e3, overrides: true,  shift: true }
};
const SEV_RANK = { none: -1, info: 0, ok: 0, warn: 1, flag: 2 };
const MAX_MARKED = 2000;            // outlier rows kept per channel for drawing

let checkLevel = 'off';
let baselineExtra = {};             // column -> Float32Array of values from older logs
let baselineFiles = [];
let fenceCache = new Map();         // level|col -> { lo, hi, med, spread } from the whole log

function worstSev(list) {
    let w = 'ok';
    for (const s of list) if (SEV_RANK[s] > SEV_RANK[w]) w = s;
    return w;
}

function levelDescription(lv) {
    if (!lv) return 'Checks are off: nothing is flagged.';
    return `${lv.label}: readings outside Q1 − ${lv.k}×IQR … Q3 + ${lv.k}×IQR of the whole log` +
        (baselineFiles.length ? ` and ${baselineFiles.length} older log${baselineFiles.length > 1 ? 's' : ''}` : '') +
        `, plus fault states the unit reported${lv.overrides ? ' and overrides switched on' : ''}. ` +
        `The first ${lv.warmup / 60000} min after each power-on ${lv.warmup > 60000 ? 'are' : 'is'} ignored.`;
}

// A channel gets outlier checks if it is a varying number with many distinct values
function outlierCandidate(col) {
    const info = D.info[col];
    return info && info.numeric && !info.hidden && info.distinct === Infinity && !(D.gps && D.gps.masked.has(col));
}

function fencesFor(col, lv) {
    const key = lv.id + '|' + col;
    if (fenceCache.has(key)) return fenceCache.get(key);
    const v = values(col), n = D.n;
    const step = Math.max(1, Math.floor(n / 60000));
    const sample = [];
    for (let i = 0; i < n; i += step) {
        const x = v[i];
        if (x === x && !(sinceSessionStart(i) < lv.warmup)) sample.push(x);
    }
    const extra = baselineExtra[col];
    if (extra) {
        const st = Math.max(1, Math.floor(extra.length / 60000));
        for (let i = 0; i < extra.length; i += st) if (extra[i] === extra[i]) sample.push(extra[i]);
    }
    let out = null;
    if (sample.length >= 20) {
        const s = Float64Array.from(sample).sort();
        const q1 = quantile(s, 0.25), q3 = quantile(s, 0.75), iqr = q3 - q1;
        // Channels that sit at one value most of the time (IQR = 0) aren't checked
        if (iqr > 0) {
            out = { lo: q1 - lv.k * iqr, hi: q3 + lv.k * iqr, med: quantile(s, 0.5),
                    spread: quantile(s, 0.95) - quantile(s, 0.05) };
        }
    }
    fenceCache.set(key, out);
    return out;
}

// Runs the checks for the current scope. Returns findings and per-column / per-session results.
function runChecks(rows) {
    const lv = CHECK_LEVELS[checkLevel];
    const result = { level: lv, findings: [], byCol: {}, sessStatus: D.tl.segments.map(() => 'ok') };
    if (!lv) return result;
    const { i0, i1 } = rows;
    const warm = i => sinceSessionStart(i) < lv.warmup;
    const add = (col, sev, msg, rowList, count) => {
        const f = { col, sev, msg, rows: rowList, count: count ?? rowList.length };
        result.findings.push(f);
        (result.byCol[col] || (result.byCol[col] = { findings: [], outliers: null })).findings.push(f);
        const touched = new Set();
        rowList.forEach(i => { const k = D.tl.segOf[i]; if (k >= 0) touched.add(k); });
        touched.forEach(k => { if (SEV_RANK[sev] > SEV_RANK[result.sessStatus[k]]) result.sessStatus[k] = sev; });
        return f;
    };

    D.headers.forEach(col => {
        const info = D.info[col];
        if (col === D.timeCol || !info.plottable || info.hidden) return;
        const v = values(col);

        // Fault states reported by the unit
        if (info.discrete && FAULT_NAME.test(col)) {
            const bad = new Set(info.states.map((s, k) => OK_VALUE.test(s) ? -1 : k).filter(k => k >= 0));
            if (bad.size) {
                const hit = [];
                let count = 0;
                const seen = new Set();
                for (let i = i0; i <= i1; i++) {
                    const x = v[i];
                    if (x === x && bad.has(x) && !warm(i)) {
                        count++;
                        seen.add(info.states[x]);
                        if (hit.length < MAX_MARKED) hit.push(i);
                    }
                }
                if (count) add(col, 'flag', `${col} reported ${[...seen].join(', ')} (${count.toLocaleString()} sample${count > 1 ? 's' : ''})`, hit, count);
            }
            return;
        }
        // Overrides switched on
        if (lv.overrides && info.kind === 'boolean' && OVERRIDE_NAME.test(col)) {
            const hit = [];
            let count = 0;
            for (let i = i0; i <= i1; i++) if (v[i] === 1 && !warm(i)) { count++; if (hit.length < MAX_MARKED) hit.push(i); }
            if (count) add(col, 'warn', `${col} is switched on (${count.toLocaleString()} sample${count > 1 ? 's' : ''})`, hit.slice(0, 1), count);
            return;
        }
        // Statistical outliers against the whole log
        if (!outlierCandidate(col)) return;
        const fence = fencesFor(col, lv);
        if (!fence) return;
        const hit = [];
        let count = 0, worst = -1, worstDev = -1;
        for (let i = i0; i <= i1; i++) {
            const x = v[i];
            if (x !== x || warm(i)) continue;
            if (x < fence.lo || x > fence.hi) {
                count++;
                if (hit.length < MAX_MARKED) hit.push(i);
                const dev = Math.abs(x - fence.med);
                if (dev > worstDev) { worstDev = dev; worst = i; }
            }
        }
        if (count) {
            const f = add(col, 'warn',
                `${col}: ${count.toLocaleString()} outlier${count > 1 ? 's' : ''} (worst ${fmt(v[worst])}${sym(col)}; ` +
                `normal ${fmt(fence.lo)} – ${fmt(fence.hi)}${sym(col)})`, hit, count);
            f.worst = worst;
            result.byCol[col].outliers = hit;
        }
        // A filtered range (or a comparison with older logs) running unusually high or low
        if (lv.shift && (scope || baselineFiles.length) && fence.spread > 0) {
            const st = columnStats(col, i0, i1, warm);
            if (st && st.n > 10 && Math.abs(st.med - fence.med) > 0.3 * fence.spread) {
                add(col, 'warn', `${col} median ${fmt(st.med)}${sym(col)} vs ${fmt(fence.med)}${sym(col)} ` +
                    `for the whole log (${st.med > fence.med ? 'higher' : 'lower'} than usual)`, []);
            }
        }
    });
    result.findings.sort((a, b) => SEV_RANK[b.sev] - SEV_RANK[a.sev] || b.count - a.count);
    return result;
}
