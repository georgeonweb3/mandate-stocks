// LOCAL Anvil fallback keys: Anvil's well-known default funded test accounts
// (public test keys, local chain only — never used on any real network).
import { ethers } from "/home/hatch/workspace/scratch/poidh-wc/node_modules/ethers/lib.esm/index.js";

export const deployer = () => new ethers.Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil account 0
export const agentWallet = () => new ethers.Wallet("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil account 1
export const vaultWallet = deployer;
export { ethers };
