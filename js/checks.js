// =====================================================================
// Health Log Viewer: health check
//
// Nothing is checked until the user opens the Health tab. Then the whole log is analysed once and
// every result is one of:
//   Problem          a known tolerance or fault is violated, or the log itself is broken
//   Potential issue  an irregularity inferred from the data that an engineer should look at
//   Info             context worth knowing (clock corrections, brief glitches, saturation…)
// plus routine events (state changes such as laser bursts), grouped.
//
// Each rule names the columns it needs and skips itself ("not checked") when they're missing.
// Results are filtered to the current date range when shown; computing them is done only once.
//
// Known tolerances (from the engineers): laser diode and BBO within ±2 °C of setpoint; the diode
// TEC regulates at 40 °C (DiodeTecSetpoint_C is logged as 0). Every other threshold below was
// derived from a log of normal operation and is a "potential issue", never a hard limit.
// =====================================================================

const TIERS = {
    problem: { rank: 3, label: 'Problem', badge: 'flag' },
    issue:   { rank: 2, label: 'Potential issue', badge: 'warn' },
    info:    { rank: 1, label: 'Info', badge: 'info' }
};
const DIODE_SETPOINT_C = 40;
const TEMP_TOL_C = 2;
const MIN = 60000;

let healthMarks = false;            // findings drawn on charts, cards and sessions (after the user opens Health)

// One occurrence of a finding. Its text is built only when shown (a noisy log can have thousands).
class Part {
    constructor(i0, i1, seg, text) { this.i0 = i0; this.i1 = i1; this.seg = seg; this._t = text; }
    get text() { if (typeof this._t === 'function') this._t = this._t(); return this._t; }
    set text(t) { this._t = t; }
}

function getHealth() {
    if (!D.health) {
        const t0 = performance.now();
        D.health = computeHealth();
        D.health.ms = performance.now() - t0;
    }
    return D.health;
}

// Fixed limits drawn on charts (known tolerances only)
function knownLimits() {
    const out = [];
    const mode = col => {
        const v = values(col), counts = new Map();
        for (let i = 0; i < D.n; i += 7) { const x = v[i]; if (x === x && x !== 0) counts.set(x, (counts.get(x) || 0) + 1); }
        let best = NaN, c = 0;
        counts.forEach((k, x) => { if (k > c) { c = k; best = x; } });
        return best;
    };
    if (D.info.LaserDiodeTemp_C) {
        const sp = D.info.DiodeTecSetpoint_C ? mode('DiodeTecSetpoint_C') : NaN;
        const s = sp === sp ? sp : DIODE_SETPOINT_C;
        out.push({ col: 'LaserDiodeTemp_C', lo: s - TEMP_TOL_C, hi: s + TEMP_TOL_C, label: `${fmt(s)} ± ${TEMP_TOL_C} °C` });
    }
    if (D.info.LaserBBOTemp_C && D.info.BBOTecSetpoint_C) {
        const s = mode('BBOTecSetpoint_C');
        if (s === s) out.push({ col: 'LaserBBOTemp_C', lo: s - TEMP_TOL_C, hi: s + TEMP_TOL_C, label: `${fmt(s)} ± ${TEMP_TOL_C} °C` });
    }
    return out;
}

// ---------------------------------------------------------------------
// Results for a time range
// ---------------------------------------------------------------------
function healthInScope(rows) {
    const H = getHealth(), segOf = D.tl.segOf;
    const segTier = new Int8Array(D.tl.segments.length);
    const list = [];
    H.findings.forEach(f => {
        const parts = f.parts.filter(p => p.i1 >= rows.i0 && p.i0 <= rows.i1);
        if (!parts.length) return;
        const g = Object.assign({}, f, { parts, text: f.say ? f.say(parts) : f.title });
        list.push(g);
        const rank = TIERS[f.tier].rank;
        if (rank >= 2) parts.forEach(p => {
            const a = segOf[p.i0], b = segOf[p.i1];
            for (let k = Math.max(0, a); k <= b; k++) if (rank > segTier[k]) segTier[k] = rank;
        });
    });
    list.sort((a, b) => TIERS[b.tier].rank - TIERS[a.tier].rank || a.parts[0].i0 - b.parts[0].i0);
    const count = t => list.filter(f => f.tier === t).length;
    return { list, segTier, notes: H.notes, skipped: H.skipped, events: eventsInScope(rows),
             counts: { problem: count('problem'), issue: count('issue'), info: count('info') } };
}

// Routine events in a time range: on/off episodes and state changes, grouped per channel
function eventsInScope(rows) {
    const H = getHealth(), out = [];
    H.events.forEach(ev => {
        const occ = ev.occ.filter(o => o.i1 >= rows.i0 && o.i0 <= rows.i1);
        if (!occ.length) return;
        const sessions = new Set(occ.map(o => o.seg)).size;
        let text;
        if (ev.kind === 'on') {
            const d = occ.map(o => o.d).sort((a, b) => a - b);
            text = `${ev.col} on ${occ.length.toLocaleString()} time${occ.length > 1 ? 's' : ''} in ${sessions} session${sessions > 1 ? 's' : ''} (median ${formatDuration(d[d.length >> 1])}, longest ${formatDuration(d[d.length - 1])})`;
        } else {
            const vals = [...new Set(occ.map(o => o.to))].slice(0, 8);
            text = `${ev.col} changed ${occ.length.toLocaleString()} time${occ.length > 1 ? 's' : ''} in ${sessions} session${sessions > 1 ? 's' : ''} (to ${vals.join(', ')}${vals.length === 8 ? '…' : ''})`;
        }
        out.push({ col: ev.col, sub: ev.sub, text, occ, n: occ.length });
    });
    return out.sort((a, b) => b.n - a.n);
}

// ---------------------------------------------------------------------
// The analysis (whole log, once)
// ---------------------------------------------------------------------
function computeHealth() {
    const H = { findings: [], notes: [], skipped: [], events: [], boots: null, timing: {} };
    const tl = D.tl, segs = tl.segments, xv = tl.virtual, dt = tl.medianDt, n = D.n, T = D.times, segOf = tl.segOf;
    const info = c => D.info[c];
    const exists = c => !!(info(c) && info(c).kind !== 'empty');
    const varies = c => exists(c) && !info(c).constant;
    const V = c => values(c);
    const subOf = c => { const s = D.subs.find(x => x.cols.includes(c)); return s ? s.id : 'other'; };
    const dur = (a, b) => xv[b] - xv[a] + dt;
    const at = i => `${fmtDayShort(T[i])} ${hm(T[i])}`;
    const sname = k => `session ${k + 1}`;
    const plural = (k, w) => `${k.toLocaleString()} ${w}${k === 1 ? '' : 's'}`;
    const part = (i0, i1, text, extra) => Object.assign(new Part(i0, i1, segOf[i0], text), extra || {});
    const nSess = parts => new Set(parts.map(p => p.seg)).size;
    const sumDur = parts => parts.reduce((a, p) => a + dur(p.i0, p.i1), 0);
    const span = parts => {
        const a = T[parts[0].i0], b = T[parts[parts.length - 1].i1];
        return fmtDay(a) === fmtDay(b) ? fmtDayShort(a) : `${fmtDayShort(a)} – ${fmtDayShort(b)}`;
    };
    const add = f => { if (f.parts.length) { f.id = H.findings.length; H.findings.push(f); } };
    const runs = (i0, i1, pred) => {
        const out = [];
        let a = -1;
        for (let i = i0; i <= i1; i++) {
            if (pred(i)) { if (a < 0) a = i; } else if (a >= 0) { out.push([a, i - 1]); a = -1; }
        }
        if (a >= 0) out.push([a, i1]);
        return out;
    };
    const quickRestart = k => k > 0 && segs[k].start - segs[k - 1].end < 2 * MIN && segs[k].start > segs[k - 1].end;
    const rule = (title, needs, fn) => {
        const missing = needs.filter(c => !exists(c));
        if (missing.length) { H.skipped.push({ title, needs: missing }); return; }
        const t0 = performance.now();
        try { fn(); } catch (e) { console.error('Health rule failed:', title, e); H.skipped.push({ title, needs: [], error: String(e.message || e) }); }
        H.timing[title] = Math.round(performance.now() - t0);
    };

    // ----- Temperatures within ±2 °C of setpoint (known tolerance) -----
    const tolerance = (label, col, spOf, spText, spCol) => {
        const v = V(col), lasing = exists('LaserOutput') ? V('LaserOutput') : null;
        const out = [], brief = [], never = [];
        segs.forEach(s => {
            let settled = -1, valid = 0, mn = Infinity, mx = -Infinity;
            for (let i = s.i0; i <= s.i1; i++) {
                const x = v[i], sp = spOf(i);
                if (x !== x || sp !== sp) continue;
                valid++;
                if (x < mn) mn = x;
                if (x > mx) mx = x;
                if (settled < 0 && Math.abs(x - sp) <= TEMP_TOL_C) settled = i;
            }
            if (settled < 0) {
                if (valid * dt >= 3 * MIN) never.push(part(s.i0, s.i1, `read ${fmt(mn)}${mx > mn ? ` to ${fmt(mx)}` : ''} °C for ${formatDuration(valid * dt)} · ${sname(s.idx)}, ${at(s.i0)}`));
                return;
            }
            runs(settled, s.i1, i => { const x = v[i], sp = spOf(i); return x === x && sp === sp && Math.abs(x - sp) > TEMP_TOL_C; }).forEach(([a, b]) => {
                let pk = v[a], dev = 0;
                for (let i = a; i <= b; i++) { const d = Math.abs(v[i] - spOf(i)); if (d > dev) { dev = d; pk = v[i]; } }
                let las = false;
                if (lasing) for (let i = a; i <= b; i++) if (lasing[i] === 1) { las = true; break; }
                const d = dur(a, b);
                (d >= 15000 ? out : brief).push(part(a, b, () => `${fmt(pk)} °C for ${formatDuration(d)}${las ? ' while lasing' : ''} · ${sname(s.idx)}, ${at(a)}`, { peak: pk, dev, d }));
            });
        });
        const cols = [col, spCol, lasing ? 'LaserOutput' : null].filter(c => c && varies(c));
        add({ rule: 'tol-' + col, tier: 'problem', sub: subOf(col), cols, parts: out,
              say: p => { const w = p.reduce((a, b) => b.dev > a.dev ? b : a); return `${label} outside ${spText} ± ${TEMP_TOL_C} °C (known tolerance) ${plural(p.length, 'time')} in ${plural(nSess(p), 'session')} (peak ${fmt(w.peak)} °C, longest ${formatDuration(Math.max(...p.map(x => x.d)))})`; } });
        add({ rule: 'tolbrief-' + col, tier: 'issue', sub: subOf(col), cols, parts: brief,
              say: p => `${label} briefly outside ${spText} ± ${TEMP_TOL_C} °C (under 15 s) ${plural(p.length, 'time')} in ${plural(nSess(p), 'session')}` });
        add({ rule: 'tolnever-' + col, tier: 'problem', sub: subOf(col), cols, parts: never,
              say: p => `${label} never came within ${TEMP_TOL_C} °C of ${spText} °C in ${plural(nSess(p), 'session')} of 3 min or more` });
    };
    rule('Laser diode temperature within 40 ± 2 °C', ['LaserDiodeTemp_C'], () => {
        const spRaw = exists('DiodeTecSetpoint_C') ? info('DiodeTecSetpoint_C').store.arr : null;
        const spOf = spRaw ? (i => (spRaw[i] === spRaw[i] && spRaw[i] !== 0 ? spRaw[i] : DIODE_SETPOINT_C)) : () => DIODE_SETPOINT_C;
        let logged = false;
        if (spRaw) for (let i = 0; i < n; i += 3) if (spRaw[i] === spRaw[i] && spRaw[i] !== 0) { logged = true; break; }
        if (spRaw && !logged) H.notes.push(`DiodeTecSetpoint_C is always 0 in this log; the diode check uses ${DIODE_SETPOINT_C} °C.`);
        tolerance('Laser diode', 'LaserDiodeTemp_C', spOf, `${DIODE_SETPOINT_C}`, logged ? 'DiodeTecSetpoint_C' : null);
    });
    rule('BBO temperature within ±2 °C of its setpoint', ['LaserBBOTemp_C', 'BBOTecSetpoint_C'], () => {
        const sp = V('BBOTecSetpoint_C');
        const lim = knownLimits().find(l => l.col === 'LaserBBOTemp_C');
        tolerance('BBO', 'LaserBBOTemp_C', i => (sp[i] === sp[i] && sp[i] !== 0 ? sp[i] : NaN), lim ? `${fmt(lim.lo + TEMP_TOL_C)}` : 'its setpoint', 'BBOTecSetpoint_C');
    });

    // ----- Faults the unit reported -----
    const faultCols = D.headers.filter(c => info(c).discrete && FAULT_NAME.test(c) && !OVERRIDE_NAME.test(c) && !info(c).hidden);
    faultCols.forEach(c => rule(`Faults reported in ${c}`, [c], () => {
        const v = V(c), states = info(c).states;
        const bad = states.map(s => !OK_VALUE.test(s));
        if (!bad.some(Boolean)) return;
        const sub = D.subs.find(s => s.cols.includes(c));
        const stateCol = sub && sub.cols.find(x => x !== c && /state$/i.test(x) && info(x).discrete && !info(x).hidden);
        const sv = stateCol ? V(stateCol) : null;
        const parts = [];
        segs.forEach(s => runs(s.i0, s.i1, i => v[i] === v[i] && bad[v[i]]).forEach(([a, b]) => {
            const seen = new Set();
            for (let i = a; i <= b; i++) seen.add(states[v[i]]);
            let ctxText = '';
            if (sv) {
                const st = new Set();
                for (let i = a; i <= b; i++) if (sv[i] === sv[i]) st.add(sv[i]);
                if (st.size === 1) ctxText = `, ${stateCol} stuck at ${info(stateCol).states[[...st][0]]}`;
            }
            const whole = a <= s.i0 + 1 && b >= s.i1 - 1;
            parts.push(part(a, b, `${[...seen].join(', ')} for ${formatDuration(dur(a, b))}${whole ? ' (whole session)' : ''}${ctxText} · ${sname(s.idx)}, ${at(a)}`, { states: [...seen] }));
        }));
        add({ rule: 'fault-' + c, tier: 'problem', sub: subOf(c), cols: [c, stateCol].filter(Boolean), parts,
              say: p => `${c} reported ${[...new Set(p.flatMap(x => x.states))].join(', ')} in ${plural(nSess(p), 'session')} (${formatDuration(sumDur(p))} in all)` });
    }));

    // ----- Overrides -----
    D.headers.filter(c => info(c).kind === 'boolean' && OVERRIDE_NAME.test(c) && !info(c).constant).forEach(c => rule(`${c} switched on`, [c], () => {
        const v = V(c), mid = [], on = [];
        segs.forEach(s => {
            let seenOn = false, seenOff = false;
            for (let i = s.i0; i <= s.i1; i++) { if (v[i] === 1) seenOn = true; else if (v[i] === 0) seenOff = true; }
            if (seenOn && seenOff) runs(s.i0, s.i1, i => v[i] === 1).forEach(([a, b]) => mid.push(part(a, b, `on for ${formatDuration(dur(a, b))} · ${sname(s.idx)}, ${at(a)}`)));
            else if (seenOn) on.push(part(s.i0, s.i1, `on for the whole of ${sname(s.idx)}, ${at(s.i0)}`));
        });
        add({ rule: 'ovr-mid-' + c, tier: 'issue', sub: subOf(c), cols: [c], parts: mid, say: p => `${c} switched on during a session ${plural(p.length, 'time')}` });
        add({ rule: 'ovr-' + c, tier: 'info', sub: subOf(c), cols: [c], parts: on, say: p => `${c} is on in ${plural(nSess(p), 'session')}` });
    }));

    // ----- GPS -----
    if (D.gps) rule('GPS fixes', [D.gps.lat, D.gps.lon], () => {
        const g = D.gps, val = g.valid, cols = [g.src, g.lat, g.lon].filter(c => c && exists(c));
        const st = segs.map(s => {
            let c = 0, f = -1, l = -1;
            for (let i = s.i0; i <= s.i1; i++) if (val[i]) { c++; if (f < 0) f = i; l = i; }
            return { s, c, f, l, len: s.vEnd - s.vStart + dt };
        });
        // Long stretches of power-on time without a fix
        const inRun = new Uint8Array(segs.length);
        let run = [];
        const flush = () => {
            const total = run.reduce((a, x) => a + x.len, 0);
            if (total >= 60 * MIN) {
                run.forEach(x => { inRun[x.s.idx] = 1; });
                add({ rule: 'gps-dead', tier: 'issue', sub: 'gps', cols, parts: run.map(x => part(x.s.i0, x.s.i1, `no fix in ${formatDuration(x.len)} · ${sname(x.s.idx)}, ${at(x.s.i0)}`)),
                      say: p => `No GPS fix for ${formatDuration(sumDur(p))} of power-on time across ${plural(nSess(p), 'session')} (${span(p)}): the GPS source may be missing or not working` });
            }
            run = [];
        };
        st.forEach(x => { if (x.c === 0) run.push(x); else flush(); });
        flush();
        add({ rule: 'gps-sess', tier: 'issue', sub: 'gps', cols,
              parts: st.filter(x => x.c === 0 && !inRun[x.s.idx] && x.len >= 10 * MIN).map(x => part(x.s.i0, x.s.i1, `no fix in ${formatDuration(x.len)} · ${sname(x.s.idx)}, ${at(x.s.i0)}`)),
              say: p => `No GPS fix in ${plural(nSess(p), 'session')} of 10 min or more` });
        add({ rule: 'gps-slow', tier: 'issue', sub: 'gps', cols,
              parts: st.filter(x => x.c > 0 && xv[x.f] - x.s.vStart > 10 * MIN).map(x => part(x.s.i0, x.f, `first fix after ${formatDuration(xv[x.f] - x.s.vStart)} · ${sname(x.s.idx)}, ${at(x.s.i0)}`)),
              say: p => `GPS took over 10 min to get a fix in ${plural(nSess(p), 'session')}` });
        add({ rule: 'gps-lost', tier: 'issue', sub: 'gps', cols,
              parts: st.filter(x => x.c > 0 && x.s.vEnd - xv[x.l] >= 10 * MIN).map(x => part(x.l, x.s.i1, `last fix ${formatDuration(x.s.vEnd - xv[x.l])} before power-off · ${sname(x.s.idx)}, ${at(x.l)}`)),
              say: p => `GPS fix lost and not regained in ${plural(nSess(p), 'session')}` });
        const la = V(g.lat), lo = V(g.lon), jumps = [];
        const R = 6371000, rad = Math.PI / 180;
        segs.forEach(s => {
            let j = -1;
            for (let i = s.i0; i <= s.i1; i++) {
                if (!val[i]) continue;
                if (j >= 0) {
                    const dLa = (la[i] - la[j]) * rad, dLo = (lo[i] - lo[j]) * rad;
                    const h = Math.sin(dLa / 2) ** 2 + Math.cos(la[j] * rad) * Math.cos(la[i] * rad) * Math.sin(dLo / 2) ** 2;
                    const d = 2 * R * Math.asin(Math.min(1, Math.sqrt(h))), secs = Math.max(1, (xv[i] - xv[j]) / 1000);
                    if (d > 500 && d / secs > 50) jumps.push(part(j, i, `${d >= 10000 ? fmt(d / 1000) + ' km' : Math.round(d) + ' m'} in ${formatDuration(secs * 1000)} (${Math.round(d / secs)} m/s) · ${sname(s.idx)}, ${at(i)}`));
                }
                j = i;
            }
        });
        add({ rule: 'gps-jump', tier: 'issue', sub: 'gps', cols, parts: jumps,
              say: p => `GPS position jumped implausibly fast ${plural(p.length, 'time')} (earlier fixes may be a stale or cached position)` });
    });

    // ----- A group of channels all reading 0 at once (board not reporting) -----
    if (D.ctx.boardRows) {
        const grp = D.ctx.boardGroup, off = D.ctx.boardOff;
        const pick = [...grp.filter(c => /board|heatsink/i.test(c)), ...grp].filter((c, k, a) => a.indexOf(c) === k).slice(0, 4);
        const whole = [], mid = [];
        segs.forEach(s => runs(s.i0, s.i1, i => off[i]).forEach(([a, b]) => {
            const all = a === s.i0 && b === s.i1;
            (all ? whole : mid).push(part(a, b, `${formatDuration(dur(a, b))}${all ? ' (whole session)' : ''} · ${sname(s.idx)}, ${at(a)}`));
        }));
        const what = `${grp.length} channels (${pick.slice(0, 2).join(', ')}…) read exactly 0 together`;
        add({ rule: 'board-mid', tier: 'issue', sub: 'system', cols: pick, parts: mid,
              say: p => `Board stopped reporting during a session ${plural(p.length, 'time')}: ${what}` });
        add({ rule: 'board', tier: 'issue', sub: 'system', cols: pick, parts: whole,
              say: p => `Board not reporting in ${plural(nSess(p), 'session')} (${formatDuration(sumDur(p))}): ${what}` });
    }

    // ----- A channel that normally reports, reading 0 for a whole session -----
    rule('Channels not reporting for a whole session', [], () => {
        const off = D.ctx.boardOff;
        // Measurements only: channels that change within most sessions (not settings), and not
        // channels that are 0 whenever a switch is off (a rangefinder range with no target)
        const cand = D.headers.filter(c => varies(c) && !info(c).hidden && info(c).numeric && info(c).unit && !info(c).laneable && !D.ctx.gates[c] && !(D.gps && D.gps.masked.has(c)));
        const bySub = new Map();
        cand.forEach(c => {
            const a = info(c).store.arr;
            const dead = [];
            let eligible = 0, moving = 0;
            segs.forEach(s => {
                let rows = 0, zero = 0, changes = 0, prev = NaN;
                for (let i = s.i0; i <= s.i1; i++) {
                    const x = a[i];
                    if (off[i] || x !== x) continue;
                    rows++;
                    if (x === 0) zero++;
                    if (prev === prev && x !== prev) changes++;
                    prev = x;
                }
                if (rows * dt < MIN) return;
                eligible++;
                if (zero === rows) dead.push(s.idx);
                else if (changes >= 2) moving++;
            });
            if (!dead.length || dead.length > eligible / 2 || moving < 0.5 * (eligible - dead.length)) return;
            const sub = subOf(c);
            if (!bySub.has(sub)) bySub.set(sub, new Map());
            dead.forEach(k => { const m = bySub.get(sub); if (!m.has(k)) m.set(k, []); m.get(k).push(c); });
        });
        bySub.forEach((m, sub) => {
            const subName = (D.subs.find(s => s.id === sub) || { name: sub }).name;
            const ks = [...m.keys()].sort((a, b) => a - b);
            const cols = [...new Set([...m.values()].flat())];
            const parts = ks.map(k => part(segs[k].i0, segs[k].i1, `${m.get(k).join(', ')} at 0 for ${formatDuration(segs[k].vEnd - segs[k].vStart + dt)}${quickRestart(k) ? ' (after a quick restart)' : ''} · ${sname(k)}, ${at(segs[k].i0)}`, { quick: quickRestart(k) }));
            const allQuick = segs.filter((s, k) => quickRestart(k)).length;
            add({ rule: 'dead-' + sub, tier: 'issue', sub, cols, parts,
                  say: p => {
                      const q = p.filter(x => x.quick).length;
                      const note = q >= 3 && allQuick ? ` · ${q} of them right after a quick restart (${Math.round(100 * q / p.length)}% vs ${Math.round(100 * allQuick / segs.length)}% of all sessions)` : '';
                      return `${subName} not reporting (${cols.slice(0, 3).join(', ')} read 0) in ${plural(nSess(p), 'session')}, ${formatDuration(sumDur(p))}${note}`;
                  } });
        });
    });

    // ----- Channels that normally change every few samples, stuck at one value -----
    rule('Frozen channels', [], () => {
        const cand = D.headers.filter(c => varies(c) && !info(c).hidden && info(c).numeric && !info(c).laneable && !info(c).counter && !(D.gps && D.gps.masked.has(c)));
        const holds = [];
        const fastCols = [];
        // Runs of identical values within a session: visit(len, firstRow, lastRow)
        const holdRuns = (v, visit) => {
            let steps = 0, changes = 0;
            segs.forEach(s => {
                let len = 0, prev = NaN;
                for (let i = s.i0; i <= s.i1; i++) {
                    const x = v[i];
                    if (x !== x) { if (len) visit(len, i - len, i - 1); len = 0; prev = NaN; continue; }
                    if (prev === prev) { steps++; if (x !== prev) { changes++; visit(len, i - len, i - 1); len = 0; } }
                    len++;
                    prev = x;
                }
                if (len) visit(len, s.i1 - len + 1, s.i1);
            });
            return { steps, changes };
        };
        cand.forEach(c => {
            const v = V(c), hist = new Map();
            let runsN = 0;
            const { steps, changes } = holdRuns(v, len => { hist.set(len, (hist.get(len) || 0) + 1); runsN++; });
            if (steps < 100 || changes / steps < 0.5) return;
            fastCols.push(c);
            let p999 = 0, acc = 0;
            for (const len of [...hist.keys()].sort((a, b) => a - b)) { acc += hist.get(len); p999 = len; if (acc >= 0.999 * runsN) break; }
            const thr = Math.max(Math.ceil(5 * MIN / dt), 3 * p999);
            holdRuns(v, (len, a, b) => { if (len >= thr) holds.push({ c, a, b }); });
        });
        holds.sort((x, y) => x.a - y.a);
        const parts = [];
        holds.forEach(h => {
            const last = parts[parts.length - 1];
            if (last && Math.abs(h.a - last.i0) <= 2 && segOf[h.a] === last.seg) { last.cols.push(h.c); last.i1 = Math.min(last.i1, h.b); return; }
            parts.push(part(h.a, h.b, '', { cols: [h.c] }));
        });
        parts.forEach(p => {
            // other channels that changed just before and froze over the same stretch
            cand.forEach(c => {
                if (p.cols.includes(c)) return;
                const v = V(c), x0 = v[p.i0];
                if (x0 !== x0) return;
                let valid = 0, same = true;
                for (let i = p.i0; i <= p.i1; i++) { if (v[i] !== v[i]) continue; valid++; if (v[i] !== x0) { same = false; break; } }
                if (!same || valid < 0.9 * (p.i1 - p.i0 + 1)) return;
                const s = segs[p.seg];
                let changed = false;
                for (let i = Math.max(s.i0 + 1, p.i0 - 60); i < p.i0; i++) if (v[i] === v[i] && v[i - 1] === v[i - 1] && v[i] !== v[i - 1]) { changed = true; break; }
                if (changed) p.cols.push(c);
            });
            p.text = `${p.cols.join(' and ')} frozen for ${formatDuration(dur(p.i0, p.i1))} · ${sname(p.seg)}, ${at(p.i0)}`;
        });
        const cols = [...new Set(parts.flatMap(p => p.cols))];
        add({ rule: 'frozen', tier: 'issue', sub: parts.length ? subOf(parts[0].cols[0]) : 'other', cols, parts,
              say: p => { const cnt = new Map(); p.forEach(x => x.cols.forEach(c => cnt.set(c, (cnt.get(c) || 0) + 1))); return `${[...cnt.keys()].sort((a, b) => cnt.get(b) - cnt.get(a)).slice(0, 3).join(', ')} stopped updating ${plural(p.length, 'time')} (up to ${formatDuration(Math.max(...p.map(x => dur(x.i0, x.i1))))}) although they normally change every few samples: stale data?`; } });
    });

    // ----- Physically implausible temperatures -----
    D.headers.filter(c => varies(c) && info(c).unit && info(c).unit.key === 'temp_c').forEach(c => {
        const v = V(c), parts = [];
        segs.forEach(s => runs(s.i0, s.i1, i => v[i] === v[i] && (v[i] < -40 || v[i] > 150)).forEach(([a, b]) => {
            let mn = Infinity, mx = -Infinity;
            for (let i = a; i <= b; i++) { mn = Math.min(mn, v[i]); mx = Math.max(mx, v[i]); }
            parts.push(part(a, b, `${fmt(mn)}${mx > mn ? ` to ${fmt(mx)}` : ''} °C for ${formatDuration(dur(a, b))} · ${sname(s.idx)}, ${at(a)}`, { mn, mx }));
        }));
        add({ rule: 'implausible-' + c, tier: 'issue', sub: subOf(c), cols: [c], parts,
              say: p => `${c} read physically implausible values (${fmt(Math.min(...p.map(x => x.mn)))} to ${fmt(Math.max(...p.map(x => x.mx)))} °C) ${plural(p.length, 'time')} in ${plural(nSess(p), 'session')}` });
    });

    // ----- Fan off while the board is above the fan-on temperature -----
    rule('Fan on when hot', ['FanState', 'PeripheralBoardTemp_C', 'TecFanOnTemp_C'], () => {
        const f = V('FanState'), bt = V('PeripheralBoardTemp_C'), thr = V('TecFanOnTemp_C');
        const offState = info('FanState').states.map(s => /off/i.test(s));
        const parts = [];
        segs.forEach(s => runs(s.i0, s.i1, i => f[i] === f[i] && offState[f[i]] && bt[i] === bt[i] && thr[i] === thr[i] && thr[i] > 0 && bt[i] > thr[i]).forEach(([a, b]) => {
            if (b - a < 1) return;
            let pk = -Infinity;
            for (let i = a; i <= b; i++) pk = Math.max(pk, bt[i]);
            parts.push(part(a, b, `board up to ${fmt(pk)} °C (fan-on ${fmt(thr[a])} °C) for ${formatDuration(dur(a, b))} · ${sname(s.idx)}, ${at(a)}`, { pk }));
        }));
        add({ rule: 'fan', tier: 'issue', sub: 'thermal', cols: ['FanState', 'PeripheralBoardTemp_C', 'TecFanOnTemp_C'], parts,
              say: p => `Fan off while PeripheralBoardTemp_C was above the fan-on temperature in ${plural(nSess(p), 'session')} (up to ${fmt(Math.max(...p.map(x => x.pk)))} °C)` });
    });

    // ----- Power-ons, logging gaps and restarts -----
    // A real power-on starts with the same values every time (rangefinder off, gain 0, laser off…).
    // A new session whose first row instead carries on from the previous one means the logger
    // stopped while the unit kept running.
    rule('Logging gaps and restarts', [], () => {
        const cols = D.headers.filter(c => varies(c) && !info(c).hidden && (info(c).discrete || (info(c).numeric && info(c).distinct <= 16)));
        const firstVal = (c, s) => { const v = V(c); for (let i = s.i0; i <= Math.min(s.i1, s.i0 + 1); i++) if (v[i] === v[i]) return v[i]; return NaN; };
        const lastVal = (c, s) => { const v = V(c); for (let i = s.i1; i >= Math.max(s.i0, s.i1 - 1); i--) if (v[i] === v[i]) return v[i]; return NaN; };
        const defaults = new Map();
        if (segs.length >= 5) cols.forEach(c => {
            const cnt = new Map();
            let tot = 0;
            segs.forEach(s => { const x = firstVal(c, s); if (x === x) { tot++; cnt.set(x, (cnt.get(x) || 0) + 1); } });
            let best = NaN, bc = 0;
            cnt.forEach((k, x) => { if (k > bc) { bc = k; best = x; } });
            if (tot >= 5 && bc >= 0.9 * tot) defaults.set(c, best);
        });
        const boots = segs.map(() => true), outages = [];
        // a state the unit reached during the previous session (not one stuck all along, e.g. by a fault)
        const reached = (c, s, x) => { const v = V(c); for (let i = s.i0; i <= s.i1; i++) if (v[i] === v[i] && v[i] !== x) return true; return false; };
        segs.forEach((s, k) => {
            const p = segs[k - 1];
            if (!k || s.start <= p.end || s.start - p.end > 10 * MIN || D.ctx.boardOff[s.i0] || D.ctx.boardOff[p.i1]) return;
            const carried = [];
            defaults.forEach((d, c) => { const x = firstVal(c, s); if (x === x && x !== d && x === lastVal(c, p) && reached(c, p, x)) carried.push(c); });
            if (carried.length >= 2) {
                boots[k] = false;
                outages.push(part(segs[k - 1].i1, s.i0, `${formatDuration(s.start - segs[k - 1].end)} without rows between ${sname(k - 1)} and ${sname(k)}, ${at(s.i0)}; still set: ${carried.slice(0, 3).map(c => `${c} = ${displayValue(c, firstVal(c, s))}`).join(', ')}`, { gap: s.start - segs[k - 1].end, carried }));
            }
        });
        H.boots = boots;
        add({ rule: 'outage', tier: 'problem', sub: 'system', cols: [...new Set(outages.flatMap(p => p.carried))].slice(0, 4), parts: outages,
              say: p => `Logging stopped ${plural(p.length, 'time')} while the unit kept running (longest ${formatDuration(Math.max(...p.map(x => x.gap)))}): no power-on in between, states carried over` });

        // Several power-ons in quick succession
        const lasing = exists('LaserOutput') ? V('LaserOutput') : null;
        const links = segs.map((s, k) => k > 0 && boots[k] && s.start - segs[k - 1].end < 2 * MIN && s.start > segs[k - 1].end ? k : -1).filter(k => k > 0);
        const clusters = [];
        for (let a = 0; a < links.length;) {
            let b = a;
            while (b + 1 < links.length && segs[links[b + 1]].start - segs[links[a] - 1].end <= 30 * MIN) b++;
            if (b - a + 1 >= 3) {
                const ch = [];
                for (let k = links[a] - 1; k <= links[b]; k++) ch.push(k);
                clusters.push(ch);
                a = b + 1;
            } else a++;
        }
        clusters.forEach(ch => {
            const a = segs[ch[0]], b = segs[ch[ch.length - 1]];
            const endedLasing = lasing ? ch.slice(0, -1).filter(k => lasing[segs[k].i1] === 1).length : 0;
            add({ rule: 'restarts', tier: 'issue', sub: 'system', cols: [lasing ? 'LaserOutput' : null, exists('TotalBoardCurrent_A') ? 'TotalBoardCurrent_A' : null].filter(Boolean),
                  parts: ch.map(k => part(segs[k].i0, segs[k].i1, `${sname(k)}, ${at(segs[k].i0)}, ${formatDuration(segs[k].end - segs[k].start)}${k > ch[0] ? ` after ${formatDuration(segs[k].start - segs[k - 1].end)} off` : ''}`)),
                  say: () => `${ch.length - 1} quick restarts within ${formatDuration(b.start - a.end)} (${fmtDayShort(a.end)} ${hm(a.end)}), each after under 2 min off${endedLasing ? `; ${endedLasing} of the sessions before them ended while the laser was on` : ''}: possible brownouts or resets` });
        });

        // Short stalls inside sessions
        const stalls = [];
        segs.forEach(s => { for (let i = s.i0 + 1; i <= s.i1; i++) { const d = T[i] - T[i - 1]; if (d > 1.5 * dt) stalls.push(i); } });
        const stallText = i => () => `${formatDuration(T[i] - T[i - 1])} between samples (normally ${formatDuration(dt)}) · ${sname(segOf[i])}, ${at(i)}`;
        const grouped = [], single = [];
        stalls.forEach((i, k) => {
            const near = (stalls[k - 1] !== undefined && segOf[stalls[k - 1]] === segOf[i] && xv[i] - xv[stalls[k - 1]] <= 10 * MIN) ||
                         (stalls[k + 1] !== undefined && segOf[stalls[k + 1]] === segOf[i] && xv[stalls[k + 1]] - xv[i] <= 10 * MIN);
            (near ? grouped : single).push(part(i - 1, i, stallText(i)));
        });
        add({ rule: 'stalls', tier: 'issue', sub: 'system', cols: [], parts: grouped, say: p => `Logging stalled ${plural(p.length, 'time')} in quick succession in ${plural(nSess(p), 'session')}` });
        add({ rule: 'stall', tier: 'info', sub: 'system', cols: [], parts: single, say: p => `${plural(p.length, 'longer gap')} between samples (single, inside a session)` });

        // Clock steps backwards
        const small = [], big = [];
        tl.clock.forEach(c => (c.merged ? small : big).push(part(Math.max(0, c.i - 1), c.i, `${c.merged ? 'corrected' : 'went back'} by ${formatDuration(-c.dt)} · ${sname(segOf[c.i])}, ${at(c.i)}`)));
        add({ rule: 'clock-back', tier: 'issue', sub: 'system', cols: [], parts: big, say: p => `Clock went back ${plural(p.length, 'time')} (up to ${formatDuration(Math.max(...tl.clock.filter(c => !c.merged).map(c => -c.dt)))}): timestamps around there are unreliable` });
        add({ rule: 'clock-small', tier: 'info', sub: 'system', cols: [], parts: small, say: p => `Clock corrected by a few seconds ${plural(p.length, 'time')} without a restart (kept as one session)` });

        // Rows written in blocks: the last few seconds of each session are lost at power-off
        if (segs.length >= 20) {
            let best = null;
            for (let k = 3; k <= 12; k++) {
                const cnt = new Array(k).fill(0);
                segs.forEach(s => cnt[s.rows % k]++);
                const r = cnt.indexOf(Math.max(...cnt)), share = cnt[r] / segs.length;
                if (share >= 0.9 && (!best || share > best.share)) best = { k, r, share };
            }
            if (best) H.notes.push(`Rows seem to be written in blocks of ${best.k} (${Math.round(100 * best.share)}% of sessions have ${best.k}×m + ${best.r} rows): up to ${formatDuration((best.k - 1) * dt)} may be missing at the end of each session, so a session can appear to end mid-activity.`);
        }
    });

    // ----- Counters (values that only go up) -----
    D.headers.filter(c => info(c).counter).forEach(c => rule(`${c} counts up`, [c], () => {
        const a = info(c).store.arr, mr = info(c).maskRows, ok = i => a[i] === a[i] && !(mr && mr[i]);
        const spikes = [], drops = [], resets = [];
        let best = -Infinity, bestSeg = -1;
        segs.forEach(s => {
            const idx = [];
            for (let i = s.i0; i <= s.i1; i++) if (ok(i)) idx.push(i);
            if (!idx.length) return;
            if (best > -Infinity && a[idx[0]] < best) resets.push(part(s.i0, s.i0, `${fmt(best)} → ${fmt(a[idx[0]])} between ${sname(bestSeg)} and ${sname(s.idx)}, ${at(s.i0)}`));
            for (let k = 1; k < idx.length; k++) {
                const x = a[idx[k]], p = a[idx[k - 1]];
                if (x >= p) continue;
                // a rise that falls back within two samples: an unsaved value shown briefly
                const before = idx.slice(Math.max(0, k - 4), k - 1).map(i => a[i]);
                const i1 = idx[k];
                if (before.some(y => y <= x)) spikes.push(part(idx[k - 1], i1, () => `${fmt(p)} for a moment, then back to ${fmt(x)} · ${sname(s.idx)}, ${at(i1)}`));
                else drops.push(part(idx[k - 1], idx[k], `${fmt(p)} → ${fmt(x)} · ${sname(s.idx)}, ${at(idx[k])}`));
            }
            let mx = -Infinity;
            idx.forEach(i => { mx = Math.max(mx, values(c)[i]); });
            best = mx;
            bestSeg = s.idx;
        });
        add({ rule: 'cnt-drop-' + c, tier: 'problem', sub: subOf(c), cols: [c], parts: drops, say: p => `${c} went down during a session ${plural(p.length, 'time')}` });
        add({ rule: 'cnt-reset-' + c, tier: 'issue', sub: subOf(c), cols: [c], parts: resets, say: p => `${c} went back between sessions ${plural(p.length, 'time')} (${p[0].text.split(' between')[0]}): reset, or a different unit?` });
        add({ rule: 'cnt-spike-' + c, tier: 'info', sub: subOf(c), cols: [c], parts: spikes, say: p => `${c} showed a higher value for a moment before falling back ${plural(p.length, 'time')} (drawn without these)` });
        // Lifetime counter against the logged laser-on time, since the last reset
        if (/lifetime/i.test(c) && info(c).unit && info(c).unit.key === 's' && exists('LaserOutput')) {
            const las = V('LaserOutput'), cv = values(c);
            const start = resets.length ? resets[resets.length - 1].i0 : 0;
            let first = NaN, last = NaN, onRows = 0;
            for (let i = start; i < n; i++) { if (cv[i] === cv[i]) { if (first !== first) first = cv[i]; last = cv[i]; } if (las[i] === 1) onRows++; }
            const grown = last - first, lased = onRows * dt / 1000;
            if (lased >= 600 && grown < 0.9 * lased) {
                const ps = segs.filter(s => s.i0 >= start && las.subarray(s.i0, s.i1 + 1).includes(1)).map(s => part(s.i0, s.i1, `${sname(s.idx)}, ${at(s.i0)}`));
                add({ rule: 'cnt-accrual-' + c, tier: 'issue', sub: subOf(c), cols: [c, 'LaserOutput'], parts: ps,
                      say: () => `${c} grew ${fmt(grown)} s while the log shows ${fmt(lased)} s of laser-on time (${Math.round(100 * grown / lased)}%) since ${fmtDayShort(T[start])}: time may be lost when power drops before the counter is saved` });
            }
        }
    }));

    // ----- Smaller product-specific checks (Info) -----
    rule('Motor within its soft limits', ['MotorPosition', 'MotorMinCounts', 'MotorMaxCounts'], () => {
        const p = V('MotorPosition'), lo = V('MotorMinCounts'), hi = V('MotorMaxCounts'), far = [], near = [];
        segs.forEach(s => runs(s.i0, s.i1, i => p[i] === p[i] && lo[i] === lo[i] && hi[i] > lo[i] && (p[i] < lo[i] || p[i] > hi[i])).forEach(([a, b]) => {
            let worst = 0;
            for (let i = a; i <= b; i++) worst = Math.max(worst, lo[i] - p[i], p[i] - hi[i]);
            const pr = part(a, b, `${fmt(worst)} counts past the limit for ${formatDuration(dur(a, b))} · ${sname(s.idx)}, ${at(a)}`);
            (worst > 0.01 * (hi[a] - lo[a]) ? far : near).push(pr);
        }));
        const cols = ['MotorPosition', 'MotorMinCounts', 'MotorMaxCounts'];
        add({ rule: 'motor-limit', tier: 'problem', sub: 'motor', cols, parts: far, say: p => `MotorPosition beyond its soft limits ${plural(p.length, 'time')}` });
        add({ rule: 'motor-limit-near', tier: 'info', sub: 'motor', cols, parts: near, say: p => `MotorPosition a few counts past its soft limit ${plural(p.length, 'time')} in ${plural(nSess(p), 'session')}` });
    });
    rule('Rangefinder returns while powered', ['RangefinderSetVoltage_V', 'MeasuredRange_m'], () => {
        const pw = V('RangefinderSetVoltage_V'), r = V('MeasuredRange_m'), parts = [];
        segs.forEach(s => runs(s.i0, s.i1, i => pw[i] > 0).forEach(([a, b]) => {
            let k = a;
            while (k <= b && !(r[k] > 0)) k++;
            if (k > b ? dur(a, b) >= MIN : xv[k] - xv[a] >= MIN) parts.push(part(a, k > b ? b : k, `${k > b ? 'no return in' : 'first return after'} ${formatDuration(k > b ? dur(a, b) : xv[k] - xv[a])} · ${sname(s.idx)}, ${at(a)}`));
        }));
        add({ rule: 'rf-noreturn', tier: 'info', sub: 'rangefinder', cols: ['RangefinderSetVoltage_V', 'MeasuredRange_m', 'SignalAmplitude'].filter(exists), parts,
              say: p => `Rangefinder powered for a minute or more without a return ${plural(p.length, 'time')} (depends on the target)` });
    });
    rule('Signal saturation', ['SignalAmplitude'], () => {
        const v = V('SignalAmplitude'), mx = columnStats('SignalAmplitude', 0, n - 1);
        if (!mx || !(mx.max > 0)) return;
        const parts = [];
        segs.forEach(s => runs(s.i0, s.i1, i => v[i] >= mx.max).forEach(([a, b]) => { if (dur(a, b) >= 5 * MIN) parts.push(part(a, b, `at ${fmt(mx.max)} for ${formatDuration(dur(a, b))} · ${sname(s.idx)}, ${at(a)}`)); }));
        add({ rule: 'sat', tier: 'info', sub: 'rangefinder', cols: ['SignalAmplitude'], parts, say: p => `SignalAmplitude at full scale for 5 min or more in ${plural(nSess(p), 'session')}` });
    });

    // ----- Settings that changed between sessions -----
    rule('Settings changed between sessions', [], () => {
        const settings = D.headers.filter(c => varies(c) && !info(c).hidden && info(c).numeric && !info(c).counter && !(D.gps && D.gps.masked.has(c)));
        const per = new Map();
        settings.forEach(c => {
            const v = V(c), sv = [];
            let isSetting = true;
            segs.forEach(s => {
                let x0 = NaN;
                for (let i = s.i0; i <= s.i1 && isSetting; i++) { const x = v[i]; if (x !== x) continue; if (x0 !== x0) x0 = x; else if (x !== x0) isSetting = false; }
                sv.push(x0);
            });
            if (isSetting && new Set(sv.filter(x => x === x)).size > 1) per.set(c, sv);
        });
        const parts = [];
        let prev = null;
        segs.forEach((s, k) => {
            const cur = new Map();
            per.forEach((sv, c) => { if (sv[k] === sv[k]) cur.set(c, sv[k]); });
            if (!cur.size) return;
            if (prev) {
                const changed = [...cur.keys()].filter(c => prev.has(c) && prev.get(c) !== cur.get(c));
                if (changed.length) parts.push(part(s.i0, s.i0, `${changed.slice(0, 6).map(c => `${c} ${fmt(prev.get(c))} → ${fmt(cur.get(c))}`).join(', ')}${changed.length > 6 ? '…' : ''} · ${sname(k)}, ${at(s.i0)}`, { cols: changed }));
            }
            prev = cur;
        });
        add({ rule: 'settings', tier: 'info', sub: 'system', cols: [...new Set(parts.flatMap(p => p.cols))].slice(0, 6), parts,
              say: p => `Settings changed between sessions ${plural(p.length, 'time')} (${[...new Set(p.flatMap(x => x.cols))].slice(0, 4).join(', ')}…)` });
    });

    // ----- Notes about the log as a whole -----
    const never = D.headers.filter(c => c !== D.timeCol && (info(c).kind === 'empty' || (info(c).constant && Number(info(c).constValue) === 0)));
    if (never.length) H.notes.push(`${never.length} channels never report (always blank or 0): ${never.slice(0, 12).join(', ')}${never.length > 12 ? '…' : ''}.`);
    const bad = D.headers.filter(c => info(c).badValues > 0);
    if (bad.length) H.notes.push(`Some values couldn't be read as numbers: ${bad.slice(0, 6).map(c => `${c} (${info(c).badValues})`).join(', ')}.`);

    // ----- Routine events: on/off episodes and state changes -----
    D.headers.filter(c => varies(c) && !info(c).hidden && info(c).laneable && !FAULT_NAME.test(c)).forEach(c => {
        const v = V(c), lab = x => displayValue(c, x), occ = [];
        const isOn = info(c).kind === 'boolean';
        segs.forEach(s => {
            let prev = NaN, a = -1;
            for (let i = s.i0; i <= s.i1; i++) {
                const x = v[i];
                if (x !== x) continue;
                if (isOn) {
                    if (x === 1 && a < 0) a = i;
                    if (x !== 1 && a >= 0) { occ.push({ i0: a, i1: i - 1, seg: s.idx, d: dur(a, i - 1) }); a = -1; }
                } else if (prev === prev && x !== prev) occ.push({ i0: i, i1: i, seg: s.idx, to: lab(x), from: lab(prev) });
                prev = x;
            }
            if (isOn && a >= 0) occ.push({ i0: a, i1: s.i1, seg: s.idx, d: dur(a, s.i1) });
        });
        if (occ.length) H.events.push({ col: c, sub: subOf(c), kind: isOn ? 'on' : 'change', occ });
    });
    return H;
}
