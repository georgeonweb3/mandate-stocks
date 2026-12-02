// Fund deployer + agent Sepolia gas from the vault wallet (testnet only).
import { ethers, deployer, agentWallet, vaultWallet } from "./keys.mjs";
import { rpc, sendTx, waitReceipt } from "./rpc.mjs";

const vault = vaultWallet();
const dep = deployer();
const ag = agentWallet();
for (const [wallet, amt, label] of [[dep, "0.15", "deployer"], [ag, "0.05", "agent"]]) {
  const bal = BigInt(rpc("eth_getBalance", [wallet.address, "latest"]));
  console.log(label, "balance:", ethers.formatEther(bal));
  if (bal >= ethers.parseEther(amt)) { console.log(label, "already funded"); continue; }
  const h = await sendTx(vault, { to: wallet.address, data: "0x", value: ethers.parseEther(amt), gasLimit: 21000n });
  const r = await waitReceipt(h);
  console.log(label, "funded:", h, "ok:", r.status === "0x1");
}
console.log("vault Sepolia ETH now:", ethers.formatEther(BigInt(rpc("eth_getBalance", [vault.address, "latest"]))));
