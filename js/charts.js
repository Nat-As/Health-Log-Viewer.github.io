// =====================================================================
// Health Log Viewer: figures
//
// A figure is a titled, self-explaining chart block: stacked panels that share the (collapsed) time
// axis, one panel per unit, plus state lanes underneath. Every figure can be copied to the
// clipboard or downloaded as a PNG with its title, legend, caption and the app version on it, so it
// can be pasted straight into an email or a document. Series differ by dash pattern and marker as
// well as colour, so printouts stay readable in black and white. Red is reserved for problems and
// known tolerances (dashed limit lines); health findings are shaded bands once the user has opened
// the Health tab.
// =====================================================================

const SERIES = [
    { color: '#111111', dash: [],          point: 'circle' },
    { color: '#1D5FB0', dash: [6, 3],      point: 'rect' },
    { color: '#D97706', dash: [8, 3, 2, 3], point: 'triangle' },
    { color: '#0F8A70', dash: [2, 3],      point: 'rectRot' },
    { color: '#8B4FB8', dash: [12, 4],     point: 'crossRot' },
    { color: '#6E7F00', dash: [4, 2],      point: 'star' }
];
const RED = '#B91C1C';
const STATE_FILLS = ['#E4E4E7', '#3F3F46', '#A1A1AA', '#111111', '#D4D4D8', '#71717A', '#52525B', '#F4F4F5'];
const Y_W = 66;                     // fixed y-axis width so panels and lanes line up
const DPR = Math.max(2, window.devicePixelRatio || 1);
const APP_URL = 'github.com/Nat-As/Health-Log-Viewer.github.io';

let figures = [];                   // figures on the current page (destroyed on navigation)

function destroyFigures() {
    figures.forEach(f => f.destroy());
    figures = [];
}

// ---------------------------------------------------------------------
// Time axis helpers (collapsed idle gaps)
// ---------------------------------------------------------------------
const TIME_STEPS = [1e3, 2e3, 5e3, 1e4, 15e3, 3e4, 6e4, 12e4, 3e5, 6e5, 9e5, 18e5, 36e5, 72e5,
                    108e5, 216e5, 432e5, 864e5, 1728e5, 6048e5];

function ceilToStep(t, step) {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    if (step >= 864e5) {
        if (d.getTime() < t) d.setDate(d.getDate() + 1);
        return d.getTime();
    }
    const sod = d.getTime();
    return sod + Math.ceil((t - sod) / step) * step;
}

function niceTimeTicks(min, max, width) {
    const segs = D.tl.segments;
    let total = 0;
    const pieces = [];
    for (let k = segAtVirtual(min); k < segs.length; k++) {
        const s = segs[k];
        if (s.vStart > max) break;
        const a = Math.max(s.vStart, min), b = Math.min(s.vEnd, max);
        if (b < a) continue;
        pieces.push({ s, a, b });
        total += b - a;
    }
    if (total <= 0) total = max - min;
    const target = Math.max(2, Math.floor(width / 95));
    const step = TIME_STEPS.find(st => total / st <= target) || Math.ceil(total / target / 864e5) * 864e5;
    const px = width / (max - min || 1), placed = [];
    const tryPlace = v => {
        if (v < min || v > max) return;
        for (const p of placed) if (Math.abs(p - v) * px < 80) return;
        placed.push(v);
    };
    pieces.forEach(p => { if (p.s !== segs[0] && p.a === p.s.vStart) tryPlace(p.a); });
    for (const p of pieces) {
        const t0 = p.s.start + (p.a - p.s.vStart), t1 = p.s.start + (p.b - p.s.vStart);
        let count = 0;
        for (let t = ceilToStep(t0, step); t <= t1 && count < 200; t += step, count++) tryPlace(p.s.vStart + (t - p.s.start));
        if (placed.length > target * 3) break;
    }
    if (placed.length < 2 && pieces.length) tryPlace(pieces[0].a);
    placed.sort((a, b) => a - b);
    return { ticks: placed.map(v => ({ value: v })), step };
}

function timeTickLabel(v, index, ticks, step) {
    const t = toReal(v);
    if (!isFinite(t)) return '';
    const prev = index > 0 ? toReal(ticks[index - 1].value) : NaN;
    const newDay = !isFinite(prev) || new Date(prev).toDateString() !== new Date(t).toDateString();
    const time = step < 6e4 ? hms(t) : hm(t);
    if (step >= 864e5) return fmtDayShort(t);
    return newDay ? [time, fmtDayShort(t)] : time;
}

// Min / max per pixel bucket, with breaks (null) between sessions and at missing values
function decimateRows(col, i0, i1, buckets) {
    const v = values(col), xv = D.tl.virtual, segOf = D.tl.segOf, out = [];
    if (i1 < i0) return out;
    const n = i1 - i0 + 1;
    let pk = -1, gap = false;
    if (n <= buckets * 2) {
        for (let i = i0; i <= i1; i++) {
            const k = segOf[i];
            if (k < 0) continue;
            const y = v[i];
            if (pk >= 0 && k !== pk) out.push({ x: xv[i] - 1, y: null });
            pk = k;
            out.push({ x: xv[i], y: y === y ? y : null });
        }
        return out;
    }
    const x0 = xv[i0] === xv[i0] ? xv[i0] : D.tl.search[i0], x1 = D.tl.search[i1];
    const w = (x1 - x0) / buckets || 1;
    let b = -1, mn = Infinity, mx = -Infinity, imn = -1, imx = -1, bx = 0;
    const flush = () => {
        if (imn < 0) { if (b >= 0 && gap) out.push({ x: bx, y: null }); return; }
        if (imn < imx) out.push({ x: xv[imn], y: mn }, { x: xv[imx], y: mx });
        else if (imn > imx) out.push({ x: xv[imx], y: mx }, { x: xv[imn], y: mn });
        else out.push({ x: xv[imn], y: mn });
    };
    for (let i = i0; i <= i1; i++) {
        const k = segOf[i];
        if (k < 0) continue;
        const bb = Math.min(buckets - 1, Math.floor((xv[i] - x0) / w));
        if (bb !== b || k !== pk) {
            flush();
            if (pk >= 0 && k !== pk) out.push({ x: xv[i] - 1, y: null });
            b = bb; pk = k; mn = Infinity; mx = -Infinity; imn = imx = -1; gap = false; bx = xv[i];
        }
        const y = v[i];
        if (y !== y) { gap = true; continue; }
        if (y < mn) { mn = y; imn = i; }
        if (y > mx) { mx = y; imx = i; }
    }
    flush();
    return out;
}

// External series (e.g. a bench power-supply log) already mapped onto the virtual axis
function decimateExt(ext, vMin, vMax, buckets) {
    const x = ext.x, y = ext.y, seg = ext.seg, out = [];
    let lo = 0, hi = x.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (x[m] < vMin) lo = m + 1; else hi = m; }
    const w = (vMax - vMin) / buckets || 1;
    let b = -1, pk = -1, mn, mx, xmn, xmx;
    const flush = () => {
        if (b < 0) return;
        if (xmn < xmx) out.push({ x: xmn, y: mn }, { x: xmx, y: mx });
        else if (xmn > xmx) out.push({ x: xmx, y: mx }, { x: xmn, y: mn });
        else out.push({ x: xmn, y: mn });
    };
    for (let i = lo; i < x.length && x[i] <= vMax; i++) {
        const bb = Math.floor((x[i] - vMin) / w);
        if (bb !== b || seg[i] !== pk) {
            flush();
            if (pk >= 0 && seg[i] !== pk) out.push({ x: x[i] - 1, y: null });
            b = bb; pk = seg[i]; mn = mx = y[i]; xmn = xmx = x[i];
            continue;
        }
        if (y[i] < mn) { mn = y[i]; xmn = x[i]; }
        if (y[i] > mx) { mx = y[i]; xmx = x[i]; }
    }
    flush();
    return out;
}

// ---------------------------------------------------------------------
// Chart.js plugins
// ---------------------------------------------------------------------
const whiteBg = {
    id: 'whiteBg',
    beforeDraw(c) {
        const g = c.ctx;
        g.save();
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.restore();
    }
};

const overlays = {
    id: 'overlays',
    beforeDatasetsDraw(c) {
        const { ctx: g, chartArea: a, scales: { x, y } } = c;
        if (!a || !x) return;
        g.save();
        g.beginPath();
        g.rect(a.left, a.top, a.right - a.left, a.bottom - a.top);
        g.clip();
        if (c.$band && y) {
            const y0 = y.getPixelForValue(c.$band[1]), y1 = y.getPixelForValue(c.$band[0]);
            g.fillStyle = 'rgba(17,17,17,0.07)';
            g.fillRect(a.left, y0, a.right - a.left, y1 - y0);
        }
        if (c.$marks) {
            g.font = '600 10px -apple-system, "Segoe UI", Roboto, sans-serif';
            g.textAlign = 'center';
            let lastN = null, lastX = -Infinity;
            c.$marks.forEach(m => {
                if (!(m.v1 >= x.min && m.v0 <= x.max)) return;
                const x0 = Math.max(a.left, x.getPixelForValue(m.v0)), x1 = Math.min(a.right, x.getPixelForValue(m.v1));
                g.fillStyle = m.tier === 'problem' ? 'rgba(185,28,28,0.13)' : 'rgba(180,83,9,0.12)';
                g.fillRect(x0, a.top, Math.max(2, x1 - x0), a.bottom - a.top);
                if (m.n !== lastN || x0 - lastX > 24) {
                    g.fillStyle = m.tier === 'problem' ? RED : '#B45309';
                    g.fillText(String(m.n), Math.max(a.left + 6, Math.min(a.right - 6, (x0 + x1) / 2)), a.bottom - 4);
                    lastN = m.n;
                    lastX = x0;
                }
            });
        }
        if (c.$timeAxis) {
            const segs = D.tl.segments;
            g.setLineDash([3, 3]);
            g.strokeStyle = '#A1A1AA';
            g.fillStyle = '#71717A';
            g.font = '10px -apple-system, "Segoe UI", Roboto, sans-serif';
            g.textAlign = 'center';
            let lastLabel = -Infinity;
            for (let k = Math.max(0, segAtVirtual(x.min) - 1); k < segs.length - 1; k++) {
                const v0 = segs[k].vEnd, v1 = segs[k + 1].vStart;
                if (v0 > x.max) break;
                if (v1 < x.min) continue;
                const px = x.getPixelForValue((v0 + v1) / 2);
                g.beginPath();
                g.moveTo(px, a.top);
                g.lineTo(px, a.bottom);
                g.stroke();
                if (c.$gapLabels && px - lastLabel > 46) {
                    g.fillText('off ' + formatDuration(segs[k + 1].start - segs[k].end), px, a.top + 10);
                    lastLabel = px;
                }
            }
        }
        g.restore();
    },
    afterDatasetsDraw(c) {
        const { ctx: g, chartArea: a, scales: { x, y } } = c;
        if (c.$limits && a && y) {
            g.save();
            g.strokeStyle = RED;
            g.fillStyle = RED;
            g.lineWidth = 1.2;
            g.setLineDash([6, 4]);
            g.font = '10px -apple-system, "Segoe UI", Roboto, sans-serif';
            g.textAlign = 'right';
            c.$limits.forEach(l => [l.lo, l.hi].forEach(v => {
                if (v < y.min || v > y.max) return;
                const py = y.getPixelForValue(v);
                g.beginPath();
                g.moveTo(a.left, py);
                g.lineTo(a.right, py);
                g.stroke();
                g.fillText(`${l.col} ${v > l.lo ? 'max' : 'min'} ${fmt(v)} °C`, a.right - 4, py - 3);
            }));
            g.restore();
        }
        if (c.$cursor == null || !a || !x) return;
        const px = x.getPixelForValue(c.$cursor);
        if (px < a.left || px > a.right) return;
        g.save();
        g.strokeStyle = RED;
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(px, a.top);
        g.lineTo(px, a.bottom);
        g.stroke();
        g.restore();
    }
};

// ---------------------------------------------------------------------
// Lanes: one horizontal band per state column, coloured by state
// ---------------------------------------------------------------------
function laneSpec(col) {
    const info = infoOf(col);
    if (info.discrete) return { col, states: info.states, index: x => x };
    const vals = Array.from(info.store.uniq).sort((a, b) => a - b);
    const pos = new Map(vals.map((v, k) => [v, k]));
    return { col, states: vals.map(v => fmt(v) + sym(col)), index: x => pos.get(x) };
}

function laneFill(spec, k) {
    const info = infoOf(spec.col);
    if (FAULT_NAME.test(spec.col) && !OK_VALUE.test(spec.states[k])) return RED;
    if (info.kind === 'boolean' || spec.states.length === 2) return k === 0 ? '#E4E4E7' : '#111111';
    return STATE_FILLS[k % STATE_FILLS.length];
}

// ---------------------------------------------------------------------
// Figure
// ---------------------------------------------------------------------
class Figure {
    // opts: { title, subtitle?, cols, lanes?, mode: 'time'|'xy', xCol?, yCol?, caption?,
    //         copyable (default true), onCursor?(v), compact? }
    constructor(parent, opts) {
        this.opts = opts;
        this.charts = [];
        this.cursor = null;
        this.el = document.createElement('figure');
        this.el.className = 'fig';
        parent.appendChild(this.el);
        figures.push(this);
        this.render();
    }

    destroy() {
        this.charts.forEach(c => c.destroy());
        this.charts = [];
        this.el.remove();
    }

    render() {
        this.charts.forEach(c => c.destroy());
        this.charts = [];
        const o = this.opts;
        this.rows = scopeRows(scope);
        this.el.innerHTML = `
            <div class="fig-head">
                <div class="fig-titles"><div class="fig-title"></div><div class="fig-sub"></div></div>
                ${o.copyable === false ? '' : `<div class="fig-tools noprint">
                    <button class="btn sm fig-copy" title="Copy a titled PNG to paste into an email or document">Copy image</button>
                    <button class="btn ghost sm fig-dl" title="Download as PNG">PNG</button></div>`}
            </div>
            <div class="fig-legend"></div>
            <div class="fig-panels"></div>
            <canvas class="fig-lanes"></canvas>
            <figcaption class="fig-cap"></figcaption>`;
        this.el.querySelector('.fig-title').textContent = o.title || '';
        const copy = this.el.querySelector('.fig-copy');
        if (copy) {
            copy.onclick = () => copyCanvas(this.compose(), this.fileStem());
            this.el.querySelector('.fig-dl').onclick = () => downloadCanvas(this.compose(), this.fileStem());
        }
        this.panelsEl = this.el.querySelector('.fig-panels');
        this.lanesEl = this.el.querySelector('.fig-lanes');
        this.legend = [];
        this.captions = [];
        if (o.mode === 'xy') this.renderXY();
        else this.renderTime();
        this.el.querySelector('.fig-sub').textContent = o.subtitle || this.subtitle;
        this.renderLegend();
        const cap = [o.caption, ...this.captions].filter(Boolean);
        this.el.querySelector('.fig-cap').textContent = cap.join(' ');
        this.el.querySelector('.fig-cap').style.display = cap.length ? '' : 'none';
    }

    fileStem() {
        const base = D.fileName.replace(/\.[^.]*$/, '');
        return `${base}-${(this.opts.title || 'figure').replace(/^Figure \d+\.\s*/, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()}`;
    }

    width() {
        return this.panelsEl.clientWidth || this.el.clientWidth || 900;
    }

    // ----- time series -----
    renderTime() {
        const o = this.opts, { i0, i1, vMin, vMax } = this.rows;
        const cols = (o.cols || []).filter(c => infoOf(c) && (infoOf(c).numeric));
        const lanes = (o.lanes || []).filter(c => infoOf(c));
        const groups = new Map();
        cols.forEach(c => {
            const u = infoOf(c).unit, k = u ? u.key : 'col:' + c;
            if (!groups.has(k)) groups.set(k, { unit: u, cols: [] });
            groups.get(k).cols.push(c);
        });
        const W = this.width();
        let slot = 0, samples = 0;
        const groupList = [...groups.values()];
        const showBand = !!scope;
        const limits = D.limits || (D.limits = knownLimits());
        const fm = figureMarks([...cols, ...lanes]);
        this.markItems = fm ? fm.items : [];
        this.limitsShown = [];
        groupList.forEach((g, gi) => {
            const div = document.createElement('div');
            div.className = 'panel' + (o.compact || groupList.length > 2 ? ' short' : '');
            const cv = document.createElement('canvas');
            div.appendChild(cv);
            this.panelsEl.appendChild(div);
            const datasets = [];
            g.cols.forEach(c => {
                const s = SERIES[slot++ % SERIES.length];
                const ext = D.ext[c];
                const data = ext ? decimateExt(ext, vMin, vMax, Math.round(W * 1.2)) : decimateRows(c, i0, i1, Math.round(W * 1.2));
                samples += ext ? data.length : 0;
                const step = Math.max(1, Math.ceil(data.length / Math.max(4, W / 70)));
                // Dashes turn noisy data into a smudge: dense series are solid and told apart by marker
                const dash = data.length > W * 0.5 ? [] : s.dash;
                this.legend.push({ label: c, ...s, dash });
                datasets.push({
                    label: c, data, parsing: false, normalized: true, spanGaps: false, tension: 0,
                    borderColor: s.color, backgroundColor: s.color, borderWidth: 1.6, borderDash: dash,
                    pointStyle: s.point, pointBorderWidth: 1.2, pointBackgroundColor: '#fff',
                    pointRadius: ctx => (ctx.dataIndex % step === Math.floor(step / 2) ? 3.2 : 0), pointHoverRadius: 4
                });
            });
            const title = g.unit ? unitLabel(g.unit) : g.cols[0];
            const chart = new Chart(cv, {
                type: 'line',
                data: { datasets },
                options: {
                    animation: false, maintainAspectRatio: false, devicePixelRatio: DPR,
                    interaction: { mode: 'nearest', axis: 'x', intersect: false },
                    plugins: {
                        legend: { display: false },
                        decimation: { enabled: false },
                        tooltip: {
                            callbacks: {
                                title: items => items.length ? fmtDateTime(toReal(items[0].parsed.x)) : '',
                                label: it => `${it.dataset.label}: ${fmt(it.parsed.y)}${sym(it.dataset.label)}`
                            }
                        }
                    },
                    scales: {
                        x: {
                            type: 'linear', min: vMin, max: vMax,
                            grid: { color: '#F1F1F3' },
                            ticks: { color: '#3F3F46', maxRotation: 0, autoSkip: false,
                                     callback: function (v, i, t) { return timeTickLabel(v, i, t, this.$step); } },
                            afterBuildTicks: ax => { const r = niceTimeTicks(ax.min, ax.max, ax.width || W); ax.ticks = r.ticks; ax.$step = r.step; }
                        },
                        y: {
                            grid: { color: '#F1F1F3' },
                            ticks: { color: '#3F3F46', callback: v => fmt(v) },
                            title: { display: true, text: title, color: '#111', font: { weight: '600' } },
                            afterFit: sc => { sc.width = Y_W; }
                        }
                    }
                },
                plugins: [whiteBg, overlays]
            });
            chart.$timeAxis = true;
            chart.$gapLabels = gi === 0;
            const lims = limits.filter(l => g.cols.includes(l.col));
            if (lims.length) { chart.$limits = lims; lims.forEach(l => { if (!this.limitsShown.includes(l)) this.limitsShown.push(l); }); }
            if (fm && fm.bands.length) chart.$marks = fm.bands;
            if (g.cols.length === 1 && showBand && !D.ext[g.cols[0]]) {
                const st = columnStats(g.cols[0], 0, D.n - 1);
                if (st && st.p95 > st.p05) { chart.$band = [st.p05, st.p95]; this.hasBand = true; }
            }
            chart.update('none');
            this.wirePanel(div, chart);
            this.charts.push(chart);
        });
        this.laneSpecs = lanes.map(laneSpec);
        this.drawLanes();
        if (this.laneSpecs.length) this.wireLanes();
        if (!groupList.length && !lanes.length) {
            this.panelsEl.innerHTML = '<p class="empty-note">Nothing to plot: pick one or more channels.</p>';
        }

        // Subtitle and caption
        const units = [...new Set(groupList.map(g => g.unit ? unitLabel(g.unit) : null).filter(Boolean))];
        const n = Math.max(0, i1 - i0 + 1);
        this.subtitle = [units.join(', '), scopeText(), `${n.toLocaleString()} samples`].filter(Boolean).join(' · ');
        const gapCols = [...cols, ...lanes].filter(c => infoOf(c).maskWhy && infoOf(c).maskWhy.length);
        if (gapCols.length) this.captions.push(`Gaps where a channel isn't reporting (${[...new Set(gapCols.flatMap(c => infoOf(c).maskWhy))].join('; ')}).`);
        const counters = cols.filter(c => infoOf(c).counter);
        if (counters.length) this.captions.push(`${counters.join(', ')} drawn without brief one-sample glitches.`);
        if (D.tl.segments.length > 1) this.captions.push(`Idle time between sessions is collapsed (${groupList.length ? 'dashed lines' : 'white gaps'}).`);
        if (this.limitsShown.length) this.captions.push(`Red dashed lines: known tolerance (${this.limitsShown.map(l => `${l.col} ${l.label}`).join('; ')}), drawn when inside the axis range.`);
        if (this.hasBand) this.captions.push('Grey band: the whole log\'s typical range (5th–95th percentile).');
        if (this.markItems.length) this.captions.push('Health findings (shaded): ' + this.markItems.slice(0, 5).map(m => `${m.n}. ${m.text}`).join(' ') + (this.markItems.length > 5 ? ` …and ${this.markItems.length - 5} more on the Health tab.` : ''));
    }

    // ----- X–Y scatter -----
    renderXY() {
        const o = this.opts, { i0, i1 } = this.rows;
        const xs = values(o.xCol), ys = values(o.yCol), pts = [];
        const step = Math.max(1, Math.floor((i1 - i0 + 1) / 20000));
        for (let i = i0; i <= i1; i += step) {
            if (xs[i] === xs[i] && ys[i] === ys[i]) pts.push({ x: xs[i], y: ys[i] });
        }
        const div = document.createElement('div');
        div.className = 'panel tall';
        const cv = document.createElement('canvas');
        div.appendChild(cv);
        this.panelsEl.appendChild(div);
        const axisTitle = c => { const u = infoOf(c).unit; return u && u.symbol ? `${c} (${u.symbol})` : c; };
        const chart = new Chart(cv, {
            type: 'scatter',
            data: { datasets: [{ label: `${o.yCol} vs ${o.xCol}`, data: pts, parsing: false, pointRadius: 2,
                                 pointBackgroundColor: 'rgba(17,17,17,0.45)', pointBorderWidth: 0 }] },
            options: {
                animation: false, maintainAspectRatio: false, devicePixelRatio: DPR,
                plugins: { legend: { display: false }, tooltip: { callbacks: {
                    label: it => `${o.xCol}: ${fmt(it.parsed.x)}${sym(o.xCol)}, ${o.yCol}: ${fmt(it.parsed.y)}${sym(o.yCol)}` } } },
                scales: {
                    x: { title: { display: true, text: axisTitle(o.xCol), color: '#111', font: { weight: '600' } },
                         grid: { color: '#F1F1F3' }, ticks: { color: '#3F3F46', callback: v => fmt(v) } },
                    y: { title: { display: true, text: axisTitle(o.yCol), color: '#111', font: { weight: '600' } },
                         grid: { color: '#F1F1F3' }, ticks: { color: '#3F3F46', callback: v => fmt(v) },
                         afterFit: sc => { sc.width = Y_W; } }
                }
            },
            plugins: [whiteBg]
        });
        this.charts.push(chart);
        this.legend.push({ label: `${o.yCol} against ${o.xCol}`, color: '#111111', dash: null, point: 'circle' });
        this.subtitle = `${scopeText()} · ${pts.length.toLocaleString()} points` + (step > 1 ? ` (every ${step}th sample)` : '');
        this.laneSpecs = [];
        this.drawLanes();
    }

    // ----- lanes -----
    drawLanes() {
        const specs = this.laneSpecs || [];
        const cv = this.lanesEl, W = this.width(), LANE = 16, LBL = 17;
        const H = specs.length ? specs.length * (LANE + LBL) + 22 : 0;
        cv.style.display = H ? 'block' : 'none';   // CSS width 100%, height follows the aspect ratio
        cv.width = W * DPR;
        cv.height = H * DPR;
        this.laneGeom = null;
        if (!H) return;
        const g = cv.getContext('2d');
        g.scale(DPR, DPR);
        g.fillStyle = '#fff';
        g.fillRect(0, 0, W, H);
        const a = this.charts[0] && this.charts[0].chartArea ? this.charts[0].chartArea : { left: Y_W + 6, right: W - 12 };
        const { i0, i1, vMin, vMax } = this.rows;
        const X = v => a.left + (v - vMin) / (vMax - vMin || 1) * (a.right - a.left);
        this.laneGeom = { left: a.left, right: a.right, vMin, vMax, H };
        const xv = D.tl.virtual, segOf = D.tl.segOf, dt = D.tl.medianDt;
        const font = '-apple-system, "Segoe UI", Roboto, sans-serif';
        specs.forEach((spec, li) => {
            const v = values(spec.col), y = li * (LANE + LBL) + LBL;
            g.font = `600 11px ${font}`;
            g.fillStyle = '#111';
            g.textAlign = 'left';
            g.fillText(spec.col, a.left, y - 5);
            let lx = a.left + g.measureText(spec.col).width + 12;
            g.font = `11px ${font}`;
            spec.states.slice(0, 10).forEach((st, k) => {
                if (lx > a.right - 40) return;
                g.fillStyle = laneFill(spec, k);
                g.fillRect(lx, y - 13, 9, 9);
                g.strokeStyle = '#A1A1AA';
                g.lineWidth = 0.5;
                g.strokeRect(lx, y - 13, 9, 9);
                g.fillStyle = '#3F3F46';
                g.fillText(st, lx + 12, y - 5);
                lx += g.measureText(st).width + 24;
            });
            g.strokeStyle = '#E4E4E7';
            g.lineWidth = 1;
            g.strokeRect(a.left, y, a.right - a.left, LANE);
            // Runs of the same state, merged to at most one rectangle per pixel
            let cur = null, start = 0, end = 0, pk = -1;
            const paint = () => {
                if (cur == null) return;
                const k = spec.index(cur);
                if (k == null) return;
                g.fillStyle = laneFill(spec, k);
                const x0 = X(start), x1 = X(end);
                g.fillRect(x0, y + 1, Math.max(1, x1 - x0), LANE - 2);
            };
            for (let i = i0; i <= i1; i++) {
                const k = segOf[i];
                if (k < 0) continue;
                const val = v[i] === v[i] ? v[i] : null;
                if (k !== pk || val !== cur) {
                    paint();
                    cur = val;
                    start = xv[i];
                    pk = k;
                }
                end = Math.min(xv[i] + dt, D.tl.segments[k].vEnd + dt);
            }
            paint();
        });
        // Time labels under the lanes when there are no chart panels above them
        if (!this.charts.length && specs.length) {
            const { ticks, step } = niceTimeTicks(vMin, vMax, a.right - a.left);
            g.fillStyle = '#3F3F46';
            g.font = `10px ${font}`;
            g.textAlign = 'center';
            ticks.forEach((tk, i) => {
                const lab = timeTickLabel(tk.value, i, ticks, step);
                g.fillText(Array.isArray(lab) ? lab.join(' ') : lab, X(tk.value), H - 6);
            });
        }
        if (this.cursor != null && this.cursor >= vMin && this.cursor <= vMax) {
            g.strokeStyle = RED;
            g.lineWidth = 1.5;
            g.beginPath();
            g.moveTo(X(this.cursor), 0);
            g.lineTo(X(this.cursor), H - (this.charts.length ? 0 : 16));
            g.stroke();
        }
    }

    // ----- interaction -----
    setCursor(v, fromUser) {
        this.cursor = v;
        this.charts.forEach(c => { c.$cursor = v; c.draw(); });
        if (this.laneSpecs && this.laneSpecs.length) this.drawLanes();
        if (fromUser && this.opts.onCursor) this.opts.onCursor(v);
    }

    wirePanel(div, chart) {
        let x0 = null, sel = null;
        const xOf = e => e.clientX - div.getBoundingClientRect().left;
        div.addEventListener('mousedown', e => {
            const a = chart.chartArea, x = xOf(e);
            if (x < a.left || x > a.right || e.button !== 0) return;
            x0 = x;
            sel = document.createElement('div');
            sel.className = 'sel';
            sel.style.left = x + 'px';
            sel.style.width = '0px';
            div.appendChild(sel);
            const move = ev => {
                const xx = Math.max(a.left, Math.min(a.right, xOf(ev)));
                sel.style.left = Math.min(xx, x0) + 'px';
                sel.style.width = Math.abs(xx - x0) + 'px';
            };
            const up = ev => {
                window.removeEventListener('mousemove', move);
                window.removeEventListener('mouseup', up);
                const xx = Math.max(a.left, Math.min(a.right, xOf(ev)));
                const lo = Math.min(xx, x0), hi = Math.max(xx, x0);
                sel.remove();
                x0 = null;
                if (hi - lo < 6) {
                    if (this.opts.onCursor) this.setCursor(chart.scales.x.getValueForPixel(xx), true);
                    return;
                }
                setScope({ min: chart.scales.x.getValueForPixel(lo), max: chart.scales.x.getValueForPixel(hi) });
            };
            window.addEventListener('mousemove', move);
            window.addEventListener('mouseup', up);
        });
        div.addEventListener('dblclick', () => scopeBack());
        if (this.opts.mode !== 'xy') {
            let pending = false;
            div.addEventListener('mousemove', e => {
                if (this.opts.onCursor || pending) return;   // views with a slider own the cursor
                pending = true;
                requestAnimationFrame(() => {
                    pending = false;
                    const a = chart.chartArea, x = xOf(e);
                    if (a && x >= a.left && x <= a.right) this.setCursor(chart.scales.x.getValueForPixel(x));
                });
            });
            div.addEventListener('mouseleave', () => { if (!this.opts.onCursor) this.setCursor(null); });
        }
    }

    wireLanes() {
        const cv = this.lanesEl;
        const vAt = e => {
            const r = cv.getBoundingClientRect(), gm = this.laneGeom;
            if (!gm) return null;
            const x = e.clientX - r.left;
            if (x < gm.left || x > gm.right) return null;
            return gm.vMin + (x - gm.left) / (gm.right - gm.left) * (gm.vMax - gm.vMin);
        };
        cv.addEventListener('click', e => {
            const v = vAt(e);
            if (v != null && this.opts.onCursor) this.setCursor(v, true);
        });
        cv.addEventListener('mousemove', e => {
            if (this.opts.onCursor) return;
            const v = vAt(e);
            this.setCursor(v);
            cv.title = v == null ? '' : this.laneTooltip(v, e);
        });
        cv.addEventListener('mouseleave', () => { if (!this.opts.onCursor) this.setCursor(null); });
    }

    laneTooltip(v, e) {
        const r = this.lanesEl.getBoundingClientRect();
        const li = Math.floor((e.clientY - r.top - 17) / 33 + 0.5);
        const spec = this.laneSpecs[Math.max(0, Math.min(this.laneSpecs.length - 1, li))];
        const i = Math.min(D.n - 1, rowAtOrAfter(v));
        const val = values(spec.col)[i];
        const k = val === val ? spec.index(val) : null;
        return `${fmtDateTime(toReal(v))}\n${spec.col}: ${k == null ? '–' : spec.states[k]}`;
    }

    // ----- legend -----
    renderLegend() {
        const items = this.legend.map(l => `<span>${legendSwatch(l)}${esc(l.label)}</span>`);
        if (this.limitsShown && this.limitsShown.length) items.push(`<span><svg viewBox="0 0 26 10"><line x1="0" y1="5" x2="26" y2="5" stroke="${RED}" stroke-width="1.4" stroke-dasharray="5 3"/></svg>Known tolerance</span>`);
        if (this.markItems && this.markItems.length) items.push('<span><svg viewBox="0 0 26 10"><rect width="26" height="10" fill="rgba(185,28,28,.18)"/></svg>Health finding</span>');
        if (this.hasBand) items.push('<span><svg viewBox="0 0 26 10"><rect width="26" height="10" fill="rgba(17,17,17,.12)"/></svg>Whole-log typical range</span>');
        this.el.querySelector('.fig-legend').innerHTML = items.join('');
        this.el.querySelector('.fig-legend').style.display = items.length ? '' : 'none';
    }

    // ----- export -----
    compose() {
        const W = this.width(), S = 2, pad = 16;
        const font = '-apple-system, "Segoe UI", Roboto, sans-serif';
        const measure = document.createElement('canvas').getContext('2d');
        const wrap = (text, f, maxW) => {
            measure.font = f;
            const words = text.split(' '), lines = [];
            let line = '';
            words.forEach(w => {
                const t = line ? line + ' ' + w : w;
                if (measure.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
            });
            if (line) lines.push(line);
            return lines;
        };
        const title = this.el.querySelector('.fig-title').textContent;
        const sub = this.el.querySelector('.fig-sub').textContent;
        const cap = this.el.querySelector('.fig-cap').style.display === 'none' ? '' : this.el.querySelector('.fig-cap').textContent;
        const capLines = cap ? wrap(cap, `12px ${font}`, W - 2 * pad) : [];
        // legend rows
        measure.font = `12px ${font}`;
        const legendItems = this.legend.map(l => ({ ...l, w: 34 + measure.measureText(l.label).width + 18 }));
        const extra = (label, kind) => legendItems.push({ label, [kind]: true, w: 34 + measure.measureText(label).width + 18 });
        if (this.limitsShown && this.limitsShown.length) extra('Known tolerance', 'limit');
        if (this.markItems && this.markItems.length) extra('Health finding', 'mark');
        if (this.hasBand) legendItems.push({ label: 'Whole-log typical range', band: true, w: 34 + measure.measureText('Whole-log typical range').width + 18 });
        const legendRows = [];
        let row = [], rw = 0;
        legendItems.forEach(it => {
            if (rw + it.w > W - 2 * pad && row.length) { legendRows.push(row); row = []; rw = 0; }
            row.push(it);
            rw += it.w;
        });
        if (row.length) legendRows.push(row);

        const parts = this.charts.map(c => c.canvas);
        if (this.lanesEl.height) parts.push(this.lanesEl);
        const partsH = parts.reduce((a, p) => a + p.height / DPR, 0);
        const headH = 50, legendH = legendRows.length * 20 + 6, capH = capLines.length * 17 + (capLines.length ? 8 : 0), footH = 26;
        const H = headH + legendH + partsH + capH + footH;
        const cv = document.createElement('canvas');
        cv.width = W * S;
        cv.height = H * S;
        const g = cv.getContext('2d');
        g.scale(S, S);
        g.fillStyle = '#fff';
        g.fillRect(0, 0, W, H);
        g.fillStyle = RED;
        g.fillRect(0, 6, 4, 36);
        g.fillStyle = '#111';
        g.font = `700 17px ${font}`;
        g.fillText(title, pad, 24);
        g.fillStyle = '#3F3F46';
        g.font = `12px ${font}`;
        g.fillText(sub, pad, 42);
        let y = headH;
        legendRows.forEach(r => {
            let x = pad;
            r.forEach(it => {
                if (it.limit) {
                    g.strokeStyle = RED; g.lineWidth = 1.4; g.setLineDash([5, 3]);
                    g.beginPath(); g.moveTo(x, y + 7); g.lineTo(x + 26, y + 7); g.stroke(); g.setLineDash([]);
                } else if (it.mark) {
                    g.fillStyle = 'rgba(185,28,28,.18)'; g.fillRect(x, y + 2, 26, 10);
                } else if (it.band) {
                    g.fillStyle = 'rgba(17,17,17,.12)'; g.fillRect(x, y + 2, 26, 10);
                } else {
                    if (it.dash) {
                        g.strokeStyle = it.color; g.lineWidth = 2; g.setLineDash(it.dash);
                        g.beginPath(); g.moveTo(x, y + 7); g.lineTo(x + 26, y + 7); g.stroke(); g.setLineDash([]);
                    }
                    drawMarker(g, it.point, x + 13, y + 7, it.color);
                }
                g.fillStyle = '#111';
                g.font = `12px ${font}`;
                g.fillText(it.label, x + 34, y + 11);
                x += it.w;
            });
            y += 20;
        });
        y += 6;
        parts.forEach(p => { g.drawImage(p, 0, y, p.width / DPR, p.height / DPR); y += p.height / DPR; });
        y += 4;
        g.fillStyle = '#3F3F46';
        g.font = `12px ${font}`;
        capLines.forEach(l => { y += 17; g.fillText(l, pad, y - 4); });
        g.fillStyle = '#71717A';
        g.font = `10px ${font}`;
        g.textAlign = 'right';
        g.fillText(`${D.fileName} · Health Log Viewer ${APP_VERSION} · ${APP_URL}`, W - pad, H - 9);
        return cv;
    }
}

function legendSwatch(l) {
    const line = l.dash ? `<line x1="0" y1="5" x2="26" y2="5" stroke="${l.color}" stroke-width="2" stroke-dasharray="${l.dash.join(' ')}"/>` : '';
    return `<svg viewBox="0 0 26 10">${line}${markerSvg(l.point, 13, 5, l.color)}</svg>`;
}

function markerSvg(kind, x, y, color) {
    const r = 3.2, s = `fill="#fff" stroke="${color}" stroke-width="1.3"`;
    switch (kind) {
        case 'rect': return `<rect x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" ${s}/>`;
        case 'triangle': return `<polygon points="${x},${y - r - 0.5} ${x + r},${y + r} ${x - r},${y + r}" ${s}/>`;
        case 'rectRot': return `<polygon points="${x},${y - r - 1} ${x + r + 1},${y} ${x},${y + r + 1} ${x - r - 1},${y}" ${s}/>`;
        case 'crossRot': return `<path d="M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}" stroke="${color}" stroke-width="1.6"/>`;
        case 'star': return `<path d="M${x} ${y - r - 1}V${y + r + 1}M${x - r - 1} ${y}H${x + r + 1}M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}" stroke="${color}" stroke-width="1.2"/>`;
        default: return `<circle cx="${x}" cy="${y}" r="${r}" ${s}/>`;
    }
}

function drawMarker(g, kind, x, y, color) {
    const r = 3.2;
    g.save();
    g.setLineDash([]);
    g.strokeStyle = color;
    g.fillStyle = '#fff';
    g.lineWidth = 1.3;
    g.beginPath();
    switch (kind) {
        case 'rect': g.rect(x - r, y - r, 2 * r, 2 * r); g.fill(); break;
        case 'triangle': g.moveTo(x, y - r - 0.5); g.lineTo(x + r, y + r); g.lineTo(x - r, y + r); g.closePath(); g.fill(); break;
        case 'rectRot': g.moveTo(x, y - r - 1); g.lineTo(x + r + 1, y); g.lineTo(x, y + r + 1); g.lineTo(x - r - 1, y); g.closePath(); g.fill(); break;
        case 'crossRot': g.lineWidth = 1.6; g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); break;
        case 'star': g.lineWidth = 1.2; g.moveTo(x, y - r - 1); g.lineTo(x, y + r + 1); g.moveTo(x - r - 1, y); g.lineTo(x + r + 1, y);
            g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); break;
        default: g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    g.stroke();
    g.restore();
}

// ---------------------------------------------------------------------
// Clipboard / download
// ---------------------------------------------------------------------
async function copyCanvas(cv, stem) {
    try {
        if (!navigator.clipboard || !window.ClipboardItem) throw new Error('no clipboard');
        const blob = new Promise(resolve => cv.toBlob(resolve, 'image/png'));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast('Copied. Paste it into your email or document (Ctrl+V).');
    } catch (e) {
        downloadCanvas(cv, stem);
        toast('Copying images isn\'t allowed here, so the PNG was downloaded instead.');
    }
}

function downloadCanvas(cv, stem) {
    cv.toBlob(blob => downloadBlob(blob, `${stem}.png`), 'image/png');
}

function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}
