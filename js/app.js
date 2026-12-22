// =====================================================================
// Health Log Viewer: app shell (file loading, menus, extra inputs)
// =====================================================================

// The version in the footer (<p id="appVersion">) is the single source of truth
const APP_VERSION = document.getElementById('appVersion').textContent.trim();

let D = null;                       // the loaded log (see parseLog in data.js)

// ---------------------------------------------------------------------
// Loading a log
// ---------------------------------------------------------------------
async function openLog(file) {
    if (!file) return;
    const overlay = $('loading'), bar = $('loadBar'), label = $('loadLabel');
    $('dropErr').classList.add('hidden');
    label.textContent = `Reading ${file.name}…`;
    bar.style.width = '0%';
    overlay.classList.remove('hidden');
    const t0 = performance.now();
    try {
        const log = await parseLog(file, f => { bar.style.width = Math.round(f * 100) + '%'; });
        label.textContent = 'Analyzing…';
        await new Promise(r => setTimeout(r, 0));
        D = log;
        D.loadMs = performance.now() - t0;
        scope = null;
        scopeHistory = [];
        checkLevel = 'off';
        baselineExtra = {};
        baselineFiles = [];
        fenceCache = new Map();
        Object.keys(subPlotted).forEach(k => delete subPlotted[k]);
        plot.cols = [];
        plot.xCol = plot.yCol = null;
        gpsView.framed = false;
        gpsView.saved = null;
        gpsView.cursor = null;
        recompute();
        $('tbFile').textContent = `${file.name} · ${D.n.toLocaleString()} rows · ${D.headers.length} columns`;
        $('tabGps').classList.toggle('hidden', !D.gps);
        go('#/overview');
    } catch (e) {
        console.error(e);
        if (!D) {
            const err = $('dropErr');
            err.textContent = 'Could not read that file: ' + (e.message || e);
            err.classList.remove('hidden');
        } else {
            toast('Could not read that file: ' + (e.message || e));
        }
    } finally {
        overlay.classList.add('hidden');
    }
}

// ---------------------------------------------------------------------
// BK Precision power-supply log: adds "BK Power / Voltage / Current" channels
// ---------------------------------------------------------------------
function parsePowerLog(text) {
    const parsed = [];
    let dayOffset = 0, prevTod = null;
    for (const line of text.split('\n')) {
        // Lines like: (13:12:48.661),[0.5575747],OUTPUT,=,12.002,V,1.237,A
        const m = line.match(/\((\d+):(\d+):(\d+\.\d+)\),\[([^\]]+)\],OUTPUT,=,([^,]+),V,([^,]+),A/);
        if (!m) continue;
        const h = +m[1], mi = +m[2], s = parseFloat(m[3]);
        const tod = (h * 3600 + mi * 60 + s) * 1000;
        if (prevTod !== null && tod < prevTod - 3600e3) dayOffset++;   // midnight rollover
        prevTod = tod;
        parsed.push({ h, mi, s, dayOffset, v: parseFloat(m[5]), a: parseFloat(m[6]) });
    }
    return parsed;
}

function addPowerLog(file) {
    const reader = new FileReader();
    reader.onload = () => {
        const pts = parsePowerLog(reader.result);
        if (!pts.length) { toast('No BK Precision readings found in that file.'); return; }
        // The supply log only records time of day: anchor it to the health log's first date
        const base = new Date(D.tl.segments[0].start);
        const xs = [], vs = [], as = [], ws = [], seg = [];
        pts.forEach(p => {
            const t = new Date(base.getFullYear(), base.getMonth(), base.getDate() + p.dayOffset, p.h, p.mi,
                               Math.floor(p.s), Math.round((p.s % 1) * 1000)).getTime();
            const x = toVirtual(t, false);
            if (x == null) return;
            xs.push(x); vs.push(p.v); as.push(p.a); ws.push(p.v * p.a); seg.push(segAtVirtual(x));
        });
        if (!xs.length) { toast('The BK Precision log doesn\'t overlap the health log\'s sessions.'); return; }
        const order = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b]);
        const mk = (name, arr, unit) => {
            D.ext[name] = {
                x: Float64Array.from(order, i => xs[i]), y: Float32Array.from(order, i => arr[i]), seg: Int32Array.from(order, i => seg[i]),
                info: { name, kind: 'number', numeric: true, plottable: true, discrete: false, laneable: false, hidden: null,
                        constant: false, distinct: Infinity, unit }
            };
        };
        mk('BK Power (W)', ws, { key: 'w', label: 'Power', symbol: 'W' });
        mk('BK Voltage (V)', vs, { key: 'v', label: 'Voltage', symbol: 'V' });
        mk('BK Current (A)', as, { key: 'a', label: 'Current', symbol: 'A' });
        let power = D.subs.find(s => s.id === 'power');
        if (!power) { power = { ...SUBSYSTEMS.find(s => s.id === 'power'), cols: [] }; D.subs.splice(D.subs.length - 1, 0, power); }
        ['BK Power (W)', 'BK Voltage (V)', 'BK Current (A)'].forEach(c => { if (!power.cols.includes(c)) power.cols.push(c); });
        delete subPlotted.power;
        statsCache = new Map();
        toast(`Added ${xs.length.toLocaleString()} BK Precision readings (${pts.length - xs.length} outside the sessions skipped). They're in Power and Custom plot.`);
        route();
    };
    reader.readAsText(file);
}

// ---------------------------------------------------------------------
// Older logs as the long-term baseline for checks
// ---------------------------------------------------------------------
async function addBaselineLogs(files) {
    for (const f of files) {
        try {
            const other = await parseLog(f);
            let used = 0;
            D.headers.forEach(h => {
                const info = D.info[h], o = other.info[h];
                if (!info.numeric || !o || !o.numeric) return;
                let arr = o.store.arr;
                if (info.zeroIsMissing) arr = arr.filter(x => x !== 0);
                const prev = baselineExtra[h];
                const merged = new Float32Array((prev ? prev.length : 0) + arr.length);
                if (prev) merged.set(prev);
                merged.set(arr, prev ? prev.length : 0);
                baselineExtra[h] = merged;
                used++;
            });
            baselineFiles.push({ name: f.name, rows: other.n, cols: used });
        } catch (e) {
            toast(`Could not read ${f.name}: ${e.message || e}`);
        }
    }
    fenceCache = new Map();
    recompute();
    route();
    toast(`Checks now compare with ${baselineFiles.length} older log${baselineFiles.length === 1 ? '' : 's'}. Pick a check level on the overview.`);
}

// ---------------------------------------------------------------------
// CSV of the current time range: the original lines, re-read from the file so nothing changes
// ---------------------------------------------------------------------
function downloadRangeCsv() {
    const { i0, i1 } = scopeRows(scope);
    const parts = [];
    let row = -1;
    Papa.parse(D.file, {
        header: false, skipEmptyLines: 'greedy', delimitersToGuess: [',', '\t', '|', ';'], chunkSize: 2 * 1024 * 1024,
        chunk: res => {
            const keep = [];
            res.data.forEach(r => {
                if (row === -1 || (row >= i0 && row <= i1)) keep.push(r);
                row++;
            });
            if (keep.length) parts.push(Papa.unparse(keep, { newline: '\r\n' }) + '\r\n');
        },
        complete: () => {
            const base = D.fileName.replace(/\.[^.]*$/, '');
            downloadBlob(new Blob(parts, { type: 'text/csv' }), scope ? `${base}_range.csv` : `${base}_copy.csv`);
            toast(`Saved ${(i1 - i0 + 1).toLocaleString()} rows.`);
        }
    });
}

// ---------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------
let toastTimer;
function toast(msg) {
    let t = document.querySelector('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
    t.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 4500);
}

function wireMenu(btnId, listId, onPick) {
    const btn = $(btnId), list = $(listId);
    if (!btn || !list) return;
    btn.onclick = e => {
        e.stopPropagation();
        document.querySelectorAll('.menu-list').forEach(m => { if (m !== list) m.classList.add('hidden'); });
        list.classList.toggle('hidden');
    };
    list.onclick = e => {
        const b = e.target.closest('button');
        if (!b || b.disabled) return;
        list.classList.add('hidden');
        onPick(b);
    };
}
document.addEventListener('click', () => document.querySelectorAll('.menu-list').forEach(m => m.classList.add('hidden')));

// ---------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------
$('fileInput').onchange = e => { openLog(e.target.files[0]); e.target.value = ''; };
$('tbOpen').onclick = () => $('fileInput').click();
$('baselineInput').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) addBaselineLogs(f); };
$('bkInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) addPowerLog(f); };

wireMenu('tbMenuBtn', 'tbMenu', b => {
    const act = b.dataset.act;
    if (act === 'baseline') $('baselineInput').click();
    if (act === 'bk') $('bkInput').click();
    if (act === 'csv') downloadRangeCsv();
    if (act === 'kml' || act === 'gpx') { if (D.gps) exportGps(act); else toast('This log has no GPS columns.'); }
    if (act === 'print') window.print();
});

// Drop a file anywhere
let dragDepth = 0, cover = null;
window.addEventListener('dragenter', e => {
    e.preventDefault();
    if (++dragDepth === 1) {
        $('dropZone').classList.add('over');
        if (D) {
            cover = document.createElement('div');
            cover.className = 'dragcover';
            cover.textContent = 'Drop to open this log';
            document.body.appendChild(cover);
        }
    }
});
window.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) { dragDepth = 0; if (cover) cover.remove(); cover = null; $('dropZone').classList.remove('over'); }
});
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
    e.preventDefault();
    dragDepth = 0;
    if (cover) cover.remove();
    cover = null;
    $('dropZone').classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) openLog(f);
});

window.addEventListener('hashchange', route);
document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && D && location.hash.startsWith('#/s/')) go('#/overview');
});

// Re-draw figures when the window size changes, and at paper width when printing
let resizeTimer;
window.addEventListener('resize', () => {
    if (!D || location.hash.startsWith('#/gps')) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => figures.forEach(f => f.render()), 200);
});
window.addEventListener('beforeprint', () => figures.forEach(f => { f.charts.forEach(c => c.resize()); f.drawLanes(); }));
window.addEventListener('afterprint', () => figures.forEach(f => { f.charts.forEach(c => c.resize()); f.drawLanes(); }));

route();
