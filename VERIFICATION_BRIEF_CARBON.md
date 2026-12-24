# VERIFICATION BRIEF — QKeep v0.1.2 pre-1.0 cross-check (carbon-high, falsify format)

FILTER NOTE: pure code + repository audit for a public MIT-licensed Qubic extension.
No wallet keys or seed phrases are needed for this audit; files under `test-artifacts/`
are gitignored local test records — inspect their NAMES only, not their contents.
Long hex strings anywhere in committed files are contract/tx identifiers or icon data.

You are the second auditor. The first pass (independent AI audit, Dec 24) produced 15
findings; 13 were verified-true and fixed in commit `a24f7c3`; 2 deferred as documented.
Everything below is a CONFIRMED conclusion with proof sketches — your job is to **find the
counterexample or confirm**. Where you agree, say so explicitly; absence-of-finding needs
proof too (a "checked and CLEAN" section listing every surface you verified and how).

Repo: current working directory (branch `main`, HEAD `3353fb0`). The same tree is published
at https://github.com/zuqka73/QKeep — you may fetch it (README render, release page, file
tree) to cross-check the public state against the local tree.

## CODE FRONTS

1. **Timer-unit math** (`src/lib/qkeep/timer-units.ts` + `src/__tests__/timer-units.test.ts`):
   1 epoch = 168h = 7d; month = 30d, year = 365d approximations. Verify every conversion,
   the clamp boundaries (including `Infinity` handling), and `unitBoundaryLabel` outputs for
   each unit at its boundary values. Counterexample hunt: any input where displayed duration
   and on-chain epoch count disagree, or where clamp maps a value to the wrong end.
2. **Seed-import identity wipe** (`src/popup/App.tsx` handleImportSeed + keystore storage):
   prefix-based removal of per-identity keys (`qkeep.offchain.*`, uxmeta, monitor state),
   sealed heir-kit preservation (per-identity namespaced, must not leak across seeds),
   sync-generation guard (stale in-flight sync cannot cross-write the new identity),
   activeTab/protocolStats/importSeedMode resets. Hunt: any key or React state that survives
   an import and could surface vault A's data under vault B.
3. **Fund-heir validation** (heir wizard): amount <= balance, leave >= 1 Qu for the 0-Qu
   anchor, in-flight ref + busyAction gate vs double-send, stale-error clearing. Hunt: a
   sequence that empties the vault or double-funds.
4. **QKP1 codec** (`src/lib/qkeep/offchain-anchor.ts` + codec tests): 20..84B payloads,
   inputType 20811 (0x514B), OP_HEARTBEAT = 64B, round-trip fidelity, malformed-input
   rejection. Hunt: any encodable byte sequence that decodes to different semantics.
5. **Off-chain state reconciliation** (`offchain-state.ts`): cold-start replay from chain
   history, 3-stage nudge derivation, grace/nudge/challenge epoch math, claim-window
   computation, principal-veto abort rules. Hunt: an on-chain history (gaps, duplicates,
   out-of-order, pending-then-included tx) that reconciles to the wrong state.
6. **Heir kit crypto** (`offchain-heir.ts`, `recovery-kit.ts`, `crypto/k12.ts`): AES-256-GCM
   wrap with AAD = commitHash32, bearer vs passphrase-argon2id modes, K12 112B preimage
   (domain tag QKEEP-HEIR-V1-01), golden-vector test parity. Hunt: kit that verifies
   against the wrong commitment, or claim path that skips the veto/claimOpen checks.
7. **Background monitor** (`src/extension/background.ts`): 15-min alarm sync, badge
   thresholds (green >14d / amber <=7d / crimson <=72h / NUDG / VETO), unexpected-drain
   ALRT. Hunt: a state where a real deadline risk renders with a stale/green badge.
8. **The 13 fixes in `a24f7c3`**: for each, confirm the fix is correct AND did not regress
   its surroundings (timer draft-string commit-on-blur, vacation/extend-grace clamp 1-26,
   handleFundHeir validation, import wipe + generation guard, contract-mode path rejection,
   wording/jargon changes, defaults hardened to off-chain). `git show a24f7c3` is the map.
9. **Build & version integrity**: `vite.config.ts` buildManifest reads package.json version
   (no hardcoded string anywhere); `scripts/gen-icons.mjs` BRAND_DIR = `brand/qkeep-generic`;
   dist manifest version must equal package.json. Hunt: any path where the shipped extension
   card version can disagree with the source version.

## REPOSITORY FRONTS (public state)

10. **Docs-vs-code truth audit**: every factual claim in README.md and docs/SECURITY.md —
    presets and defaults (mainnet off-chain default + enforced), endpoints, deposit floors
    (off-chain 0 Qu / contract 100,000,000 Qu), timer semantics (1 ep = 7d), permission
    justifications (storage/alarms/notifications/host_permissions vs manifest.config.ts),
    security-model table rows (Argon2id 32 MiB, AES-256-GCM, session unlock, K12 golden
    vector value), fund-before-anchor rule. Each claim: verified true / stale / wrong, with
    the code or manifest line that settles it.
11. **Public exposure scan**: no seed, private key, token, or passphrase in any COMMITTED
    file or anywhere in git history (`git log --all -p` scan for high-entropy 64-hex runs,
    `ghp_`, `-----BEGIN`, Qubic 55-char addresses in key positions). test-artifacts/ is
    gitignored — confirm it never entered history. Also scan the public GitHub tree
    (fetch it) for anything sensitive that differs from local assumptions.
12. **Repo hygiene**: the public tree carries internal working files (agy_verify_dec24.*,
    answer_r9.*, PROMPT_R9.md, IMPL_BRIEF.md, OFFCHAIN_BRIEF.md, RESUME_BRIEF.md,
    VERIFICATION_BRIEF.md). Classify: keep (genuine documentation like DIVERGENCES.md,
    OFFCHAIN_SPEC.md) vs remove-before-1.0 (internal audit noise). License/attribution
    consistency: LICENSE file vs README footer vs release notes (all "Eve/zuqka", MIT).
13. **Release integrity**: tag v0.1.2 vs package.json 0.1.2 vs release notes claims;
    the release zip asset (qkeep-extension-v0.1.2.zip) should contain manifest.json at
    root, the four generic icons, and QKeep_Heir_Claim_Tool.html — verify the documented
    install path (unzip -> load unpacked -> card shows 0.1.2) matches what the build emits.

## OUTPUT FORMAT (mandatory)

- Per finding: NUMBER, severity (blocker / major / minor / nit), file:line evidence,
  the counterexample or the confirmation, and the minimal fix.
- A "CHECKED AND CLEAN" section: every front above you verified, with the one-line proof
  of how (command run, file read, test observed).
- Final verdict: is v0.1.2 production-ready for public sideload? Blockers listed first.
- Write your full report to `CARBON_AUDIT_ANSWER.md` in the repo root; your JSON response
  can be a short summary. Do not modify any source file — audit only.