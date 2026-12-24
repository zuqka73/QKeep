# VERIFICATION BRIEF — QKeep HOWTO review (carbon-high, falsify format)

FILTER NOTE: documentation review for a public MIT-licensed Qubic extension. No keys needed.
`test-artifacts/` and `brand/` are local/archival — ignore. Pure read + report task:
do not modify any file except writing your report.

Repo: current working directory (branch `main`, HEAD `6c13845`). Public copy:
https://github.com/zuqka73/QKeep (you may fetch the rendered README/docs to cross-check).

## Context

`docs/HOWTO.md` is the end-user walkthrough (a living document, ~13 sections with 12 masked
screenshots in `docs/img/howto/`). It was written tonight across two passes: the base doc,
then a §2.7 addition (fund-heir-address panel) after the owner spotted a gap. The code
under `src/` is the source of truth; the screenshots were captured from the real extension
against mainnet (shots 01-12 predate commit `4884c09`'s copy/behavior fixes; shot
`13-fund-heir-crop.png` postdates it). Known open item: the released v0.1.2 zip predates
`4884c09`; main is ahead — a v0.1.3 release is pending. Flag any place the doc's version
claims or described behavior disagree with either tree state.

## Mission

Fact-check EVERY claim in `docs/HOWTO.md` against the code and the actual UI behavior.
The owner's words: "I could be missing something — better safe than sorry." Find what's
missing, wrong, stale, or confusing. Confirmed conclusions below are hypotheses to
falsify or confirm — demand file:line evidence for every finding, and a "CHECKED AND
CLEAN" section proving what you verified.

## FRONT 1 — Install (§1)
Version claims (0.1.2 card check), unzip→load-unpacked path, update/refresh flow, icon
cache note, heir-tool-in-zip claim. Verify against `vite.config.ts`, `manifest.config.ts`,
`package.json`, and the actual dist layout (`/mnt/c/qkeep-shot/dist` if present, else
`dist/`).

## FRONT 2 — Seed sources & onboarding (§2.1-2.2)
"New Seed / Raw Seed / Vault File" segmented control — do all three exist and behave as
described (64-hex acceptance for Raw Seed, Qubic.NET.Wallet / .qubic-vault import)?
Passphrase min-8 claim? Identity/address copy flow? Verify against `src/popup/App.tsx`
onboarding + `src/lib/keystore/`.

## FRONT 3 — Checklist & fund-before-anchor (§2.3-2.4)
5-step checklist labels/order; "Send any Qu amount now or anchor first with 0 Qu" copy;
the 0-Qu-inclusion rule (zero-balance addresses never include) — verify the claim is
technically accurate per Qubic consensus behavior as encoded in the code/tests; Check
button; Show Deposit QR; "no minimum / 0 Qu floor" vs the dormant contract tier's
100,000,000 Qu claim (`constants.ts`).

## FRONT 4 — Timers & heir choice (§2.5)
Defaults and ranges: grace 28d (14-364), nudge 14d (7-84), challenge 14d (7-84) — verify
against the UI inputs + `timer-units.ts` + constants; unit selector (hours/days/months/
years) and epoch conversion display (1 ep = 7d); "Total silence ~2 months (8 epochs)"
arithmetic; "Hidden on-chain via K12 commit" claim; heir options (Create for me / paste
seed / paste address).

## FRONT 5 — Kit & fund-heir (§2.6-2.7)
Kit = AES-256-GCM sealed seed blob bound to on-chain commitment; "Kit Code = last 6 hex
chars"; bearer vs passphrase-locked modes; the fund-heir panel: default 10 Qu, editable,
guardrails (≤ balance, leave ≥1 Qu, pending-send settlement gate ~10 ticks) — verify each
against `handleFundHeir` in `VaultDashboardTab.tsx` (note: `4884c09` CHANGED this function —
check the CURRENT code, and check whether the doc matches it); "claim-initiate is signed by
your vault key" — verify in `offchain-state.ts`/`HeirClaimTab`; "Send to heir is NOT the
kit hand-off" — verify what the button actually does.

## FRONT 6 — Dashboard & heartbeats (§3)
Ring color thresholds (green >14d / amber ≤7d / crimson ≤72h) — verify against the badge
evaluation in `background.ts` + `offchain-state.ts` INCLUDING the intervals fix in
`4884c09` (doc should describe post-fix behavior); "Nudges 0/3" counter semantics; session
unlock semantics (chrome.storage.session, cleared on full browser exit); notification
triggers; Explorer link.

## FRONT 7 — Missed-heartbeat timeline (§4)
grace → nudge 1-3 → claim window → challenge → sweep; "any heartbeat before the claim
window completes pushes the whole schedule back" — verify against the state machine
(`offchain-state.ts` reconciliation); the tinkerer's heads-up (heartbeat pushes claim
window back) — accurate?

## FRONT 8 — Heir claim flows (§5)
Standalone tool (`QKeep_Heir_Claim_Tool.html`, file:// + CORS fallback claim) and
extension Heir Claim tab; kit load → K12 verification → Initiate Claim (0 Qu) → challenge
wait → Sweep (100%, 0% fee); veto/abort when principal heartbeats during challenge —
verify against `HeirClaimTab.tsx` + `offchain-state.ts` CLAIM_FINALIZE handling (note:
`4884c09` added digest binding + nonzero-Qu requirement — doc must match current code).

## FRONT 9 — Recovery (§6)
Re-import rediscovers vault from chain history; kit re-download seal persistence;
Rotate Beneficiary semantics; import-wipe isolation claims (balances/pending/monitor
wiped, kit seals preserved per-identity).

## FRONT 10 — Network settings (§7)
Endpoints (rpc.qubic.org / api.qubic.org / fallbacks), target tick offset +10 default,
Force Cold-Start Chain Rescan, identity chip, "lying endpoint can't forge balances"
claim (SchnorrQ verification — note `4884c09` tightened this: verify the doc's claim
matches the CURRENT verification behavior).

## FRONT 11 — Troubleshooting table (§8)
Every row: does the stated fix actually address real behavior? (anchor-not-included →
fund-first; reload-after-folder-edit; stale version card; icon cache; password prompt;
file:// CORS + python http.server fallback; stale balance → rescan; "already claimed"
edge.)

## FRONT 12 — FAQ (§9)
Costs (feeless anchors/heartbeats, sweep pays fees), theft model, minimum deposit,
Edge/Chrome parity, "~2 months" timeline arithmetic, heir anonymity (K12 commitment),
Rotate Beneficiary.

## FRONT 13 — Screenshot coherence
For each image reference: does the caption match the shot? Any shot showing PRE-FIX copy
that contradicts the current code (e.g. fund-heir panel text changed in `4884c09`)?
Any numbered-step/caption mismatch (the doc was edited twice tonight)? Shot 13's crop
vs the full-page shots — consistent styling?

## FRONT 14 — Missing coverage (the "could be missing something" front)
What would a first-time user need that the doc doesn't cover? Sweep the UI surface:
Audit tab, Pause/vacation flow (and the draft-commit-on-blur behavior from `4884c09`),
Show Deposit QR, notifications permission prompt, kit unlock passphrase choice UI,
Heir Claim tab's own states, settings wipe flow, badge meanings, the NUDGED/VETOED states,
RPC fallback configuration. List every real gap with a suggested section + the code
reference proving the feature exists.

## OUTPUT FORMAT (mandatory)

- Per finding: NUMBER, severity (blocker / major / minor / nit), doc location (§ + line),
  evidence (file:line or UI behavior), and the concrete fix text (what the doc should say).
- "CHECKED AND CLEAN" section: every front verified + how.
- Verdict: is `docs/HOWTO.md` accurate and complete enough to publish as-is? Blockers first.
- Write the full report to `CARBON_HOWTO_REVIEW.md` in the repo root; JSON response can be
  a short summary. Do not modify any other file.