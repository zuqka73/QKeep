Completed QKeep extension v0.2 on-chain salt plumbing and UX flows across 7 milestone commits.

### Summary of Changes

1. **Codec** (`5744c23`) — [codec.ts](file:///home/zuqka/qkeep-extension/src/lib/qkeep/codec.ts)
   - Pinned `SIZEOF_CREATE_VAULT_INPUT = 496`, `SIZEOF_UPDATE_BENEFICIARY_INPUT = 488`, `SIZEOF_GET_HEIR_COMMITMENT_OUTPUT = 184` (matching `WireLayoutPins_V02SaltFields`).
   - Added required 32-byte `salt32` / `newSalt32` (all-zeros allowed, no `NULL_ID` check) at offset `32..63` and shifted subsequent fields +32 in `encodeCreateVaultInput` and `encodeUpdateBeneficiaryInput`.
   - Extended `DecodedHeirCommitment` and `decodeGetHeirCommitmentOutput` with `salt32`, `pendingSalt32`, `saltHex`, `pendingSaltHex`, `graceEpochs`, `nudgeEpochs`, and `challengeEpochs`, defaulting missing appended fields to zero when decoding 112-byte v0.1 responses.

2. **Recovery Kit** (`760ce12`) — [recovery-kit.ts](file:///home/zuqka/qkeep-extension/src/lib/qkeep/recovery-kit.ts)
   - Added optional `heirSeed?: string` (55-char lowercase `a-z`) and `source?: 'chain-redownload'` to `HeirRecoveryKitV1` (keeping `qkeep-heir-recovery-kit-v1`), passed through `buildHeirRecoveryKit` and `parseAndVerifyHeirRecoveryKit`.
   - Added `rebuildKitFromChainCommitment` to reconstruct a recovery kit from on-chain `DecodedHeirCommitment` state (salt, epochs, commit hash) with `source: 'chain-redownload'` and optional K12 commitment verification.

3. **Transactions & Session Unlock Cache** (`197f508`) — [transactions.ts](file:///home/zuqka/qkeep-extension/src/lib/qkeep/transactions.ts), [vault-keystore.ts](file:///home/zuqka/qkeep-extension/src/lib/keystore/vault-keystore.ts), [storage.ts](file:///home/zuqka/qkeep-extension/src/lib/keystore/storage.ts)
   - Forwarded `salt32` in `submitCreateVaultTx` and `newSalt32` in `submitUpdateBeneficiaryTx`.
   - Added memory-only `chrome.storage.session` caching (`sessionStorageAdapter`, `withUnlockedSeedOrSession`, `unlockAndCacheSessionSeed`, `clearCachedSessionSeed`) with documented security/UX tradeoff comments while leaving the existing Argon2id `withUnlockedSeed` flow untouched.

4. **RPC Client** (`f63dace`) — [client.ts](file:///home/zuqka/qkeep-extension/src/lib/rpc/client.ts)
   - Updated `getHeirCommitment` (fn 4, 184B default empty buffer) to accept either `string` identity or 32-byte `Uint8Array` public key while preserving `this.fetchImpl.bind(globalThis)`.

5. **UI Wizards, Setup Checklist, Chain Kit Re-download & Microcopy** (`4ad948b`) — [HeirWizard.tsx](file:///home/zuqka/qkeep-extension/src/popup/HeirWizard.tsx), [FundWizard.tsx](file:///home/zuqka/qkeep-extension/src/popup/FundWizard.tsx), [VaultDashboardTab.tsx](file:///home/zuqka/qkeep-extension/src/popup/VaultDashboardTab.tsx), [App.tsx](file:///home/zuqka/qkeep-extension/src/popup/App.tsx), [OnboardingView.tsx](file:///home/zuqka/qkeep-extension/src/popup/OnboardingView.tsx), [HeirClaimTab.tsx](file:///home/zuqka/qkeep-extension/src/popup/HeirClaimTab.tsx), [SettingsTab.tsx](file:///home/zuqka/qkeep-extension/src/popup/SettingsTab.tsx), [heir-wizard.ts](file:///home/zuqka/qkeep-extension/src/lib/qkeep/heir-wizard.ts), [setup-checklist.ts](file:///home/zuqka/qkeep-extension/src/lib/qkeep/setup-checklist.ts)
   - **Heir wizard**: 3 plain-language paths (*Create for me* recommended with seed warning, *Paste heir's seed*, *Paste address*), used for both `createVault` and `updateBeneficiary` with salt forwarding.
   - **Re-download heir kit**: queries `getHeirCommitment`, rebuilds kit via `rebuildKitFromChainCommitment`, and downloads JSON (available in both the top summary bar and Heir drawer).
   - **Fund wizard**: QR code (via `qrcode`), copy button, exchange guidance, 8s live balance polling, and pulsing CTA once `balance >= MIN_VAULT_DEPOSIT_QU`.
   - **Setup checklist**: 5-step first-run checklist collapsing to *"Setup complete — reminders on"* once an active vault exists.
   - **Session unlock**: header Lock button + session cache check across Vault, Claim, and Settings tabs; cleared on lock or keystore removal.
   - **Microcopy**: *"Going away? Pause the countdown"* (`extendGrace`), estimated human dates next to epochs (`formatEpochWithDate`), and *"Warning lights X/3"* tooltip on nudges.

6. **E2E Script** (`6273d29`) — [e2e-onchain.mjs](file:///home/zuqka/qkeep-extension/scripts/e2e-onchain.mjs)
   - Updated `createVaultInput` to the 496B v0.2 layout with a random 32-byte salt at offset 32.

7. **Tests** (`fccc023`) — [qkeep-codec-and-rpc.test.ts](file:///home/zuqka/qkeep-extension/src/__tests__/qkeep-codec-and-rpc.test.ts), [wizard-and-checklist.test.ts](file:///home/zuqka/qkeep-extension/src/__tests__/wizard-and-checklist.test.ts)
   - Updated codec/RPC tests for 496B/488B/184B layouts, salt round-trips, 112B legacy fallback, `getHeirCommitment`, `heirSeed` kit serialization, and chain kit rebuild.
   - Added unit tests for pure heir wizard helpers, setup checklist state transitions, epoch date formatting, and session unlock caching.
   - [k12-golden.test.ts](file:///home/zuqka/qkeep-extension/src/__tests__/k12-golden.test.ts) left untouched and green.

### Verification
- `npm test`: **29/29 passed** across 5 test files (all 21 existing + 8 new).
- `npm run typecheck`: **0 errors**.
- `npm run build`: **green** (`dist/popup.html`, `dist/manifest.json`, `dist/assets/background.js`, `dist/assets/popup.js`).

### Adaptation Notes
- `QKeepRpcClient.getHeirCommitment` already existed taking `principalIdentity: string`; widened its parameter to `string | Uint8Array` so both identity callers and raw 32-byte `principalPublicKey32` callers work seamlessly.
- Added non-secret per-principal `lastHeirAddress` local storage metadata ([heir-wizard.ts](file:///home/zuqka/qkeep-extension/src/lib/qkeep/heir-wizard.ts)) so *"Re-download heir kit"* can prefill and verify the heir address even while the vault is `ALIVE` (before `revealedBeneficiary` is populated on-chain), without ever storing any heir seed on disk.
