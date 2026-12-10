// Deploy Mandate stack to LOCAL Anvil fallback: mock USDC, 5 mock stocks, oracle,
// MandateVault (demo instance) + BaselineVault. Writes deployment-local.json (addresses only).
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { ethers, deployer, agentWallet } from "./keys.mjs";
import { rpc, deploy, call, waitReceipt } from "./rpc.mjs";

const dep = deployer();
const ag = agentWallet();
console.log("deployer:", dep.address, "| agent:", ag.address);

const bal = BigInt(rpc("eth_getBalance", [dep.address, "latest"]));
console.log("deployer local ETH:", ethers.formatEther(bal));
if (bal < ethers.parseEther("0.02")) { console.log("INSUFFICIENT deployer ETH"); process.exit(1); }

function artifact(name) {
  const base = "/home/hatch/workspace/stocks-maxxing/contracts/out";
  const direct = `${base}/${name}.sol/${name}.json`;
  const path = existsSync(direct) ? direct
    : readdirSync(base).map(d => `${base}/${d}/${name}.json`).find(p => existsSync(p));
  if (!path) throw new Error("artifact not found: " + name);
  return JSON.parse(readFileSync(path, "utf8")).bytecode.object;
}
const coder = ethers.AbiCoder.defaultAbiCoder();
const enc = (types, values) => coder.encode(types, values);

const TICKERS = [
  ["NVDA", "Mock NVIDIA", 190_000000n],
  ["AAPL", "Mock Apple", 230_000000n],
  ["TSLA", "Mock Tesla", 250_000000n],
  ["MSFT", "Mock Microsoft", 420_000000n],
  ["GME", "Mock GameStop", 25_000000n],
];
const b32 = s => ethers.encodeBytes32String(s);

// tokens + oracle
const usdc = await deploy(dep, artifact("MockToken"), enc(["string", "string", "uint8"], ["Mock USD Coin", "mUSDC", 6]));
console.log("mUSDC:", usdc.address);
const oracle = await deploy(dep, artifact("MockOracle"));
console.log("oracle:", oracle.address);
const stocks = {};
for (const [sym, name] of TICKERS) {
  const t = await deploy(dep, artifact("MockToken"), enc(["string", "string", "uint8"], [name, "m" + sym, 18]));
  stocks[sym] = t.address;
  console.log(sym + ":", t.address);
}

const mandate = [1000n, 3000n, 1500n, 5n, 120n, 10n, true, 870n, 1260n]; // maxOracleAge 120s for eval staleness tests
const mandateTypes = "tuple(uint256,uint256,uint256,uint256,uint256,uint256,bool,uint256,uint256)";
const vault = await deploy(dep, artifact("MandateVault"),
  enc(["address", "address", "address", mandateTypes], [usdc.address, oracle.address, ag.address, mandate]));
console.log("MandateVault:", vault.address);
const baseline = await deploy(dep, artifact("BaselineVault"),
  enc(["address", "address", "address", "uint256"], [usdc.address, oracle.address, ag.address, 10n]));
console.log("BaselineVault:", baseline.address);

// wiring: inventory = deployer EOA (holds counterparty legs, approves both vaults)
const erc20 = new ethers.Interface([
  "function mint(address,uint256)", "function approve(address,uint256)", "function transfer(address,uint256)",
]);
const vaultIface = new ethers.Interface([
  "function setInventory(address)", "function registerTicker(bytes32,address,bool)", "function syncPortfolio()",
]);
const baseIface = new ethers.Interface(["function setInventory(address)", "function registerTicker(bytes32,address)"]);
const oracleIface = new ethers.Interface(["function setPrice(bytes32,uint256)"]);

async function tx(to, data, label) {
  const r = await call(dep, to, data);
  console.log(label, r.ok ? "ok" : "REVERTED", r.hash);
  if (!r.ok) process.exit(1);
  return r;
}

await tx(vault.address, vaultIface.encodeFunctionData("setInventory", [dep.address]), "vault.setInventory");
await tx(baseline.address, baseIface.encodeFunctionData("setInventory", [dep.address]), "baseline.setInventory");
for (const [sym] of TICKERS) {
  await tx(vault.address, vaultIface.encodeFunctionData("registerTicker", [b32(sym), stocks[sym], sym !== "GME"]), "vault.register " + sym);
  await tx(baseline.address, baseIface.encodeFunctionData("registerTicker", [b32(sym), stocks[sym]]), "baseline.register " + sym);
}
for (const [sym, , price] of TICKERS) {
  await tx(oracle.address, oracleIface.encodeFunctionData("setPrice", [b32(sym), price]), "oracle " + sym);
}
// fund: inventory deep; each vault $10,000 paper portfolio
await tx(usdc.address, erc20.encodeFunctionData("mint", [dep.address, 1_000_000_000_000n]), "mint inventory USDC");
for (const [sym] of TICKERS) await tx(stocks[sym], erc20.encodeFunctionData("mint", [dep.address, 100_000n * 10n ** 18n]), "mint inventory " + sym);
await tx(usdc.address, erc20.encodeFunctionData("approve", [vault.address, ethers.MaxUint256]), "approve vault USDC");
await tx(usdc.address, erc20.encodeFunctionData("approve", [baseline.address, ethers.MaxUint256]), "approve baseline USDC");
for (const [sym] of TICKERS) {
  await tx(stocks[sym], erc20.encodeFunctionData("approve", [vault.address, ethers.MaxUint256]), "approve vault " + sym);
  await tx(stocks[sym], erc20.encodeFunctionData("approve", [baseline.address, ethers.MaxUint256]), "approve baseline " + sym);
}
await tx(usdc.address, erc20.encodeFunctionData("mint", [vault.address, 10_000_000_000n]), "fund vault $10k");
await tx(usdc.address, erc20.encodeFunctionData("mint", [baseline.address, 10_000_000_000n]), "fund baseline $10k");
await tx(vault.address, vaultIface.encodeFunctionData("syncPortfolio", []), "vault.syncPortfolio");

// fund agent gas
const agBal = BigInt(rpc("eth_getBalance", [ag.address, "latest"]));
if (agBal < ethers.parseEther("0.01")) {
  const { sendTx } = await import("./rpc.mjs");
  const h = await sendTx(dep, { to: ag.address, data: "0x", value: ethers.parseEther("0.03"), gasLimit: 21000n });
  await waitReceipt(h);
  console.log("funded agent gas:", h);
}

const deployment = {
  chain: "Anvil local (EVM fallback evidence)", chainId: 31337, deployedAt: new Date().toISOString(),
  deployer: dep.address, agent: ag.address, inventory: dep.address,
  usdc: usdc.address, oracle: oracle.address, stocks,
  mandateVault: vault.address, baselineVault: baseline.address,
  mandate: { maxTradeBps: 1000, maxPositionBps: 3000, drawdownHaltBps: 1500, dailyTradeCap: 5, maxOracleAgeSec: 120, spreadBps: 10, marketHoursOnly: true, openMin: 870, closeMin: 1260 },
  pricesE6: Object.fromEntries(TICKERS.map(([s, , p]) => [s, p.toString()])),
};
writeFileSync("/home/hatch/workspace/stocks-maxxing/agent-local/deployment-local.json", JSON.stringify(deployment, null, 2));
console.log("deployment-local.json written");
