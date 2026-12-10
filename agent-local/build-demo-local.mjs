// Build demo/index.html from the template + deployment.json + eval results.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { ethers } from "./keys.mjs";

const D = JSON.parse(readFileSync("/home/hatch/workspace/stocks-maxxing/agent-local/deployment-local.json", "utf8"));
let tpl = readFileSync("/home/hatch/workspace/stocks-maxxing/demo/index.template.html", "utf8");

const sel = sig => ethers.id(sig).slice(2, 10);
const results = [];
for (const phase of ["A", "B"]) {
  const p = `/home/hatch/workspace/stocks-maxxing/agent-local/eval-results-${phase}-local.json`;
  if (existsSync(p)) results.push(...JSON.parse(readFileSync(p, "utf8")).results);
}
const evalJson = results.length ? { results } : null;

tpl = tpl
  .replaceAll("__VAULT__", D.mandateVault)
  .replaceAll("__BASELINE__", D.baselineVault)
  .replaceAll("__USDC__", D.usdc)
  .replaceAll("__ORACLE__", D.oracle)
  .replaceAll("__AGENT__", D.agent)
  .replaceAll("__STOCKS__", JSON.stringify(D.stocks))
  .replaceAll("__EVAL__", JSON.stringify(evalJson))
  .replaceAll("__PV__", sel("portfolioValue()"))
  .replaceAll("__HALT__", sel("halted()"))
  .replaceAll("__TT__", sel("tradesToday()"))
  .replaceAll("__MASK__", sel("refusalMask(bytes32,bool,uint256)"))
  .replaceAll("__PREVIEW__", sel("previewTrade(bytes32,bool,uint256)"))
  .replaceAll("__GP__", sel("getPrice(bytes32)"));

writeFileSync("/home/hatch/workspace/stocks-maxxing/demo/index.html", tpl);
console.log("demo/index.html built; eval rows:", results.length);
