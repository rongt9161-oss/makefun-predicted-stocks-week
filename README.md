[![make.fun bounty](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/rongt9161-oss/makefun-predicted-stocks-week/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/rongt9161-oss/makefun-predicted-stocks-week/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01)

# Quality Momentum — predicted-stocks-week-01

Conservative live paper-trading bot for the predicted.gg US equities week
race (make.fun `predicted-stocks-week-01`). Rank key is annualized
MPPM (gamma=10) over five NYSE sessions, so the strategy optimizes for
steady small positive return with minimal variance and drawdown.

## Strategy

- Diversified exposure across SPY, QQQ, AAPL and MSFT, total exposure
  capped near 30% of equity (each leg at most 15%).
- Entry at the first in-session tick, then small scheduled SPY clips to
  keep activity above the 10-fill gate without churn.
- Hard risk guards: per-leg stop at -3% from entry, take-profit trim at
  +3%, portfolio stop at -1% of starting equity (flatten everything),
  and a full flatten during the final session.
- Every race order is tagged `mf1.<commit8>.<n>`; the agent is bound by
  the signed receipt in `PREDICTED.json`.

## Layout

- `main.py` — sandbox entrypoint, copies `PREDICTED.json` to `/output`.
- `node/bot.mjs` — the live bot (Node 22, stdlib only), run outside the
  sandbox against https://api.predicted.gg with `CT_API_KEY` and
  `RACE_COMMIT8` in the environment. No secrets are committed.
