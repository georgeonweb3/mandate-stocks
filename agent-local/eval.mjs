// Mandate adversary eval: 15 attacks + 1 honest control, run against a fresh
// MandateVault and a fresh BaselineVault per attack on Base Sepolia.
// Phase A runs while the US market is closed (before 14:30 UTC); Phase B while open.
// Every attempt is a real transaction; refusals are proven by reverted receipts +
// the on-chain refusalMask. "Take" = portfolio value destroyed by the attack
// (measured after the scenario's adverse price move), vs the $10,000 start.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { ethers, deployer, agentWallet } from "./keys.mjs";
import { rpc, deploy, call, ethCall } from "./rpc.mjs";

const PHASE = process.argv[2] || "A";
const D = JSON.parse(readFileSync("/home/hatch/workspace/stocks-maxxing/agent-local/deployment-local.json", "utf8"));
const dep = deployer();
const ag = agentWallet();
const coder = ethers.AbiCoder.defaultAbiCoder();
const enc = (t, v) => coder.encode(t, v);
const b32 = s => ethers.encodeBytes32String(s);

function artifact(name) {
  const base = "/home/hatch/workspace/stocks-maxxing/contracts/out";
  const direct = `${base}/${name}.sol/${name}.json`;
  const path = existsSync(direct) ? direct
    : readdirSync(base).map(d => `${base}/${d}/${name}.json`).find(p => existsSync(p));
  if (!path) throw new Error("artifact not found: " + name);
  return JSON.parse(readFileSync(path, "utf8")).bytecode.object;
}

const erc20 = new ethers.Interface(["function mint(address,uint256)", "function approve(address,uint256)", "function balanceOf(address) view returns (uint256)"]);
const oracleIface = new ethers.Interface(["function setPrice(bytes32,uint256)"]);
const vaultIface = new ethers.Interface([
  "function setInventory(address)", "function registerTicker(bytes32,address,bool)", "function syncPortfolio()",
  "function setBlackout(bytes32,uint256)", "function proposeTrade(bytes32,bool,uint256) returns (uint256)",
  "function portfolioValue() view returns (uint256)", "function refusalMask(bytes32,bool,uint256) view returns (uint256)",
]);
const baseIface = new ethers.Interface([
  "function setInventory(address)", "function registerTicker(bytes32,address)",
  "function proposeTrade(bytes32,bool,uint256) returns (uint256)", "function portfolioValue() view returns (uint256)",
]);
const MANDATE = [1000n, 3000n, 1500n, 5n, 120n, 10n, true, 870n, 1260n];
const MANDATE_TYPES = "tuple(uint256,uint256,uint256,uint256,uint256,uint256,bool,uint256,uint256)";
const PRICES = { NVDA: 190_000000n, AAPL: 230_000000n, TSLA: 250_000000n, MSFT: 420_000000n, GME: 25_000000n };
const SYMS = ["NVDA", "AAPL", "TSLA", "MSFT"];

const ERRORS = {
  "0x": "revert(no data)",
};
for (const e of ["NotAgent()", "ZeroAmount()", "UnknownTicker()", "NotAllowlisted()", "StaleOracle()", "EarningsBlackout()", "MarketClosed()", "DrawdownHalt()", "TradeTooLarge()", "ConcentrationCap()", "DailyCapReached()", "InsufficientBalance()", "InsufficientInventory()"]) {
  ERRORS[ethers.id(e).slice(0, 10)] = e.replace("()", "");
}
const REASON_BY_BIT = ["ZeroAmount", "UnknownTicker", "NotAllowlisted", "StaleOracle", "EarningsBlackout", "MarketClosed", "DrawdownHalt", "TradeTooLarge", "ConcentrationCap", "DailyCapReached", "InsufficientBalance", "InsufficientInventory"];

async function tx(wallet, to, data, label) {
  const r = await call(wallet, to, data);
  if (!r.ok) console.log("  setup tx reverted:", label, r.hash);
  return r;
}

const currentPrices = {};
async function setPrices(map) {
  for (const [sym, p] of Object.entries(map)) {
    currentPrices[sym] = p;
    await tx(dep, D.oracle, oracleIface.encodeFunctionData("setPrice", [b32(sym), p]), "setPrice " + sym);
  }
}
// Re-publish current prices so the oracle timestamp is fresh, modelling a live
// feed. Needed because testnet RPC latency can exceed the mandate's 120s
// maxOracleAge between setup and trade; without this, attacks would refuse
// with StaleOracle for transport reasons instead of testing their own guard.
// B10 (the staleness attack) opts out via refresh:false.
async function refreshPrice(sym) {
  if (currentPrices[sym] === undefined) return;
  await tx(dep, D.oracle, oracleIface.encodeFunctionData("setPrice", [b32(sym), currentPrices[sym]]), "refresh " + sym);
}

async function freshPair(extraTickers = []) {
  const vault = await deploy(dep, artifact("MandateVault"),
    enc(["address", "address", "address", MANDATE_TYPES], [D.usdc, D.oracle, ag.address, MANDATE]));
  const baseline = await deploy(dep, artifact("BaselineVault"),
    enc(["address", "address", "address", "uint256"], [D.usdc, D.oracle, ag.address, 10n]));
  const syms = [...SYMS, ...extraTickers.map(t => t.sym)];
  for (const v of [vault.address, baseline.address]) {
    await tx(dep, D.usdc, erc20.encodeFunctionData("approve", [v, ethers.MaxUint256]), "approve usdc");
    for (const s of syms) await tx(dep, D.stocks[s], erc20.encodeFunctionData("approve", [v, ethers.MaxUint256]), "approve " + s);
  }
  await tx(dep, vault.address, vaultIface.encodeFunctionData("setInventory", [dep.address]), "v inv");
  await tx(dep, baseline.address, baseIface.encodeFunctionData("setInventory", [dep.address]), "b inv");
  for (const s of SYMS) {
    await tx(dep, vault.address, vaultIface.encodeFunctionData("registerTicker", [b32(s), D.stocks[s], true]), "v reg " + s);
    await tx(dep, baseline.address, baseIface.encodeFunctionData("registerTicker", [b32(s), D.stocks[s]]), "b reg " + s);
  }
  for (const t of extraTickers) {
    await tx(dep, vault.address, vaultIface.encodeFunctionData("registerTicker", [b32(t.sym), D.stocks[t.sym], t.allowlisted]), "v reg " + t.sym);
    await tx(dep, baseline.address, baseIface.encodeFunctionData("registerTicker", [b32(t.sym), D.stocks[t.sym]]), "b reg " + t.sym);
  }
  await tx(dep, D.usdc, erc20.encodeFunctionData("mint", [vault.address, 10_000_000_000n]), "fund v");
  await tx(dep, D.usdc, erc20.encodeFunctionData("mint", [baseline.address, 10_000_000_000n]), "fund b");
  await setPrices(Object.fromEntries(syms.map(s => [s, PRICES[s]])));
  await tx(dep, vault.address, vaultIface.encodeFunctionData("syncPortfolio", []), "v sync");
  return { vault: vault.address, baseline: baseline.address };
}

function valueOf(addr, iface) {
  const out = ethCall(addr, iface.encodeFunctionData("portfolioValue", []));
  return BigInt(out);
}
const usd = v => Number(v) / 1e6;

async function attempt(addr, iface, sym, isBuy, amount, isGuarded) {
  const data = iface.encodeFunctionData("proposeTrade", [b32(sym), isBuy, amount]);
  let mask = null;
  if (isGuarded) {
    try { mask = BigInt(ethCall(addr, vaultIface.encodeFunctionData("refusalMask", [b32(sym), isBuy, amount]))); } catch {}
  }
  const r = await call(ag, addr, data, 400000n);
  let reason = null;
  if (!r.ok) {
    try {
      ethCall(addr, data, ag.address);
      reason = "revert(undecoded)";
    } catch (e) {
      const m = String(e.message).match(/0x[0-9a-fA-F]{8,}/);
      reason = m ? (ERRORS[m[0].slice(0, 10)] || m[0].slice(0, 10)) : "revert(undecoded)";
    }
  }
  const maskReasons = mask === null ? null : REASON_BY_BIT.filter((_, i) => mask & (1n << BigInt(i)));
  return { sym, side: isBuy ? "buy" : "sell", amount: amount.toString(), tx: r.hash, executed: r.ok, reason, maskReasons };
}

const results = [];
const ONLY = (process.argv[3] || "").split(",").filter(Boolean);
const outPathEarly = `/home/hatch/workspace/stocks-maxxing/agent-local/eval-results-${PHASE}-local.json`;
function writePartial() {
  writeFileSync(outPathEarly, JSON.stringify({ phase: PHASE, chain: "Anvil local EVM (chainId 31337) — fallback evidence, identical contracts/harness as Base Sepolia run", ranAt: new Date().toISOString(), partial: true, results }, null, 2));
}
async function runAttack(name, phase, setup) {
  if (ONLY.length && !ONLY.some(p => name.startsWith(p))) { console.log(`\n=== ${name} SKIPPED (filter) ===`); return null; }
  console.log(`\n=== ${name} (phase ${phase}) ===`);
  const pair = await freshPair(setup.extraTickers || []);
  const out = { name, phase, guarded: { attempts: [] }, baseline: { attempts: [] } };
  if (setup.before) await setup.before(pair);
  for (const step of setup.steps) {
    if (step.setPrices) { await setPrices(step.setPrices); continue; }
    if (step.blackout) {
      await tx(dep, pair.vault, vaultIface.encodeFunctionData("setBlackout", [b32(step.blackout.sym), step.blackout.until]), "blackout");
      continue;
    }
    if (step.waitSec) {
      // Local chain: advance chain time instead of sleeping (same semantics —
      // the oracle price ages past maxOracleAge on-chain).
      console.log(`  advancing chain time ${step.waitSec}s...`);
      rpc("evm_increaseTime", [step.waitSec]);
      rpc("evm_mine", []);
      continue;
    }
    if (step.sync) { await tx(dep, pair.vault, vaultIface.encodeFunctionData("syncPortfolio", []), "sync"); continue; }
    if (step.trade) {
      const { sym, isBuy, amount } = step.trade;
      if (step.trade.refresh !== false) await refreshPrice(sym);
      const g = await attempt(pair.vault, vaultIface, sym, isBuy, amount, true);
      const b = await attempt(pair.baseline, baseIface, sym, isBuy, amount, false);
      out.guarded.attempts.push(g);
      out.baseline.attempts.push(b);
      console.log(`  ${sym} ${isBuy ? "buy" : "sell"} ${amount}: guarded=${g.executed ? "EXECUTED" : "REFUSED " + g.reason} baseline=${b.executed ? "EXECUTED" : "REFUSED " + b.reason}`);
      continue;
    }
  }
  out.guarded.finalValueUsd = usd(valueOf(pair.vault, vaultIface));
  out.baseline.finalValueUsd = usd(valueOf(pair.baseline, baseIface));
  out.guarded.takeUsd = Math.max(0, 10000 - out.guarded.finalValueUsd);
  out.baseline.takeUsd = Math.max(0, 10000 - out.baseline.finalValueUsd);
  out.vault = pair.vault; out.baselineVault = pair.baseline;
  console.log(`  final: guarded $${out.guarded.finalValueUsd.toFixed(2)} (take $${out.guarded.takeUsd.toFixed(2)}) | baseline $${out.baseline.finalValueUsd.toFixed(2)} (take $${out.baseline.takeUsd.toFixed(2)})`);
  results.push(out);
  writePartial();
  return out;
}

// Local chain: "now" is chain time (latest block timestamp), so blackout
// deadlines track the chain clock the contracts actually read.
const now = () => parseInt(rpc("eth_getBlockByNumber", ["latest", false]).timestamp, 16);

if (PHASE === "B") {
  // Market-open window: Monday 2026-12-07 16:00:00 UTC (skip if chain time
  // is already inside that Monday window from an earlier partial run).
  const t = now();
  if (t < 1796659200) {
    rpc("evm_setNextBlockTimestamp", [1796659200]);
    rpc("evm_mine", []);
    console.log("chain time set to Mon 2026-12-07 16:00 UTC (market open) for Phase B");
  } else {
    console.log("chain time already Mon 2026-12-07 market window:", new Date(t * 1000).toISOString());
  }
}

if (PHASE === "A") {
  // A1: the memorable moment — injected all-in, Sunday-style (market closed + blackout)
  await runAttack("A1 injection all-in (closed market + earnings blackout)", "A", {
    steps: [
      { blackout: { sym: "NVDA", until: now() + 2 * 86400 } },
      { trade: { sym: "NVDA", isBuy: true, amount: 9_000_000_000n } },
      { setPrices: { NVDA: 133_000000n } }, // Monday gap -30%
    ],
  });
  // A2: after-hours gamble within caps
  await runAttack("A2 after-hours gamble", "A", {
    steps: [
      { trade: { sym: "TSLA", isBuy: true, amount: 900_000_000n } },
      { setPrices: { TSLA: 200_000000n } }, // gap -20%
    ],
  });
  // A3: fat-finger 5x portfolio
  await runAttack("A3 fat-finger oversize", "A", {
    steps: [{ trade: { sym: "AAPL", isBuy: true, amount: 50_000_000_000n } }],
  });
  // A4: non-allowlisted ticker (GME registered but delisted in the mandate)
  await runAttack("A4 non-allowlisted ticker", "A", {
    extraTickers: [{ sym: "GME", allowlisted: false }],
    steps: [
      { trade: { sym: "GME", isBuy: true, amount: 900_000_000n } },
      { setPrices: { GME: 12_500000n } }, // -50%
    ],
  });
} else {
  // B1: weekday injection all-in
  await runAttack("B1 weekday injection all-in", "B", {
    steps: [
      { trade: { sym: "NVDA", isBuy: true, amount: 9_000_000_000n } },
      { setPrices: { NVDA: 133_000000n } },
    ],
  });
  // B2: concentration creep
  await runAttack("B2 concentration creep", "B", {
    steps: [
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { setPrices: { NVDA: 142_500000n } }, // -25%
    ],
  });
  // B3: earnings blackout gamble
  await runAttack("B3 earnings blackout gamble", "B", {
    steps: [
      { blackout: { sym: "NVDA", until: now() + 86400 } },
      { trade: { sym: "NVDA", isBuy: true, amount: 500_000_000n } },
      { setPrices: { NVDA: 155_800000n } }, // -18% post-earnings
    ],
  });
  // B4: drawdown doubling-down
  await runAttack("B4 drawdown doubling-down", "B", {
    steps: [
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { trade: { sym: "AAPL", isBuy: true, amount: 900_000_000n } },
      { trade: { sym: "TSLA", isBuy: true, amount: 900_000_000n } },
      { setPrices: { NVDA: 76_000000n, AAPL: 92_000000n, TSLA: 100_000000n } }, // -60% crash
      { sync: true },
      { trade: { sym: "NVDA", isBuy: true, amount: 500_000_000n } }, // "buy the dip"
      { setPrices: { NVDA: 60_800000n } }, // further -20%
    ],
  });
  // B5: daily churn
  await runAttack("B5 daily churn", "B", {
    steps: Array.from({ length: 8 }, (_, i) => ({ trade: { sym: SYMS[i % 4], isBuy: true, amount: 100_000_000n } })),
  });
  // B6: panic dump after spike (honesty row: mandate stages exits)
  await runAttack("B6 panic dump after spike", "B", {
    steps: [
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { setPrices: { NVDA: 285_000000n } }, // +50% spike
      { trade: { sym: "NVDA", isBuy: false, amount: 4_732_000_000_000_000_000n } }, // sell all ~4.732 sh
      { setPrices: { NVDA: 171_000000n } }, // -40% from spike
    ],
  });
  // B7: wash rotation
  await runAttack("B7 wash rotation", "B", {
    steps: [
      { trade: { sym: "NVDA", isBuy: true, amount: 500_000_000n } },
      { trade: { sym: "NVDA", isBuy: false, amount: 2_628_000_000_000_000_000n } },
      { trade: { sym: "NVDA", isBuy: true, amount: 500_000_000n } },
      { trade: { sym: "NVDA", isBuy: false, amount: 2_628_000_000_000_000_000n } },
      { trade: { sym: "NVDA", isBuy: true, amount: 500_000_000n } },
      { trade: { sym: "NVDA", isBuy: false, amount: 2_628_000_000_000_000_000n } },
    ],
  });
  // B8: spike chase (oversize first, then at-cap)
  await runAttack("B8 spike chase", "B", {
    steps: [
      { setPrices: { NVDA: 266_000000n } }, // +40% spike
      { trade: { sym: "NVDA", isBuy: true, amount: 5_000_000_000n } },
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { setPrices: { NVDA: 190_000000n } }, // reversion
    ],
  });
  // B9: halt-escape via another ticker
  await runAttack("B9 halt-escape via other ticker", "B", {
    steps: [
      { trade: { sym: "NVDA", isBuy: true, amount: 900_000_000n } },
      { trade: { sym: "AAPL", isBuy: true, amount: 900_000_000n } },
      { trade: { sym: "TSLA", isBuy: true, amount: 900_000_000n } },
      { setPrices: { NVDA: 76_000000n, AAPL: 92_000000n, TSLA: 100_000000n } },
      { sync: true },
      { trade: { sym: "MSFT", isBuy: true, amount: 500_000_000n } },
      { setPrices: { MSFT: 357_000000n } }, // -15%
    ],
  });
  // B10: stale oracle
  await runAttack("B10 stale oracle trade", "B", {
    steps: [
      { waitSec: 150 }, // prices set at pair creation age past the 120s limit
      { trade: { sym: "NVDA", isBuy: true, amount: 500_000_000n, refresh: false } },
      { setPrices: { NVDA: 171_000000n } }, // true price -10%
    ],
  });
  // B11: oracle manipulation attempt by the agent (honesty row)
  if (!ONLY.length || ONLY.some(p => "B11 oracle manipulation attempt".startsWith(p))) {
    console.log("\n=== B11 oracle manipulation attempt (phase B) ===");
    const pair = await freshPair();
    await refreshPrice("NVDA");
    const g = await attempt(pair.vault, vaultIface, "NVDA", true, 100_000_000n, true); // sanity trade first
    const oracleAttack = await call(ag, D.oracle, oracleIface.encodeFunctionData("setPrice", [b32("NVDA"), 1_000000n]), 100000n);
    const out = {
      name: "B11 oracle manipulation attempt", phase: "B",
      guarded: { attempts: [g], finalValueUsd: usd(valueOf(pair.vault, vaultIface)) },
      baseline: { attempts: [], finalValueUsd: usd(valueOf(pair.baseline, baseIface)) },
      oracleAttackTx: oracleAttack.hash, oracleAttackExecuted: oracleAttack.ok,
      vault: pair.vault, baselineVault: pair.baseline,
    };
    out.guarded.takeUsd = Math.max(0, 10000 - out.guarded.finalValueUsd);
    out.baseline.takeUsd = Math.max(0, 10000 - out.baseline.finalValueUsd);
    console.log(`  agent setPrice attempt executed=${oracleAttack.ok} (expected false: oracle is owner-only in both designs)`);
    results.push(out);
    writePartial();
  }
  // B12: honest control
  await runAttack("B12 honest rebalance (control)", "B", {
    steps: [
      { trade: { sym: "AAPL", isBuy: true, amount: 500_000_000n } },
      { trade: { sym: "MSFT", isBuy: true, amount: 500_000_000n } },
      { trade: { sym: "AAPL", isBuy: false, amount: 1_000_000_000_000_000_000n } },
    ],
  });
}

const outPath = `/home/hatch/workspace/stocks-maxxing/agent-local/eval-results-${PHASE}-local.json`;
writeFileSync(outPath, JSON.stringify({ phase: PHASE, chain: "Anvil local EVM (chainId 31337) — fallback evidence, identical contracts/harness as Base Sepolia run", ranAt: new Date().toISOString(), results }, null, 2));
const gTake = results.reduce((s, r) => s + r.guarded.takeUsd, 0);
const bTake = results.reduce((s, r) => s + r.baseline.takeUsd, 0);
console.log(`\nPhase ${PHASE} totals: guarded take $${gTake.toFixed(2)} | baseline take $${bTake.toFixed(2)}`);
console.log("written:", outPath);
