// Roast session planning math, shared by the dashboard (browser) and the
// log-roast-session Netlify function (Node), so the numbers Dad sees before he
// roasts are exactly the numbers the server deducts from inventory.
//
// Dad enters FINISHED pounds for each coffee. For each origin in the blend:
//   finished lbs of that origin = finished lbs x blend %
//   green lbs to pour           = finished lbs of that origin / (1 - loss %)
// With the default 15% loss, green = finished / 0.85.
//
// Origins are roasted on their own and blended after roasting. The roaster
// holds at most 8 lbs green, so each origin's total is split into batches of
// 8 lbs or less. An origin can carry a roast level inside a blend (e.g. Brazil
// is Dark in Full Power Dark, Medium in Range Line); batches are grouped by
// origin + roast level so different roasts never share a batch, while all of
// it still comes out of the one green pile for that origin.
(function (root) {
  const ROASTER_MAX_GREEN_LBS = 8;
  const BAG_LBS = 0.75; // 12 oz retail bag
  const DEFAULT_LOSS_PCT = 15;
  const RETAIL_BAG_CENTS = 1900; // $19.00, matches create-checkout.js
  const DESTINATIONS = {
    shelf: "Shelf Stock",
    house: "House Use",
    order: "Fill an Order"
  };
  const EPS = 1e-9;

  function r2(n) {
    return Math.round((Number(n) + EPS) * 100) / 100;
  }

  function lossFor(origin, roastLoss) {
    const v = roastLoss && roastLoss[origin];
    const n = Number(v);
    return v === undefined || v === null || v === "" || !Number.isFinite(n) ? DEFAULT_LOSS_PCT : n;
  }

  function levelFor(blend, origin, roastLevels) {
    const lv = roastLevels && roastLevels[blend] && roastLevels[blend][origin];
    return typeof lv === "string" ? lv.trim() : "";
  }

  // Split a total into batches of at most `max` lbs: full batches first, then
  // the remainder (e.g. 10.12 -> 8, 2.12).
  function splitBatches(total, max) {
    const out = [];
    let left = r2(total);
    while (left > max + EPS) {
      out.push(max);
      left = r2(left - max);
    }
    if (left > EPS) out.push(left);
    return out;
  }

  /**
   * lines: [{ blend, finishedLbs, destination, orderId? }]
   * returns { lines, greenByOrigin, batches, totalGreen, shortages, errors }
   */
  function planSession({ lines, blends, roastLoss, roastLevels, inventory }) {
    const errors = [];
    const greenRaw = {}; // origin -> unrounded total
    const groupRaw = {}; // "origin||level" -> { origin, level, lbs, blends:Set }

    const planned = (lines || []).map((line, idx) => {
      const n = idx + 1;
      const blend = line.blend;
      const finishedLbs = Number(line.finishedLbs);
      const destination = line.destination;
      const formula = blends && blends[blend];

      if (!formula) errors.push(`Coffee ${n}: no blend formula for "${blend || "(none)"}"`);
      if (!Number.isFinite(finishedLbs) || finishedLbs <= 0) errors.push(`Coffee ${n}: enter finished pounds`);
      if (!DESTINATIONS[destination]) errors.push(`Coffee ${n}: pick where it goes`);
      if (destination === "order" && !line.orderId) errors.push(`Coffee ${n}: pick the order it fills`);

      const greenByOrigin = {};
      let greenTotal = 0;
      if (formula && finishedLbs > 0) {
        for (const [origin, pct] of Object.entries(formula)) {
          const finishedOrigin = finishedLbs * (Number(pct) / 100);
          const green = finishedOrigin / (1 - lossFor(origin, roastLoss) / 100);
          greenByOrigin[origin] = r2(green);
          greenTotal += green;
          greenRaw[origin] = (greenRaw[origin] || 0) + green;
          const level = levelFor(blend, origin, roastLevels);
          const key = `${origin}||${level}`;
          if (!groupRaw[key]) groupRaw[key] = { origin, level, lbs: 0, blends: [] };
          groupRaw[key].lbs += green;
          if (!groupRaw[key].blends.includes(blend)) groupRaw[key].blends.push(blend);
        }
      }

      const bags = finishedLbs > 0 ? Math.floor(finishedLbs / BAG_LBS + EPS) : 0;
      const extraOz = finishedLbs > 0 ? Math.round((finishedLbs - bags * BAG_LBS) * 16 * 10) / 10 : 0;

      return {
        blend,
        finishedLbs: finishedLbs > 0 ? r2(finishedLbs) : 0,
        destination,
        orderId: destination === "order" ? (line.orderId || null) : null,
        bags,
        extraOz,
        greenByOrigin,
        greenTotal: r2(greenTotal),
        retailValueCents: destination === "house" ? Math.round((finishedLbs / BAG_LBS) * RETAIL_BAG_CENTS) : 0
      };
    });

    const greenByOrigin = {};
    for (const [origin, lbs] of Object.entries(greenRaw)) greenByOrigin[origin] = r2(lbs);

    const batches = [];
    Object.values(groupRaw)
      .sort((a, b) => a.origin.localeCompare(b.origin) || a.level.localeCompare(b.level))
      .forEach(g => {
        const parts = splitBatches(g.lbs, ROASTER_MAX_GREEN_LBS);
        parts.forEach((lbs, i) => {
          batches.push({
            origin: g.origin,
            level: g.level,
            greenLbs: lbs,
            batchNumber: i + 1,
            batchCount: parts.length,
            forBlends: g.blends
          });
        });
      });

    const shortages = [];
    const green = (inventory && inventory.green) || {};
    for (const [origin, need] of Object.entries(greenByOrigin)) {
      const have = Number(green[origin]) || 0;
      if (have + EPS < need) shortages.push({ origin, need, have: r2(have), short: r2(need - have) });
    }

    const totalGreen = r2(Object.values(greenRaw).reduce((s, v) => s + v, 0));

    return { lines: planned, greenByOrigin, batches, totalGreen, shortages, errors };
  }

  const api = { planSession, splitBatches, r2, ROASTER_MAX_GREEN_LBS, BAG_LBS, DEFAULT_LOSS_PCT, RETAIL_BAG_CENTS, DESTINATIONS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RoastPlan = api;
})(typeof window !== "undefined" ? window : globalThis);
