// Market Intelligence Report: /report (page) + /api/report (data)
module.exports = function (app, candles) {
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
  function biasOf(cs) {
    const { H, L } = swings(cs, 3);
    if (H.length < 2 || L.length < 2) return "range";
    const h1 = H[H.length - 1].p, h2 = H[H.length - 2].p, l1 = L[L.length - 1].p, l2 = L[L.length - 2].p;
    return h1 > h2 && l1 > l2 ? "bull" : h1 < h2 && l1 < l2 ? "bear" : "range";
  }
  function zig(cs) {
    const { H, L } = swings(cs, 3);
    const pts = H.concat(L).sort((a, b) => a.i - b.i).slice(-6).map(x => x.p);
    pts.push(cs[cs.length - 1].c);
    const mx = Math.max(...pts), mn = Math.min(...pts);
    return pts.map(p => (mx > mn ? (p - mn) / (mx - mn) : 0.5));
  }
  function leg(cs, look) {
    const n = cs.length, s = Math.max(0, n - look);
    let iH = s, iL = s;
    for (let i = s; i < n; i++) { if (cs[i].h >= cs[iH].h) iH = i; if (cs[i].l <= cs[iL].l) iL = i; }
    return { hi: cs[iH].h, lo: cs[iL].l, iH, iL, start: Math.min(iH, iL), dir: iH < iL ? "down" : "up" };
  }
  // Fixed range profile (price-time / TPO based: forex has no real volume)
  function profile(cs, i0, price, nb = 36) {
    const seg = cs.slice(i0);
    let hi = -Infinity, lo = Infinity;
    seg.forEach(c => { hi = Math.max(hi, c.h); lo = Math.min(lo, c.l); });
    const step = (hi - lo) / nb || 1e-9, up = Array(nb).fill(0), dn = Array(nb).fill(0);
    seg.forEach(c => {
      const b0 = Math.max(0, Math.min(nb - 1, Math.floor((c.l - lo) / step)));
      const b1 = Math.max(0, Math.min(nb - 1, Math.floor((c.h - lo) / step)));
      const w = 1 / (b1 - b0 + 1);
      for (let b = b0; b <= b1; b++) { if (c.c >= c.o) up[b] += w; else dn[b] += w; }
    });
    const tot = up.map((v, i) => v + dn[i]), sum = tot.reduce((a, b) => a + b, 0);
    let poc = 0;
    tot.forEach((v, i) => { if (v > tot[poc]) poc = i; });
    let vl = poc, vh = poc, acc = tot[poc];
    while (acc < 0.7 * sum && (vl > 0 || vh < nb - 1)) {
      const d = vl > 0 ? tot[vl - 1] : -1, u = vh < nb - 1 ? tot[vh + 1] : -1;
      if (u >= d) { vh++; acc += tot[vh]; } else { vl--; acc += tot[vl]; }
    }
    const mx = tot[poc] || 1, thr = 0.2 * mx;
    let lvn = null, bestD = Infinity;
    for (let b = 2; b < nb - 2; b++) {
      if (tot[b] < thr) {
        let e = b;
        while (e + 1 < nb - 2 && tot[e + 1] < thr) e++;
        if (e > b) {
          const mid = lo + ((b + e + 1) / 2) * step, d = Math.abs(mid - price);
          if (d < bestD) { bestD = d; lvn = { lo: lo + b * step, hi: lo + (e + 1) * step }; }
        }
        b = e;
      }
    }
    const upS = up.reduce((a, b) => a + b, 0), dnS = dn.reduce((a, b) => a + b, 0);
    const stp = Math.max(1, Math.ceil(seg.length / 28)), path = [];
    for (let i = 0; i < seg.length; i += stp) path.push(seg[i].c);
    path.push(seg[seg.length - 1].c);
    return { lo, hi, step, nb, up, dn, poc: lo + (poc + 0.5) * step, vah: lo + (vh + 1) * step, val: lo + vl * step, lvn, upS, dnS, bars: seg.length, path };
  }
  function liq(cs, price) {
    const { H, L } = swings(cs, 3), n = cs.length, bsl = [], ssl = [];
    H.filter(x => x.i > n - 250 && x.p > price).forEach(x => { for (let k = x.i + 1; k < n; k++) if (cs[k].h > x.p) return; bsl.push(x.p); });
    L.filter(x => x.i > n - 250 && x.p < price).forEach(x => { for (let k = x.i + 1; k < n; k++) if (cs[k].l < x.p) return; ssl.push(x.p); });
    return { bsl, ssl };
  }
  function fvgs(cs) {
    const out = [];
    for (let i = 2; i < cs.length; i++) {
      const a = cs[i - 2], c = cs[i];
      if (c.l > a.h) out.push({ lo: a.h, hi: c.l, i });
      else if (c.h < a.l) out.push({ lo: c.h, hi: a.l, i });
    }
    return out.slice(-40).filter(g => {
      const mid = (g.lo + g.hi) / 2;
      for (let k = g.i + 1; k < cs.length; k++) if (cs[k].l <= mid && cs[k].h >= mid) return false;
      return true;
    });
  }
  function cluster(pts, tol, minW) {
    pts.sort((a, b) => a.p - b.p);
    const zs = [];
    let g = [];
    const flush = () => {
      if (!g.length) return;
      const lo = Math.min(...g.map(x => x.lo === undefined ? x.p : x.lo)) - 0.1 * tol;
      let hi = Math.max(...g.map(x => x.hi === undefined ? x.p : x.hi)) + 0.1 * tol;
      let lo2 = lo;
      if (hi - lo2 < minW) { const m = (hi + lo2) / 2; lo2 = m - minW / 2; hi = m + minW / 2; }
      const tags = [];
      g.forEach(x => { if (!tags.includes(x.t)) tags.push(x.t); });
      zs.push({ lo: lo2, hi, mid: (lo2 + hi) / 2, strength: g.reduce((a, x) => a + x.w, 0), tags });
      g = [];
    };
    pts.forEach(x => { if (g.length && x.p - g[g.length - 1].p > tol) flush(); g.push(x); });
    flush();
    return zs;
  }
  const dedupe = (arr, tol) => { const o = []; arr.forEach(x => { if (!o.some(y => Math.abs(y.p - x.p) < tol)) o.push(x); }); return o; };

  app.get("/api/report", async (req, res) => {
    try {
      const symbol = req.query.symbol || "XAU/USD";
      const userPrice = parseFloat(req.query.price), look = [150, 300, 500].includes(+req.query.look) ? +req.query.look : 500;
      const swHi = parseFloat(req.query.shi), swLo = parseFloat(req.query.slo);
      const spec = [["Daily", "1day", 60], ["4H", "4h", 120], ["1H", "1h", look], ["15M", "15min", 120], ["5M", "5min", 100], ["1M", "1min", 100]];
      let data = await Promise.all(spec.map(s => candles(symbol, s[1], s[1] === "1h" ? 500 : 300, s[1] === "1min" ? 20000 : s[1] === "5min" ? 60000 : 300000).catch(() => null)));
      const rawArr = data[5] || data[4], feedPrice = rawArr ? rawArr[rawArr.length - 1].c : null;
      let offset = 0;
      if (feedPrice !== null && !isNaN(userPrice) && userPrice > 0) offset = userPrice - feedPrice;
      if (offset) data = data.map(cs => (cs ? cs.map(c => ({ t: c.t, o: c.o + offset, h: c.h + offset, l: c.l + offset, c: c.c + offset })) : cs));
      const c1 = data[2], c15 = data[3], c5 = data[4];
      if (!c1 || !c15 || !c5 || c1.length < 40 || c15.length < 40 || c5.length < 40) throw new Error("Candle data podhaadhu (1H / 15M / 5M)");
      const lastC = (data[5] || c5)[(data[5] || c5).length - 1];
      const price = lastC.c, dec = price >= 100 ? 2 : price >= 20 ? 3 : 5;
      const a15 = atr(c15);
      const tfs = spec.map((s, k) => {
        const cs = data[k];
        if (!cs || cs.length < 30) return { n: s[0], bias: "na", note: "Data kedaikkala", zig: [], pos: null };
        const b = biasOf(cs), a = atr(cs), q = liq(cs, price), lg = leg(cs, s[2]);
        let note = b === "bull" ? "Higher highs & higher lows" : b === "bear" ? "Lower highs & lower lows" : "Range / transition";
        const dB = q.bsl.length ? Math.min(...q.bsl) - price : Infinity, dS = q.ssl.length ? price - Math.max(...q.ssl) : Infinity;
        if (dS < 1.2 * a && dS <= dB) note += " | Approaching sell-side liquidity";
        else if (dB < 1.2 * a) note += " | Approaching buy-side liquidity";
        return { n: s[0], bias: b, note, zig: zig(cs), hi: lg.hi, lo: lg.lo, eq: (lg.hi + lg.lo) / 2, pos: Math.max(0, Math.min(100, ((price - lg.lo) / (lg.hi - lg.lo || 1)) * 100)) };
      });
      const tf = n => tfs.find(t => t.n === n);
      const votes = ["Daily", "4H", "1H"].map(n => tf(n).bias);
      const nb = votes.filter(v => v === "bear").length, nu = votes.filter(v => v === "bull").length;
      const htf = nb >= 2 && nb > nu ? "bear" : nu >= 2 && nu > nb ? "bull" : "mixed";
      const lab = { bull: "bullish", bear: "bearish", range: "range", na: "n/a" };
      const narrative = tfs.map(t => t.n + " " + lab[t.bias]).join(" > ") + ". " +
        (htf === "mixed" ? "Higher timeframe bias mixed. Clear direction illa, wait pannunga." : "Higher timeframe " + lab[htf] + " alignment irukku. Entry ku LTF confirmation (MSS + FVG) kandippa venum.");

      const lg15 = leg(c15, 200);
      let lg1 = leg(c1, look);
      if (!isNaN(swHi) && !isNaN(swLo) && swHi > swLo) {
        let iHm = 0, iLm = 0, dH = Infinity, dL = Infinity;
        for (let i = Math.max(0, c1.length - 600); i < c1.length; i++) {
          if (Math.abs(c1[i].h - swHi) <= dH) { dH = Math.abs(c1[i].h - swHi); iHm = i; }
          if (Math.abs(c1[i].l - swLo) <= dL) { dL = Math.abs(c1[i].l - swLo); iLm = i; }
        }
        lg1 = { hi: swHi, lo: swLo, iH: iHm, iL: iLm, start: Math.min(iHm, iLm), dir: iHm < iLm ? "down" : "up" };
      }
      const t1h = tf("1H");
      t1h.hi = lg1.hi; t1h.lo = lg1.lo; t1h.eq = (lg1.hi + lg1.lo) / 2;
      t1h.pos = Math.max(0, Math.min(100, ((price - lg1.lo) / (lg1.hi - lg1.lo || 1)) * 100));
      const p1 = profile(c1, lg1.start, price), p15 = profile(c15, lg15.start, price);
      p1.swingHi = lg1.hi; p1.swingLo = lg1.lo; p1.dir = lg1.dir;
      p15.swingHi = lg15.hi; p15.swingLo = lg15.lo; p15.dir = lg15.dir;

      // liquidity map (5M + 15M swings, session extremes)
      const q15 = liq(c15, price), q5 = liq(c5, price), sess = c15.slice(-96);
      const sH = Math.max(...sess.map(c => c.h)), sL = Math.min(...sess.map(c => c.l));
      let bsl = q5.bsl.map(p => ({ p, t: "5M swing high" })).concat(q15.bsl.map(p => ({ p, t: "15M swing high" })));
      let ssl = q5.ssl.map(p => ({ p, t: "5M swing low" })).concat(q15.ssl.map(p => ({ p, t: "15M swing low" })));
      if (sH > price) bsl.push({ p: sH, t: "Session high" });
      if (sL < price) ssl.push({ p: sL, t: "Session low" });
      bsl = dedupe(bsl.sort((a, b) => a.p - b.p), 0.15 * a15).slice(0, 4);
      ssl = dedupe(ssl.sort((a, b) => b.p - a.p), 0.15 * a15).slice(0, 4);

      // confluence zones
      const pts = [];
      const add = (p, t, w, lo, hi) => { if (p !== null && Math.abs(p - price) <= 12 * a15) pts.push({ p, t, w, lo, hi }); };
      add(p1.poc, "1H POC", 2); add(p1.val, "1H VAL", 2); add(p1.vah, "1H VAH", 1);
      add(p15.poc, "15M POC", 2); add(p15.val, "15M VAL", 2); add(p15.vah, "15M VAH", 1);
      if (p15.lvn) add((p15.lvn.lo + p15.lvn.hi) / 2, "15M LVN", 1, p15.lvn.lo, p15.lvn.hi);
      if (p1.lvn) add((p1.lvn.lo + p1.lvn.hi) / 2, "1H LVN", 1, p1.lvn.lo, p1.lvn.hi);
      ["1H", "15M", "4H"].forEach(n => { const t = tf(n); if (t && t.eq !== undefined) add(t.eq, n + " EQ", 1); });
      bsl.slice(0, 3).forEach(x => add(x.p, "BSL", 1)); ssl.slice(0, 3).forEach(x => add(x.p, "SSL", 1));
      fvgs(c15).forEach(g => add((g.lo + g.hi) / 2, "15M FVG", 1, g.lo, g.hi));
      const zones = cluster(pts, 0.4 * a15, 0.3 * a15);
      const inside = zones.filter(z => price >= z.lo && price <= z.hi).sort((a, b) => b.strength - a.strength)[0] || null;
      const above = zones.filter(z => z.lo > price).sort((a, b) => a.lo - b.lo).slice(0, 4);
      const below = zones.filter(z => z.hi < price).sort((a, b) => b.hi - a.hi).slice(0, 4);

      // trade plan
      const pos15 = tf("15M").pos, pos1 = tf("1H").pos;
      let plan = { side: "wait", note: "HTF bias clear illa. Wait pannunga, setup force panna vendaam." };
      if (htf !== "mixed") {
        const sell = htf === "bear";
        let z = inside && inside.strength >= 2 ? inside : (sell ? above : below).slice(0, 3).sort((a, b) => b.strength - a.strength)[0];
        if (z) {
          const buf = 0.5 * a15, entry = z.mid, sl = sell ? z.hi + buf : z.lo - buf, risk = Math.abs(entry - sl);
          const tp = r => (sell ? entry - risk * r : entry + risk * r);
          const dols = (sell ? ssl.filter(x => x.p < entry - 1.5 * risk) : bsl.filter(x => x.p > entry + 1.5 * risk)).slice(0, 2);
          const inZ = price >= z.lo && price <= z.hi, beyond = sell ? price > sl : price < sl;
          const s5 = swings(c5, 3), pl = s5.L[s5.L.length - 1], ph = s5.H[s5.H.length - 1];
          let conf = false;
          if (inZ) { if (sell && pl) conf = c5.slice(-8).some(c => c.c < pl.p); if (!sell && ph) conf = c5.slice(-8).some(c => c.c > ph.p); }
          const goodLoc = sell ? pos15 >= 55 || pos1 >= 55 : pos15 <= 45 || pos1 <= 45;
          plan = {
            side: sell ? "sell" : "buy", zone: { lo: z.lo, hi: z.hi, tags: z.tags, strength: z.strength }, entry, sl, risk,
            tps: [2, 3, 5].map(r => ({ rr: r, p: tp(r) })), dols: dols.map(x => ({ p: x.p, t: x.t, rr: Math.abs(x.p - entry) / risk })),
            inZone: inZ, confirmed: conf, invalid: beyond, dist: Math.abs((sell ? z.lo : z.hi) - price),
            status: beyond ? "Invalid (SL level thaandiduchu)" : conf ? "Confirmed (5M MSS). Risk plan padi execute" : inZ ? "Price zone kulla. Confirmation pending" : "Waiting. Price zone ku varanum",
            note: goodLoc ? "Location sariyaa irukku (" + (sell ? "premium" : "discount") + ")." :
              "HTF " + (sell ? "bearish" : "bullish") + " aana price ippo " + (sell ? "discount" : "premium") + " la irukku (15M " + Math.round(pos15) + "%). Ippo " + (sell ? "sell" : "buy") + " good setup illa. Zone varum varai wait pannunga."
          };
        } else plan.note = "Nearest observation zone kedaikkala. Wait pannunga.";
      }

      // scenarios
      const loLocal = ssl.length ? ssl[0].p : p15.swingLo, hiLocal = bsl.length ? bsl[0].p : p15.swingHi;
      const keyN = price < p15.val ? "15M VAL" : "15M POC", keyP = price < p15.val ? p15.val : p15.poc;
      const ab = above[0], be = below[0];
      const scen = {
        bear: { zone: ab ? [ab.lo, ab.hi] : null, trigger: loLocal, dols: ssl.slice(0, 2).map(x => x.p) },
        bull: { key: keyN, keyP, accept: price < p15.val ? p15.val : p15.vah, target: price < p15.val ? p15.poc : (ab ? ab.mid : hiLocal) }
      };

      const f2 = v => v.toFixed(dec);
      // next expected move (scenario path)
      let next;
      if (plan.side !== "wait") {
        const sellM = plan.side === "sell", z = plan.zone, e = plan.entry, rk = plan.risk;
        const trig = sellM ? (ssl.length ? ssl[0].p : p15.swingLo) : (bsl.length ? bsl[0].p : p15.swingHi);
        const sweepP = sellM ? z.hi + 0.25 * a15 : z.lo - 0.25 * a15;
        const mssP = sellM ? Math.min(trig, z.lo - 0.8 * a15) : Math.max(trig, z.hi + 0.8 * a15);
        const retP = sellM ? mssP + 0.45 * (z.lo - mssP) : mssP - 0.45 * (mssP - z.hi);
        let d1 = plan.dols[0] ? plan.dols[0].p : (sellM ? e - rk * 3 : e + rk * 3);
        d1 = sellM ? Math.min(d1, mssP - 0.5 * a15) : Math.max(d1, mssP + 0.5 * a15);
        const d2 = plan.dols[1] && (sellM ? plan.dols[1].p < d1 : plan.dols[1].p > d1) ? plan.dols[1].p : (sellM ? d1 - 2 * rk : d1 + 2 * rk);
        next = {
          dir: plan.side, zone: [z.lo, z.hi], sl: plan.sl,
          steps: [{ k: "cmp", t: "CMP", p: price }, { k: "sweep", t: sellM ? "BSL sweep" : "SSL sweep", p: sweepP }, { k: "mss", t: "MSS", p: mssP }, { k: "fvg", t: "FVG retest", p: retP }, { k: "dol1", t: "DOL 1", p: d1 }, { k: "dol2", t: "DOL 2", p: d2 }],
          headline: (sellM ? "Bearish" : "Bullish") + " scenario: price " + f2(z.lo) + " - " + f2(z.hi) + " zone (" + (sellM ? "premium" : "discount") + ") nokki " + (plan.inZone ? "ippove irukku" : "pogum") + ", " + (sellM ? "BSL" : "SSL") + " sweep panni reject aagum. Apram MSS (" + f2(mssP) + (sellM ? " keezha" : " mela") + " close) + FVG retest confirm aana " + f2(d1) + " (DOL 1), then " + f2(d2) + " (DOL 2) nokki move aagum. Confirmation illama entry vendaam."
        };
      } else {
        const upL = bsl[0] ? bsl[0].p : p15.swingHi, dnL = ssl[0] ? ssl[0].p : p15.swingLo;
        next = {
          dir: "range", zone: null, sl: null,
          steps: [{ k: "cmp", t: "CMP", p: price }, { k: "sweep", t: "BSL sweep", p: upL }, { k: "mss", t: "SSL sweep", p: dnL }],
          headline: "Clear HTF direction illa. Next move: nearest liquidity (BSL " + f2(upL) + " / SSL " + f2(dnL) + ") sweep aagum. Endha pakkam sweep aagi reject aagudho, antha opposite pakkam trade paarunga."
        };
      }

      // what happened (15M profile)
      const tot = p15.upS + p15.dnS || 1, upP = (p15.upS / tot) * 100;
      const what = [
        "Market POC (" + f2(p15.poc) + ") kitta athiga activity irundhadhu (accumulation area).",
        price < p15.val ? "Price 15M VAL (" + f2(p15.val) + ") keezha break aachu." : price > p15.vah ? "Price 15M VAH (" + f2(p15.vah) + ") mela irukku." : "Price 15M value area (" + f2(p15.val) + " - " + f2(p15.vah) + ") kulla irukku."
      ];
      if (p15.lvn) what.push("LVN " + f2(p15.lvn.lo) + " - " + f2(p15.lvn.hi) + " la profile volume romba kammi. Price antha idathula veegama pogalam.");
      what.push(Math.abs(upP - 50) > 12 ? "Up/Down imbalance irukku (" + Math.round(upP) + "% / " + Math.round(100 - upP) + "%)." : "Up/Down imbalance modest (" + Math.round(upP) + "% / " + Math.round(100 - upP) + "%). Idhu mattum vechu direction confirm panna mudiyaadhu.");

      // checklist + conclusion
      const sideTxt = plan.side === "wait" ? "-" : plan.side;
      const locOK = plan.side === "wait" ? null : (plan.side === "sell" ? pos15 >= 55 || pos1 >= 55 : pos15 <= 45 || pos1 <= 45);
      const checklist = [
        { k: "HTF directional bias (Daily / 4H / 1H)", v: htf === "mixed" ? "Mixed" : "Established " + lab[htf], c: htf === "mixed" ? "y" : htf === "bear" ? "r" : "g" },
        { k: "1H market structure", v: lab[tf("1H").bias], c: tf("1H").bias === "bear" ? "r" : tf("1H").bias === "bull" ? "g" : "y" },
        { k: "15M volume profile", v: price < p15.val ? "Breakdown below VAL" : price > p15.vah ? "Above VAH" : "Inside value area", c: price < p15.val ? "r" : price > p15.vah ? "g" : "y" },
        { k: "Premium / Discount location for HTF " + sideTxt + " model", v: locOK === null ? "n/a" : locOK ? "Aligned" : "Not aligned", c: locOK === null ? "n" : locOK ? "g" : "r" },
        { k: "5M execution confirmation (MSS)", v: plan.side === "wait" ? "n/a" : plan.confirmed ? "Confirmed" : "Pending", c: plan.confirmed ? "g" : "y" }
      ];
      let conclusion;
      if (plan.side === "wait") conclusion = "Clear HTF direction illa. Trade edukka vendaam, structure clear aagura varai wait pannunga.";
      else conclusion = "HTF " + (plan.side === "sell" ? "bearish" : "bullish") + ". " + plan.note + " Observation zone " + f2(plan.zone.lo) + " - " + f2(plan.zone.hi) + ". " +
        (plan.confirmed ? "5M MSS confirm aachu." : "Execution ku 5M MSS + FVG retest confirmation venum.") + " SL " + f2(plan.sl) + ", DOL " + (plan.dols[0] ? f2(plan.dols[0].p) : "TP levels") + ".";

      res.json({
        symbol, price, dec, feedPrice, offset, look, time: lastC.t.replace(" ", "T") + "Z", tfs, narrative, htf, p1, p15, what,
        pd: { h1: { hi: lg1.hi, lo: lg1.lo, eq: (lg1.hi + lg1.lo) / 2, pos: pos1 }, m15: { hi: lg15.hi, lo: lg15.lo, eq: (lg15.hi + lg15.lo) / 2, pos: pos15 } },
        zones: { above, below, inside }, liq: { bsl, ssl }, plan, scen, next, checklist, conclusion
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get("/report", (_, res) => res.type("html").send(PAGE));
};

const PAGE = String.raw`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Market Intelligence Report</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>
:root{--bg:#0b0e13;--cd:#141922;--bd:#232b38;--tx:#e6e9ee;--mu:#8a94a6;--g:#2fd17c;--r:#ff5d5d;--y:#e0a030;--b:#4a9eff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:env(safe-area-inset-top,0) 0 env(safe-area-inset-bottom,0)}
main{max-width:640px;margin:0 auto;padding:12px}
h1{font:700 24px/1.2 Georgia,serif;margin:6px 0 2px}h2{font:700 19px/1.3 Georgia,serif;margin:0 0 10px}
.cd{background:var(--cd);border:1px solid var(--bd);border-radius:12px;padding:14px;margin-bottom:12px}
.mu{color:var(--mu)}.sm{font-size:12px}
.row{display:flex;gap:8px;margin:8px 0}select,button,input[type=number]{padding:10px;border-radius:9px;border:1px solid var(--bd);background:var(--cd);color:var(--tx);font-size:15px}select,input[type=number]{flex:1;min-width:0}
button.go{background:var(--b);color:#06101c;border:0;font-weight:700}
.chip{display:inline-block;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:700}
.chip.g{background:rgba(47,209,124,.18);color:var(--g)}.chip.r{background:rgba(255,93,93,.18);color:var(--r)}.chip.y{background:rgba(224,160,48,.2);color:var(--y)}.chip.n{background:#232b38;color:var(--mu)}.chip.b{background:rgba(74,158,255,.2);color:var(--b)}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:7px 4px;border-bottom:1px solid var(--bd);text-align:left;vertical-align:top}th{color:var(--mu);font-weight:500;font-size:12px}
td.n{text-align:right;font-weight:700;font-variant-numeric:tabular-nums}
.zg{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:8px}.zg div{background:#0f131a;border:1px solid var(--bd);border-radius:8px;padding:6px}
.big{font-size:30px;font-weight:700;font-variant-numeric:tabular-nums}
.pd2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.pdx{text-align:center}.pdb{position:relative;height:170px;margin:6px 0;border:1px solid var(--bd);border-radius:6px;overflow:hidden}
.pdb .p{height:50%;background:rgba(255,93,93,.22);color:var(--r);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}
.pdb .d{height:50%;background:rgba(47,209,124,.22);color:var(--g);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}
.pdb .e{position:absolute;left:0;right:0;top:50%;border-top:2px dashed var(--y);font-size:11px;color:var(--y);text-align:right;padding-right:4px}
.pdb .c{position:absolute;left:12%;right:12%;transform:translateY(50%);background:var(--b);color:#fff;border-radius:6px;font-weight:700;font-size:13px;padding:2px 0}
.qs{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin:8px 0}.qs div{padding:8px 4px;border-radius:8px;background:#0f131a;border:1px solid var(--bd);text-align:center;font-size:12px}
.qs div.on{border-color:var(--y);background:rgba(224,160,48,.15)}
.zb{border-radius:8px;padding:10px 12px;margin:6px 0}.zb b{font-size:20px;display:block}.zb.r{background:rgba(255,93,93,.18);color:var(--r)}.zb.y{background:rgba(224,160,48,.2);color:var(--y)}.zb.g{background:rgba(47,209,124,.18);color:var(--g)}.zb span{color:var(--tx);font-size:13px}
.cmp{border-top:2px dashed var(--b);color:var(--b);text-align:right;font-weight:700;margin:8px 0;padding-top:2px}
.sc{display:grid;grid-template-columns:1fr 1fr;gap:10px}.sc div.c{background:#0f131a;border:1px solid var(--bd);border-radius:10px;padding:8px}
ul{margin:6px 0;padding-left:18px;font-size:14px}.err{color:var(--r)}
</style></head><body><main>
<h1 id="ttl">Market Intelligence Report</h1>
<div class="row"><select id="sym"><option>XAU/USD</option><option>EUR/USD</option><option>GBP/USD</option><option>USD/JPY</option><option>AUD/USD</option></select><button class="go" id="go">Report create pannu</button></div>
<div class="row"><input id="cmp" type="number" inputmode="decimal" step="any" placeholder="Unga chart price (optional)"><select id="look"><option value="500">FRVP: periya swing</option><option value="300">FRVP: medium</option><option value="150">FRVP: short</option></select></div>
<div class="row"><input id="shi" type="number" inputmode="decimal" step="any" placeholder="1H swing high (optional)"><input id="slo" type="number" inputmode="decimal" step="any" placeholder="1H swing low (optional)"></div>
<label class="sm mu"><input type="checkbox" id="ar"> Auto refresh (2 nimisham)</label>
<div id="msg" class="mu sm"></div><div id="out"></div>
<p class="sm mu">Education / observation mattum. Profit guarantee illa. Volume profile = price-time (TPO) estimate, forex ku real volume illa. Demo account la test pannunga. <a href="/" style="color:var(--b)">Home</a></p>
</main><script>
(function(){
var $=function(i){return document.getElementById(i)},D=null,dec=2,tmr=null;
function f(x){return x==null||isNaN(x)?"-":Number(x).toLocaleString("en-US",{minimumFractionDigits:dec,maximumFractionDigits:dec})}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
function chip(t,c){return '<span class="chip '+c+'">'+esc(t)+'</span>'}
var BC={bull:["Bullish","g"],bear:["Bearish","r"],range:["Range","y"],na:["No data","n"]};
function zig(z,c){if(!z||z.length<2)return "";var w=110,h=44,p=z.map(function(v,i){return (4+i*(w-8)/(z.length-1)).toFixed(1)+","+(h-4-v*(h-8)).toFixed(1)}).join(" ");return '<svg viewBox="0 0 '+w+' '+h+'" width="100%" height="44"><polyline points="'+p+'" fill="none" stroke="'+c+'" stroke-width="2.5" stroke-linejoin="round"/></svg>'}
function labels(ls,Y){ls.forEach(function(l){l.y=Y(l.p);l.ly=l.y});ls.sort(function(a,b){return a.y-b.y});for(var i=1;i<ls.length;i++)if(ls[i].ly-ls[i-1].ly<14)ls[i].ly=ls[i-1].ly+14;return ls}
function prof(p,price,lvn){
 var W=360,H=290,top=12,ph=H-24,xL=6,mw=170,xR=xL+mw+12,rg=p.hi-p.lo||1,i,mx=0;
 function Y(v){return top+(p.hi-v)/rg*ph}
 for(i=0;i<p.nb;i++)mx=Math.max(mx,p.up[i]+p.dn[i]);mx=mx||1;
 var s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" role="img"><title>Volume profile</title>',bh=ph/p.nb;
 for(i=0;i<p.nb;i++){var y=Y(p.lo+(i+1)*p.step),u=p.up[i]/mx*mw,d=p.dn[i]/mx*mw;s+='<rect x="'+xL+'" y="'+y.toFixed(1)+'" width="'+u.toFixed(1)+'" height="'+Math.max(1,bh-1).toFixed(1)+'" fill="#26c6da" opacity=".85"/><rect x="'+(xL+u).toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+d.toFixed(1)+'" height="'+Math.max(1,bh-1).toFixed(1)+'" fill="#f06292" opacity=".85"/>'}
 if(lvn&&p.lvn){var ly=Y(p.lvn.hi);s+='<rect x="'+xL+'" y="'+ly.toFixed(1)+'" width="'+(mw+6)+'" height="'+Math.max(4,Y(p.lvn.lo)-ly).toFixed(1)+'" fill="#e0a030" opacity=".3"/><text x="'+(xL+mw/2)+'" y="'+(ly+14).toFixed(1)+'" text-anchor="middle" font-size="12" fill="#e0a030">LVN region</text>'}
 if(p.path&&p.path.length>1){var x0=xL+mw*0.35,x1=xR-6,pp=p.path.map(function(v,i){return (x0+i*(x1-x0)/(p.path.length-1)).toFixed(1)+","+Y(v).toFixed(1)}).join(" ");s+='<polyline points="'+pp+'" fill="none" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>'}
 var L=labels([{p:p.swingHi,t:"Swing high",c:"#e6e9ee"},{p:p.vah,t:"VAH",c:"#2fd17c"},{p:p.poc,t:"POC",c:"#e0a030"},{p:p.val,t:"VAL",c:"#ff5d5d"},{p:price,t:"CMP",c:"#4a9eff"},{p:p.swingLo,t:"Swing low",c:"#e6e9ee"}],Y);
 L.forEach(function(l){s+='<line x1="'+xL+'" x2="'+(xR-4)+'" y1="'+l.y.toFixed(1)+'" y2="'+l.y.toFixed(1)+'" stroke="'+l.c+'" stroke-width="1.4"'+(l.t==="CMP"?' stroke-dasharray="4 3"':'')+'/><text x="'+xR+'" y="'+(l.ly+4).toFixed(1)+'" font-size="12" font-weight="700" fill="'+l.c+'">'+l.t+' '+f(l.p)+'</text>'});
 return s+'</svg>'}
function pdBox(t,r){var cls=r.pos>=75?"Deep premium":r.pos>=55?"Premium":r.pos<=25?"Deep discount":r.pos<=45?"Discount":"Near EQ",pp=Math.max(2,Math.min(98,r.pos));
 return '<div class="pdx"><div class="sm mu">'+t+' dealing range</div><div class="big" style="font-size:16px">'+f(r.hi)+'</div><div class="pdb"><div class="p">PREMIUM</div><div class="d">DISCOUNT</div><div class="e">EQ '+f(r.eq)+'</div><div class="c" style="bottom:'+pp+'%">'+f(D.price)+'</div></div><div class="big" style="font-size:16px">'+f(r.lo)+'</div><div class="sm '+(r.pos<=45?"":"")+'">'+chip(cls,r.pos<=45?"g":r.pos>=55?"r":"y")+' <span class="mu">'+r.pos.toFixed(1)+'% of range</span></div></div>'}
function ny(){var h=0,m=0;new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hour:"numeric",minute:"numeric",hour12:false}).formatToParts(new Date()).forEach(function(x){if(x.type==="hour")h=+x.value%24;if(x.type==="minute")m=+x.value});return {h:h,m:m}}
function qinfo(){var t=ny(),h=t.h,q=h>=18?1:h<6?2:h<12?3:4,nm=["","Accumulation (Asia)","Manipulation (London)","Distribution (New York AM)","Continuation (New York PM)"][q],kz="",z=[[2,5,"London"],[7,10,"New York"],[10,12,"London close"],[20,24,"Asia"]];z.forEach(function(k){if(h>=k[0]&&h<k[1])kz=k[2]});return {q:q,nm:nm,kz:kz,h:h,m:t.m}}
function map(P){
 var it=[],price=D.price;
 D.liq.bsl.forEach(function(x){it.push({p:x.p,t:"BSL",c:"#e08a1e"})});D.liq.ssl.forEach(function(x){it.push({p:x.p,t:"SSL",c:"#c9b400"})});
 it.push({p:D.p15.vah,t:"VAH",c:"#8a94a6"},{p:D.p15.poc,t:"POC",c:"#e0a030"},{p:D.p15.val,t:"VAL",c:"#8a94a6"},{p:price,t:"CMP",c:"#4a9eff",b:1});
 if(P.side!=="wait"){it.push({p:P.entry,t:"Entry",c:"#4a9eff"},{p:P.sl,t:"SL",c:"#ff5d5d"});P.tps.forEach(function(x,i){it.push({p:x.p,t:"TP"+(i+1),c:"#2fd17c"})})}
 var all=it.map(function(o){return o.p});if(P.zone)all.push(P.zone.lo,P.zone.hi);
 var mx=Math.max.apply(null,all),mn=Math.min.apply(null,all),pd=(mx-mn)*.05||1;mx+=pd;mn-=pd;
 function Y(v){return 14+(mx-v)/(mx-mn)*400}
 var ls=labels(it,Y),h=Math.max(430,ls[ls.length-1].ly+16),s='<svg viewBox="0 0 360 '+h+'" width="100%" role="img"><title>Liquidity map</title>';
 if(P.zone)s+='<rect x="8" y="'+Y(P.zone.hi).toFixed(1)+'" width="236" height="'+Math.max(3,Y(P.zone.lo)-Y(P.zone.hi)).toFixed(1)+'" fill="'+(P.side==="sell"?"#ff5d5d":"#2fd17c")+'" opacity=".25"/><text x="12" y="'+(Y(P.zone.hi)+13).toFixed(1)+'" font-size="12" fill="#e6e9ee">Observation zone</text>';
 ls.forEach(function(o){s+='<line x1="8" x2="244" y1="'+o.y.toFixed(1)+'" y2="'+o.y.toFixed(1)+'" stroke="'+o.c+'" stroke-width="'+(o.b?2:1.2)+'"'+(o.b?'':' stroke-dasharray="5 3"')+'/><text x="250" y="'+(o.ly+4).toFixed(1)+'" font-size="12" fill="'+o.c+'" font-weight="700">'+o.t+' '+f(o.p)+'</text>'});
 return s+'</svg>'}
function scen(c,pts,a,b,cl){return '<svg viewBox="0 0 170 120" width="100%"><polyline points="'+pts+'" fill="none" stroke="'+cl+'" stroke-width="2.5" stroke-dasharray="5 3" stroke-linejoin="round"/><text x="4" y="12" font-size="11" fill="'+cl+'">'+a+'</text><text x="4" y="116" font-size="11" fill="'+cl+'">'+b+'</text></svg>'}
function nextChart(N){
 var st=N.steps,col=N.dir==="sell"?"#ff5d5d":N.dir==="buy"?"#2fd17c":"#e0a030",W=360,H=340,L0=8,R0=296,k;
 var all=st.map(function(x){return x.p});if(N.zone)all.push(N.zone[0],N.zone[1]);if(N.sl)all.push(N.sl);
 var mx=Math.max.apply(null,all),mn=Math.min.apply(null,all),pd=(mx-mn)*.1||1;mx+=pd;mn-=pd;
 function Y(v){return 14+(mx-v)/(mx-mn)*(H-34)}
 function get(q){return st.filter(function(x){return x.k===q})[0]}
 var s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" role="img"><title>Entry structure with CMP</title>';
 for(k=0;k<=5;k++){var v=mn+(mx-mn)*k/5,yy=Y(v);s+='<line x1="'+L0+'" x2="'+R0+'" y1="'+yy.toFixed(1)+'" y2="'+yy.toFixed(1)+'" stroke="#232b38"/><text x="'+(R0+4)+'" y="'+(yy+4).toFixed(1)+'" font-size="11" fill="#8a94a6">'+f(v)+'</text>'}
 if(N.zone
      // trade plan
      const pos15 = tf("15M").pos, pos1 = tf("1H").pos;
      let plan = { side: "wait", note: "HTF bias clear illa. Wait pannunga, setup force panna vendaam." };
      if (htf !== "mixed") {
        const sell = htf === "bear";
        let z = inside && inside.strength >= 2 ? inside : (sell ? above : below).slice(0, 3).sort((a, b) => b.strength - a.strength)[0];
        if (z) {
          const buf = 0.5 * a15, entry = z.mid, sl = sell ? z.hi + buf : z.lo - buf, risk = Math.abs(entry - sl);
          const tp = r => (sell ? entry - risk * r : entry + risk * r);
          const dols = (sell ? ssl.filter(x => x.p < entry - 1.5 * risk) : bsl.filter(x => x.p > entry + 1.5 * risk)).slice(0, 2);
          const inZ = price >= z.lo && price <= z.hi, beyond = sell ? price > sl : price < sl;
          const s5 = swings(c5, 3), pl = s5.L[s5.L.length - 1], ph = s5.H[s5.H.length - 1];
          let conf = false;
          if (inZ) { if (sell && pl) conf = c5.slice(-8).some(c => c.c < pl.p); if (!sell && ph) conf = c5.slice(-8).some(c => c.c > ph.p); }
          const goodLoc = sell ? pos15 >= 55 || pos1 >= 55 : pos15 <= 45 || pos1 <= 45;
          plan = {
            side: sell ? "sell" : "buy", zone: { lo: z.lo, hi: z.hi, tags: z.tags, strength: z.strength }, entry, sl, risk,
            tps: [2, 3, 5].map(r => ({ rr: r, p: tp(r) })), dols: dols.map(x => ({ p: x.p, t: x.t, rr: Math.abs(x.p - entry) / risk })),
            inZone: inZ, confirmed: conf, invalid: beyond, dist: Math.abs((sell ? z.lo : z.hi) - price),
            status: beyond ? "Invalid (SL level thaandiduchu)" : conf ? "Confirmed (5M MSS). Risk plan padi execute" : inZ ? "Price zone kulla. Confirmation pending" : "Waiting. Price zone ku varanum",
            note: goodLoc ? "Location sariyaa irukku (" + (sell ? "premium" : "discount") + ")." :
              "HTF " + (sell ? "bearish" : "bullish") + " aana price ippo " + (sell ? "discount" : "premium") + " la irukku (15M " + Math.round(pos15) + "%). Ippo " + (sell ? "sell" : "buy") + " good setup illa. Zone varum varai wait pannunga."
          };
        } else plan.note = "Nearest observation zone kedaikkala. Wait pannunga.";
      }

      // scenarios
      const loLocal = ssl.length ? ssl[0].p : p15.swingLo, hiLocal = bsl.length ? bsl[0].p : p15.swingHi;
      const keyN = price < p15.val ? "15M VAL" : "15M POC", keyP = price < p15.val ? p15.val : p15.poc;
      const ab = above[0], be = below[0];
      const scen = {
        bear: { zone: ab ? [ab.lo, ab.hi] : null, trigger: loLocal, dols: ssl.slice(0, 2).map(x => x.p) },
        bull: { key: keyN, keyP, accept: price < p15.val ? p15.val : p15.vah, target: price < p15.val ? p15.poc : (ab ? ab.mid : hiLocal) }
      };

      const f2 = v => v.toFixed(dec);
      // next expected move (scenario path)
      let next;
      if (plan.side !== "wait") {
        const sellM = plan.side === "sell", z = plan.zone, e = plan.entry, rk = plan.risk;
        const trig = sellM ? (ssl.length ? ssl[0].p : p15.swingLo) : (bsl.length ? bsl[0].p : p15.swingHi);
        const sweepP = sellM ? z.hi + 0.25 * a15 : z.lo - 0.25 * a15;
        const mssP = sellM ? Math.min(trig, z.lo - 0.8 * a15) : Math.max(trig, z.hi + 0.8 * a15);
        const retP = sellM ? mssP + 0.45 * (z.lo - mssP) : mssP - 0.45 * (mssP - z.hi);
        let d1 = plan.dols[0] ? plan.dols[0].p : (sellM ? e - rk * 3 : e + rk * 3);
        d1 = sellM ? Math.min(d1, mssP - 0.5 * a15) : Math.max(d1, mssP + 0.5 * a15);
        const d2 = plan.dols[1] && (sellM ? plan.dols[1].p < d1 : plan.dols[1].p > d1) ? plan.dols[1].p : (sellM ? d1 - 2 * rk : d1 + 2 * rk);
        next = {
          dir: plan.side, zone: [z.lo, z.hi], sl: plan.sl,
          steps: [{ k: "cmp", t: "CMP", p: price }, { k: "sweep", t: sellM ? "BSL sweep" : "SSL sweep", p: sweepP }, { k: "mss", t: "MSS", p: mssP }, { k: "fvg", t: "FVG retest", p: retP }, { k: "dol1", t: "DOL 1", p: d1 }, { k: "dol2", t: "DOL 2", p: d2 }],
          headline: (sellM ? "Bearish" : "Bullish") + " scenario: price " + f2(z.lo) + " - " + f2(z.hi) + " zone (" + (sellM ? "premium" : "discount") + ") nokki " + (plan.inZone ? "ippove irukku" : "pogum") + ", " + (sellM ? "BSL" : "SSL") + " sweep panni reject aagum. Apram MSS (" + f2(mssP) + (sellM ? " keezha" : " mela") + " close) + FVG retest confirm aana " + f2(d1) + " (DOL 1), then " + f2(d2) + " (DOL 2) nokki move aagum. Confirmation illama entry vendaam."
        };
      } else {
        const upL = bsl[0] ? bsl[0].p : p15.swingHi, dnL = ssl[0] ? ssl[0].p : p15.swingLo;
        next = {
          dir: "range", zone: null, sl: null,
          steps: [{ k: "cmp", t: "CMP", p: price }, { k: "sweep", t: "BSL sweep", p: upL }, { k: "mss", t: "SSL sweep", p: dnL }],
          headline: "Clear HTF direction illa. Next move: nearest liquidity (BSL " + f2(upL) + " / SSL " + f2(dnL) + ") sweep aagum. Endha pakkam sweep aagi reject aagudho, antha opposite pakkam trade paarunga."
        };
      }

      // what happened (15M profile)
      const tot = p15.upS + p15.dnS || 1, upP = (p15.upS / tot) * 100;
      const what = [
        "Market POC (" + f2(p15.poc) + ") kitta athiga activity irundhadhu (accumulation area).",
        price < p15.val ? "Price 15M VAL (" + f2(p15.val) + ") keezha break aachu." : price > p15.vah ? "Price 15M VAH (" + f2(p15.vah) + ") mela irukku." : "Price 15M value area (" + f2(p15.val) + " - " + f2(p15.vah) + ") kulla irukku."
      ];
      if (p15.lvn) what.push("LVN " + f2(p15.lvn.lo) + " - " + f2(p15.lvn.hi) + " la profile volume romba kammi. Price antha idathula veegama pogalam.");
      what.push(Math.abs(upP - 50) > 12 ? "Up/Down imbalance irukku (" + Math.round(upP) + "% / " + Math.round(100 - upP) + "%)." : "Up/Down imbalance modest (" + Math.round(upP) + "% / " + Math.round(100 - upP) + "%). Idhu mattum vechu direction confirm panna mudiyaadhu.");

      // checklist + conclusion
      const sideTxt = plan.side === "wait" ? "-" : plan.side;
      const locOK = plan.side === "wait" ? null : (plan.side === "sell" ? pos15 >= 55 || pos1 >= 55 : pos15 <= 45 || pos1 <= 45);
      const checklist = [
        { k: "HTF directional bias (Daily / 4H / 1H)", v: htf === "mixed" ? "Mixed" : "Established " + lab[htf], c: htf === "mixed" ? "y" : htf === "bear" ? "r" : "g" },
        { k: "1H market structure", v: lab[tf("1H").bias], c: tf("1H").bias === "bear" ? "r" : tf("1H").bias === "bull" ? "g" : "y" },
        { k: "15M volume profile", v: price < p15.val ? "Breakdown below VAL" : price > p15.vah ? "Above VAH" : "Inside value area", c: price < p15.val ? "r" : price > p15.vah ? "g" : "y" },
        { k: "Premium / Discount location for HTF " + sideTxt + " model", v: locOK === null ? "n/a" : locOK ? "Aligned" : "Not aligned", c: locOK === null ? "n" : locOK ? "g" : "r" },
        { k: "5M execution confirmation (MSS)", v: plan.side === "wait" ? "n/a" : plan.confirmed ? "Confirmed" : "Pending", c: plan.confirmed ? "g" : "y" }
      ];
      let conclusion;
      if (plan.side === "wait") conclusion = "Clear HTF direction illa. Trade edukka vendaam, structure clear aagura varai wait pannunga.";
      else conclusion = "HTF " + (plan.side === "sell" ? "bearish" : "bullish") + ". " + plan.note + " Observation zone " + f2(plan.zone.lo) + " - " + f2(plan.zone.hi) + ". " +
        (plan.confirmed ? "5M MSS confirm aachu." : "Execution ku 5M MSS + FVG retest confirmation venum.") + " SL " + f2(plan.sl) + ", DOL " + (plan.dols[0] ? f2(plan.dols[0].p) : "TP levels") + ".";

      res.json({
        symbol, price, dec, time: lastC.t.replace(" ", "T") + "Z", tfs, narrative, htf, p1, p15, what,
        pd: { h1: { hi: lg1.hi, lo: lg1.lo, eq: (lg1.hi + lg1.lo) / 2, pos: pos1 }, m15: { hi: lg15.hi, lo: lg15.lo, eq: (lg15.hi + lg15.lo) / 2, pos: pos15 } },
        zones: { above, below, inside }, liq: { bsl, ssl }, plan, scen, next, checklist, conclusion
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get("/report", (_, res) => res.type("html").send(PAGE));
};

const PAGE = String.raw`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Market Intelligence Report</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>
:root{--bg:#0b0e13;--cd:#141922;--bd:#232b38;--tx:#e6e9ee;--mu:#8a94a6;--g:#2fd17c;--r:#ff5d5d;--y:#e0a030;--b:#4a9eff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:env(safe-area-inset-top,0) 0 env(safe-area-inset-bottom,0)}
main{max-width:640px;margin:0 auto;padding:12px}
h1{font:700 24px/1.2 Georgia,serif;margin:6px 0 2px}h2{font:700 19px/1.3 Georgia,serif;margin:0 0 10px}
.cd{background:var(--cd);border:1px solid var(--bd);border-radius:12px;padding:14px;margin-bottom:12px}
.mu{color:var(--mu)}.sm{font-size:12px}
.row{display:flex;gap:8px;margin:8px 0}select,button{padding:10px;border-radius:9px;border:1px solid var(--bd);background:var(--cd);color:var(--tx);font-size:15px}select{flex:1;min-width:0}
button.go{background:var(--b);color:#06101c;border:0;font-weight:700}
.chip{display:inline-block;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:700}
.chip.g{background:rgba(47,209,124,.18);color:var(--g)}.chip.r{background:rgba(255,93,93,.18);color:var(--r)}.chip.y{background:rgba(224,160,48,.2);color:var(--y)}.chip.n{background:#232b38;color:var(--mu)}.chip.b{background:rgba(74,158,255,.2);color:var(--b)}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:7px 4px;border-bottom:1px solid var(--bd);text-align:left;vertical-align:top}th{color:var(--mu);font-weight:500;font-size:12px}
td.n{text-align:right;font-weight:700;font-variant-numeric:tabular-nums}
.zg{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:8px}.zg div{background:#0f131a;border:1px solid var(--bd);border-radius:8px;padding:6px}
.big{font-size:30px;font-weight:700;font-variant-numeric:tabular-nums}
.pd2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.pdx{text-align:center}.pdb{position:relative;height:170px;margin:6px 0;border:1px solid var(--bd);border-radius:6px;overflow:hidden}
.pdb .p{height:50%;background:rgba(255,93,93,.22);color:var(--r);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}
.pdb .d{height:50%;background:rgba(47,209,124,.22);color:var(--g);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}
.pdb .e{position:absolute;left:0;right:0;top:50%;border-top:2px dashed var(--y);font-size:11px;color:var(--y);text-align:right;padding-right:4px}
.pdb .c{position:absolute;left:12%;right:12%;transform:translateY(50%);background:var(--b);color:#fff;border-radius:6px;font-weight:700;font-size:13px;padding:2px 0}
.qs{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin:8px 0}.qs div{padding:8px 4px;border-radius:8px;background:#0f131a;border:1px solid var(--bd);text-align:center;font-size:12px}
.qs div.on{border-color:var(--y);background:rgba(224,160,48,.15)}
.zb{border-radius:8px;padding:10px 12px;margin:6px 0}.zb b{font-size:20px;display:block}.zb.r{background:rgba(255,93,93,.18);color:var(--r)}.zb.y{background:rgba(224,160,48,.2);color:var(--y)}.zb.g{background:rgba(47,209,124,.18);color:var(--g)}.zb span{color:var(--tx);font-size:13px}
.cmp{border-top:2px dashed var(--b);color:var(--b);text-align:right;font-weight:700;margin:8px 0;padding-top:2px}
.sc{display:grid;grid-template-columns:1fr 1fr;gap:10px}.sc div.c{background:#0f131a;border:1px solid var(--bd);border-radius:10px;padding:8px}
ul{margin:6px 0;padding-left:18px;font-size:14px}.err{color:var(--r)}
</style></head><body><main>
<h1 id="ttl">Market Intelligence Report</h1>
<div class="row"><select id="sym"><option>XAU/USD</option><option>EUR/USD</option><option>GBP/USD</option><option>USD/JPY</option><option>AUD/USD</option></select><button class="go" id="go">Report create pannu</button></div>
<label class="sm mu"><input type="checkbox" id="ar"> Auto refresh (2 nimisham)</label>
<div id="msg" class="mu sm"></div><div id="out"></div>
<p class="sm mu">Education / observation mattum. Profit guarantee illa. Volume profile = price-time (TPO) estimate, forex ku real volume illa. Demo account la test pannunga. <a href="/" style="color:var(--b)">Home</a></p>
</main><script>
(function(){
var $=function(i){return document.getElementById(i)},D=null,dec=2,tmr=null;
function f(x){return x==null||isNaN(x)?"-":Number(x).toLocaleString("en-US",{minimumFractionDigits:dec,maximumFractionDigits:dec})}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
function chip(t,c){return '<span class="chip '+c+'">'+esc(t)+'</span>'}
var BC={bull:["Bullish","g"],bear:["Bearish","r"],range:["Range","y"],na:["No data","n"]};
function zig(z,c){if(!z||z.length<2)return "";var w=110,h=44,p=z.map(function(v,i){return (4+i*(w-8)/(z.length-1)).toFixed(1)+","+(h-4-v*(h-8)).toFixed(1)}).join(" ");return '<svg viewBox="0 0 '+w+' '+h+'" width="100%" height="44"><polyline points="'+p+'" fill="none" stroke="'+c+'" stroke-width="2.5" stroke-linejoin="round"/></svg>'}
function labels(ls,Y){ls.forEach(function(l){l.y=Y(l.p);l.ly=l.y});ls.sort(function(a,b){return a.y-b.y});for(var i=1;i<ls.length;i++)if(ls[i].ly-ls[i-1].ly<14)ls[i].ly=ls[i-1].ly+14;return ls}
function prof(p,price,lvn){
 var W=360,H=290,top=12,ph=H-24,xL=6,mw=170,xR=xL+mw+12,rg=p.hi-p.lo||1,i,mx=0;
 function Y(v){return top+(p.hi-v)/rg*ph}
 for(i=0;i<p.nb;i++)mx=Math.max(mx,p.up[i]+p.dn[i]);mx=mx||1;
 var s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" role="img"><title>Volume profile</title>',bh=ph/p.nb;
 for(i=0;i<p.nb;i++){var y=Y(p.lo+(i+1)*p.step),u=p.up[i]/mx*mw,d=p.dn[i]/mx*mw;s+='<rect x="'+xL+'" y="'+y.toFixed(1)+'" width="'+u.toFixed(1)+'" height="'+Math.max(1,bh-1).toFixed(1)+'" fill="#26c6da" opacity=".85"/><rect x="'+(xL+u).toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+d.toFixed(1)+'" height="'+Math.max(1,bh-1).toFixed(1)+'" fill="#f06292" opacity=".85"/>'}
 if(lvn&&p.lvn){var ly=Y(p.lvn.hi);s+='<rect x="'+xL+'" y="'+ly.toFixed(1)+'" width="'+(mw+6)+'" height="'+Math.max(4,Y(p.lvn.lo)-ly).toFixed(1)+'" fill="#e0a030" opacity=".3"/><text x="'+(xL+mw/2)+'" y="'+(ly+14).toFixed(1)+'" text-anchor="middle" font-size="12" fill="#e0a030">LVN region</text>'}
 if(p.path&&p.path.length>1){var x0=xL+mw*0.35,x1=xR-6,pp=p.path.map(function(v,i){return (x0+i*(x1-x0)/(p.path.length-1)).toFixed(1)+","+Y(v).toFixed(1)}).join(" ");s+='<polyline points="'+pp+'" fill="none" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>'}
 var L=labels([{p:p.swingHi,t:"Swing high",c:"#e6e9ee"},{p:p.vah,t:"VAH",c:"#2fd17c"},{p:p.poc,t:"POC",c:"#e0a030"},{p:p.val,t:"VAL",c:"#ff5d5d"},{p:price,t:"CMP",c:"#4a9eff"},{p:p.swingLo,t:"Swing low",c:"#e6e9ee"}],Y);
 L.forEach(function(l){s+='<line x1="'+xL+'" x2="'+(xR-4)+'" y1="'+l.y.toFixed(1)+'" y2="'+l.y.toFixed(1)+'" stroke="'+l.c+'" stroke-width="1.4"'+(l.t==="CMP"?' stroke-dasharray="4 3"':'')+'/><text x="'+xR+'" y="'+(l.ly+4).toFixed(1)+'" font-size="12" font-weight="700" fill="'+l.c+'">'+l.t+' '+f(l.p)+'</text>'});
 return s+'</svg>'}
function pdBox(t,r){var cls=r.pos>=75?"Deep premium":r.pos>=55?"Premium":r.pos<=25?"Deep discount":r.pos<=45?"Discount":"Near EQ",pp=Math.max(2,Math.min(98,r.pos));
 return '<div class="pdx"><div class="sm mu">'+t+' dealing range</div><div class="big" style="font-size:16px">'+f(r.hi)+'</div><div class="pdb"><div class="p">PREMIUM</div><div class="d">DISCOUNT</div><div class="e">EQ '+f(r.eq)+'</div><div class="c" style="bottom:'+pp+'%">'+f(D.price)+'</div></div><div class="big" style="font-size:16px">'+f(r.lo)+'</div><div class="sm '+(r.pos<=45?"":"")+'">'+chip(cls,r.pos<=45?"g":r.pos>=55?"r":"y")+' <span class="mu">'+r.pos.toFixed(1)+'% of range</span></div></div>'}
function ny(){var h=0,m=0;new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hour:"numeric",minute:"numeric",hour12:false}).formatToParts(new Date()).forEach(function(x){if(x.type==="hour")h=+x.value%24;if(x.type==="minute")m=+x.value});return {h:h,m:m}}
function qinfo(){var t=ny(),h=t.h,q=h>=18?1:h<6?2:h<12?3:4,nm=["","Accumulation (Asia)","Manipulation (London)","Distribution (New York AM)","Continuation (New York PM)"][q],kz="",z=[[2,5,"London"],[7,10,"New York"],[10,12,"London close"],[20,24,"Asia"]];z.forEach(function(k){if(h>=k[0]&&h<k[1])kz=k[2]});return {q:q,nm:nm,kz:kz,h:h,m:t.m}}
function map(P){
 var it=[],price=D.price;
 D.liq.bsl.forEach(function(x){it.push({p:x.p,t:"BSL",c:"#e08a1e"})});D.liq.ssl.forEach(function(x){it.push({p:x.p,t:"SSL",c:"#c9b400"})});
 it.push({p:D.p15.vah,t:"VAH",c:"#8a94a6"},{p:D.p15.poc,t:"POC",c:"#e0a030"},{p:D.p15.val,t:"VAL",c:"#8a94a6"},{p:price,t:"CMP",c:"#4a9eff",b:1});
 if(P.side!=="wait"){it.push({p:P.entry,t:"Entry",c:"#4a9eff"},{p:P.sl,t:"SL",c:"#ff5d5d"});P.tps.forEach(function(x,i){it.push({p:x.p,t:"TP"+(i+1),c:"#2fd17c"})})}
 var all=it.map(function(o){return o.p});if(P.zone)all.push(P.zone.lo,P.zone.hi);
 var mx=Math.max.apply(null,all),mn=Math.min.apply(null,all),pd=(mx-mn)*.05||1;mx+=pd;mn-=pd;
 function Y(v){return 14+(mx-v)/(mx-mn)*400}
 var ls=labels(it,Y),h=Math.max(430,ls[ls.length-1].ly+16),s='<svg viewBox="0 0 360 '+h+'" width="100%" role="img"><title>Liquidity map</title>';
 if(P.zone)s+='<rect x="8" y="'+Y(P.zone.hi).toFixed(1)+'" width="236" height="'+Math.max(3,Y(P.zone.lo)-Y(P.zone.hi)).toFixed(1)+'" fill="'+(P.side==="sell"?"#ff5d5d":"#2fd17c")+'" opacity=".25"/><text x="12" y="'+(Y(P.zone.hi)+13).toFixed(1)+'" font-size="12" fill="#e6e9ee">Observation zone</text>';
 ls.forEach(function(o){s+='<line x1="8" x2="244" y1="'+o.y.toFixed(1)+'" y2="'+o.y.toFixed(1)+'" stroke="'+o.c+'" stroke-width="'+(o.b?2:1.2)+'"'+(o.b?'':' stroke-dasharray="5 3"')+'/><text x="250" y="'+(o.ly+4).toFixed(1)+'" font-size="12" fill="'+o.c+'" font-weight="700">'+o.t+' '+f(o.p)+'</text>'});
 return s+'</svg>'}
function scen(c,pts,a,b,cl){return '<svg viewBox="0 0 170 120" width="100%"><polyline points="'+pts+'" fill="none" stroke="'+cl+'" stroke-width="2.5" stroke-dasharray="5 3" stroke-linejoin="round"/><text x="4" y="12" font-size="11" fill="'+cl+'">'+a+'</text><text x="4" y="116" font-size="11" fill="'+cl+'">'+b+'</text></svg>'}
function nextChart(N){
 var st=N.steps,col=N.dir==="sell"?"#ff5d5d":N.dir==="buy"?"#2fd17c":"#e0a030",W=360,H=340,L0=8,R0=232,k;
 var all=st.map(function(x){return x.p});if(N.zone)all.push(N.zone[0],N.zone[1]);if(N.sl)all.push(N.sl);
 var mx=Math.max.apply(null,all),mn=Math.min.apply(null,all),pd=(mx-mn)*.08||1;mx+=pd;mn-=pd;
 function Y(v){return 14+(mx-v)/(mx-mn)*(H-34)}
 function get(q){return st.filter(function(x){return x.k===q})[0]}
 var s='<svg viewBox="0 0 '+W+' '+H+'" width="100%" role="img"><title>Next expected move</title>';
 for(k=0;k<=5;k++){var v=mn+(mx-mn)*k/5;s+='<line x1="'+L0+'" x2="'+R0+'" y1="'+Y(v).toFixed(1)+'" y2="'+Y(v).toFixed(1)+'" stroke="#232b38"/>'}
 if(N.zone)s+='<rect x="'+L0+'" y="'+Y(N.zone[1]).toFixed(1)+'" width="'+(R0-L0)+'" height="'+Math.max(4,Y(N.zone[0])-Y(N.zone[1])).toFixed(1)+'" fill="'+col+'" opacity=".25"/><text x="'+(L0+4)+'" y="'+(Y(N.zone[1])-4).toFixed(1)+'" font-size="11" fill="'+col+'">Observation '+f(N.zone[0])+' - '+f(N.zone[1])+'</text>';
 var fv=get("fvg"),d1=get("dol1"),d2=get("dol2");
 if(fv)s+='<rect x="'+(L0+90)+'" y="'+(Y(fv.p)-7).toFixed(1)+'" width="'+(R0-L0-90)+'" height="14" fill="'+col+'" opacity=".2"/>';
 if(d2)s+='<rect x="'+L0+'" y="'+(Y(d2.p)-8).toFixed(1)+'" width="'+(R0-L0)+'" height="16" fill="#2fd17c" opacity=".22"/>';
 if(d1)s+='<line x1="'+L0+'" x2="'+R0+'" y1="'+Y(d1.p).toFixed(1)+'" y2="'+Y(d1.p).toFixed(1)+'" stroke="#2fd17c" stroke-dasharray="6 4"/>';
 if(N.sl)s+='<line x1="'+L0+'" x2="'+R0+'" y1="'+Y(N.sl).toFixed(1)+'" y2="'+Y(N.sl).toFixed(1)+'" stroke="#ff5d5d" stroke-dasharray="2 3"/><text x="'+(R0-4)+'" y="'+(Y(N.sl)-3).toFixed(1)+'" text-anchor="end" font-size="11" fill="#ff5d5d">SL '+f(N.sl)+'</text>';
 s+='<line x1="'+L0+'" x2="'+R0+'" y1="'+Y(D.price).toFixed(1)+'" y2="'+Y(D.price).toFixed(1)+'" stroke="#4a9eff" stroke-width="1.6" stroke-dasharray="5 3"/>';
 var n=st.length,pts=st.map(function(x,i){return {x:L0+16+i*(R0-L0-32)/Math.max(1,n-1),y:Y(x.p)}});
 s+='<polyline points="'+pts.map(function(q){return q.x.toFixed(1)+","+q.y.toFixed(1)}).join(" ")+'" fill="none" stroke="'+col+'" stroke-width="2.5" stroke-dasharray="6 4" stroke-linejoin="round"/>';
 pts.forEach(function(q,i){s+='<circle cx="'+q.x.toFixed(1)+'" cy="'+q.y.toFixed(1)+'" r="5" fill="'+(st[i].k==="sweep"?"#f5b942":st[i].k==="cmp"?"#4a9eff":col)+'"/><text x="'+q.x.toFixed(1)+'" y="'+(q.y-9).toFixed(1)+'" text-anchor="middle" font-size="10" fill="#8a94a6">'+(i+1)+'</text>'});
 var L=labels(st.map(function(x,i){return {p:x.p,t:(i+1)+". "+x.t,c:x.k==="cmp"?"#4a9eff":x.k==="sweep"?"#f5b942":(x.k==="dol1"||x.k==="dol2")?"#2fd17c":col}}),Y);
 L.forEach(function(l){s+='<text x="'+(R0+8)+'" y="'+(l.ly+4).toFixed(1)+'" font-size="12" font-weight="700" fill="'+l.c+'">'+esc(l.t)+' '+f(l.p)+'</text>'});
 return s+'</svg>'}
function zonesChart(N){
 var A=D.zones.above.slice(0,3).reverse(),B=D.zones.below.slice(0,2),bh=56,g=10,y=6,body='',ys={},cmpY;
 A.forEach(function(z,i){var c=z.strength>=3?"#ff5d5d":"#e0a030";body+='<rect x="6" y="'+y+'" width="348" height="'+bh+'" rx="8" fill="'+c+'" opacity=".2"/><text x="20" y="'+(y+25)+'" font-size="19" font-weight="700" fill="'+c+'">'+f(z.lo)+' - '+f(z.hi)+'</text><text x="20" y="'+(y+45)+'" font-size="12" fill="#e6e9ee">'+esc(z.tags.join(" + "))+'</text>';ys["a"+i]=y+bh/2;y+=bh+g});
 cmpY=y+8;body+='<line x1="6" x2="354" y1="'+cmpY+'" y2="'+cmpY+'" stroke="#4a9eff" stroke-dasharray="5 4" stroke-width="2"/><text x="354" y="'+(cmpY-5)+'" text-anchor="end" font-size="13" font-weight="700" fill="#4a9eff">CMP '+f(D.price)+'</text>';y=cmpY+22;
 B.forEach(function(z,i){var c=z.strength>=3?"#2fd17c":"#e0a030";body+='<rect x="6" y="'+y+'" width="348" height="'+bh+'" rx="8" fill="'+c+'" opacity=".2"/><text x="20" y="'+(y+25)+'" font-size="19" font-weight="700" fill="'+c+'">'+f(z.lo)+' - '+f(z.hi)+'</text><text x="20" y="'+(y+45)+'" font-size="12" fill="#e6e9ee">'+esc(z.tags.join(" + "))+'</text>';ys["b"+i]=y+bh/2;y+=bh+g});
 var pts=[[24,cmpY]],ta=A.length?ys["a"+(A.length-1)]:null,tb=B.length?ys.b0:null;
 if(N.dir==="sell"){if(ta!==null)pts.push([150,ta]);if(tb!==null)pts.push([280,tb])}
 else if(N.dir==="buy"){if(tb!==null)pts.push([150,tb]);if(ta!==null)pts.push([280,ta])}
 if(pts.length>1)body+='<polyline points="'+pts.map(function(q){return q[0]+","+q[1]}).join(" ")+'" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round" opacity=".9"/>'+pts.map(function(q){return '<circle cx="'+q[0]+'" cy="'+q[1]+'" r="4.5" fill="#ffffff"/>'}).join("");
 return '<svg viewBox="0 0 360 '+(y+4)+'" width="100%" role="img"><title>Observation map</title>'+body+'</svg>'}
function render(){
 var d=D,P=d.plan,h='',qi=qinfo(),ist=new Date().toLocaleString("en-GB",{timeZone:"Asia/Kolkata",day:"numeric",month:"long",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:true});
 dec=d.dec;$("ttl").textContent=d.symbol.replace("/","")+" Market Intelligence";
 h+='<div class="cd"><div class="mu sm">'+esc(d.symbol.replace("/",""))+' | '+ist+' IST</div><div class="big">'+f(d.price)+'</div><div>'+chip("HTF "+(d.htf==="mixed"?"mixed":d.htf==="bear"?"bearish":"bullish"),d.htf==="bear"?"r":d.htf==="bull"?"g":"y")+' '+(qi.kz?chip(qi.kz+" Kill Zone","g"):chip("No kill zone","n"))+' '+chip("Q"+qi.q,"b")+'</div></div>';
 var N=d.next;
 h+='<div class="cd"><h2>Next expected move</h2><p>'+chip(N.dir==="sell"?"BEARISH path":N.dir==="buy"?"BULLISH path":"RANGE",N.dir==="sell"?"r":N.dir==="buy"?"g":"y")+'</p><p>'+esc(N.headline)+'</p>'+nextChart(N)+'<p class="sm mu">Order: '+N.steps.map(function(x,i){return (i+1)+". "+x.t}).join(" > ")+'. Idhu scenario, guarantee illa.'+(N.sl?' SL level ('+f(N.sl)+') thaandina scenario invalid.':'')+'</p></div>';
 // trade plan
 h+='<div class="cd"><h2>Trade plan</h2>';
 if(P.side==="wait")h+='<p>'+chip("WAIT","y")+'</p><p>'+esc(P.note)+'</p>';
 else{h+='<p>'+chip(P.side.toUpperCase()+" model",P.side==="sell"?"r":"g")+' '+chip(P.status,P.confirmed?"g":"y")+'</p><table><tr><td>Observation zone</td><td class="n">'+f(P.zone.lo)+' - '+f(P.zone.hi)+'</td></tr><tr><td>Entry (zone mid)</td><td class="n" style="color:var(--b)">'+f(P.entry)+'</td></tr><tr><td>Stop loss</td><td class="n" style="color:var(--r)">'+f(P.sl)+'</td></tr>';
 P.tps.forEach(function(x,i){h+='<tr><td>TP'+(i+1)+' (1:'+x.rr+')</td><td class="n" style="color:var(--g)">'+f(x.p)+'</td></tr>'});
 P.dols.forEach(function(x,i){h+='<tr><td>DOL '+(i+1)+' ('+esc(x.t)+')</td><td class="n">'+f(x.p)+' <span class="mu sm">1:'+x.rr.toFixed(1)+'</span></td></tr>'});
 h+='</table><p class="sm mu">Zone confluence: '+esc(P.zone.tags.join(" + "))+'. Distance: '+f(P.dist)+'. SL = zone ku apuram 0.5 ATR.</p><p>'+esc(P.note)+'</p>'}
 h+='</div>';
 // 1
 h+='<div class="cd"><h2>1. Higher timeframe to lower timeframe</h2><table>';
 d.tfs.forEach(function(t){var b=BC[t.bias]||BC.na;h+='<tr><td><b>'+t.n+'</b></td><td>'+chip(b[0],b[1])+'</td><td class="mu sm">'+esc(t.note)+'</td></tr>'});
 h+='</table><p>'+esc(d.narrative)+'</p><div class="zg">'+d.tfs.map(function(t){return '<div><b class="sm">'+t.n+'</b>'+zig(t.zig,t.bias==="bear"?"#ff5d5d":t.bias==="bull"?"#2fd17c":"#e0a030")+'</div>'}).join("")+'</div></div>';
 // 2
 h+='<div class="cd"><h2>2. One-hour fixed range volume profile</h2><div class="mu sm">Selected swing: '+f(d.p1.swingHi)+' to '+f(d.p1.swingLo)+' ('+d.p1.dir+' leg)</div>'+prof(d.p1,d.price,false)+'<div class="sm mu">Cyan = up bars, pink = down bars. Price-time (TPO) based.</div></div>';
 // 3
 var tot=d.p15.upS+d.p15.dnS||1,up=d.p15.upS/tot*100;
 h+='<div class="cd"><h2>3. 15M fixed range volume profile</h2>'+prof(d.p15,d.price,true)+'<div style="display:flex;justify-content:space-between;margin-top:6px"><div><div class="sm mu">Up bars</div><b style="color:#26c6da;font-size:22px">'+d.p15.upS.toFixed(0)+'</b></div><div style="text-align:right"><div class="sm mu">Down bars</div><b style="color:#f06292;font-size:22px">'+d.p15.dnS.toFixed(0)+'</b></div></div><div style="display:flex;height:8px;border-radius:4px;overflow:hidden;margin:4px 0"><div style="width:'+up+'%;background:#26c6da"></div><div style="width:'+(100-up)+'%;background:#f06292"></div></div><div class="sm mu" style="display:flex;justify-content:space-between"><span>'+up.toFixed(1)+'% Up</span><span>'+(100-up).toFixed(1)+'% Down</span></div><p><b>What happened?</b></p><ul>'+d.what.map(function(x){return '<li>'+esc(x)+'</li>'}).join("")+'</ul></div>';
 // 4
 h+='<div class="cd"><h2>4. Premium and Discount</h2><div class="pd2">'+pdBox("1H",d.pd.h1)+pdBox("15M",d.pd.m15)+'</div><table style="margin-top:10px"><tr><th>TF</th><th>Zone</th><th style="text-align:right">EQ</th></tr>';
 d.tfs.forEach(function(t){if(t.pos==null)return;var z=t.pos>=75?"Deep premium":t.pos>=55?"Premium":t.pos<=25?"Deep discount":t.pos<=45?"Discount":"Near EQ";h+='<tr><td>'+t.n+'</td><td>'+chip(z,t.pos<=45?"g":t.pos>=55?"r":"y")+'</td><td class="n">'+f(t.eq)+'</td></tr>'});
 h+='</table></div>';
 // 5
 var qn=["Accumulation","Manipulation","Distribution","Continuation"];
 h+='<div class="cd"><h2>5. Quarterly theory and Kill Zone</h2><div class="mu sm">Current phase</div><p><b style="font-size:18px">Q'+qi.q+' - '+qi.nm+'</b> '+(qi.kz?chip("Active "+qi.kz+" kill zone","g"):chip("Outside kill zone","n"))+'</p><div class="qs">'+[1,2,3,4].map(function(i){return '<div class="'+(i===qi.q?"on":"")+'"><b>Q'+i+'</b><br>'+qn[i-1]+'</div>'}).join("")+'</div><div class="sm mu">New York time '+String(qi.h).padStart(2,"0")+':'+String(qi.m).padStart(2,"0")+' | True open = 00:00 NY. Kill zones (NY): London 02-05, New York 07-10, London close 10-12, Asia 20-24.</div></div>';
 // 6
 var ab=d.zones.above;
 h+='<div class="cd"><h2>6. Confluence observation zones</h2>'+zonesChart(N)+'<div class="sm mu" style="text-align:center">Observation map, not to scale. White line = expected path.</div><div class="sm mu" style="margin-top:8px">Nearest overhead observation zone</div><div style="color:var(--r);font-size:24px;font-weight:700">'+(ab[0]?f(ab[0].lo)+" - "+f(ab[0].hi):"-")+'</div><div class="sm mu">Secondary observation zone</div><div style="font-size:22px;font-weight:700">'+(ab[1]?f(ab[1].lo)+" - "+f(ab[1].hi):"-")+'</div></div>';
 // 7
 var fvS=N.steps.filter(function(x){return x.k==="fvg"})[0],msS=N.steps.filter(function(x){return x.k==="mss"})[0];
 h+='<div class="cd"><h2>7. Entry structure with CMP</h2><table><tr><td>Observation zone</td><td class="n">'+(P.zone?f(P.zone.lo)+' - '+f(P.zone.hi):"-")+'</td></tr><tr><td>MSS confirmation</td><td class="n">'+(P.side==="wait"?"-":P.confirmed?"Confirmed":"Pending ("+(P.side==="sell"?"close below ":"close above ")+f(msS.p)+")")+'</td></tr><tr><td>FVG retest</td><td class="n">'+(P.side==="wait"||!fvS?"-":"Pending near "+f(fvS.p))+'</td></tr><tr><td>Stop loss</td><td class="n">'+(P.sl?f(P.sl):"-")+'</td></tr><tr><td>Target (DOL)</td><td class="n">'+(P.dols&&P.dols.length?P.dols.map(function(x){return f(x.p)}).join(" / "):"-")+'</td></tr><tr><td>Status</td><td class="n">'+chip(P.side==="wait"?"Waiting":(P.status||"Waiting"),P.confirmed?"g":"y")+'</td></tr></table>'+map(P)+'</div>';
 // 8
 var S=d.scen,bz=S.bear.zone?f(S.bear.zone[0])+"-"+f(S.bear.zone[1]):"overhead zone";
 h+='<div class="cd"><h2>8. Two possible market scenarios</h2><div class="sc"><div class="c"><span class="chip r">Bearish scenario</span>'+scen(0,"8,100 55,45 80,62 105,28 130,78 160,108",bz,S.bear.dols[0]?"DOL "+f(S.bear.dols[0]):"DOL","#ff5d5d")+'<ul><li>Overhead zone la rejection</li><li>Bearish MSS: close below '+f(S.bear.trigger)+'</li><li>Possible DOL: '+(S.bear.dols.length?S.bear.dols.map(f).join(", then "):"-")+'</li></ul></div><div class="c"><span class="chip g">Bullish scenario</span>'+scen(0,"8,96 40,70 65,86 100,42 130,56 162,18",f(S.bull.target)+" target",S.bull.key+" "+f(S.bull.keyP),"#2fd17c")+'<ul><li>'+esc(S.bull.key)+' reclaim ('+f(S.bull.keyP)+')</li><li>Acceptance above '+f(S.bull.accept)+'</li><li>Rotation toward '+f(S.bull.target)+'</li></ul></div></div></div>';
 // 9
 h+='<div class="cd"><h2>9. Final checklist</h2><table><tr><th>Confirmation</th><th style="text-align:right">Result</th></tr>';
 d.checklist.concat([{k:"Active kill zone",v:qi.kz?"Yes ("+qi.kz+")":"No",c:qi.kz?"g":"y"},{k:"Quarterly phase",v:"Q"+qi.q,c:"b"}]).forEach(function(r){h+='<tr><td>'+esc(r.k)+'</td><td style="text-align:right">'+chip(r.v,r.c)+'</td></tr>'});
 h+='</table><p><b>Final conclusion:</b> '+esc(d.conclusion)+'</p></div>';
 $("out").innerHTML=h}
function load(){$("msg").textContent="Loading... (first time 30-60 sec aagalaam, 6 timeframe data edukkudhu)";$("go").disabled=true;
 fetch("/api/report?symbol="+encodeURIComponent($("sym").value)).then(function(r){return r.json()}).then(function(d){$("go").disabled=false;if(d.error){$("msg").innerHTML='<span class="err">Error: '+esc(d.error)+'</span>';return}$("msg").textContent="";D=d;render()}).catch(function(){$("go").disabled=false;$("msg").textContent="Server connect aagala. Konjam neram kazhichu try pannunga."})}
$("go").addEventListener("click",load);
$("ar").addEventListener("change",function(){clearInterval(tmr);if(this.checked){load();tmr=setInterval(load,120000)}});
})();
</script></body></html>`;
