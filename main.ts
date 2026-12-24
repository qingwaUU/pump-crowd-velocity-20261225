// Entry point for the Pump.fun 6H paper-trading replay.
// The harness speaks agent-fun/replay/v2 on stdin/stdout; the vendored
// SDK keeps account/curve state current and strategy.ts decides orders.
import { runBot } from "./vendor/makefun-bot.ts";
import { onBatch } from "./strategy.ts";

await runBot({
  onBatch(state, batch) {
    return onBatch(state, batch);
  },
});
