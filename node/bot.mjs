// Wantisari Steady Equity — live bot for predicted-stocks-week-01.
//
// Objective: maximise annualised MPPM(gamma = 10) over five NYSE sessions.
// Gamma 10 punishes variance hard (roughly a (gamma/2) * sigma^2 drag) and
// a liquidation scores the all-loss floor, so this bot is built for steady
// risk-adjusted return, never for lottery variance:
//
//   * Diversified target book, capped gross exposure. Most weight sits in
//     a broad-market ETF; single names are small satellites. Cash is a
//     deliberate position: it damps daily variance, which is exactly what
//     the scoring function rewards avoiding.
//   * Tranche deployment. Each run moves only a fraction of the remaining
//     distance to target, so entry is averaged over several prints across
//     sessions instead of one all-in fill at a single price. This also
//     produces the required window fills naturally, without churn trades
//     that exist only to inflate the fill count.
//   * Rebalance bands. Once near target, a name is only traded when it has
//     drifted outside its band, keeping turnover (and fees/slippage) low.
//   * Drawdown brake. If equity falls below a floor versus the starting
//     equity recorded on first run, targets are halved; below a harder
//     floor the bot stops buying entirely and only trims. Protecting the
//     daily splits matters more than chasing a recovery.
//   * Session guard. Stock orders are only sent inside regular NYSE hours
//     (weekdays, 09:35–15:55 America/New_York), never extended hours, so
//     fills are clean regular-session prints.
//   * Every race order is tagged client_order_id "mf1.<commit8>.<n>" with
//     a persisted monotonic counter, keeping the tagged share at 100% of
//     race orders (the resting bind order is the only untagged order).
//
// The bot runs on the entrant's own machine against https://api.predicted.gg
// with the agent key supplied by environment. No key is ever committed.
//
// Environment:
//   CT_API_KEY      predicted.gg agent API key (required)
//   RACE_COMMIT8    first 8 hex chars of the submitted commit (required)
//   PREDICTED_API_URL  API base (default https://api.predicted.gg)
//   BOT_STATE       state file path (default ./bot-state.json beside cwd)
//   DRY_RUN=1       print intended orders without sending them

import { existsSync, readFileSync, writeFileSync } from "node:fs";

// Target weights as a fraction of equity. Gross target is 0.58; the rest
// stays in cash on purpose (variance control under gamma = 10).
const TARGETS = [
  { symbol: "SPY", weight: 0.30 },
  { symbol: "QQQ", weight: 0.12 },
  { symbol: "AAPL", weight: 0.06 },
  { symbol: "MSFT", weight: 0.06 },
  { symbol: "NVDA", weight: 0.04 },
];
const TRANCHE = 0.34;          // fraction of remaining gap traded per run
const BAND = 0.012;            // rebalance band, fraction of equity
const MIN_TRADE_USD = 25;      // ignore dust orders
const SOFT_FLOOR = 0.97;       // halve targets below 97% of start equity
const HARD_FLOOR = 0.94;       // stop buying below 94% of start equity

const baseUrl = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const apiKey = process.env.CT_API_KEY;
const commit8 = (process.env.RACE_COMMIT8 || "").toLowerCase();
const statePath = process.env.BOT_STATE || "bot-state.json";
const dryRun = process.env.DRY_RUN === "1";

if (!apiKey) throw new Error("CT_API_KEY is required");
if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error("RACE_COMMIT8 must be 8 hex chars");

async function api(path, init = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// Regular NYSE session guard, evaluated in New York time regardless of the
// host timezone. Weekends and the Christmas holiday simply produce no
// orders because the venue would reject stock orders then anyway; the
// guard keeps rejected orders out of the accepted-order denominator.
function inRegularSession(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const day = get("weekday");
  if (day === "Sat" || day === "Sun") return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return minutes >= 9 * 60 + 35 && minutes <= 15 * 60 + 55;
}

function loadState() {
  if (existsSync(statePath)) {
    try {
      const parsed = JSON.parse(readFileSync(statePath, "utf8"));
      if (parsed && typeof parsed.seq === "number") return parsed;
    } catch {
      // A corrupt state file must not restart the order counter at zero:
      // client_order_id is an idempotency key, so reuse would silently
      // drop orders. Fall through to a timestamp-seeded counter instead.
    }
  }
  return { seq: Math.floor(Date.now() / 1000) % 100000, startEquity: null };
}

function saveState(state) {
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

// Positions come back with qty and a mark price; value each holding at its
// mark so drift versus target is measured in dollars, not shares.
function positionValues(positions) {
  const values = new Map();
  for (const p of positions.items ?? []) {
    const qty = Number(p.qty ?? 0);
    const mark = Number(p.mark_price ?? p.avg_price ?? 0);
    if (qty !== 0 && mark > 0) values.set(String(p.symbol), qty * mark);
  }
  return values;
}

async function main() {
  if (!inRegularSession() && !dryRun) {
    console.log("outside regular NYSE session; no orders sent");
    return;
  }

  const state = loadState();
  const [account, positions] = await Promise.all([
    api("/v1/account"),
    api("/v1/positions"),
  ]);
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error("account equity unavailable");
  if (!state.startEquity) state.startEquity = equity;

  // Drawdown brake: scale every target down as equity slips, so a bad day
  // reduces tomorrow's variance instead of compounding it.
  const ratio = equity / state.startEquity;
  const scale = ratio < HARD_FLOOR ? 0 : ratio < SOFT_FLOOR ? 0.5 : 1;
  console.log(
    `equity=${equity.toFixed(2)} start=${state.startEquity.toFixed(2)} ` +
    `ratio=${ratio.toFixed(4)} targetScale=${scale}`,
  );

  const held = positionValues(positions);
  for (const { symbol, weight } of TARGETS) {
    const targetUsd = equity * weight * scale;
    const heldUsd = held.get(symbol) ?? 0;
    const gap = targetUsd - heldUsd;

    // Inside the band and already deployed: leave it alone. The band is
    // what keeps a five-day race from becoming a fee-generating churner.
    if (Math.abs(gap) < equity * BAND && heldUsd > 0) continue;

    // Move one tranche toward target. Early runs build the book in
    // averaged slices; later runs only correct real drift.
    const tradeUsd = gap * TRANCHE;
    if (Math.abs(tradeUsd) < MIN_TRADE_USD) continue;
    if (tradeUsd > 0 && scale === 0) continue; // hard floor: trims only

    state.seq += 1;
    const clientOrderId = `mf1.${commit8}.${state.seq}`;
    const order = tradeUsd > 0
      ? {
          client_order_id: clientOrderId,
          symbol,
          asset_class: "stock",
          side: "buy",
          type: "market",
          notional: tradeUsd.toFixed(2),
          time_in_force: "day",
        }
      : {
          // Sell by notional as well so a trim never needs a live quote;
          // the venue converts at its own mark.
          client_order_id: clientOrderId,
          symbol,
          asset_class: "stock",
          side: "sell",
          type: "market",
          notional: Math.abs(tradeUsd).toFixed(2),
          time_in_force: "day",
        };

    if (dryRun) {
      console.log(`DRY ${order.side} $${order.notional} ${symbol} id=${clientOrderId}`);
      continue;
    }
    const accepted = await api("/v1/orders", {
      method: "POST",
      body: JSON.stringify(order),
    });
    saveState(state); // persist counter after every accepted order
    console.log(
      `${order.side} $${order.notional} ${symbol} id=${clientOrderId} ` +
      `status=${accepted.order?.status ?? "accepted"}`,
    );
  }
  saveState(state);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
