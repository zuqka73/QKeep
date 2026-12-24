# Resume — quota reset happened, CONTINUE the implementation brief

Quota reset occurred. Continue IMPL_BRIEF.md (same conversation, same repo) from the
current state. DO NOT re-scaffold what already exists.

## State as of pause (verified by Eve after the 429)

- M1 committed `9b2c405`: QKP1 anchor binary codec + deterministic state reconciler +
  unit tests — GREEN
- M2 committed `8c789c9`: mainnet-offchain preset + Query V1 archive client + dual
  VaultView providers — GREEN
- M3 committed `926b84f`: anchor/claim transactions + AES-GCM/Argon2id kit wrapping +
  veto guards — GREEN
- Gate state verified on the M1-M3 tree: `npx vitest run` = 9 suites / 45 passed +
  1 skipped; `npx tsc --noEmit` = clean
- M4 PARTIALLY IN WORKING TREE (uncommitted): src/extension/background.ts,
  src/popup/App.tsx, FundWizard.tsx, HeirClaimTab.tsx, HeirWizard.tsx,
  OnboardingView.tsx, manifest.config.ts modified

## Resume procedure

1. Run the gates on the current tree (`npm test`, `npm run typecheck`, `npm run build`)
   to assess where M4 left off. Fix anything broken before continuing.
2. COMPLETE M4 (extension surfaces per spec) and commit.
3. M5: standalone heir tool (`heir.html` Vite target -> single-file
   QKeep_Heir_Claim_Tool.html) + commit.
4. M6: docs (README off-chain section, DIVERGENCES.md entry) + commit.
5. Final gates per IMPL_BRIEF.md + the full report format (per-milestone commit list,
   final gate output, deviations, mainnet click-path for Sazan).
