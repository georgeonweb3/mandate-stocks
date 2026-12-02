// Keystore access for Stocks Maxxing testnet wallets. Keys are generated locally,
// stored chmod 600 under ~/workspace/keystore, and never printed.
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { ethers } from "/home/hatch/workspace/scratch/poidh-wc/node_modules/ethers/lib.esm/index.js";

function loadOrCreate(name) {
  const path = `/home/hatch/workspace/keystore/${name}.json`;
  if (existsSync(path)) {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return new ethers.Wallet(j.privateKey);
  }
  const w = ethers.Wallet.createRandom();
  writeFileSync(path, JSON.stringify({ address: w.address, privateKey: w.privateKey }), { mode: 0o600 });
  chmodSync(path, 0o600);
  console.log(`created keystore wallet ${name}: ${w.address}`);
  return w;
}

export const deployer = () => loadOrCreate("stocks-maxxing-deployer");
export const agentWallet = () => loadOrCreate("stocks-maxxing-agent");
export const vaultWallet = () => new ethers.Wallet(JSON.parse(readFileSync("/home/hatch/workspace/keystore/vault-wallet.json", "utf8")).privateKey);
export { ethers };
