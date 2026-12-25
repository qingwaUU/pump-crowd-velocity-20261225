# Launch-Ignition Let-Run Pyramid — Pump.fun 6H Paper Trading

![make.fun bounty](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280.svg)
![rank](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/qingwaUU/pump-crowd-velocity-20261225/rank.svg)
![reward](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/qingwaUU/pump-crowd-velocity-20261225/reward.svg)

Entry for the [make.fun bounty](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280).

A deterministic paper-trading bot for the official Pump.fun 6-hour replay.
It buys only confirmed launch ignition — 18+ distinct buyers in a
90-slot window, buy flow at least 3x sell flow, real SOL already on the
curve, price rising but not already pulling back — then pyramids into
strength in fine 14% steps while the crowd keeps buying, banks 30% of a
winner at +200% (and again at +400%), reloads only banked winners that
dip with flow intact, and exits mechanically on a -12% stop, a trailing
give-back after +100%, flow collapse or time. Losers are never averaged
and position size never scales with equity, so a hot streak cannot turn
into one oversized bet. Locally graded on the dev kit it returns
+105% against +43% for the previous iteration, at lower drawdown.

Paper money only. No real funds, no network, no secrets.
