// SMC/ICT signal server. Data: Twelve Data. Educational use only, not financial advice.
const express = require("express");
const cors = require("cors");
const app = express();
app.use(cors());
require("./auth")(app); // password lock (must stay above all routes)


const KEY = process.env.TWELVE_DATA_KEY;
const PORT = process.env.PORT || 3000;
const cache = new Map();
const ts = t => Math.floor(Date.parse(t.length === 10 ? t + "T00:00:00Z" : t.replace(" ", "T") + "Z") / 1000);

// Higher timeframe used for bias
const HTF = { "1min": "15min", "5min": "1h", "15min": "4h", "30min": "4h", "1h": "1day", "4h": "1day", "1day": "1week" };

async function candles(symbol, interval, size = 300, ttl = 60000) {
  const k = symbol + "|" + interval;
  const c = cache.get(k);
  if (c && Date.now() - c.t < ttl) return c.d; // 60s cache saves API credits
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval}&outputsize=${size}&timezone=UTC&apikey=${KEY}`;
  const r = await fetch(url);
  const j = await r.json();
  if (j.status === "error" || !j.values) throw new Error(j.message || "No data");
  const d = j.values.slice().reverse().map(v => ({ t: v.datetime, o: +v.open, h: +v.high, l: +v.low, c: +v.close }));
  cache.set(k, { t: Date.now(), d });
  return d;
}

function atr(cs, n = 14) {
  let s = 0;
  for (let i = cs.length - n; i < cs.length; i++) {
    const p = cs[i - 1];
    s += Math.max(cs[i].h - cs[i].l, Math.abs(cs[i].h - p.c), Math.abs(cs[i].l - p.c));
  }
  return s / n;
}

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
  const h1 = H[H.length - 1].p, h2 = H[H.length - 2].p;
  const l1 = L[L.length - 1].p, l2 = L[L.length - 2].p;
  if (h1 > h2 && l1 > l2) return "bull";
  if (h1 < h2 && l1 < l2) return "bear";
  return "range";
}

function inKillzone() {
  const h = new Date().getUTCHours(); // London 7-10 UTC, New York 12-16 UTC (approx, DST ignored)
  return (h >= 7 && h < 10) || (h >= 12 && h < 16);
}

function analyze(cs, htfTrend) {
  const n = cs.length, a = atr(cs), { H, L } = swings(cs, 3), last = cs[n - 1];
  const dec = last.c >= 100 ? 2 : last.c >= 20 ? 3 : 5;
  const f = x => +x.toFixed(dec);
  const found = [];

  for (const dir of ["sell", "buy"]) {
    const s = dir === "sell";

    // 1) Liquidity sweep in last 20 candles: wick beyond swing level, close back inside
    let sw = null;
    for (let i = n - 1; i >= n - 20 && !sw; i--) {
      const c = cs[i];
      const hits = (s ? H : L).filter(x => x.i < i - 1 && x.i > i - 100 &&
        (s ? (c.h > x.p && c.c < x.p) : (c.l < x.p && c.c > x.p)));
      if (hits.length) sw = { i, lvl: s ? Math.max(...hits.map(x => x.p)) : Math.min(...hits.map(x => x.p)) };
    }
    if (!sw) continue;

    let ext = s ? -Infinity : Infinity;
    for (let k = sw.i; k < n; k++) ext = s ? Math.max(ext, cs[k].h) : Math.min(ext, cs[k].l);

    // 2) CHoCH: close beyond last opposite swing before the sweep
    const ref = (s ? L : H).filter(x => x.i < sw.i).pop();
    let br = -1;
    if (ref) for (let k = sw.i + 1; k < n; k++) {
      if (s ? cs[k].c < ref.p : cs[k].c > ref.p) { br = k; break; }
    }
    if (br < 0) {
      found.push({ dir, status: "watch", score: 15, sweepTime: ts(cs[sw.i].t), sweepLevel: f(sw.lvl), note: `${dir.toUpperCase()}: liquidity sweep aachu (${f(sw.lvl)}), CHoCH-ku wait pannunga.` });
      continue;
    }

    // 3) FVG and Order Block
    let fvg = null;
    for (let k = Math.max(sw.i - 1, 0); k <= n - 3; k++) {
      if (s && cs[k].l > cs[k + 2].h) fvg = { lo: cs[k + 2].h, hi: cs[k].l, t: ts(cs[k].t) };
      if (!s && cs[k].h < cs[k + 2].l) fvg = { lo: cs[k].h, hi: cs[k + 2].l, t: ts(cs[k].t) };
    }
    let ob = null;
    for (let m = br; m >= Math.max(sw.i - 3, 0); m--) {
      const c = cs[m];
      if (s ? c.c > c.o : c.c < c.o) { ob = { lo: c.l, hi: c.h, t: ts(c.t) }; break; }
    }
    const zone = ob || fvg;
    if (!zone) continue;
    const entry = (zone.lo + zone.hi) / 2;
    const sl = s ? ext + 0.25 * a : ext - 0.25 * a;
    const risk = Math.abs(entry - sl);
    if (risk <= 0) continue;

    // 4) Status
    let status;
    if (s ? last.c > sl : last.c < sl) status = "invalid";
    else if (last.c >= zone.lo && last.c <= zone.hi) status = "in_zone";
    else if (s ? last.c < zone.lo : last.c > zone.hi) status = "wait_retrace";
    else status = "through_zone";

    // 5) Targets: fixed RR levels + nearest liquidity giving at least 1:2
    const tps = [2, 3, 4, 5].map(r => ({ rr: r, price: f(s ? entry - risk * r : entry + risk * r) }));
    const cands = (s ? L : H).filter(x => (s ? x.p < entry : x.p > entry))
      .map(x => ({ p: x.p, d: Math.abs(entry - x.p) })).sort((x, y) => x.d - y.d);
    const liq = cands.find(x => x.d >= 2 * risk);

    // 6) Score (auto-detectable parts, max 85)
    const win = cs.slice(-100);
    const eq = (Math.max(...win.map(c => c.h)) + Math.min(...win.map(c => c.l))) / 2;
    const srCount = H.concat(L).filter(x => Math.abs(x.p - entry) < 0.5 * a && x.i < n - 3).length;
    const parts = {
      htfBias: (s ? htfTrend === "bear" : htfTrend === "bull") ? 20 : 0,
      liquiditySweep: 15,
      chochBos: 15,
      obFvg: ob && fvg ? 15 : 10,
      premiumDiscount: (s ? entry > eq : entry < eq) ? 10 : 0,
      supportResistance: srCount >= 2 ? 5 : 0,
      killzone: inKillzone() ? 5 : 0
    };
    const score = Object.values(parts).reduce((x, y) => x + y, 0);
    const pct = Math.round(score / 85 * 100);

    found.push({
      dir, status, score: pct, parts,
      grade: pct >= 80 ? "A+" : pct >= 65 ? "B" : "NO TRADE",
      entry: f(entry), sl: f(sl), slDistance: f(risk), tps,
      liquidityTarget: liq ? { price: f(liq.p), rr: +(liq.d / risk).toFixed(2) } : null,
      orderBlock: ob && { lo: f(ob.lo), hi: f(ob.hi), t: ob.t },
      fvg: fvg && { lo: f(fvg.lo), hi: f(fvg.hi), t: fvg.t },
      sweepTime: ts(cs[sw.i].t), chochTime: ts(cs[br].t),
      sweepLevel: f(sw.lvl),
      wideSL: risk > 3 * a
    });
  }
  if (!found.length) return null;
  found.sort((x, y) => y.score - x.score);
  return found[0];
}

app.get("/api/health", (_, res) => res.json({ ok: true, keySet: !!KEY }));

app.get("/api/signal", async (req, res) => {
  try {
    if (!KEY) throw new Error("TWELVE_DATA_KEY set pannala");
    const symbol = req.query.symbol || "EUR/USD";
    const interval = HTF[req.query.interval] ? req.query.interval : "15min";
    const [ltf, htf] = await Promise.all([candles(symbol, interval), candles(symbol, HTF[interval], 300, 300000)]);
    if (ltf.length < 100) throw new Error("Podhumana candles illa");
    const bias = trend(htf);
    const setup = analyze(ltf, bias);
    const sg = swings(ltf, 3), nn = ltf.length;
    const levels = { highs: sg.H.filter(x => x.i >= nn - 150).map(x => x.p), lows: sg.L.filter(x => x.i >= nn - 150).map(x => x.p) };
    res.json({
      symbol, interval, htfInterval: HTF[interval], htfBias: bias,
      price: ltf[ltf.length - 1].c, time: ltf[ltf.length - 1].t,
      candles: ltf.slice(-150).map(c => ({ time: ts(c.t), open: c.o, high: c.h, low: c.l, close: c.c })), levels,
      setup: setup || null,
      message: setup ? undefined : "Ippo clear setup illa. Wait pannunga.",
      manualChecks: ["Footprint (absorption/delta)", "Liquidity heatmap", "News time check"],
      disclaimer: "Education only. Profit guarantee illa."
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/", (_, res) => res.sendFile(require("path").join(__dirname, "index.html")));
require("./chart")(app, candles, HTF); // live chart (/chart, /api/chart)
app.listen(PORT, () => console.log("Server on " + PORT));
require("./keytest")(app);require("./report")(app, candles);
