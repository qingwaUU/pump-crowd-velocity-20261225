// Entry point for the Pump.fun 6H paper-trading replay (iteration 5:
// launch-ignition let-run pyramid plus banked-winner dip ladder).
// The harness speaks agent-fun/replay/v2 on stdin/stdout; the vendored
// SDK keeps account/curve state current and strategy.ts decides orders.
// Deterministic and offline: no network, no secrets, paper money only.
import { runBot } from "./vendor/makefun-bot.ts";
import { onBatch } from "./strategy.ts";

await runBot({
  onBatch(state, batch) {
    return onBatch(state, batch);
  },
});
