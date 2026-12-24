# Implementation Task — build OFFCHAIN_SPEC.md in this repo

You authored `OFFCHAIN_SPEC.md` in the previous round (same conversation). Now implement
it, fully, in this repository (cwd). Sazan has approved: straight to implementation,
targeting QUBIC MAINNET (live net) — the off-chain tier runs on rpc.qubic.org today.

## Ground truth

- `OFFCHAIN_SPEC.md` — your spec. It is authoritative. Where it and this brief conflict,
  the spec wins (brief adds only process requirements).
- `vendor/QKeep.h` — contract reference (do not modify).
- Existing code: `src/lib/**` (read the files the spec's module layout names).

## Process requirements (mandatory)

1. **Per-milestone git commits** (conventional-commit style, matching repo history:
   `feat(offchain): ...`). One commit per milestone, never one giant commit.
2. **Run the gates yourself before reporting done:**
   - `npm test` — ALL existing 5 suites stay green (contract mode byte-identical)
     PLUS your new off-chain suites green
   - `npm run typecheck` — clean
   - `npm run build` — green (gen-icons + tsc -b + vite build)
   - Paste the final gate output (test summary lines + build result) in your report.
3. **Milestone order** (each ends green):
   - M1: pure core — `offchain-types.ts`, `offchain-anchor.ts` (codec + QKP1 header),
     `offchain-state.ts` (reconciler + nudge derivation + epoch/tick math). Unit tests
     FIRST-class: anchor round-trip, reconciliation fixtures (cold start, offline gaps,
     epoch boundary, CLAIMABLE/veto window), timer arithmetic vs vendor/QKeep.h semantics.
   - M2: wiring — `rpc/client.ts` extensions (MAINNET_OFFCHAIN_PRESET,
     getTransactionsForIdentity wire contract with the spec's defensive client-side
     filter rule + no-filters retry), `vault-provider.ts` (two providers behind the
     VaultView interface), `monitor/deadline.ts` refactor (evaluateVaultDeadline
     unchanged behaviorally — existing deadline tests must pass untouched).
   - M3: transactions + heir — `offchain-transactions.ts` (heartbeat self-transfer with
     64B anchor payload, OP_* opcode layouts per spec §3.4, claim transfer),
     `offchain-heir.ts` (kit import, commitment verification vs chain record, key
     derivation, veto check), recovery-kit additive fields (Q5 compatibility).
   - M4: extension surfaces — `background.ts` mode-aware polling, popup mode selector,
     HeirClaimTab, settings storage additions (versioned).
   - M5: standalone heir tool — `heir.html` Vite target → single-file
     `QKeep_Heir_Claim_Tool.html` build output (spec §10.4), CORS fallback per
     [VERIFY #6] documented in the tool's README section.
   - M6: docs — README section (off-chain mode, trust delta summary, preset config),
     DIVERGENCES.md entry, kb-style summary block at the top of the README section.
4. **Constraints:** no new runtime dependencies unless unavoidable (justify in commit
   message); do not modify `vendor/`, `OFFCHAIN_SPEC.md`, `OFFCHAIN_BRIEF.md`; keep the
   local-testnet preset + contract mode working byte-for-byte; MV3 CSP-compatible code
   (no eval, no remote script injection).
5. **Live-net facts already verified (treat as established):**
   - `POST https://rpc.qubic.org/query/v1/getTransactionsForIdentity` returns mainnet
     history with inputData/inputType/tickNumber/moneyFlew + accepts server-side filters
     (tested 2026-12-23, response shape matches spec §4.2).
   - Payload budget: 20-84B anchors vs 880B (JS lib) / 1024B (protocol) caps — verified.
6. **Tests may hit live mainnet read-only** for one integration smoke (query a real
   identity's history) but MUST NOT require it for `npm test` (fixture-based by default;
   live smoke behind an env flag, e.g. `QKEEP_LIVE_SMOKE=1`).

## Report format (final message)

- Per-milestone: commit hashes + one-line summary
- Gate output: final `npm test` summary line (suites/passed/failed), typecheck result,
  build result
- Deviations from spec (if any) with reason
- What Sazan should click first to try it on mainnet (setup steps: preset selection,
  funding a test vault with a small amount, sending the first anchored heartbeat)
