// Live chart data + SMC annotations. Add-on for server.js
const path = require("path");
module.exports = function (app, candles, HTF) {
  const atr = (cs, n = 14) => {
    let s = 0;
    for (let i = cs.length - n; i < cs.length; i++) {
      const p = cs[i - 1];
      s += Math.max(cs[i].h - cs[i].l, Math.abs(cs[i].h - p.c), Math.abs(cs[i].l - p.c));
    }
    return s / n;
  };
  function swings(cs, n = 3) {
    const H = [], L = [];
    for (let i = n; i < cs.length - n; i++) {
      let h = true, l = true;
      for (let j = 1; j <= n; j++) {
        if (cs[i].h <= cs[i - j].h || cs[i].h <= cs[i + j].h) h = false;
        if (cs[i].l >= cs[i - j].l || cs[i].l >= cs[i + j].l) l = false;
      }
      if (h) H.push({ i, p: cs[i].h });
      if (l) L.push({ i, p: cs[i].l });
    }
    return { H, L };
  }
  function trend(cs) {
    const { H, L } = swings(cs, 3);
    if (H.length < 2 || L.length < 2) return "range";
    const h1 = H[H.length - 1].p, h2 = H[H.length - 2].p, l1 = L[L.length - 1].p, l2 = L[L.length - 2].p;
    if (h1 > h2 && l1 > l2) return "bull";
    if (h1 < h2 && l1 < l2) return "bear";
    return "range";
  }
  function killzone() {
    const h = new Date().getUTCHours();
    return (h >= 7 && h < 10) || (h >= 12 && h < 16);
  }
  // Unswept swing highs/lows, clustered = estimated resting liquidity (NOT real order book)
  function liquidity(cs, H, L, a) {
    const n = cs.length, out = [];
    const run = (arr, type) => {
      const items = arr.filter(x => x.i > n - 150).filter(x => {
        for (let k = x.i + 1; k < n; k++) if (type === "BSL" ? cs[k].h > x.p : cs[k].l < x.p) return false;
        return true;
      });
      const used = new Set();
      items.forEach((x, i) => {
        if (used.has(i)) return;
        used.add(i);
        let t = 1, sum = x.p, first = x.i;
        items.forEach((y, j) => {
          if (!used.has(j) && Math.abs(y.p - x.p) < 0.15 * a) { used.add(j); t++; sum += y.p; first = Math.min(first, y.i); }
        });
        out.push({ p: sum / t, type, touches: t, from: first });
      });
    };
    run(H, "BSL"); run(L, "SSL");
    return out.sort((x, y) => y.touches - x.touches).slice(0, 14);
  }
  function srLevels(H, L, a, price) {
    const pts = H.concat(L).map(x => x.p).sort((x, y) => x - y), out = [];
    if (!pts.length) return out;
    let g = [pts[0]];
    for (let k = 1; k <= pts.length; k++) {
      if (k < pts.length && pts[k] - g[g.length - 1] < 0.25 * a) g.push(pts[k]);
      else { if (g.length >= 2) out.push({ p: g.reduce((x, y) => x + y, 0) / g.length, touches: g.length }); g = [pts[k]]; }
    }
    return out.sort((x, y) => y.touches - x.touches).slice(0, 6).map(q => ({ ...q, kind: q.p < price ? "S" : "R" }));
  }
  function patterns(cs, a) {
    const out = [], n = cs.length;
    for (let i = n - 60; i < n; i++) {
      const p = cs[i - 1], c = cs[i], body = Math.abs(c.c - c.o), rng = c.h - c.l;
      if (rng < 0.8 * a) continue;
      const uw = c.h - Math.max(c.o, c.c), lw = Math.min(c.o, c.c) - c.l;
      if (p.c < p.o && c.c > c.o && c.o <= p.c && c.c >= p.o) out.push({ i, t: "bull_engulf" });
      else if (p.c > p.o && c.c < c.o && c.o >= p.c && c.c <= p.o) out.push({ i, t: "bear_engulf" });
      else if (lw >= 2 * body && lw >= 0.6 * rng) out.push({ i, t: "bull_pin" });
      else if (uw >= 2 * body && uw >= 0.6 * rng) out.push({ i, t: "bear_pin" });
    }
    return out;
  }
  function detect(cs, bias) {
    const n = cs.length, a = atr(cs), { H, L } = swings(cs, 3), last = cs[n - 1];
    const dec = last.c >= 100 ? 2 : last.c >= 20 ? 3 : 5, f = x => +x.toFixed(dec), found = [];
    for (const dir of ["sell", "buy"]) {
      const s = dir === "sell";
      let sw = null;
      for (let i = n - 1; i >= n - 20 && !sw; i--) {
        const c = cs[i];
        const hits = (s ? H : L).filter(x => x.i < i - 1 && x.i > i - 100 && (s ? (c.h > x.p && c.c < x.p) : (c.l < x.p && c.c > x.p)));
        if (hits.length) sw = { i, lvl: s ? Math.max(...hits.map(x => x.p)) : Math.min(...hits.map(x => x.p)) };
      }
      if (!sw) continue;
      let ext = s ? -Infinity : Infinity;
      for (let k = sw.i; k < n; k++) ext = s ? Math.max(ext, cs[k].h) : Math.min(ext, cs[k].l);
      const ref = (s ? L : H).filter(x => x.i < sw.i).pop();
      let br = -1;
      if (ref) for (let k = sw.i + 1; k < n; k++) if (s ? cs[k].c < ref.p : cs[k].c > ref.p) { br = k; break; }
      if (br < 0) { found.push({ dir, status: "watch", score: 15, sweepIdx: sw.i, sweepLevel: f(sw.lvl), note: dir.toUpperCase() + ": sweep aachu, CHoCH-ku wait pannunga." }); continue; }
      let fvg = null, fk = -1;
      for (let k = Math.max(sw.i - 1, 0); k <= n - 3; k++) {
        if (s && cs[k].l > cs[k + 2].h) { fvg = { lo: cs[k + 2].h, hi: cs[k].l }; fk = k; }
        if (!s && cs[k].h < cs[k + 2].l) { fvg = { lo: cs[k].h, hi: cs[k + 2].l }; fk = k; }
      }
      let ob = null, om = -1;
      for (let m = br; m >= Math.max(sw.i - 3, 0); m--) {
        const c = cs[m];
        if (s ? c.c > c.o : c.c < c.o) { ob = { lo: c.l, hi: c.h }; om = m; break; }
      }
      const zone = ob || fvg;
      if (!zone) continue;
      const entry = (zone.lo + zone.hi) / 2, sl = s ? ext + 0.25 * a : ext - 0.25 * a, risk = Math.abs(entry - sl);
      if (risk <= 0) continue;
      let status;
      if (s ? last.c > sl : last.c < sl) status = "invalid";
      else if (last.c >= zone.lo && last.c <= zone.hi) status = "in_zone";
      else if (s ? last.c < zone.lo : last.c > zone.hi) status = "wait_retrace";
      else status = "through_zone";
      const win = cs.slice(-100), eq = (Math.max(...win.map(c => c.h)) + Math.min(...win.map(c => c.l))) / 2;
      const sr = H.concat(L).filter(x => Math.abs(x.p - entry) < 0.5 * a && x.i < n - 3).length;
      const sc = ((s ? bias === "bear" : bias === "bull") ? 20 : 0) + 15 + 15 + (ob && fvg ? 15 : 10) +
        ((s ? entry > eq : entry < eq) ? 10 : 0) + (sr >= 2 ? 5 : 0) + (killzone() ? 5 : 0);
      const pct = Math.round(sc / 70 * 100);
      found.push({
        dir, status, score: pct, grade: pct >= 80 ? "A+" : pct >= 65 ? "B" : "NO TRADE",
        entry: f(entry), sl: f(sl), tps: [2, 3, 4, 5].map(r => ({ rr: r, price: f(s ? entry - risk * r : entry + risk * r) })),
        ob: ob && { lo: f(ob.lo), hi: f(ob.hi) }, obIdx: om, fvg: fvg && { lo: f(fvg.lo), hi: f(fvg.hi) }, fvgIdx: fk,
        sweepIdx: sw.i, sweepLevel: f(sw.lvl), chochIdx: br, refIdx: ref.i, refLevel: f(ref.p)
      });
    }
    if (!found.length) return null;
    found.sort((x, y) => y.score - x.score);
    return found[0];
  }
  app.get("/api/chart", async (req, res) => {
    try {
      const symbol = req.query.symbol || "EUR/USD";
      const interval = HTF[req.query.interval] ? req.query.interval : "15min";
      const [cs, htf] = await Promise.all([candles(symbol, interval), candles(symbol, HTF[interval])]);
      if (cs.length < 120) throw new Error("Podhumana candles illa");
      const bias = trend(htf), a = atr(cs), { H, L } = swings(cs, 3), n = cs.length, off = n - 120;
      const setup = detect(cs, bias), sh = i => i - off;
      if (setup) ["obIdx", "fvgIdx", "sweepIdx", "chochIdx", "refIdx"].forEach(k => { if (setup[k] !== undefined) setup[k] = sh(setup[k]); });
      const liq = liquidity(cs, H, L, a).map(q => ({ ...q, from: Math.max(0, sh(q.from)) }));
      // Market structure: HH / HL / LH / LL
      const all = H.map(x => ({ ...x, k: "H" })).concat(L.map(x => ({ ...x, k: "L" }))).sort((x, y) => x.i - y.i);
      let ph = null, pl = null; const st = [];
      all.forEach(x => {
        if (x.k === "H") { if (ph !== null) st.push({ i: x.i, p: x.p, k: "H", label: x.p > ph ? "HH" : "LH" }); ph = x.p; }
        else { if (pl !== null) st.push({ i: x.i, p: x.p, k: "L", label: x.p > pl ? "HL" : "LL" }); pl = x.p; }
      });
      const structure = st.filter(x => x.i >= off).map(x => ({ ...x, i: sh(x.i) }));
      // Trend lines from last two swings
      const vL = L.filter(x => x.i >= off), vH = H.filter(x => x.i >= off), trendLines = [];
      if (vL.length >= 2) { const b = vL[vL.length - 1], p = vL[vL.length - 2]; if (b.p > p.p) trendLines.push({ type: "up", i1: sh(p.i), p1: p.p, i2: sh(b.i), p2: b.p }); }
      if (vH.length >= 2) { const b = vH[vH.length - 1], p = vH[vH.length - 2]; if (b.p < p.p) trendLines.push({ type: "down", i1: sh(p.i), p1: p.p, i2: sh(b.i), p2: b.p }); }
      // VWAP (forex has no real volume: equal-weight typical price, anchored to day start)
      let an = n - 1;
      if (["4h", "1day", "1week"].includes(interval)) an = Math.max(0, n - 30);
      else { const d = cs[n - 1].t.slice(0, 10); while (an > 0 && cs[an - 1].t.slice(0, 10) === d) an--; }
      let sum = 0, cnt = 0; const vwap = [];
      for (let k = an; k < n; k++) { sum += (cs[k].h + cs[k].l + cs[k].c) / 3; cnt++; if (k >= off) vwap.push({ i: sh(k), v: sum / cnt }); }
      // ICT dealing range (premium / discount)
      const win = cs.slice(-100), rh = Math.max(...win.map(c => c.h)), rl = Math.min(...win.map(c => c.l));
      res.json({
        symbol, interval, htfBias: bias, price: cs[n - 1].c, time: cs[n - 1].t,
        candles: cs.slice(off).map(c => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c })), liq, setup,
        structure, trend: trendLines, vwap, sr: srLevels(H, L, a, cs[n - 1].c),
        pa: patterns(cs, a).map(x => ({ ...x, i: sh(x.i) })), range: { hi: rh, lo: rl, eq: (rh + rl) / 2 }
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get("/chart", (_, res) => res.sendFile(path.join(__dirname, "chart.html")));
};
