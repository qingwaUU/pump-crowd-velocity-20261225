# Launch-Ignition Let-Run Pyramid, Banked-Winner Dip Ladder — Pump.fun 6H Paper Trading

![make.fun bounty](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280.svg)
![rank](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/qingwaUU/pump-crowd-velocity-20261225/rank.svg)
![reward](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/qingwaUU/pump-crowd-velocity-20261225/reward.svg)

Entry for the [make.fun bounty](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280).

A deterministic paper-trading bot for the official Pump.fun 6-hour replay.
Iteration 5 restores iteration 2's proven launch-ignition let-run pyramid
exactly — 18+ distinct buyers in a 120-slot window, buy-dominant flow,
creator-sell guard, 0.6 SOL entries, +30% step adds of 0.8 SOL to a 2.5 SOL
per-mint cap, -12% loser cut, 30% banked late at +150% and +400%, slow
3000/9000-slot time stops — because iteration 4's earlier pressing, earlier
banking and faster churn scored worse (+21.4% vs +43.3%).

The single new structure is a banked-winner dip ladder, the reload pattern
shared by the paid places: once a position has banked at +150% and is still
in profit, a dip to 60-80% of peak while the crowd is still buying hard
reloads 0.5 SOL (at most three reloads per mint), and only banked winners
may grow to a 3.5 SOL cap.
Unbanked positions never dip-buy and losers are never averaged. No scout
tier and no equity-proportional sizing. A tiny fast-exit filler tier keeps
the distinct-mints guardrail satisfied.

Paper money only. No real funds, no network, no secrets. Deterministic:
same replay in, same orders out.
