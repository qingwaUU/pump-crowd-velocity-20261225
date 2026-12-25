// Launch-ignition winner-press churn for the Pump.fun 6H paper replay.
//
// Iteration 4 returns to iteration 2's proven core and scales only the
// winner side. Iteration 2 (18+ distinct buyers igniting a young coin,
// buy-dominant flow, +30% step adds, -12% stop, late banking) finished
// +43% at rank 77 with 254 fills and 88 distinct mints: breadth already
// matched the top 10, but fills were a third of theirs and the 2.5 SOL
// per-mint cap never pressed winners the way paid places press 8-12 SOL.
// Iteration 3 tried to fix sizing with a 12-buyer scout tier and
// equity-proportional concentration to 65% of equity per mint, a -20%
// stop and long holds; it finished -31.9%. That path is rejected here:
// no scout tier, no equity fractions, no looser entry quality.
//
// Iteration 4 keeps iteration 2's exact entry signal and fast -12% loser
// cut, then: presses winners in smaller, more frequent fixed-SOL steps
// (18% steps, 0.55 SOL adds, 4.5 SOL per-mint cap), only ever adds to
// positions already in profit, banks earlier (35% at +120% and +300%),
// harvest-rebuys banked winners that dip to 55-80% of peak while the
// crowd is still buying, and recycles slots faster (200-slot cooldown,
// up to 5 entries per mint, 2000-slot stale cut) so fills move toward
// top-10 levels without loosening what gets bought. A tiny fast-exit
// filler tier keeps the 20-distinct-mints guardrail satisfied.

import type { Batch, BotState, OrderInput } from "./vendor/makefun-bot.ts";

const SOL = 1_000_000_000;

export const PARAMS = {
  windowSlots: 120,
  minAgeSlots: 0,
  maxAgeSlots: 750,
  minRealSol: 3,
  maxRealSol: 48,
  minUniqueBuyers: 18,
  minBuyTrades: 18,
  minBuySol: 3,
  minFlowRatio: 3,
  minRisePct: 20,
  maxRisePct: 750,
  maxPullbackPct: 30,
  minPullbackPct: 0,
  minPeakRisePct: 0,
  maxInitialSol: 0.75,
  maxAddSol: 0.55,
  rebuySol: 0.45,
  maxCostPerMintSol: 4.5,
  maxAddsPerMint: 16,
  addStepPct: 18,
  strongStepPct: 12,
  strongPnlPct: 40,
  addMinFlowRatio: 2,
  addMinUniqueBuyers: 10,
  addMinPnlPct: 5,
  rebuyMinPeakFrac: 0.55,
  rebuyMaxPeakFrac: 0.8,
  rebuyMinFlowRatio: 2.5,
  rebuyMinUniqueBuyers: 12,
  maxExposureSol: 9.2,
  cashReserveSol: 0.2,
  bank1Pct: 120,
  bank2Pct: 300,
  bankFraction: 0.35,
  stopLossPct: -12,
  trailArmPct: 70,
  trailDropPct: 32,
  timeStopSlots: 2000,
  hardTimeStopSlots: 7000,
  graduationSol: 76,
  cooldownSlots: 200,
  maxEntriesPerMint: 5,
};

// Guardrail breadth only: round trips on at least 20 distinct mints are
// required for prize eligibility. Filler positions are tiny and exit fast.
export const FILLER = {
  sizeSol: 0.03,
  minUniqueBuyers: 9,
  minBuyTrades: 8,
  minBuySol: 1.2,
  minFlowRatio: 2.0,
  minAgeSlots: 250,
  targetCoins: 26,
  takeProfitPct: 20,
  stopLossPct: -18,
  timeStopSlots: 500,
};

interface TradeMark {
  slot: number;
  sol: number;
  buy: boolean;
  user: string;
}

interface Coin {
  mint: string;
  createdSlot: number | null;
  firstSlot: number;
  creator: string | null;
  creatorSold: boolean;
  trades: TradeMark[];
  prices: { slot: number; price: number }[];
  entries: number;
  lastExitSlot: number;
}

interface Held {
  entrySlot: number;
  peakPrice: number;
  lastAddPrice: number;
  adds: number;
  banked1: boolean;
  banked2: boolean;
  sellPending: boolean;
  addPending: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const tripCoins = new Set<string>();
let peakEquity = 10;

function priceOf(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

function realSolOf(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  if (!curve) return 0;
  return Number(curve.real_quote_reserves) / SOL;
}

function coinFor(mint: string, slot: number): Coin {
  let coin = coins.get(mint);
  if (!coin) {
    coin = {
      mint,
      createdSlot: null,
      firstSlot: slot,
      creator: null,
      creatorSold: false,
      trades: [],
      prices: [],
      entries: 0,
      lastExitSlot: -100000,
    };
    coins.set(mint, coin);
  }
  return coin;
}

function ingest(state: BotState, batch: Batch): Set<string> {
  const touched = new Set<string>();
  for (const event of batch.events) {
    const coin = coinFor(event.mint, batch.slot);
    touched.add(event.mint);
    if (event.event === "CreateEvent") {
      coin.createdSlot = event.slot;
      coin.creator = event.creator;
    } else if (event.event === "TradeEvent") {
      coin.trades.push({
        slot: event.slot,
        sol: Number(BigInt(event.sol_amount)) / SOL,
        buy: event.is_buy,
        user: event.user,
      });
      if (coin.creator && event.user === coin.creator && !event.is_buy) {
        coin.creatorSold = true;
      }
      const price = priceOf(state, event.mint);
      if (price > 0) coin.prices.push({ slot: event.slot, price });
    }
  }
  for (const fill of batch.fills) {
    if (fill.status !== "filled") {
      const h = held.get(fill.mint);
      if (h) {
        h.sellPending = false;
        h.addPending = false;
      }
      continue;
    }
    if (fill.side === "buy") {
      const price = priceOf(state, fill.mint);
      const existing = held.get(fill.mint);
      if (!existing) {
        held.set(fill.mint, {
          entrySlot: batch.slot,
          peakPrice: price,
          lastAddPrice: price,
          adds: 0,
          banked1: false,
          banked2: false,
          sellPending: false,
          addPending: false,
        });
      } else {
        existing.adds += 1;
        if (price > 0) existing.lastAddPrice = price;
        existing.addPending = false;
      }
    } else {
      const coin = coins.get(fill.mint);
      if (coin) coin.lastExitSlot = batch.slot;
      const position = state.positions.get(fill.mint);
      if (!position || position.token_amount === 0n) {
        held.delete(fill.mint);
        tripCoins.add(fill.mint);
      } else {
        const h = held.get(fill.mint);
        if (h) h.sellPending = false;
      }
    }
  }
  return touched;
}

function prune(coin: Coin, slot: number): void {
  const cutoff = slot - PARAMS.windowSlots - 50;
  while (coin.trades.length && coin.trades[0].slot < cutoff) coin.trades.shift();
  while (coin.prices.length && coin.prices[0].slot < cutoff) coin.prices.shift();
}

interface Flow {
  uniqueBuyers: number;
  buyTrades: number;
  buySol: number;
  sellSol: number;
  risePct: number;
  pullbackPct: number;
  peakRisePct: number;
}

function flowOf(coin: Coin, slot: number): Flow {
  const cutoff = slot - PARAMS.windowSlots;
  const buyers = new Set<string>();
  let buyTrades = 0;
  let buySol = 0;
  let sellSol = 0;
  for (const trade of coin.trades) {
    if (trade.slot < cutoff) continue;
    if (trade.buy) {
      buyTrades += 1;
      buySol += trade.sol;
      buyers.add(trade.user);
    } else {
      sellSol += trade.sol;
    }
  }
  let risePct = 0;
  let pullbackPct = 0;
  let peakRisePct = 0;
  const windowPrices = coin.prices.filter((p) => p.slot >= cutoff);
  if (windowPrices.length >= 2) {
    const first = windowPrices[0].price;
    const last = windowPrices[windowPrices.length - 1].price;
    const peak = Math.max(...windowPrices.map((p) => p.price));
    if (first > 0) {
      risePct = ((last - first) / first) * 100;
      peakRisePct = ((peak - first) / first) * 100;
    }
    if (peak > 0) pullbackPct = ((peak - last) / peak) * 100;
  }
  return { uniqueBuyers: buyers.size, buyTrades, buySol, sellSol, risePct, pullbackPct, peakRisePct };
}

function equitySol(state: BotState): number {
  let total = Number(state.cash) / SOL;
  for (const [mint, position] of state.positions) {
    total += (priceOf(state, mint) * Number(position.token_amount)) / SOL;
  }
  return total;
}

// Only a deep drawdown throttles size; the pyramid needs room to work.
// Fixed-SOL sizing throughout: iteration 3's equity-proportional sizing
// is deliberately not used.
function sizeMultiplier(state: BotState): number {
  const equity = equitySol(state);
  if (equity > peakEquity) peakEquity = equity;
  const drawdown = peakEquity - equity;
  if (drawdown > 3) return 0.4;
  if (drawdown > 2) return 0.7;
  return 1;
}

function exposureSol(state: BotState): number {
  let exposure = 0;
  for (const position of state.positions.values()) {
    exposure += Number(position.cost_lamports) / SOL;
  }
  return exposure;
}

function exitOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, position] of state.positions) {
    if (position.token_amount === 0n) continue;
    const price = priceOf(state, mint);
    const h = held.get(mint) ?? {
      entrySlot: batch.slot,
      peakPrice: price,
      lastAddPrice: price,
      adds: 0,
      banked1: false,
      banked2: false,
      sellPending: false,
      addPending: false,
    };
    held.set(mint, h);
    if (h.sellPending || price <= 0) continue;
    if (price > h.peakPrice) h.peakPrice = price;
    const avgCost = Number(position.cost_lamports) / Number(position.token_amount);
    const pnlPct = avgCost > 0 ? (price / avgCost - 1) * 100 : 0;
    const costSol = Number(position.cost_lamports) / SOL;
    const isFiller = costSol < 0.08 && h.adds === 0;
    const coin = coins.get(mint);
    const flow = coin ? flowOf(coin, batch.slot) : null;
    const heldSlots = batch.slot - h.entrySlot;

    let sellFraction = 0;
    if (isFiller) {
      if (
        pnlPct >= FILLER.takeProfitPct ||
        pnlPct <= FILLER.stopLossPct ||
        heldSlots >= FILLER.timeStopSlots
      ) sellFraction = 1;
    } else if (pnlPct <= PARAMS.stopLossPct) sellFraction = 1;
    else if (realSolOf(state, mint) >= PARAMS.graduationSol) sellFraction = 1;
    else if (
      pnlPct >= PARAMS.trailArmPct &&
      h.peakPrice > 0 &&
      ((h.peakPrice - price) / h.peakPrice) * 100 >= PARAMS.trailDropPct
    ) sellFraction = 1;
    else if (heldSlots >= PARAMS.hardTimeStopSlots) sellFraction = 1;
    else if (heldSlots >= PARAMS.timeStopSlots && pnlPct < 25) sellFraction = 1;
    else if (
      flow && flow.sellSol > Math.max(0.8, flow.buySol * 1.8) && pnlPct < 5 && heldSlots > 200
    ) sellFraction = 1;
    else if (!h.banked2 && pnlPct >= PARAMS.bank2Pct) {
      sellFraction = PARAMS.bankFraction;
      h.banked1 = true;
      h.banked2 = true;
    } else if (!h.banked1 && pnlPct >= PARAMS.bank1Pct) {
      sellFraction = PARAMS.bankFraction;
      h.banked1 = true;
    }
    if (sellFraction <= 0) continue;
    const amount =
      sellFraction >= 1
        ? position.token_amount
        : (position.token_amount * BigInt(Math.round(sellFraction * 100))) / 100n;
    if (amount <= 0n) continue;
    h.sellPending = true;
    orders.push({
      side: "sell",
      mint,
      token_amount: amount,
      max_slippage_bps: 2500,
    });
  }
  return orders;
}

// Winner-press adds: the heart of iteration 4. Two ways to add, both
// winner-only. Step adds press a position that is already in profit and
// still climbing in 18% steps while the crowd keeps buying.
// Harvest-rebuy adds reload a banked winner that dipped to 55-80% of its
// peak while flow stays strongly buy-dominant. Losers are never added to.
function addOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const multiplier = sizeMultiplier(state);
  let exposure = exposureSol(state);
  for (const [mint, position] of state.positions) {
    if (position.token_amount === 0n) continue;
    const h = held.get(mint);
    if (!h || h.sellPending || h.addPending) continue;
    const costSol = Number(position.cost_lamports) / SOL;
    if (costSol < 0.08 && h.adds === 0) continue; // filler never pyramids
    if (h.adds >= PARAMS.maxAddsPerMint) continue;
    if (costSol >= PARAMS.maxCostPerMintSol) continue;
    if (exposure >= PARAMS.maxExposureSol) break;
    const price = priceOf(state, mint);
    if (price <= 0 || h.lastAddPrice <= 0) continue;
    if (price > h.peakPrice) h.peakPrice = price;
    const avgCost = Number(position.cost_lamports) / Number(position.token_amount);
    const pnlPct = avgCost > 0 ? (price / avgCost - 1) * 100 : 0;
    if (pnlPct < 0) continue; // winner-only pressing
    const stepPct = ((price - h.lastAddPrice) / h.lastAddPrice) * 100;
    const peakFrac = h.peakPrice > 0 ? price / h.peakPrice : 1;
    const stepAdd =
      (stepPct >= PARAMS.addStepPct && pnlPct >= PARAMS.addMinPnlPct) ||
      (stepPct >= PARAMS.strongStepPct && pnlPct >= PARAMS.strongPnlPct);
    const rebuyAdd =
      h.banked1 &&
      peakFrac >= PARAMS.rebuyMinPeakFrac &&
      peakFrac <= PARAMS.rebuyMaxPeakFrac &&
      price < h.lastAddPrice;
    if (!stepAdd && !rebuyAdd) continue;
    const coin = coins.get(mint);
    if (!coin || coin.creatorSold) continue;
    prune(coin, batch.slot);
    const flow = flowOf(coin, batch.slot);
    const ratio = flow.buySol / Math.max(0.05, flow.sellSol);
    if (rebuyAdd && !stepAdd) {
      if (ratio < PARAMS.rebuyMinFlowRatio) continue;
      if (flow.uniqueBuyers < PARAMS.rebuyMinUniqueBuyers) continue;
    } else {
      if (ratio < PARAMS.addMinFlowRatio) continue;
      if (flow.uniqueBuyers < PARAMS.addMinUniqueBuyers) continue;
    }
    if (realSolOf(state, mint) > PARAMS.maxRealSol + 12) continue;
    const baseSol = rebuyAdd && !stepAdd ? PARAMS.rebuySol : PARAMS.maxAddSol;
    let sizeSol = Math.min(
      baseSol * multiplier,
      PARAMS.maxCostPerMintSol - costSol,
      PARAMS.maxExposureSol - exposure,
    );
    const freeCash = Number(state.freeCashLamports()) / SOL;
    sizeSol = Math.min(sizeSol, Math.max(0, freeCash - PARAMS.cashReserveSol));
    const cap = state.maxBuyLamports(mint);
    let lamports = BigInt(Math.floor(sizeSol * SOL));
    if (lamports > cap) lamports = cap;
    if (lamports < BigInt(Math.floor(0.03 * SOL))) continue;
    h.addPending = true;
    exposure += Number(lamports) / SOL;
    orders.push({
      side: "buy",
      mint,
      quote_lamports: lamports,
      max_slippage_bps: 1500,
    });
    if (orders.length >= 4) break;
  }
  return orders;
}

function entryOrders(state: BotState, batch: Batch, touched: Set<string>): OrderInput[] {
  const orders: OrderInput[] = [];
  const multiplier = sizeMultiplier(state);
  let exposure = exposureSol(state);
  let openCount = state.committedPositionCount();
  const breadth = tripCoins.size + openCount;
  const fillerNeeded = breadth < FILLER.targetCoins;
  const candidates: { coin: Coin; flow: Flow; score: number; filler: boolean }[] = [];

  for (const mint of touched) {
    const coin = coins.get(mint);
    if (!coin || coin.creatorSold) continue;
    if (state.positions.has(mint)) continue;
    if (coin.entries >= PARAMS.maxEntriesPerMint) continue;
    if (batch.slot - coin.lastExitSlot < PARAMS.cooldownSlots) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const age = batch.slot - (coin.createdSlot ?? coin.firstSlot);
    if (age > PARAMS.maxAgeSlots) continue;
    const realSol = realSolOf(state, mint);
    if (realSol < PARAMS.minRealSol || realSol > PARAMS.maxRealSol) continue;
    prune(coin, batch.slot);
    const flow = flowOf(coin, batch.slot);
    const ratio = flow.buySol / Math.max(0.05, flow.sellSol);
    if (flow.risePct < PARAMS.minRisePct || flow.risePct > PARAMS.maxRisePct) continue;
    if (flow.pullbackPct > PARAMS.maxPullbackPct) continue;
    const confirmed =
      age >= PARAMS.minAgeSlots &&
      flow.uniqueBuyers >= PARAMS.minUniqueBuyers &&
      flow.buyTrades >= PARAMS.minBuyTrades &&
      flow.buySol >= PARAMS.minBuySol &&
      ratio >= PARAMS.minFlowRatio;
    const filler =
      !confirmed && fillerNeeded && !tripCoins.has(mint) &&
      age >= FILLER.minAgeSlots &&
      flow.uniqueBuyers >= FILLER.minUniqueBuyers &&
      flow.buyTrades >= FILLER.minBuyTrades &&
      flow.buySol >= FILLER.minBuySol &&
      ratio >= FILLER.minFlowRatio;
    if (!confirmed && !filler) continue;
    const score =
      flow.uniqueBuyers * 2 + Math.min(20, ratio * 4) + Math.min(15, flow.buySol) +
      Math.min(10, flow.risePct / 8) + Math.min(10, realSol / 6) + (confirmed ? 1000 : 0);
    candidates.push({ coin, flow, score, filler });
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const { coin, filler } of candidates) {
    if (openCount >= 5) break;
    if (exposure >= PARAMS.maxExposureSol) break;
    let sizeSol = filler ? FILLER.sizeSol : PARAMS.maxInitialSol * multiplier;
    sizeSol = Math.min(sizeSol, PARAMS.maxExposureSol - exposure);
    const freeCash = Number(state.freeCashLamports()) / SOL;
    sizeSol = Math.min(sizeSol, Math.max(0, freeCash - PARAMS.cashReserveSol));
    const cap = state.maxBuyLamports(coin.mint);
    let lamports = BigInt(Math.floor(sizeSol * SOL));
    if (lamports > cap) lamports = cap;
    if (lamports < BigInt(Math.floor(0.02 * SOL))) continue;
    coin.entries += 1;
    exposure += Number(lamports) / SOL;
    openCount += 1;
    orders.push({
      side: "buy",
      mint: coin.mint,
      quote_lamports: lamports,
      max_slippage_bps: 1500,
    });
    if (orders.length >= 4) break;
  }
  return orders;
}

export function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const touched = ingest(state, batch);
  const exits = exitOrders(state, batch);
  const adds = addOrders(state, batch);
  const entries = entryOrders(state, batch, touched);
  return [...exits, ...adds, ...entries].slice(0, 16);
}

export function resetForTest(): void {
  coins.clear();
  held.clear();
  tripCoins.clear();
  peakEquity = 10;
}
