// =====================================================================
// Health Log Viewer: views
//
//   #/overview   what's in the log: summary, subsystem cards, GPS preview, sessions
//   #/s/<id>     one subsystem: its channels as a figure, a channel table and its constant settings
//   #/plot       custom plot: any channels together on one time axis (or one against another)
//   #/gps        map with time slider, Play and state lanes
//   #/health     health check (only run when the user opens it): problems, potential issues, events
//   #/report     a printable one-page report whose figures copy straight into email or documents
// One date filter ("scope") drives every view.
// =====================================================================

let scope = null;                  // { min, max } on the virtual time axis, or null for everything
let scopeHistory = [];
let hsCache = null;                // health results for the current scope (once the user has opened Health)
let healthFilter = 'all';
let statsCache = new Map();
const subPlotted = {};             // subsystem id -> Set of plotted channels
const plot = { cols: [], mode: 'time', xCol: null, yCol: null, showHidden: false, search: '' };

const $ = id => document.getElementById(id);

function recompute() {
    statsCache = new Map();
    hsCache = null;
}

// Health results for the current date range (computes the health check if it hasn't run yet)
function scopedHealth() {
    if (!hsCache) hsCache = healthInScope(scopeRows(scope));
    return hsCache;
}

// Health results to mark on charts, cards and sessions: only after the user has opened Health
function marks() {
    return healthMarks && D.health ? scopedHealth() : null;
}

const tierBadge = t => stBadge(TIERS[t].badge, TIERS[t].label);
const rankClass = r => r >= 3 ? 'flag' : r >= 2 ? 'warn' : '';
const subName = id => id === 'system' ? 'System & logging' : (D.subs.find(s => s.id === id) || { name: id }).name;

// Shaded bands for problems and potential issues that involve any of these channels (for figures)
function figureMarks(cols) {
    const m = marks();
    if (!m) return null;
    const set = new Set(cols);
    const items = m.list.filter(f => TIERS[f.tier].rank >= 2 && f.cols.some(c => set.has(c)));
    // Occurrences closer together than ~1/800 of the shown range would overlap on screen: merge them
    const r = scopeRows(scope), tol = (r.vMax - r.vMin) / 800, bands = [];
    items.forEach((f, k) => {
        let cur = null;
        f.parts.forEach(p => {
            const v0 = D.tl.virtual[p.i0], v1 = D.tl.virtual[p.i1] + D.tl.medianDt;
            if (!(v0 === v0) || v1 < r.vMin || v0 > r.vMax) return;
            if (cur && v0 - cur.v1 <= tol) cur.v1 = Math.max(cur.v1, v1);
            else bands.push(cur = { v0, v1, n: k + 1, tier: f.tier });
        });
    });
    return { bands: bands.slice(0, 3000), items: items.map((f, k) => ({ n: k + 1, text: f.text, tier: f.tier })) };
}

// Zoom to a finding (or one occurrence of it) and show the channels involved
function focusFinding(f, p) {
    p = p || f.parts[0];
    const tl = D.tl, sa = tl.segments[Math.max(0, tl.segOf[p.i0])], sb = tl.segments[Math.max(0, tl.segOf[p.i1])];
    const a = tl.virtual[p.i0], b = tl.virtual[p.i1] + tl.medianDt, pad = Math.max(60000, (b - a) * 0.5);
    scopeHistory.push(scope);
    scope = { min: Math.max(sa.vStart, a - pad), max: Math.min(sb.vEnd, b + pad) };
    if (!(scope.max - scope.min >= 1000)) scope = { min: sa.vStart, max: sb.vEnd };
    recompute();
    const cols = (f.cols || []).filter(c => infoOf(c) && infoOf(c).plottable);
    const sub = D.subs.find(s => s.id === f.sub);
    if (f.sub === 'gps' && D.gps) go('#/gps');
    else if (sub && cols.length && cols.every(c => sub.cols.includes(c))) { subPlotted[sub.id] = new Set(cols); go('#/s/' + sub.id); }
    else if (cols.length) { plot.mode = 'time'; plot.cols = cols; go('#/plot'); }
    else go('#/overview');
}

function setScope(s, push = true) {
    if (s && (s.max - s.min < 1000 || (s.min <= D.tl.vMin + 1 && s.max >= D.tl.vMax - 1))) s = s.max - s.min < 1000 ? scope : null;
    if (push) scopeHistory.push(scope);
    scope = s;
    recompute();
    route();
}

function scopeBack() {
    setScope(scopeHistory.length ? scopeHistory.pop() : null, false);
}

// Channels of the log plus any external series (bench power supply)
function allChannels() {
    return [...D.headers.filter(h => h !== D.timeCol), ...Object.keys(D.ext)];
}

// Statistics of a channel in the current time range (cached until the range changes)
function statsOf(col) {
    if (statsCache.has(col)) return statsCache.get(col);
    let st;
    const ext = D.ext[col];
    if (ext) {
        const r = scopeRows(scope), vals = [];
        for (let i = 0; i < ext.x.length; i++) if (ext.x[i] >= r.vMin && ext.x[i] <= r.vMax) vals.push(ext.y[i]);
        if (vals.length) {
            const s = Float64Array.from(vals).sort();
            st = { n: s.length, min: s[0], max: s[s.length - 1], mean: s.reduce((a, b) => a + b, 0) / s.length,
                   med: quantile(s, 0.5), p05: quantile(s, 0.05), p95: quantile(s, 0.95) };
        }
    } else {
        const r = scopeRows(scope);
        st = columnStats(col, r.i0, r.i1);
    }
    statsCache.set(col, st || null);
    return st || null;
}

function wholeLogStats(col) {
    const key = '__all|' + col;
    if (!statsCache.has(key)) statsCache.set(key, D.ext[col] ? null : columnStats(col, 0, D.n - 1));
    return statsCache.get(key);
}

// A channel "reports" data if it isn't empty and isn't stuck at 0 for the whole log
function reported(col) {
    const info = infoOf(col);
    if (!info || info.kind === 'empty') return false;
    return !(info.constant && Number(info.constValue) === 0 && info.numeric);
}

function varying(col) {
    const info = infoOf(col);
    return info && info.plottable && !info.constant && !info.hidden && reported(col);
}

// Does a channel change at all within the current time range? Plots leave channels that stay
// flat in the range (e.g. a fan state that never switches) unticked by default.
// Missing readings don't count as a change. Cached until the range changes.
function changesInScope(col) {
    const key = '__chg|' + col;
    if (statsCache.has(key)) return statsCache.get(key);
    const info = infoOf(col);
    let res = false;
    if (info && !info.constant && info.kind !== 'empty') {
        const r = scopeRows(scope), ext = D.ext[col];
        let first = NaN;
        const see = x => { if (x !== x) return false; if (first !== first) { first = x; return false; } return x !== first; };
        if (ext) { for (let i = 0; i < ext.x.length && !res; i++) if (ext.x[i] >= r.vMin && ext.x[i] <= r.vMax) res = see(ext.y[i]); }
        else { const v = values(col); for (let i = r.i0; i <= r.i1 && !res; i++) res = see(v[i]); }
    }
    statsCache.set(key, res);
    return res;
}

const varyingInScope = col => varying(col) && changesInScope(col);

function scopeText() {
    const segs = D.tl.segments;
    const r = scopeRows(scope);
    const inScope = segs.filter(s => s.vEnd >= r.vMin && s.vStart <= r.vMax);
    const a = scope ? toReal(scope.min) : segs[0].start;
    const b = scope ? toReal(scope.max) : segs[segs.length - 1].end;
    const sameDay = isFinite(a) && isFinite(b) && fmtDay(a) === fmtDay(b);
    const range = !isFinite(a) || !isFinite(b) ? '' : scope
        ? `${fmtDay(a)} ${hm(a)} – ${sameDay ? '' : fmtDay(b) + ' '}${hm(b)}`
        : `${fmtDay(a)}${sameDay ? '' : ' – ' + fmtDay(b)}`;
    return `${scope ? '' : 'All data · '}${range} · ${inScope.length} session${inScope.length === 1 ? '' : 's'}`;
}

function loggedTime() {
    const r = scopeRows(scope);
    let ms = 0;
    D.tl.segments.forEach(s => {
        const a = Math.max(s.vStart, r.vMin), b = Math.min(s.vEnd, r.vMax);
        if (b > a) ms += b - a;
    });
    return ms;
}

// ---------------------------------------------------------------------
// Status chips
// ---------------------------------------------------------------------
const ST_LABEL = { info: ['i', 'Info'], ok: ['✓', 'OK'], warn: ['▲', 'Potential issue'], flag: ['✕', 'Problem'], none: ['–', 'No data'] };
const stBadge = (s, label) => `<span class="st ${s}"><i>${ST_LABEL[s][0]}</i>${label || ST_LABEL[s][1]}</span>`;

// Problems and potential issues involving a channel (only when health marks are shown)
function colFindings(col) {
    const m = marks();
    return m ? m.list.filter(f => TIERS[f.tier].rank >= 2 && f.cols.includes(col)) : [];
}

function subFindings(sub) {
    const m = marks();
    return m ? m.list.filter(f => TIERS[f.tier].rank >= 2 && (f.sub === sub.id || f.cols.some(c => sub.cols.includes(c)))) : [];
}

function subStatus(sub) {
    if (!sub.cols.some(reported)) return 'none';
    if (!marks()) return null;
    const fs = subFindings(sub);
    return fs.some(f => f.tier === 'problem') ? 'flag' : fs.length ? 'warn' : 'ok';
}

// ---------------------------------------------------------------------
// Date filter bar
// ---------------------------------------------------------------------
// Calendar day of a session (local time, with the year so logs spanning years don't collide)
function dayKey(t) {
    if (!isFinite(t)) return '';
    const d = new Date(t);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// Sessions on the days the current range touches: all of them when nothing is filtered.
// Sessions on other days are hidden; sessions on the selected days but outside the range stay
// listed (dimmed) so the user can switch between sessions of the same day.
function sessionsOnScopeDays() {
    const segs = D.tl.segments;
    if (!scope) return segs;
    const inRange = s => s.vEnd >= scope.min && s.vStart <= scope.max;
    const ov = segs.filter(inRange);
    if (!ov.length) return segs;
    // Selected days: from the day the range starts to the day the last session in it starts
    // (a session running past midnight doesn't pull in the next day)
    const lo = dayKey(toReal(Math.max(scope.min, ov[0].vStart)));
    const hi = dayKey(toReal(Math.max(scope.min, ov[ov.length - 1].vStart)));
    return segs.filter(s => { const k = dayKey(s.start); return (k >= lo && k <= hi) || inRange(s); });
}

function sessionsNote(onDays, hiddenN) {
    const nd = new Set(onDays.map(s => dayKey(s.start))).size;
    return `${onDays.length.toLocaleString()} session${onDays.length === 1 ? '' : 's'} on the selected ${nd === 1 ? 'day' : nd + ' days'} · ${hiddenN.toLocaleString()} on other days hidden`;
}

function renderScopeBar(el) {
    const segs = D.tl.segments, r = scopeRows(scope);
    const dayMap = new Map();          // dayKey -> sessions that start on that day
    segs.forEach(s => { const k = dayKey(s.start); if (!dayMap.has(k)) dayMap.set(k, []); dayMap.get(k).push(s); });
    const days = [...dayMap.keys()].filter(Boolean);
    const multiYear = days.length && days[0].slice(0, 4) !== days[days.length - 1].slice(0, 4);
    const dayLabel = k => { const t = dayMap.get(k)[0].start; return multiYear ? fmtDay(t) : fmtDayShort(t); };
    // The day the range covers exactly (to highlight its chip), if any
    const daySpan = k => { const ss = dayMap.get(k); return { min: ss[0].vStart, max: ss[ss.length - 1].vEnd }; };
    const curDay = scope ? days.find(k => { const d = daySpan(k); return Math.abs(d.min - scope.min) < 1000 && Math.abs(d.max - scope.max) < 1000; }) : null;
    const hm0 = marks(), sessStatus = hm0 ? hm0.segTier : null;
    const MAX_STRIP = 400;
    // With nothing filtered and several days, no sessions are drawn: pick a day first
    const pickDay = !scope && days.length > 1;
    const onDays = pickDay ? [] : sessionsOnScopeDays();
    const shown = onDays.slice(0, MAX_STRIP);
    const hiddenN = segs.length - onDays.length;
    el.innerHTML = `
        <div class="scope-head">
            <span class="lbl">Showing</span><strong>${esc(scopeText())}</strong>
            <span class="lbl">(${formatDuration(loggedTime())} of logging)</span>
            <div class="right noprint">
                <button class="chip ${scope ? '' : 'on'}" data-scope="all">All</button>
                ${segs.length > 1 ? '<button class="chip" data-scope="last">Last session</button>' : ''}
                ${days.length > 1 && days.length <= 10 ? days.map(d => `<button class="chip ${d === curDay ? 'on' : ''}" data-day="${d}">${esc(dayLabel(d))}</button>`).join('') : ''}
                ${days.length > 10 ? `<select class="chip ${curDay ? 'on' : ''}" data-days><option value="">Day…</option>${days.map(d => `<option value="${d}" ${d === curDay ? 'selected' : ''}>${esc(dayLabel(d))} (${dayMap.get(d).length})</option>`).join('')}</select>` : ''}
                <button class="chip" data-scope="custom">Dates…</button>
                ${scopeHistory.length ? '<button class="chip" data-scope="back" title="Previous range (or double-click a chart)">↶ Back</button>' : ''}
            </div>
        </div>
        ${pickDay ? `<p class="strip-note noprint">${segs.length.toLocaleString()} sessions over ${days.length} days · pick a day to see its sessions</p>`
          : hiddenN ? `<p class="strip-note noprint">${sessionsNote(onDays, hiddenN)}${onDays.length > MAX_STRIP ? ` · first ${MAX_STRIP} shown` : ''}</p>` : ''}
        ${shown.length ? `<div class="strip noprint">${shown.map(s => {
            const k = s.idx;
            const inS = s.vEnd >= r.vMin && s.vStart <= r.vMax;
            const sel = scope && s.vStart >= scope.min - 1 && s.vEnd <= scope.max + 1;
            const st = sessStatus ? rankClass(sessStatus[k]) : '';
            return `<button class="sess ${st} ${inS ? '' : 'out'} ${sel ? 'sel' : ''}" style="flex-grow:${Math.max(1, (s.end - s.start) / 60000)}" data-k="${k}"
                title="Session ${k + 1}: ${fmtDay(s.start)} ${hm(s.start)}, ${formatDuration(s.end - s.start)}${st ? ' (' + ST_LABEL[st][1] + ')' : ''}\nClick to show it; Shift+click to add it">${k + 1} · ${hm(s.start)}</button>`;
        }).join('')}</div>` : ''}
        <div class="datepop hidden noprint">From <input type="datetime-local" step="1" class="dfrom"> to <input type="datetime-local" step="1" class="dto">
            <button class="btn sm dapply">Apply</button></div>`;
    el.querySelector('[data-scope=all]').onclick = () => setScope(null);
    const last = el.querySelector('[data-scope=last]');
    if (last) last.onclick = () => { const s = segs[segs.length - 1]; setScope({ min: s.vStart, max: s.vEnd }); };
    const back = el.querySelector('[data-scope=back]');
    if (back) back.onclick = scopeBack;
    el.querySelectorAll('[data-day]').forEach(b => b.onclick = () => setScope(daySpan(b.dataset.day)));
    const dsel = el.querySelector('[data-days]');
    if (dsel) dsel.onchange = () => { if (dayMap.has(dsel.value)) setScope(daySpan(dsel.value)); };
    el.querySelectorAll('.sess').forEach(b => b.onclick = e => {
        const s = segs[+b.dataset.k];
        if (e.shiftKey && scope) setScope({ min: Math.min(scope.min, s.vStart), max: Math.max(scope.max, s.vEnd) });
        else setScope({ min: s.vStart, max: s.vEnd });
    });
    const pop = el.querySelector('.datepop');
    const toLocal = t => { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${hms(t)}`; };
    el.querySelector('[data-scope=custom]').onclick = () => {
        pop.classList.toggle('hidden');
        pop.querySelector('.dfrom').value = toLocal(scope ? toReal(scope.min) : segs[0].start);
        pop.querySelector('.dto').value = toLocal(scope ? toReal(scope.max) : segs[segs.length - 1].end);
    };
    pop.querySelector('.dapply').onclick = () => {
        const a = new Date(pop.querySelector('.dfrom').value).getTime(), b = new Date(pop.querySelector('.dto').value).getTime();
        if (isFinite(a) && isFinite(b) && b > a) setScope({ min: toVirtual(a, true), max: toVirtual(b, 'end') });
        else toast('Pick a start time before the end time.');
    };
}

// ---------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------
function keyCol(sub) {
    const all = sub.cols.filter(c => varying(c) && infoOf(c).numeric && !(D.gps && D.gps.masked.has(c)));
    const vary = all.some(changesInScope) ? all.filter(changesInScope) : all;
    return vary.find(c => sub.key.test(c) && infoOf(c).distinct > 6) ||
           vary.find(c => colFindings(c).length) || vary.find(c => infoOf(c).unit && infoOf(c).distinct > 6) ||
           vary.find(c => infoOf(c).distinct > 6) || vary[0] || null;
}

function renderOverview(page) {
    const segs = D.tl.segments, r = scopeRows(scope);
    const m = marks();
    const cols = allChannels();
    const nVary = cols.filter(varying).length, nHidden = cols.filter(c => infoOf(c).hidden).length;
    const st = !m ? 'neutral' : m.counts.problem ? 'flag' : m.counts.issue ? 'warn' : 'ok';
    const headline = D.fileName;
    const gpsFix = D.gps ? (() => { let n = 0; const v = D.gps.valid; for (let i = r.i0; i <= r.i1; i++) n += v[i]; return n; })() : 0;
    page.innerHTML = `
        <div class="print-head"><b>Health log overview</b><span>${esc(D.fileName)} · ${esc(scopeText())}</span></div>
        <div class="scope" id="scopeBar"></div>
        <div class="banner ${st}">
            <div class="big">${m ? ST_LABEL[st][0] : '≡'}</div>
            <div class="banner-main">
                <h2>${esc(headline)}</h2>
                <p>${(r.i1 - r.i0 + 1).toLocaleString()} samples over ${formatDuration(loggedTime())} of logging ·
                   ${nVary} changing channel${nVary === 1 ? '' : 's'} (${nHidden} constant, empty or duplicate hidden)
                   ${D.gps ? ` · ${gpsFix.toLocaleString()} GPS fixes` : ''}</p>
                ${D.notes.map(n => `<p class="note">${esc(n)}</p>`).join('')}
            </div>
            <div class="checks noprint">
                ${m ? `<p class="hcounts">${m.counts.problem ? stBadge('flag', `${m.counts.problem} problem${m.counts.problem > 1 ? 's' : ''}`) : ''}
                    ${m.counts.issue ? stBadge('warn', `${m.counts.issue} potential issue${m.counts.issue > 1 ? 's' : ''}`) : ''}
                    ${!m.counts.problem && !m.counts.issue ? stBadge('ok', 'Nothing found') : ''}</p>` : ''}
                <a class="btn ${m ? 'ghost ' : ''}sm" href="#/health">${D.health ? 'Open health check' : 'Run health check'}</a>
                <p>${m ? 'In this time range.' : 'Looks for faults, out-of-tolerance temperatures, missing data, GPS and logging problems. Nothing is checked until you run it.'}</p>
            </div>
        </div>
        <h3 class="sec">Subsystems <span class="aside">click a card for its charts</span></h3>
        <div class="cards" id="cards"></div>
        <h3 class="sec">Power-on sessions <span class="aside">click one to show only that session</span></h3>
        <p class="muted small" id="sessNote"></p>
        <div id="sessions"></div>`;
    renderScopeBar($('scopeBar'));

    // Subsystem cards; the GPS card shows a live map
    const cards = $('cards');
    const ordered = [...D.subs.filter(s => s.id === 'gps' && D.gps), ...D.subs.filter(s => !(s.id === 'gps' && D.gps))];
    cards.innerHTML = ordered.map(s => {
        const status = subStatus(s);
        const nRep = s.cols.filter(reported).length, nVar = s.cols.filter(varying).length;
        let summary;
        if (status === 'none') summary = 'Not reported in this log (all zero or blank).';
        else if (s.id === 'gps' && D.gps) summary = `${gpsFix.toLocaleString()} fixes in this range (${Math.round(100 * gpsFix / Math.max(1, r.i1 - r.i0 + 1))}% of samples)`;
        else {
            const kf = subFindings(s);
            const kc = keyCol(s), st2 = kc && statsOf(kc);
            summary = kf.length ? esc(kf[0].text) + (kf.length > 1 ? ` (+${kf.length - 1} more)` : '')
                : `${nRep} channel${nRep === 1 ? '' : 's'}, ${nVar} changing.` + (st2 ? ` ${esc(kc)}: ${fmt(st2.min)} – ${fmt(st2.max)}${esc(sym(kc))}` : '');
        }
        const isGps = s.id === 'gps' && D.gps;
        return `<div class="card ${status || ''} ${isGps ? 'wide' : ''}" role="button" tabindex="0" data-sub="${s.id}">
            <div class="row1"><span class="name">${esc(s.name)}</span>${status ? stBadge(status) : ''}</div>
            <div class="summary">${summary}</div>
            ${isGps ? '<div class="mini-map"></div>' : '<canvas class="spark"></canvas>'}
            <span class="open">Open →</span></div>`;
    }).join('') + `<div class="card" role="button" tabindex="0" data-sub="plot"><div class="row1"><span class="name">Custom plot</span></div>
        <div class="summary">Put any channels together on one time axis (for example the laser state against temperatures), or plot one channel against another.</div>
        <span class="open">Open →</span></div>`;
    cards.querySelectorAll('.card').forEach(c => {
        const open = () => go(c.dataset.sub === 'plot' ? '#/plot' : c.dataset.sub === 'gps' && D.gps ? '#/gps' : '#/s/' + c.dataset.sub);
        c.onclick = open;
        c.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
        const s = D.subs.find(x => x.id === c.dataset.sub);
        if (!s) return;
        const sp = c.querySelector('canvas.spark');
        if (sp) drawSpark(sp, s, r);
        const mm = c.querySelector('.mini-map');
        if (mm) renderMiniMap(mm, r);
    });

    // Sessions (first 10; the rest behind a link)
    const hasChecks = !!m;
    const sRow = s => {
        const k = s.idx, n = s.rows;
        let fix = '';
        if (D.gps) { let c = 0; for (let i = s.i0; i <= s.i1; i++) c += D.gps.valid[i]; fix = `${Math.round(100 * c / Math.max(1, n))}%`; }
        const fs = hasChecks ? m.list.filter(f => TIERS[f.tier].rank >= 2 && f.parts.some(p => D.tl.segOf[p.i0] <= k && D.tl.segOf[p.i1] >= k)) : [];
        const notes = fs.slice(0, 2).map(f => f.text.split(/[:(]/)[0].trim()).join('; ') + (fs.length > 2 ? ` (+${fs.length - 2})` : '');
        return `<tr class="click" data-k="${k}"><td class="num">${k + 1}</td><td>${fmtDay(s.start)}</td><td class="num">${hms(s.start)} – ${hms(s.end)}</td>
            <td class="num">${formatDuration(s.end - s.start)}</td><td class="num">${n.toLocaleString()}</td>${D.gps ? `<td class="num">${fix}</td>` : ''}
            ${hasChecks ? `<td>${stBadge(rankClass(m.segTier[k]) || 'ok')}</td><td class="muted">${esc(notes)}</td>` : ''}</tr>`;
    };
    // Only the sessions on the selected days; the ones outside the range itself are dimmed
    const SL = 10;
    const onDays = sessionsOnScopeDays(), hiddenN = segs.length - onDays.length;
    if (hiddenN) $('sessNote').textContent = sessionsNote(onDays, hiddenN) + '.';
    else $('sessNote').remove();
    const sRowIn = s => sRow(s).replace('<tr class="click"', `<tr class="click${s.vEnd >= r.vMin && s.vStart <= r.vMax ? '' : ' out'}"`);
    $('sessions').innerHTML = `<table class="tbl sessions"><thead><tr><th>#</th><th>Date</th><th>Time</th><th>Length</th><th>Samples</th>${D.gps ? '<th>GPS fix</th>' : ''}
        ${hasChecks ? '<th>Health</th><th>Findings</th>' : ''}</tr></thead><tbody>${onDays.slice(0, SL).map(sRowIn).join('')}</tbody></table>
        ${onDays.length > SL ? `<button class="more-link" id="moreS">Show all ${onDays.length.toLocaleString()} sessions</button>` : ''}`;
    const wireS = () => $('sessions').querySelectorAll('tr.click').forEach(tr => tr.onclick = () => {
        const s = segs[+tr.dataset.k];
        setScope({ min: s.vStart, max: s.vEnd });
    });
    wireS();
    if ($('moreS')) $('moreS').onclick = () => { $('sessions').querySelector('tbody').innerHTML = onDays.map(sRowIn).join(''); $('moreS').remove(); wireS(); };
}

function drawSpark(cv, sub, r) {
    const W = cv.clientWidth || 200, H = 40;
    cv.width = W * DPR;
    cv.height = H * DPR;
    const g = cv.getContext('2d');
    g.scale(DPR, DPR);
    const col = keyCol(sub);
    if (!col) {
        g.fillStyle = '#A1A1AA';
        g.font = '11px sans-serif';
        if (subStatus(sub) !== 'none') g.fillText('Settings only (nothing changes)', 0, 24);
        return;
    }
    const v = values(col), xv = D.tl.virtual, segOf = D.tl.segOf;
    const st = statsOf(col);
    if (!st) return;
    let lo = st.min, hi = st.max;
    if (!(hi > lo)) hi = lo + 1;
    const X = x => (x - r.vMin) / (r.vMax - r.vMin || 1) * (W - 2) + 1, Y = y => H - 3 - (y - lo) / (hi - lo) * (H - 6);
    g.strokeStyle = '#111';
    g.lineWidth = 1.2;
    g.beginPath();
    const step = Math.max(1, Math.floor((r.i1 - r.i0 + 1) / (W * 2)));
    let pen = false, pk = -1;
    for (let i = r.i0; i <= r.i1; i += step) {
        const y = v[i], k = segOf[i];
        if (y !== y || k < 0) { pen = false; continue; }
        if (k !== pk) pen = false;
        pk = k;
        if (pen) g.lineTo(X(xv[i]), Y(y)); else g.moveTo(X(xv[i]), Y(y));
        pen = true;
    }
    g.stroke();
}

// ---------------------------------------------------------------------
// Subsystem page
// ---------------------------------------------------------------------
// Default ticks for a subsystem page: only channels that change in the current range
function defaultPlot(sub) {
    const vary = sub.cols.filter(c => varyingInScope(c) && !(D.gps && D.gps.masked.has(c)));
    const lines = vary.filter(c => !infoOf(c).laneable);
    const pick = [...lines.filter(c => colFindings(c).length), ...lines.filter(c => sub.key.test(c)), ...lines.filter(c => infoOf(c).unit), ...lines];
    const out = new Set();
    for (const c of pick) { if (out.size >= 5) break; out.add(c); }
    vary.filter(c => infoOf(c).laneable).slice(0, 8).forEach(c => out.add(c));
    return out;
}

function renderDetail(page, id) {
    const sub = D.subs.find(s => s.id === id);
    if (!sub) { go('#/overview'); return; }
    // Until the user ticks or unticks a channel, the defaults follow the date range
    const set = subPlotted[id] || defaultPlot(sub);
    const status = subStatus(sub);
    const fs = subFindings(sub);
    page.innerHTML = `
        <div class="print-head"><b>${esc(sub.name)}</b><span>${esc(D.fileName)} · ${esc(scopeText())}</span></div>
        <div class="scope" id="scopeBar"></div>
        <div class="crumbs"><button class="back noprint" id="backBtn">← Overview</button><h2>${esc(sub.name)}</h2>${status ? stBadge(status) : ''}</div>
        ${fs.length ? `<div class="pills">${fs.map((f, k) => `<button class="pill" data-k="${k}">${tierBadge(f.tier)}<span>${esc(f.text)}</span></button>`).join('')}</div>` : ''}
        <div id="figBox"></div>
        <p class="hint noprint">Drag across a chart to zoom in to that time; double-click to go back.</p>
        <h3 class="sec">Channels <span class="aside" id="chAside"></span></h3>
        <div class="tools noprint"><input type="search" id="chSearch" placeholder="Filter channels…"><span class="hint">Tick a channel to add it to the figure</span></div>
        <table class="tbl ch" id="chTable"></table>
        <details class="consts" id="consts"></details>`;
    renderScopeBar($('scopeBar'));
    $('backBtn').onclick = () => go('#/overview');
    page.querySelectorAll('.pill').forEach(p => p.onclick = () => focusFinding(fs[+p.dataset.k]));
    const drawFig = () => {
        destroyFigures();
        const cols = [...set].filter(c => infoOf(c) && !infoOf(c).laneable && infoOf(c).numeric);
        const lanes = [...set].filter(c => infoOf(c) && infoOf(c).laneable);
        if (!cols.length && !lanes.length) {
            $('figBox').innerHTML = `<div class="empty-plot"><b>Nothing in ${esc(sub.name)} changes in this time range.</b><br>Tick a channel below to plot it anyway.</div>`;
            return;
        }
        new Figure($('figBox'), { title: sub.name, cols, lanes });
    };
    drawFig();
    const renderTable = () => {
        const q = ($('chSearch').value || '').toLowerCase();
        const chans = sub.cols.filter(c => varying(c) && (!q || c.toLowerCase().includes(q)));
        const consts = sub.cols.filter(c => reported(c) && infoOf(c).constant);
        const none = sub.cols.filter(c => !reported(c));
        const dups = sub.cols.filter(c => infoOf(c).hidden === 'duplicate');
        const flatN = chans.filter(c => !changesInScope(c)).length;
        $('chAside').textContent = `${chans.length} changing${flatN ? ` (${flatN} flat in this range)` : ''} · ${consts.length} constant · ${none.length} not reported` + (dups.length ? ` · ${dups.length} duplicate` : '');
        $('chTable').innerHTML = `<thead><tr><th class="noprint"></th><th>Channel</th><th>Type</th><th class="n">Min</th><th class="n">Median</th><th class="n">Max</th>
            <th class="n">Whole log (5–95%)</th>${marks() ? '<th>Health</th>' : ''}</tr></thead><tbody>` +
            chans.map(c => {
                const info = infoOf(c), st = statsOf(c), all = wholeLogStats(c);
                const type = info.discrete ? (info.kind === 'boolean' ? 'on / off' : 'state') : info.unit ? unitLabel(info.unit) : 'number';
                const nums = info.discrete
                    ? `<td colspan="4" class="muted">${esc(info.states.join(' / ').slice(0, 80))}</td>`
                    : `<td class="n">${fmt(st && st.min)}</td><td class="n">${fmt(st && st.med)}</td><td class="n">${fmt(st && st.max)}</td><td class="n">${all ? `${fmt(all.p05)} – ${fmt(all.p95)}` : ''}</td>`;
                const cf = colFindings(c);
                const notes = [info.counter ? 'counter, brief glitches not drawn' : '', info.maskWhy && info.maskWhy.length ? 'no data while ' + info.maskWhy.join('; ') : '', changesInScope(c) ? '' : 'no change in this range'].filter(Boolean);
                return `<tr><td class="noprint"><input type="checkbox" data-col="${esc(c)}" ${set.has(c) ? 'checked' : ''}></td><td>${esc(c)}</td><td class="muted">${esc([type, ...notes].join(' · '))}</td>${nums}
                    ${marks() ? `<td>${cf.some(f => f.tier === 'problem') ? stBadge('flag') : cf.length ? stBadge('warn') : stBadge('ok')}</td>` : ''}</tr>`;
            }).join('') + '</tbody>';
        $('chTable').querySelectorAll('input[type=checkbox]').forEach(cb => cb.onchange = () => {
            subPlotted[id] = set;
            if (cb.checked) set.add(cb.dataset.col); else set.delete(cb.dataset.col);
            drawFig();
        });
        $('consts').innerHTML = `<summary>Settings that never change (${consts.length})${none.length ? ` and channels not reported (${none.length})` : ''}</summary>
            <div class="kv">${consts.map(c => `<div><span>${esc(c)}</span><b>${esc(infoOf(c).constValue)}</b></div>`).join('')}</div>
            ${none.length ? `<p class="muted small">Not reported (always 0 or blank): ${esc(none.join(', '))}</p>` : ''}
            ${dups.length ? `<p class="muted small">Identical to another column: ${esc(dups.map(c => `${c} = ${infoOf(c).duplicateOf}`).join(', '))}</p>` : ''}`;
    };
    $('chSearch').oninput = renderTable;
    renderTable();
}

// ---------------------------------------------------------------------
// Custom plot
// ---------------------------------------------------------------------
function renderPlot(page) {
    plot.cols = plot.cols.filter(c => infoOf(c));
    page.innerHTML = `
        <div class="print-head"><b>Custom plot</b><span>${esc(D.fileName)} · ${esc(scopeText())}</span></div>
        <div class="scope" id="scopeBar"></div>
        <div class="crumbs"><h2>Custom plot</h2>
            <div class="seg noprint" role="group" aria-label="Plot type">
                <button data-mode="time" class="${plot.mode === 'time' ? 'on' : ''}">Over time</button>
                <button data-mode="xy" class="${plot.mode === 'xy' ? 'on' : ''}">One channel against another</button>
            </div></div>
        <div class="plot-layout">
            <aside class="picker noprint" id="picker"></aside>
            <div class="plot-main"><div id="figBox"></div>
                <p class="hint noprint">${plot.mode === 'time'
                    ? 'Each unit gets its own panel on a shared time axis; on/off and state channels are drawn as lanes underneath. Drag across a chart to zoom in; double-click to go back.'
                    : 'Every sample in the time range is a point (up to 20,000 evenly spaced). Use the date filter to compare sessions.'}</p></div>
        </div>`;
    renderScopeBar($('scopeBar'));
    page.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { plot.mode = b.dataset.mode; route(); });
    const numericChans = allChannels().filter(c => infoOf(c).numeric && (plot.showHidden || !infoOf(c).hidden) && reported(c));
    if (plot.mode === 'xy') {
        if (!plot.xCol || !infoOf(plot.xCol)) plot.xCol = numericChans.find(c => /range/i.test(c) && varying(c) && !D.ext[c]) || numericChans.find(c => !D.ext[c]);
        if (!plot.yCol || !infoOf(plot.yCol)) plot.yCol = numericChans.find(c => c !== plot.xCol && varying(c) && !D.ext[c]);
    }
    const drawFig = () => {
        destroyFigures();
        const box = $('figBox');
        if (plot.mode === 'xy') {
            if (plot.xCol && plot.yCol) new Figure(box, { title: `${plot.yCol} against ${plot.xCol}`, mode: 'xy', xCol: plot.xCol, yCol: plot.yCol });
            return;
        }
        if (!plot.cols.length) {
            box.innerHTML = '<div class="empty-plot"><b>Pick channels on the left.</b><br>Unrelated channels can go together: each unit gets its own panel, all sharing one time axis, so patterns (for example the laser switching on and a temperature rising) line up.</div>';
            return;
        }
        const cols = plot.cols.filter(c => !infoOf(c).laneable);
        const lanes = plot.cols.filter(c => infoOf(c).laneable);
        new Figure(box, { title: plot.cols.length <= 3 ? plot.cols.join(', ') : `${plot.cols.length} channels`, cols, lanes });
    };
    const renderPicker = () => {
        const el = $('picker');
        if (plot.mode === 'xy') {
            const opts = sel => numericChans.filter(c => !D.ext[c]).map(c => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('');
            el.innerHTML = `<label>Across (X)<select id="xSel">${opts(plot.xCol)}</select></label>
                <label>Up (Y)<select id="ySel">${opts(plot.yCol)}</select></label>
                <button class="btn ghost sm" id="swapXY">Swap</button>`;
            $('xSel').onchange = () => { plot.xCol = $('xSel').value; drawFig(); };
            $('ySel').onchange = () => { plot.yCol = $('ySel').value; drawFig(); };
            $('swapXY').onclick = () => { [plot.xCol, plot.yCol] = [plot.yCol, plot.xCol]; renderPicker(); drawFig(); };
            return;
        }
        const q = plot.search.toLowerCase();
        const groups = [...D.subs.map(s => ({ name: s.name, cols: s.cols })),
                        ...(Object.keys(D.ext).length ? [{ name: 'Bench power supply', cols: Object.keys(D.ext).filter(c => !D.subs.some(s => s.cols.includes(c))) }] : [])];
        el.innerHTML = `<input type="search" id="pSearch" placeholder="Find a channel…" value="${esc(plot.search)}">
            <div class="chosen">${plot.cols.map(c => `<button class="chip on" data-rm="${esc(c)}" title="Remove">${esc(c)} ✕</button>`).join('')}
                ${plot.cols.length ? '<button class="chip" id="pClear">Clear</button>' : ''}</div>
            <div class="plist">${groups.map(gr => {
                const cs = gr.cols.filter(c => infoOf(c) && infoOf(c).plottable && reported(c) && (plot.showHidden || !infoOf(c).hidden) && c !== D.timeCol && (!q || c.toLowerCase().includes(q)));
                if (!cs.length) return '';
                return `<div class="pgroup"><div class="pg-name">${esc(gr.name)}</div>${cs.map(c => {
                    const info = infoOf(c);
                    const tag = info.laneable ? (info.discrete ? 'state' : 'steps') : info.unit && info.unit.symbol ? info.unit.symbol : '';
                    const flat = !info.constant && !changesInScope(c);
                    return `<label class="${flat ? 'flat' : ''}" ${flat ? 'title="No change in this time range"' : ''}><input type="checkbox" data-col="${esc(c)}" ${plot.cols.includes(c) ? 'checked' : ''}><span>${esc(c)}</span><small>${esc(tag)}${flat ? ' · flat' : ''}</small></label>`;
                }).join('')}</div>`;
            }).join('')}</div>
            <label class="inline small"><input type="checkbox" id="pHidden" ${plot.showHidden ? 'checked' : ''}> Include constant and duplicate columns</label>`;
        const s = $('pSearch');
        s.oninput = () => { plot.search = s.value; renderPicker(); const n = $('pSearch'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
        el.querySelectorAll('[data-col]').forEach(cb => cb.onchange = () => {
            const c = cb.dataset.col;
            plot.cols = cb.checked ? [...plot.cols, c] : plot.cols.filter(x => x !== c);
            renderPicker();
            drawFig();
        });
        el.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { plot.cols = plot.cols.filter(x => x !== b.dataset.rm); renderPicker(); drawFig(); });
        if ($('pClear')) $('pClear').onclick = () => { plot.cols = []; renderPicker(); drawFig(); };
        $('pHidden').onchange = () => { plot.showHidden = $('pHidden').checked; renderPicker(); };
    };
    renderPicker();
    drawFig();
}

// ---------------------------------------------------------------------
// GPS page wrapper
// ---------------------------------------------------------------------
function renderGps(page) {
    page.innerHTML = `
        <div class="print-head"><b>GPS track</b><span>${esc(D.fileName)} · ${esc(scopeText())}</span></div>
        <div class="scope" id="scopeBar"></div>
        <div class="crumbs"><button class="back noprint" id="backBtn">← Overview</button><h2>GPS track</h2></div>
        <div id="gpsRoot"></div>`;
    renderScopeBar($('scopeBar'));
    $('backBtn').onclick = () => go('#/overview');
    renderGpsPage($('gpsRoot'));
}

// ---------------------------------------------------------------------
// Health check (runs the first time this page is opened)
// ---------------------------------------------------------------------
function renderHealth(page) {
    if (!D.health) {
        page.innerHTML = '<p class="muted">Checking the log…</p>';
        setTimeout(() => { getHealth(); healthMarks = true; hsCache = null; if (location.hash === '#/health') route(); }, 30);
        return;
    }
    const h = scopedHealth(), H = getHealth();
    const shown = healthFilter === 'all' ? h.list : h.list.filter(f => f.tier === healthFilter);
    const groups = ['problem', 'issue', 'info'].map(t => ({ t, items: shown.filter(f => f.tier === t) })).filter(g => g.items.length);
    const flat = [];
    const item = f => {
        const k = flat.push(f) - 1;
        return `<div class="hitem ${TIERS[f.tier].badge}">
            <button class="hhead" data-f="${k}">${tierBadge(f.tier)}<span class="hsub">${esc(subName(f.sub))}</span><span class="htext">${esc(f.text)}</span><span class="go">view →</span></button>
            <details><summary>${f.parts.length.toLocaleString()} occurrence${f.parts.length > 1 ? 's' : ''}</summary><ul class="hparts">${f.parts.slice(0, 200).map((p, j) =>
                `<li><button data-f="${k}" data-p="${j}">${esc(p.text)}</button></li>`).join('')}${f.parts.length > 200 ? `<li class="muted">…and ${f.parts.length - 200} more (narrow the date range to see them)</li>` : ''}</ul></details>
        </div>`;
    };
    const filters = [['all', `All (${h.list.length})`], ['problem', `Problems (${h.counts.problem})`], ['issue', `Potential issues (${h.counts.issue})`], ['info', `Info (${h.counts.info})`]];
    page.innerHTML = `
        <div class="print-head"><b>Health check</b><span>${esc(D.fileName)} · ${esc(scopeText())}</span></div>
        <div class="scope" id="scopeBar"></div>
        <div class="crumbs"><h2>Health check</h2>
            <label class="inline small noprint"><input type="checkbox" id="hMarks" ${healthMarks ? 'checked' : ''}> Mark findings on charts, cards and sessions</label></div>
        <p class="hint">Looks for faults the unit reported, the laser diode and BBO leaving 40 ± 2 °C, channels that stop reporting or freeze,
            GPS outages, restarts and logging problems. <b>Problems</b> break a known tolerance or show a fault or a broken log;
            <b>potential issues</b> are irregularities worth a look. Click one to zoom to it with the channels involved.</p>
        <div class="hsum noprint">${filters.map(([k, l]) => `<button class="chip ${healthFilter === k ? 'on' : ''}" data-hf="${k}">${l}</button>`).join('')}</div>
        <div id="hList">${groups.length ? groups.map(g => `<h3 class="sec">${TIERS[g.t].label}${g.t === 'info' ? '' : 's'}</h3>` + g.items.map(item).join('')).join('')
            : '<div class="finding none">Nothing found in this time range.</div>'}</div>
        <details class="hsec"><summary>Routine events (${h.events.length})</summary>
            <p class="hint">What the unit did in this time range, grouped by channel. Click an occurrence to zoom to it.</p>
            ${h.events.map((e, k) => `<details class="hev"><summary>${esc(e.text)}</summary><ul class="hparts">${e.occ.slice(0, 100).map((o, j) =>
                `<li><button data-e="${k}" data-o="${j}">${esc(fmtDateTime(D.times[o.i0]))} · session ${o.seg + 1}${o.to !== undefined ? ` · ${esc(o.from)} → ${esc(o.to)}` : ` · ${formatDuration(o.d)}`}</button></li>`).join('')}
                ${e.occ.length > 100 ? `<li class="muted">…and ${e.occ.length - 100} more</li>` : ''}</ul></details>`).join('')}
        </details>
        <details class="hsec" ${h.notes.length ? 'open' : ''}><summary>About this log (${h.notes.length})</summary><ul class="hnotes">${h.notes.map(t => `<li>${esc(t)}</li>`).join('')}</ul></details>
        <details class="hsec"><summary>Not checked (${h.skipped.length})</summary><ul class="hnotes">${h.skipped.map(x => `<li>${esc(x.title)}: ${x.error ? 'failed (' + esc(x.error) + ')' : 'needs ' + esc(x.needs.join(', '))}</li>`).join('') || '<li>Every check ran.</li>'}</ul>
            <p class="muted small">Checked in ${Math.round(H.ms)} ms. Nothing leaves your browser.</p></details>`;
    renderScopeBar($('scopeBar'));
    $('hMarks').onchange = () => { healthMarks = $('hMarks').checked; };
    page.querySelectorAll('[data-hf]').forEach(b => b.onclick = () => { healthFilter = b.dataset.hf; route(); });
    page.querySelectorAll('[data-f]').forEach(b => b.onclick = e => {
        e.preventDefault();
        const f = flat[+b.dataset.f];
        focusFinding(f, b.dataset.p !== undefined ? f.parts[+b.dataset.p] : null);
    });
    page.querySelectorAll('[data-e]').forEach(b => b.onclick = () => {
        const e = h.events[+b.dataset.e], o = e.occ[+b.dataset.o];
        focusFinding({ cols: [e.col], sub: e.sub, parts: [o] });
    });
}

// ---------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------
function reportFacts() {
    const r = scopeRows(scope), segs = D.tl.segments.filter(s => s.vEnd >= r.vMin && s.vStart <= r.vMax);
    const facts = [];
    const first = segs.length ? segs[0].start : NaN, last = segs.length ? segs[segs.length - 1].end : NaN;
    facts.push({ text: `${segs.length} power-on session${segs.length === 1 ? '' : 's'}, ${formatDuration(loggedTime())} of logging between ${fmtDateTime(first)} and ${fmtDateTime(last)}.` });
    // Hottest temperature
    const temps = allChannels().filter(c => varying(c) && infoOf(c).unit && TEMP_KEYS.has(infoOf(c).unit.key));
    let hot = null;
    temps.forEach(c => { const st = statsOf(c); if (st && (!hot || st.max > hot.max)) hot = { col: c, max: st.max, i: st.maxI }; });
    if (hot) facts.push({ text: `Hottest reading: ${hot.col} ${fmt(hot.max)}${sym(hot.col)} at ${fmtDateTime(D.times[hot.i])}.` });
    // On-time of switching channels (booleans that change)
    allChannels().filter(c => varying(c) && infoOf(c).kind === 'boolean' && !OVERRIDE_NAME.test(c) && !FAULT_NAME.test(c)).slice(0, 3).forEach(c => {
        const v = values(c);
        let on = 0, n = 0;
        for (let i = r.i0; i <= r.i1; i++) if (v[i] === v[i]) { n++; if (v[i] === 1) on++; }
        if (n) facts.push({ text: `${c} on in ${Math.round(100 * on / n)}% of samples (about ${formatDuration(on * D.tl.medianDt)}).` });
    });
    // Fault columns, as reported by the unit
    const faultCols = allChannels().filter(c => infoOf(c).discrete && FAULT_NAME.test(c));
    if (faultCols.length) {
        const hits = [];
        faultCols.forEach(c => {
            const info = infoOf(c), v = values(c), bad = new Map();
            for (let i = r.i0; i <= r.i1; i++) { const x = v[i]; if (x === x && !OK_VALUE.test(info.states[x])) bad.set(info.states[x], (bad.get(info.states[x]) || 0) + 1); }
            bad.forEach((n, s) => hits.push(`${c} = ${s} (${n.toLocaleString()} samples)`));
        });
        facts.push({ text: hits.length ? `Fault states reported by the unit: ${hits.join('; ')}.` : `No fault states reported (${faultCols.length} fault column${faultCols.length > 1 ? 's' : ''}).`, flag: hits.length > 0 });
    }
    if (D.gps) {
        let fix = 0;
        for (let i = r.i0; i <= r.i1; i++) fix += D.gps.valid[i];
        const noFix = segs.filter(s => { for (let i = s.i0; i <= s.i1; i++) if (D.gps.valid[i]) return false; return true; }).map(s => s.idx + 1);
        facts.push({ text: `GPS fix in ${Math.round(100 * fix / Math.max(1, r.i1 - r.i0 + 1))}% of samples (${fix.toLocaleString()} fixes)` + (noFix.length ? `; no fix in session${noFix.length > 1 ? 's' : ''} ${noFix.slice(0, 12).join(', ')}${noFix.length > 12 ? '…' : ''}.` : '.') });
    }
    const consts = D.headers.filter(h => infoOf(h).hidden === 'constant');
    const zeros = consts.filter(h => !reported(h));
    facts.push({ text: `${consts.length} of ${D.headers.length} columns never change (listed at the end)${zeros.length ? `; ${zeros.length} are always 0, probably not reported by this unit` : ''}.` });
    if (D.health) {
        const h = scopedHealth(), F = h.list.filter(f => TIERS[f.tier].rank >= 2);
        facts.push({ text: `Health check: ${h.counts.problem} problem${h.counts.problem === 1 ? '' : 's'}, ${h.counts.issue} potential issue${h.counts.issue === 1 ? '' : 's'} in this time range.`, flag: F.length > 0 });
        F.slice(0, 10).forEach(f => facts.push({ text: `${TIERS[f.tier].label}: ${f.text}`, flag: f.tier === 'problem', sub: true }));
        if (F.length > 10) facts.push({ text: `…and ${F.length - 10} more on the Health tab.`, sub: true });
    }
    return facts;
}

function renderReport(page) {
    const r = scopeRows(scope), segs = D.tl.segments.filter(s => s.vEnd >= r.vMin && s.vStart <= r.vMax);
    const facts = reportFacts();
    const n = r.i1 - r.i0 + 1;
    page.innerHTML = `
        <div class="scope noprint" id="scopeBar"></div>
        <div class="report-tools noprint">
            <span class="hint">A one-page summary of the time range above. Copy any figure into an email or document, or print / save the whole report as a PDF.</span>
            <button class="btn ghost sm" id="copySummary">Copy summary text</button>
            <button class="btn sm" id="printBtn">Print / save PDF</button>
        </div>
        <article class="report">
            <div class="rep-kicker">Health log report</div>
            <h1>${esc(D.fileName)}</h1>
            <div class="rep-grid">
                <div><span>Date range</span><b>${esc(scopeText().replace(/^All data · /, ''))}</b></div>
                <div><span>Logging time</span><b>${formatDuration(loggedTime())} in ${segs.length} session${segs.length === 1 ? '' : 's'}</b></div>
                <div><span>Samples</span><b>${n.toLocaleString()} rows · every ${formatDuration(D.tl.medianDt)} · ${D.headers.length} columns</b></div>
                <div><span>Health check</span><b>${D.health ? (() => { const c = scopedHealth().counts; return `${c.problem} problem${c.problem === 1 ? '' : 's'} · ${c.issue} potential issue${c.issue === 1 ? '' : 's'}`; })() : 'Not run (Health tab)'}</b></div>
            </div>
            <h2>Key facts</h2>
            <ul class="facts">${facts.map(f => `<li class="${f.flag ? 'flag' : ''} ${f.sub ? 'sub' : ''}">${esc(f.text)}</li>`).join('')}</ul>
            <h2>Sessions</h2>
            <table class="tbl compact"><thead><tr><th>#</th><th>Start</th><th>End</th><th>Length</th><th class="n">Samples</th>${D.gps ? '<th class="n">GPS fix</th>' : ''}</tr></thead>
                <tbody>${segs.slice(0, 40).map(s => {
                    let fix = 0;
                    if (D.gps) for (let i = s.i0; i <= s.i1; i++) fix += D.gps.valid[i];
                    return `<tr><td>${s.idx + 1}</td><td>${fmtDateTime(s.start)}</td><td>${hms(s.end)}</td><td>${formatDuration(s.end - s.start)}</td><td class="n">${s.rows.toLocaleString()}</td>${D.gps ? `<td class="n">${Math.round(100 * fix / Math.max(1, s.rows))}%</td>` : ''}</tr>`;
                }).join('')}</tbody></table>
            ${segs.length > 40 ? `<p class="muted small">First 40 of ${segs.length} sessions.</p>` : ''}
            <h2>Figures</h2>
            <div id="repFigs"></div>
            <h2>Channel summary</h2>
            <table class="tbl compact" id="repChannels"></table>
            <details class="consts" id="repConsts"></details>
            <footer class="rep-foot">Generated ${esc(new Date().toLocaleString())} from ${esc(D.fileName)} · Health Log Viewer ${esc(APP_VERSION)} ·
                <a href="https://github.com/Nat-As/Health-Log-Viewer.github.io" target="_blank" rel="noopener">Source code on Github</a></footer>
        </article>`;
    renderScopeBar($('scopeBar'));
    $('printBtn').onclick = () => window.print();
    $('copySummary').onclick = () => copySummary(facts);

    // Figures picked automatically from what this log contains
    const box = $('repFigs');
    let num = 0;
    const chans = allChannels().filter(c => varying(c) && !(D.gps && D.gps.masked.has(c)));
    const figChans = chans.filter(changesInScope);
    const byUnit = keys => figChans.filter(c => !infoOf(c).laneable && infoOf(c).numeric && infoOf(c).unit && keys.includes(infoOf(c).unit.key));
    const temps = byUnit(['temp_c', 'temp_f', 'temp']).slice(0, 6);
    if (temps.length) new Figure(box, { title: `Figure ${++num}. Temperatures`, cols: temps });
    const elec = [...byUnit(['v', 'mv']).slice(0, 3), ...byUnit(['a', 'ma']).slice(0, 3), ...byUnit(['w', 'mw']).slice(0, 2)];
    if (elec.length) new Figure(box, { title: `Figure ${++num}. Power and electrical`, cols: elec });
    const lanes = figChans.filter(c => infoOf(c).laneable).slice(0, 10);
    if (lanes.length) new Figure(box, { title: `Figure ${++num}. States`, cols: [], lanes });
    if (D.gps && D.gps.count) {
        const fig = document.createElement('figure');
        fig.className = 'fig';
        fig.innerHTML = `<div class="fig-head"><div class="fig-titles"><div class="fig-title">Figure ${++num}. GPS track</div>
            <div class="fig-sub">${esc(scopeText())}</div></div></div><div class="rep-map" id="repMap"></div>
            <figcaption class="fig-cap">Red: GPS track; dashed: movement between sessions with no fix. Map © OpenStreetMap contributors.
            ${ON_DISK ? 'Map tiles only load on the hosted site, not from a file on disk.' : ''} Print / save PDF includes the map.</figcaption>`;
        box.appendChild(fig);
        renderMiniMap($('repMap'), r);
    }

    // Channel summary: every channel that changes
    const rows = chans.filter(c => infoOf(c).numeric);
    $('repChannels').innerHTML = `<thead><tr><th>Channel</th><th>Unit</th><th class="n">Min</th><th class="n">Mean</th><th class="n">Max</th><th class="n">Whole log (5–95%)</th></tr></thead><tbody>` +
        rows.map(c => {
            const st = statsOf(c), all = wholeLogStats(c), u = infoOf(c).unit;
            return `<tr><td>${esc(c)}</td><td>${esc(u && u.symbol ? u.symbol : '')}</td><td class="n">${fmt(st && st.min)}</td><td class="n">${fmt(st && st.mean)}</td><td class="n">${fmt(st && st.max)}</td>
                <td class="n">${all ? `${fmt(all.p05)} – ${fmt(all.p95)}` : ''}</td></tr>`;
        }).join('') + '</tbody>';
    const consts = D.headers.filter(h => infoOf(h).hidden === 'constant' && reported(h));
    const zeros = D.headers.filter(h => infoOf(h).hidden === 'constant' && !reported(h));
    const empty = D.headers.filter(h => infoOf(h).hidden === 'empty');
    const dups = D.headers.filter(h => infoOf(h).hidden === 'duplicate');
    $('repConsts').innerHTML = `<summary>Settings that never change (${consts.length} constant, ${zeros.length} always 0${empty.length ? `, ${empty.length} empty` : ''}${dups.length ? `, ${dups.length} duplicate` : ''})</summary>
        <div class="kv">${consts.map(c => `<div><span>${esc(c)}</span><b>${esc(infoOf(c).constValue)}</b></div>`).join('')}</div>
        ${zeros.length ? `<p class="muted small">Always 0: ${esc(zeros.join(', '))}</p>` : ''}
        ${empty.length ? `<p class="muted small">Empty: ${esc(empty.join(', '))}</p>` : ''}
        ${dups.length ? `<p class="muted small">Identical to another column: ${esc(dups.map(c => `${c} = ${infoOf(c).duplicateOf}`).join(', '))}</p>` : ''}`;
}

async function copySummary(facts) {
    const head = `Health log report: ${D.fileName}\n${scopeText()}\n\n`;
    const text = head + facts.map(f => `${f.sub ? '    ' : ''}- ${f.text}`).join('\n') + `\n\n(Health Log Viewer ${APP_VERSION})`;
    const html = `<p><b>Health log report: ${esc(D.fileName)}</b><br>${esc(scopeText())}</p><ul>${facts.map(f => `<li>${f.flag ? '<b style="color:#B91C1C">▲</b> ' : ''}${esc(f.text)}</li>`).join('')}</ul><p style="color:#71717A;font-size:11px">Health Log Viewer ${esc(APP_VERSION)}</p>`;
    try {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
        toast('Summary copied. Paste it into your email or document.');
    } catch (e) {
        try { await navigator.clipboard.writeText(text); toast('Summary copied as plain text.'); } catch (e2) { toast('Copying isn\'t allowed here.'); }
    }
}

// ---------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------
function go(hash) {
    if (location.hash === hash) route(); else location.hash = hash;
}

function route() {
    const h = location.hash || '';
    const page = $('page');
    stopGpsPlay();
    destroyFigures();
    if (miniMap) { miniMap.remove(); miniMap = null; }
    if (gpsView.map && !h.startsWith('#/gps')) { gpsView.map.remove(); gpsView.map = null; gpsView.fig = null; }
    const loaded = !!D;
    document.body.classList.toggle('loaded', loaded);
    $('viewDrop').classList.toggle('hidden', loaded);
    $('viewApp').classList.toggle('hidden', !loaded);
    document.querySelectorAll('.tabs a').forEach(a => a.classList.remove('on'));
    if (!loaded) return;
    let view = 'overview';
    if (h.startsWith('#/s/')) view = 'detail';
    else if (h === '#/plot') view = 'plot';
    else if (h === '#/gps' && D.gps) view = 'gps';
    else if (h === '#/report') view = 'report';
    else if (h === '#/health') view = 'health';
    const tab = { overview: 'overview', detail: 'overview', plot: 'plot', gps: 'gps', report: 'report', health: 'health' }[view];
    const t = document.querySelector(`.tabs a[data-tab="${tab}"]`);
    if (t) t.classList.add('on');
    page.className = 'wrap view-' + view;
    if (view === 'overview') renderOverview(page);
    else if (view === 'detail') renderDetail(page, decodeURIComponent(h.slice(4)));
    else if (view === 'plot') renderPlot(page);
    else if (view === 'gps') renderGps(page);
    else if (view === 'health') renderHealth(page);
    else renderReport(page);
}
