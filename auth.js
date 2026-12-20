// Password lock for the whole app. Set APP_PASSWORD in Render > Environment.
const crypto = require("crypto");
module.exports = function (app) {
  const PW = process.env.APP_PASSWORD || "";
  const secret = crypto.createHmac("sha256", "smc-app").update(PW).digest();
  const sha = s => crypto.createHash("sha256").update(String(s)).digest();
  const sign = v => crypto.createHmac("sha256", secret).update(v).digest("hex");
  const fails = new Map();
  if (app.set) app.set("trust proxy", 1);

  const page = msg => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Login</title><style>
:root{--bg:#f4f5f7;--card:#fff;--tx:#14171c;--bd:#e1e4ea;--ac:#0b6bcb}
@media (prefers-color-scheme:dark){:root{--bg:#0e1116;--card:#171b22;--tx:#e8eaee;--bd:#2a303a;--ac:#4a9eff}}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--tx);font:16px system-ui,sans-serif}
form{width:min(340px,90vw);background:var(--card);border:1px solid var(--bd);border-radius:14px;padding:20px}
input,button{width:100%;padding:12px;margin-top:10px;border-radius:10px;border:1px solid var(--bd);font-size:16px;background:var(--bg);color:var(--tx)}
button{background:var(--ac);color:#fff;border:0;font-weight:700}p{color:#d12f2f;margin:8px 0 0}</style></head>
<body><form method="POST" action="/login"><b>SMC/ICT Planner</b>
<input type="password" name="p" placeholder="Password" autocomplete="current-password" required autofocus>
<button type="submit">Login</button>${msg ? "<p>" + msg + "</p>" : ""}</form></body></html>`;

  const cookies = req => {
    const o = {};
    String(req.headers.cookie || "").split(";").forEach(x => { const i = x.indexOf("="); if (i > 0) o[x.slice(0, i).trim()] = x.slice(i + 1).trim(); });
    return o;
  };
  const valid = req => {
    const c = cookies(req).sid;
    if (!c) return false;
    const [exp, sig] = c.split(".");
    if (!exp || !sig || Number(exp) < Date.now()) return false;
    const good = sign(exp);
    return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
  };
  function login(req, res) {
    const ip = req.ip || "x", f = fails.get(ip) || { n: 0, until: 0 };
    if (req.method !== "POST") return res.send(page(""));
    if (Date.now() < f.until) return res.status(429).send(page("Neraya thappu attempt. 15 nimisham kazhichu try pannunga."));
    let body = "";
    req.on("data", d => { body += d; if (body.length > 2000) req.destroy(); });
    req.on("end", () => {
      const p = new URLSearchParams(body).get("p") || "";
      if (!crypto.timingSafeEqual(sha(p), sha(PW))) {
        f.n++; if (f.n >= 5) { f.until = Date.now() + 15 * 60000; f.n = 0; }
        fails.set(ip, f);
        return setTimeout(() => res.status(401).send(page("Password thappu.")), 700);
      }
      fails.delete(ip);
      const exp = String(Date.now() + 7 * 86400000);
      res.setHeader("Set-Cookie", `sid=${exp}.${sign(exp)}; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Strict`);
      res.redirect("/chart");
    });
  }
  app.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    if (!PW) return res.status(503).send("Locked: Render la APP_PASSWORD set pannunga.");
    if (req.path === "/login") return login(req, res);
    if (req.path === "/logout") {
      res.setHeader("Set-Cookie", "sid=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict");
      return res.redirect("/login");
    }
    if (valid(req)) return next();
    if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Login venum" });
    res.redirect("/login");
  });
};
