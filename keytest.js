// Key test page: /api/test (login ku apram dhan theriyum)
module.exports = function (app) {
  app.get("/api/test", async (req, res) => {
    const k = process.env.TWELVE_DATA_KEY;
    const L = [];
    let advice = "";
    if (!k) {
      L.push("Render la TWELVE_DATA_KEY kedaikkala");
      advice = "KEY peru thappu. Render Environment la peru exact ah TWELVE_DATA_KEY nu irukkanum (ellam capital, underscore).";
    } else {
      const bad = /\s|["'=]/.test(k);
      L.push("Key irukku: aama");
      L.push("Key length: " + k.length + " (Twelve Data key normally 32)");
      L.push("Space / quote / = irukka: " + (bad ? "AAMA (thappu)" : "illa"));
      let td;
      try {
        const r = await fetch("https://api.twelvedata.com/time_series?symbol=EUR/USD&interval=1h&outputsize=1&apikey=" + encodeURIComponent(k.trim()));
        td = await r.json();
      } catch (e) { td = { status: "error", message: String(e.message) }; }
      if (td && td.status !== "error" && td.values) {
        L.push("Twelve Data: key SARI");
        L.push("EUR/USD last close: " + td.values[0].close);
        advice = "KEY SARI. Server la work aagudhu. Chart page la Load pannunga.";
      } else {
        L.push("Twelve Data: " + (td && td.message ? td.message : "error"));
        if (k.trim().toLowerCase() === "demo") advice = "Idhu demo key. Real Secret key podunga.";
        else if (bad) advice = "Key la extra space / quote irukku. VALUE ah azhichitu key mattum paste pannunga.";
        else if (k.length !== 32) advice = "Key full ah copy aagala (length " + k.length + "). Twelve Data la copy button use panni thirumba paste pannunga.";
        else advice = "Key format sari, aana Twelve Data ethukkala. Twelve Data account email verify aachaa nu paarunga, illa puthu key create pannunga.";
      }
    }
    res.type("text/plain; charset=utf-8").send(L.join("\n") + "\n\n=> " + advice + "\n");
  });
};
