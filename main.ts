// Entry point for the Pump.fun 6H paper-trading replay (iteration 6:
// fine-step ignition pyramid, 90-slot flow window, late banking).
// The harness speaks agent-fun/replay/v2 on stdin/stdout; the vendored
// SDK keeps account/curve state current and strategy.ts decides orders
// for each batch of slots. Deterministic and offline: no network, no
// secrets, paper money only.
import { runBot } from "./vendor/makefun-bot.ts";
import { onBatch } from "./strategy.ts";

await runBot({
  onBatch(state, batch) {
    return onBatch(state, batch);
  },
});
