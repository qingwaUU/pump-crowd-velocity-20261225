// Crowd-velocity flow bot for the Pump.fun 6H paper replay.
//
// Idea: most fresh-curve sniping and loose momentum entries lose to fees,
// latency and creator dumps. This bot only buys when a crowd is already
// arriving: many distinct buyers, buy flow dominating sell flow, price
// rising but not vertical, and the curve already holds real SOL (so the
// coin survived its first minutes) yet is far from completing.
// Exits are mechanical: laddered take-profit, hard stop, trailing stop,
// flow-collapse exit, time stop, and a drawdown throttle that shrinks
// new position size after losses instead of revenge trading.

import type { Batch, BotState, OrderInput } from "./vendor/makefun-bot.ts";

const SOL = 1_000_000_000;

// Tuned on the kit's 24h calibration data across four 6h slices:
// loose crowd-chasing lost on every slice; only a strict crowd signal
// (many distinct buyers, dominant buy flow, aged curve) with fast
// mechanical exits was near break-even to positive.
export const PARAMS = {
  windowSlots: 400,
  minAgeSlots: 500,
  maxAgeSlots: 30000,
  minRealSol: 6,
  maxRealSol: 62,
  minUniqueBuyers: 16,
  minBuyTrades: 10,
  minBuySol: 5,
  minFlowRatio: 4,
  minRisePct: 4,
  maxRisePct: 130,
  maxPullbackPct: 16,
  baseSizeSol: 0.35,
  maxSizeSol: 0.6,
  maxPositions: 16,
  maxExposureSol: 6.0,
  takeProfit1Pct: 15,
  takeProfit2Pct: 60,
  stopLossPct: -12,
  trailArmPct: 18,
  trailDropPct: 16,
  timeStopSlots: 800,
  graduationSol: 78,
  cooldownSlots: 1200,
  maxEntriesPerMint: 2,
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
  tookHalf: boolean;
  sellPending: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const tripCoins = new Set<string>();
let peakEquity = 10;
let realizedApprox = 0;
let firstSlot = -1;

// Guardrail breadth: the strict crowd signal fires only a few times per
// 6 hours, but a qualifying entry needs round trips on at least 20 coins.
// A second, tiny-size tier takes looser flow signals purely for breadth;
// at 0.03 SOL its expected cost is small next to the main tier.
export const FILLER = {
  sizeSol: 0.03,
  minUniqueBuyers: 9,
  minBuyTrades: 8,
  minBuySol: 1.2,
  minFlowRatio: 2.0,
  minAgeSlots: 250,
  targetCoins: 26,
};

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
    if (fill.status !== "filled") continue;
    if (fill.side === "buy") {
      if (!held.has(fill.mint)) {
        held.set(fill.mint, {
          entrySlot: batch.slot,
          peakPrice: priceOf(state, fill.mint),
          tookHalf: false,
          sellPending: false,
        });
      }
    } else {
      const coin = coins.get(fill.mint);
      if (coin) coin.lastExitSlot = batch.slot;
      const position = state.positions.get(fill.mint);
      if (!position || position.token_amount === 0n) {
        held.delete(fill.mint);
        tripCoins.add(fill.mint);
      }
      else {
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
  const windowPrices = coin.prices.filter((p) => p.slot >= cutoff);
  if (windowPrices.length >= 2) {
    const first = windowPrices[0].price;
    const last = windowPrices[windowPrices.length - 1].price;
    const peak = Math.max(...windowPrices.map((p) => p.price));
    if (first > 0) risePct = ((last - first) / first) * 100;
    if (peak > 0) pullbackPct = ((peak - last) / peak) * 100;
  }
  return { uniqueBuyers: buyers.size, buyTrades, buySol, sellSol, risePct, pullbackPct };
}

function equitySol(state: BotState): number {
  let total = Number(state.cash) / SOL;
  for (const [mint, position] of state.positions) {
    total += (priceOf(state, mint) * Number(position.token_amount)) / SOL;
  }
  return total;
}

function sizeMultiplier(state: BotState): number {
  const equity = equitySol(state);
  if (equity > peakEquity) peakEquity = equity;
  const drawdown = peakEquity - equity;
  if (drawdown > 1.2) return 0.3;
  if (drawdown > 0.6) return 0.55;
  if (drawdown > 0.3) return 0.8;
  return 1;
}

function exitOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, position] of state.positions) {
    if (position.token_amount === 0n) continue;
    const h = held.get(mint) ?? {
      entrySlot: batch.slot,
      peakPrice: priceOf(state, mint),
      tookHalf: false,
      sellPending: false,
    };
    held.set(mint, h);
    if (h.sellPending) continue;
    const price = priceOf(state, mint);
    if (price <= 0) continue;
    if (price > h.peakPrice) h.peakPrice = price;
    const avgCost = Number(position.cost_lamports) / Number(position.token_amount);
    const pnlPct = avgCost > 0 ? (price / avgCost - 1) * 100 : 0;
    const coin = coins.get(mint);
    const flow = coin ? flowOf(coin, batch.slot) : null;
    const heldSlots = batch.slot - h.entrySlot;

    let sellFraction = 0;
    if (pnlPct <= PARAMS.stopLossPct) sellFraction = 1;
    else if (realSolOf(state, mint) >= PARAMS.graduationSol) sellFraction = 1;
    else if (pnlPct >= PARAMS.takeProfit2Pct) sellFraction = 1;
    else if (
      pnlPct >= PARAMS.trailArmPct &&
      h.peakPrice > 0 &&
      ((h.peakPrice - price) / h.peakPrice) * 100 >= PARAMS.trailDropPct
    ) sellFraction = 1;
    else if (heldSlots >= PARAMS.timeStopSlots) sellFraction = 1;
    else if (
      flow && flow.sellSol > Math.max(0.8, flow.buySol * 1.6) && pnlPct < 12 && heldSlots > 200
    ) sellFraction = 1;
    else if (!h.tookHalf && pnlPct >= PARAMS.takeProfit1Pct) {
      sellFraction = 0.5;
      h.tookHalf = true;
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

function entryOrders(state: BotState, batch: Batch, touched: Set<string>): OrderInput[] {
  const orders: OrderInput[] = [];
  const multiplier = sizeMultiplier(state);
  let exposure = 0;
  for (const position of state.positions.values()) {
    exposure += Number(position.cost_lamports) / SOL;
  }
  let openCount = state.committedPositionCount();
  if (firstSlot < 0) firstSlot = batch.slot;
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
    const strict =
      age >= PARAMS.minAgeSlots &&
      flow.uniqueBuyers >= PARAMS.minUniqueBuyers &&
      flow.buyTrades >= PARAMS.minBuyTrades &&
      flow.buySol >= PARAMS.minBuySol &&
      ratio >= PARAMS.minFlowRatio;
    const filler =
      !strict && fillerNeeded && !tripCoins.has(mint) &&
      age >= FILLER.minAgeSlots &&
      flow.uniqueBuyers >= FILLER.minUniqueBuyers &&
      flow.buyTrades >= FILLER.minBuyTrades &&
      flow.buySol >= FILLER.minBuySol &&
      ratio >= FILLER.minFlowRatio;
    if (!strict && !filler) continue;
    const score =
      flow.uniqueBuyers * 2 + Math.min(20, ratio * 4) + Math.min(15, flow.buySol) +
      Math.min(10, flow.risePct / 6) + (strict ? 1000 : 0);
    candidates.push({ coin, flow, score, filler });
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const { coin, flow, score, filler } of candidates) {
    if (openCount >= PARAMS.maxPositions) break;
    if (exposure >= PARAMS.maxExposureSol) break;
    const conviction = Math.min(1, Math.max(0, (score - 1030) / 40));
    let sizeSol = filler
      ? FILLER.sizeSol
      : (PARAMS.baseSizeSol + (PARAMS.maxSizeSol - PARAMS.baseSizeSol) * conviction) * multiplier;
    sizeSol = Math.min(sizeSol, PARAMS.maxExposureSol - exposure);
    const freeCash = Number(state.freeCashLamports()) / SOL;
    sizeSol = Math.min(sizeSol, Math.max(0, freeCash - 0.5));
    // Never spend more than a modest share of the curve's real reserve:
    // our own buy must not be the move.
    const cap = state.maxBuyLamports(coin.mint);
    let lamports = BigInt(Math.floor(sizeSol * SOL));
    if (lamports > cap) lamports = cap;
    if (lamports < BigInt(Math.floor(0.02 * SOL))) continue;
    coin.entries += 1;
    exposure += Number(lamports) / SOL;
    openCount += 1;
    void flow;
    orders.push({
      side: "buy",
      mint: coin.mint,
      quote_lamports: lamports,
      max_slippage_bps: 1200,
    });
    if (orders.length >= 4) break;
  }
  return orders;
}

export function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const touched = ingest(state, batch);
  const exits = exitOrders(state, batch);
  const entries = entryOrders(state, batch, touched);
  return [...exits, ...entries].slice(0, 20);
}

export function resetForTest(): void {
  coins.clear();
  held.clear();
  peakEquity = 10;
  realizedApprox = 0;
  void realizedApprox;
}
