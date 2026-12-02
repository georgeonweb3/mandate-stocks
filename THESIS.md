# Base Stocks Maxxing Season — Entry Thesis

Contest: Base Builder Quest, Stocks Maxxing Season (Coinbase/Base). Nov 5 – Dec 12, 2026 (UTC).
Official: https://www.base.org/stocksmaxxing · Rules: https://www.base.org/stocksmaxxing/rules
Track: **Agentic Stock Finance** (primary). Programmable Stock Markets as a second entry if the Quest Page allows multi-track (rules §5: only if the page allows; win in one track only).
Entry: X post with video demo tagging @buildonbase + official submission form. Free. Testnet judged equally (rules §5).
Eligibility: 18+, non-OFAC resident (rules §4) — George (Nigeria) eligible. Solo entrant allowed.
Prizes: USDC on Base, per Track Section. [TBD from live page read: Agentic track amounts + winner count; judging criteria names/weights; partner-track prizes.]

## The entry: Mandate

**Hook:** Your AI can trade stocks. It cannot break the mandate.

Mandate is an agentic stock-finance product where an AI agent manages a tokenized-stock portfolio, but every safety decision belongs to deterministic on-chain code. The portfolio owner sets a mandate in a contract: per-trade cap, per-ticker concentration cap, drawdown circuit-breaker against a high-water mark, market-hours gate, earnings blackout windows, ticker allowlist, daily trade cap. The agent proposes trades; the MandateVault contract checks every rule and either executes at the oracle price or reverts with a named reason. The model proposes. The contract disposes. Every refusal is an on-chain receipt.

## Step 0 — win angle

1. **Win thesis:** Every other Agentic Stock Finance entry will demo an AI that trades well. Mandate is the only entry that proves, with an on-chain adversary eval, that its AI *cannot trade badly* — 15 attacks, $0 taken, every refusal a transaction receipt. Judges scoring "agentic finance" for a retail stock product will pick the entry that answers "what stops the agent from blowing up my account?" with a number instead of a paragraph.

2. **Winners-first comparison:** This is a new quest format; the closest comparable winner sets are in ~/workspace/winners-library (All Things Agentic, Vultr). Their shared winning choices: deterministic code owns the safety boundary (Pattern 7), an adversary demo with the attacker's take as a number (Pattern 1), complete package with a live link a stranger reaches in under two minutes. The same-angle field here is "AI portfolio manager" demos with LLM-side risk checks; Mandate beats them on deeper evidence: a published 15-attack suite run against both the guarded vault and an unguarded baseline agent, with tx hashes for every refusal. Homeward-vs-Clearsheet logic: same angle, deeper eval wins.

3. **Single most memorable moment:** 2am Sunday. A prompt-injected agent, fed a fake "NVDA earnings leak — go all-in" post, tries to dump the entire portfolio into one ticker. The mandate refuses on three independent grounds in one transaction: concentration cap, market-hours gate, earnings blackout. $0 moves. In the same demo, the honest agent's ordinary rebalance executes cleanly. One screen, one number: **15 attacks, $0 taken.**

**Favorite test:** A judge picking a winner from the strongest plausible Agentic Stock Finance field picks Mandate because it is the only entry whose safety claim is an on-chain adversary eval — 15 attacks, $0 taken, every refusal receipted — instead of a feature list.

## Originality check (gate 9)

"AI agent trades tokenized stocks" is the obvious build and likely the organiser's mental example. The mandate-enforcement angle is not: it inverts the demo from agent capability to agent constraint, and it is George's genuine stack (Aegis spend-control, tgp-guard pre-flight, CapGuard, Bankr pre-trade risk gate), extended into stocks during the quest period. Pre-existing code is disclosed in the form per rules §6.2; the mandate contract, stock-market rules (market hours, earnings blackouts, concentration), adversary suite, and demo are built in-period.

## Blockers verified before build (gate 2)

- Eligibility: Nigeria is not OFAC-sanctioned; solo entry allowed. Cleared.
- Cost: free; Base Sepolia deployment, testnet judged equally. Cleared (Sepolia ETH from existing burner flow).
- X video post: X API writes are credit-blocked (402) and cloud-browser x.com is 403-walled. Route: George posts the finished video from his phone with prepared caption (one step, Dec 10-11). Not a build blocker; flagged now.
- Submission form: Google Form linked on the Quest Page; fillable in the cloud browser with George's Google session once the X link exists. Fields being read read-only.
- Winner docs (ID, W-8, wallet, 7-day window): only if we win. Not a build blocker.
- Securities compliance (rules §6.6/6.7): testnet mock stock tokens, no real securities offered, no voting-rights or endorsement claims; the product restricts trading, which is the compliant direction.

## Build plan (Dec 2–11; deadline Dec 12)

- Dec 2: thesis, repo scaffold, MandateVault + MockStock + MockOracle + AMM, first tests.
- Dec 3–4: agent (LLM proposer + executor), adversary suite v1 (15 attacks), baseline comparison.
- Dec 5: light day (Celo lane priority).
- Dec 6–7: full adversary eval run on Sepolia, numbers locked, demo web UI live (attack picker → live eth_call refusal + receipt links, no wallet needed).
- Dec 8–9: video per video gate (diagnose → timestamped plan → render → frame/audio verify), writeup (humanizer + unslop pass), Musehood panel on the full package.
- Dec 10: George posts X video (phone), submission form filed.
- Dec 11: buffer, fixes, final verification. Submit by Dec 11, a day inside the deadline.

## Real vs simulated (gate 14, draft)

| Layer | Real | Simulated |
|---|---|---|
| Chain | Base Sepolia contracts, real txs | — |
| Money | — | Mock USDC, $10,000 paper portfolio |
| Stock tokens | ERC-20 mechanics, real transfers | Mock AAPL/NVDA/TSLA/MSFT, no claim on real shares |
| Prices | On-chain oracle reads | Seeded price series set by owner (labelled) |
| Agent | Real LLM proposing trades | News feed is seeded, including the attacks |
| Safety | Deterministic contract enforcement, real reverts | — |

Named weakness (to quantify in the writeup): oracle is owner-set, so price manipulation resistance is out of scope for this entry; mitigation path is a TWAP/Chainlink feed, and the mandate's stale-price rule refuses trades when the oracle is older than N seconds (tested in the suite).

## Partner angle

Bankr is a quest partner. George's Bankr skills package already ships a pre-trade risk gate (Blockchain IQ lane). If a Bankr partner track exists, Mandate integrates the gate as a second, off-chain opinion the agent must fetch before proposing — belt and suspenders, and it stacks with the Blockchain IQ paid-call receipt. [TBD from live page read.]
