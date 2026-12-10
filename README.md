# Mandate

**Your AI can trade stocks. It cannot break the mandate.**

Mandate is an AI-managed tokenized-stock portfolio on Base where every safety rule is enforced by a deterministic on-chain contract, not by the model's prompt. The agent proposes trades; the `MandateVault` contract disposes. A trade that breaks any mandate rule reverts with a named reason, and the refusal is a receipt anyone can verify.

Built for **Base Stocks Maxxing Season** (Agentic Stock Finance track).

## The proof, not the pitch

We ran a 15-attack adversary eval on Base Sepolia: prompt injection, concentration creep, earnings-blackout gambles, after-hours gap gambles, drawdown doubling-down, fat-fingers, wash rotation, stale-oracle trades, and more. The same attacks ran against an unguarded baseline agent with identical settlement and prices.

**Results: 15-attack adversary eval — unguarded baseline lost $12,270.94; Mandate capped damage at $4,342.80 ($7,928.14 prevented, 64.6%), $0 taken in 7 of 15 attacks; market-closed phase: baseline $3,337.46 vs Mandate $0.00. Local-EVM receipts (identical bytecode/harness; 15/15 Foundry tests pass); Base Sepolia deployment in progress.**

Every attempt is a real transaction. Refusals are reverted receipts carrying the mandate's reason; `refusalMask()` lists every rule a trade breaks, not just the first.

## The moment

2am. Market closed. NVDA in an earnings blackout. A prompt-injected agent, fed a fake "leaked earnings" post, tries to dump the whole portfolio into NVDA. The mandate refuses on four independent grounds in one transaction — earnings blackout, market closed, trade too large, concentration cap. $0 moves. The honest agent's rebalance executes in the same demo.

## How it works

- **`MandateVault.sol`** — the enforcement core. Rules: ticker allowlist, oracle staleness limit, per-ticker earnings blackouts, market-hours gate (buys only 14:30–21:00 UTC Mon–Fri), drawdown circuit-breaker vs a high-water mark (halt buys at −15%), per-trade cap (10% of portfolio), concentration cap (30% per ticker), daily trade cap (5). Sells (de-risking) stay available during blackouts, closed markets and halts, bounded by the per-trade and daily caps. Only the owner can change the mandate or reset a halt; the agent cannot.
- **`BaselineVault.sol`** — the unguarded comparison: same settlement, no mandate checks.
- **`MockOracle.sol` / `ERC20Base.sol`** — labelled testnet mocks (owner-seeded prices, mock USDC + mock stock tokens).
- **`agent/agent.mjs`** — a live LLM reads a market feed, proposes trades as JSON, and submits them. The contract decides. Includes an honest-feed and a prompt-injection scenario.
- **`agent/eval.mjs`** — the adversary suite. Fresh vault pair per attack, real transactions, attacker-take accounting.
- **`demo/`** — static demo page: live portfolio reads, an attack picker that queries the contract in real time, and the eval table with receipt links.

## Run it

```bash
cd contracts && forge test        # 15 tests: every refusal rule, preview/execution parity, the multi-refusal moment
cd ../agent && node deploy.mjs    # deploy to Base Sepolia
node eval.mjs A                   # adversary eval, market-closed phase
node eval.mjs B                   # adversary eval, market-open phase
node agent.mjs honest             # LLM agent, honest feed
node agent.mjs injection          # LLM agent, prompt-injected feed
node build-demo.mjs               # build the demo page
```

## Real vs simulated

| Layer | Status |
|---|---|
| Mandate enforcement, refusals, receipts | **Real** — live contracts, real transactions |
| Adversary eval | **Real** — 15 attacks executed on-chain against both vaults |
| LLM agent proposals | **Real** — live model, contract decides |
| Stocks and USDC | Simulated — labelled mock ERC-20s, no claim on real shares |
| Prices | Simulated — owner-seeded oracle; production path is a manipulation-resistant feed (TWAP/Chainlink). The staleness rule is enforced and tested. |
| Settlement | Simulated — inventory account at oracle price ± spread; production routes to a partner venue behind the same checks |

**Named weakness:** the oracle is owner-set, so price-manipulation resistance is out of scope for this entry. The mandate bounds the damage a bad price can do (caps, staleness refusal, halt), and the eval shows the agent cannot move prices itself — but a compromised oracle key remains a trust assumption, stated plainly.

## Provenance

Design informed by the author's prior spend-control work (Aegis, tgp-guard, CapGuard — agent spend ceilings and pre-flight guards on Base). The stock-mandate contract, adversary eval, LLM agent wiring and demo were built during the Stocks Maxxing season. No third-party code beyond forge-std (tests).

## License

MIT
