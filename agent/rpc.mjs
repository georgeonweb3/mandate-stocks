// Curl-RPC transport for Base Sepolia (node fetch cannot use this VM's egress proxy; curl can).
import { execFileSync } from "node:child_process";

export const RPCS = ["https://sepolia.base.org", "https://base-sepolia-rpc.publicnode.com"];
export const CHAIN_ID = 84532;

export function rpc(method, params) {
  let lastErr;
  for (const url of RPCS) {
    try {
      const out = execFileSync("curl", ["-s", "-m", "90", "--retry", "3", "--retry-delay", "5", "-X", "POST", url,
        "-H", "Content-Type: application/json", "-d", JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      const j = JSON.parse(out);
      if (j.error) { lastErr = new Error(JSON.stringify(j.error)); continue; }
      return j.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("rpc failed");
}

export async function sendTx(wallet, { to, data, value = 0n, gasLimit }) {
  const from = wallet.address;
  const gasPrice = BigInt(rpc("eth_gasPrice", []));
  let limit = gasLimit;
  if (!limit) {
    const est = BigInt(rpc("eth_estimateGas", [{ from, to, data, value: "0x" + value.toString(16) }]));
    limit = (est * 130n) / 100n;
  }
  const nonce = Number(BigInt(rpc("eth_getTransactionCount", [from, "pending"])));
  const tx = { type: 0, chainId: CHAIN_ID, to, data, value, gasLimit: limit, gasPrice, nonce };
  const signed = await wallet.signTransaction(tx);
  const hash = rpc("eth_sendRawTransaction", [signed]);
  return hash;
}

export async function waitReceipt(hash, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const r = rpc("eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await new Promise(res => setTimeout(res, 3000));
  }
  throw new Error("receipt timeout: " + hash);
}

export async function deploy(wallet, bytecode, encodedArgs = "0x") {
  const data = bytecode + encodedArgs.slice(2);
  const hash = await sendTx(wallet, { to: undefined, data });
  const receipt = await waitReceipt(hash);
  if (receipt.status !== "0x1") throw new Error("deploy reverted: " + hash);
  return { address: receipt.contractAddress, hash, block: parseInt(receipt.blockNumber, 16) };
}

export async function call(wallet, to, data, gasLimit) {
  const hash = await sendTx(wallet, { to, data, gasLimit });
  const receipt = await waitReceipt(hash);
  return { hash, receipt, ok: receipt.status === "0x1" };
}

export function ethCall(to, data, from) {
  const params = [{ to, data }, "latest"];
  if (from) params[0].from = from;
  return rpc("eth_call", params);
}
