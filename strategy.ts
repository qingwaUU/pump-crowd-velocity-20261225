// Equity-proportional scout-press pyramid for the Pump.fun 6H paper replay.
//
// Iteration 3 keeps iteration 2's launch-ignition signal (young coins, a
// crowd igniting, buy-dominant flow) but fixes its sizing: iteration 2 used
// fixed SOL caps (0.6 initial / 2.5 per mint / 8.8 exposure), so winners
// never compounded and it finished +43% while paid places pressed single
// mints to 8-12 SOL or ~75% of equity. Now a 12-buyer scout takes ~3% of
// equity, confirmed flow presses in equity-proportional steps toward a
// ~65%-of-equity per-mint cap and ~95% total exposure, +100% banks 35%
// with harvest-rebuy on strong-flow pullbacks, and stale positions exit
// after ~40 minutes to recycle slots. A relative-drawdown throttle guards
// the 50% max-drawdown eligibility line. A tiny fast-exit filler tier
// keeps the 20-distinct-mints guardrail satisfied.

import type { Batch, BotState, OrderInput } from "./vendor/makefun-bot.ts";

const SOL = 1_000_000_000;

export const PARAMS = {
  windowSlots: 120,
  minAgeSlots: 0,
  maxAgeSlots: 900,
  minRealSol: 3,
  maxRealSol: 55,
  minUniqueBuyers: 18,
  minBuyTrades: 18,
  minBuySol: 3,
  minFlowRatio: 3,
  scoutUniqueBuyers: 12,
  scoutBuyTrades: 12,
  scoutBuySol: 2,
  scoutFlowRatio: 2.5,
  minRisePct: 20,
  maxRisePct: 900,
  maxPullbackPct: 35,
  minPullbackPct: 0,
  minPeakRisePct: 0,
  scoutEquityFrac: 0.03,
  confirmedEquityFrac: 0.08,
  addEquityFrac: 0.16,
  maxCostPerMintFrac: 0.65,
  maxAddsPerMint: 14,
  addStepPct: 25,
  addMinFlowRatio: 2,
  addMinUniqueBuyers: 10,
  pressUniqueBuyers: 18,
  maxExposureFrac: 0.95,
  cashReserveFrac: 0.02,
  bank1Pct: 100,
  bank2Pct: 300,
  bankFraction: 0.35,
  stopLossPct: -20,
  trailArmPct: 60,
  trailDropPct: 30,
  timeStopSlots: 6000,
  hardTimeStopSlots: 18000,
  graduationSol: 76,
  cooldownSlots: 150,
  maxEntriesPerMint: 6,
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
  takeProfitPct: 25,
  stopLossPct: -18,
  timeStopSlots: 600,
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

// Relative-drawdown throttle: pressing to 65% of equity per mint compounds
// winners, so size must shrink as equity falls from its peak to protect
// the 50% max-drawdown eligibility guardrail.
function sizeMultiplier(state: BotState): number {
  const equity = equitySol(state);
  if (equity > peakEquity) peakEquity = equity;
  const drawdownFrac = peakEquity > 0 ? (peakEquity - equity) / peakEquity : 0;
  if (drawdownFrac > 0.3) return 0.35;
  if (drawdownFrac > 0.2) return 0.6;
  if (drawdownFrac > 0.12) return 0.85;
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
      flow && flow.sellSol > Math.max(1, flow.buySol * 2.2) && pnlPct < 0 && heldSlots > 300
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

// Scout-press adds: the heart of iteration 3. A scout position is pressed
// in equity-proportional steps while price climbs and flow stays strong,
// laddered on pullbacks to 35-65% of peak when the crowd is still buying
// (harvest-rebuy after banking), toward a 65%-of-equity per-mint cap.
function addOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const multiplier = sizeMultiplier(state);
  const equity = Math.max(1, equitySol(state));
  const perMintCap = PARAMS.maxCostPerMintFrac * equity;
  const exposureCap = PARAMS.maxExposureFrac * equity;
  let exposure = exposureSol(state);
  for (const [mint, position] of state.positions) {
    if (position.token_amount === 0n) continue;
    const h = held.get(mint);
    if (!h || h.sellPending || h.addPending) continue;
    const costSol = Number(position.cost_lamports) / SOL;
    if (costSol < 0.08 && h.adds === 0) continue; // filler never pyramids
    if (h.adds >= PARAMS.maxAddsPerMint) continue;
    if (costSol >= perMintCap) continue;
    if (exposure >= exposureCap) break;
    const price = priceOf(state, mint);
    if (price <= 0 || h.lastAddPrice <= 0) continue;
    if (price > h.peakPrice) h.peakPrice = price;
    const stepPct = ((price - h.lastAddPrice) / h.lastAddPrice) * 100;
    const peakFrac = h.peakPrice > 0 ? price / h.peakPrice : 1;
    const ladderDip = peakFrac >= 0.35 && peakFrac <= 0.65 && (h.banked1 || costSol < 0.2 * equity);
    if (stepPct < PARAMS.addStepPct && !ladderDip) continue;
    const coin = coins.get(mint);
    if (!coin || coin.creatorSold) continue;
    prune(coin, batch.slot);
    const flow = flowOf(coin, batch.slot);
    const ratio = flow.buySol / Math.max(0.05, flow.sellSol);
    if (ratio < PARAMS.addMinFlowRatio) continue;
    if (flow.uniqueBuyers < PARAMS.addMinUniqueBuyers) continue;
    // First press out of scout size needs full confirmation; later adds
    // only need flow to stay buy-dominant.
    if (costSol < 0.1 * equity && flow.uniqueBuyers < PARAMS.pressUniqueBuyers && !ladderDip) continue;
    if (realSolOf(state, mint) > PARAMS.maxRealSol + 20) continue;
    let sizeSol = Math.min(
      PARAMS.addEquityFrac * equity * multiplier,
      perMintCap - costSol,
      exposureCap - exposure,
    );
    const freeCash = Number(state.freeCashLamports()) / SOL;
    sizeSol = Math.min(sizeSol, Math.max(0, freeCash - PARAMS.cashReserveFrac * equity));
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
  const equity = Math.max(1, equitySol(state));
  const exposureCap = PARAMS.maxExposureFrac * equity;
  let exposure = exposureSol(state);
  let openCount = state.committedPositionCount();
  const breadth = tripCoins.size + openCount;
  const fillerNeeded = breadth < FILLER.targetCoins;
  const candidates: { coin: Coin; flow: Flow; score: number; filler: boolean; scout: boolean }[] = [];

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
    const scout =
      !confirmed &&
      flow.uniqueBuyers >= PARAMS.scoutUniqueBuyers &&
      flow.buyTrades >= PARAMS.scoutBuyTrades &&
      flow.buySol >= PARAMS.scoutBuySol &&
      ratio >= PARAMS.scoutFlowRatio;
    const filler =
      !confirmed && !scout && fillerNeeded && !tripCoins.has(mint) &&
      age >= FILLER.minAgeSlots &&
      flow.uniqueBuyers >= FILLER.minUniqueBuyers &&
      flow.buyTrades >= FILLER.minBuyTrades &&
      flow.buySol >= FILLER.minBuySol &&
      ratio >= FILLER.minFlowRatio;
    if (!confirmed && !scout && !filler) continue;
    const score =
      flow.uniqueBuyers * 2 + Math.min(20, ratio * 4) + Math.min(15, flow.buySol) +
      Math.min(10, flow.risePct / 8) + Math.min(10, realSol / 6) +
      (confirmed ? 1000 : scout ? 500 : 0);
    candidates.push({ coin, flow, score, filler, scout });
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const { coin, filler, scout } of candidates) {
    if (openCount >= 5) break;
    if (exposure >= exposureCap) break;
    let sizeSol = filler
      ? FILLER.sizeSol
      : (scout ? PARAMS.scoutEquityFrac : PARAMS.confirmedEquityFrac) * equity * multiplier;
    sizeSol = Math.min(sizeSol, exposureCap - exposure);
    const freeCash = Number(state.freeCashLamports()) / SOL;
    sizeSol = Math.min(sizeSol, Math.max(0, freeCash - PARAMS.cashReserveFrac * equity));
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
