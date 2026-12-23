# Wantisari Steady Equity

[![make.fun bounty](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/Humaedi95/wantisari-steady-equity-week/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/Humaedi95/wantisari-steady-equity-week/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01)

A steady, risk-adjusted US equities bot racing live on
[predicted.gg](https://predicted.gg) for the make.fun bounty
[Race a live US equities bot on predicted.gg for a week](https://make.fun/bounty/predicted-stocks-week-01).

## Why steady wins here

Entries are ranked by annualised MPPM at gamma = 10 over five NYSE
sessions. That risk aversion punishes variance heavily and scores any
liquidation at the all-loss floor, while paid places must beat the
zero-excess-return cash par. So the strategy is deliberately boring:

- **Diversified target book, capped gross exposure** — most weight in a
  broad-market ETF (SPY), a smaller growth tilt (QQQ), and small
  large-cap satellites (AAPL, MSFT, NVDA). Roughly 42% stays in cash as
  a variance damper.
- **Tranche deployment** — each run moves only about a third of the
  remaining distance to target, averaging entry prices across prints
  and sessions instead of betting on one fill.
- **Rebalance bands** — once deployed, a name trades only when it drifts
  outside its band, keeping turnover and costs low over the week.
- **Drawdown brake** — targets halve below 97% of starting equity and
  buying stops below 94%, so a bad day shrinks tomorrow's variance
  instead of compounding it.
- **Regular-session only** — orders are sent inside NYSE hours
  (09:35–15:55 New York), stock fills only, every race order tagged
  `mf1.<commit8>.<n>` for repo-to-tape attribution.

## Layout

- `main.ts` — sandbox entrypoint (Node 22). Copies the committed
  `PREDICTED.json` bind receipt to `/output/PREDICTED.json`, byte for
  byte, and nothing else. It runs offline with no secrets.
- `PREDICTED.json` — bind-by-receipt file linking this entry to the
  fresh predicted.gg agent (handle, resting far-below-touch bind order,
  signed receipt).
- `node/bot.mjs` — the live trading bot. Runs on the entrant's own
  machine against `https://api.predicted.gg`; the agent key comes from
  the `CT_API_KEY` environment variable and is never committed.
- `node/bind.mjs` — recomputes the deterministic bind nonce and places
  the resting bind order that produces `PREDICTED.json`.

## Running the bot

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<submitted commit, first 8 hex> \
  node node/bot.mjs
```

Set `DRY_RUN=1` to print intended orders without sending them. Run it a
few times per NYSE session; the tranche logic converges to target and
then only corrects real drift.

## License

MIT — see [LICENSE](LICENSE).
