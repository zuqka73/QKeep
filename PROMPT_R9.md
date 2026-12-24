# R9 — QKeep extension v0.2: on-chain salt plumbing + dead-simple UX flows

You are working in the QKeep MV3 browser extension repo (current dir). TypeScript + React + Vite + vitest. Existing state: `npm test` 21/21 green, `npm run build` green. Commit per milestone with clear messages. Do NOT touch any repo outside this one.

## Background

The Qubic smart contract (QKeep, index 30) just gained v0.2 on-chain salt storage so a lost heir kit can be re-downloaded from chain state. Authoritative wire layouts below are PINNED by a passing C++ gtest (`WireLayoutPins_V02SaltFields` in ~/aio-qubic-dev-kit/core-lite/test/contract_qkeep.cpp — read it for ground truth; do not modify that repo).

### Authoritative struct layouts (C++ ground truth, verified)

**createVault_input — 496 bytes** (was 464):
- 0..31 beneficiaryCommitHash (32B)
- 32..63 **salt32 (32B, NEW)**
- 64..65 graceEpochs (u16 LE)
- 66..67 nudgeEpochs (u16 LE)
- 68..69 challengeEpochs (u16 LE)
- 70 notifyFlags (u8)
- 71 primaryCipherLen (u8)
- 72 backupCipherLen (u8)
- 73 [1B alignment pad = 0]
- 74..75 relayerKeyEpoch (u16 LE)
- 76..283 primaryEncryptedContact (208B)
- 284..491 backupEncryptedContact (208B)
- 492..495 [4B tail pad = 0]

**updateBeneficiary_input — 488 bytes** (was 456):
- 0..31 newBeneficiaryCommitHash (32B)
- 32..63 **newSalt32 (32B, NEW)**
- 64 updateContactBlobs (1B bool)
- 65 notifyFlags (u8)
- 66 primaryCipherLen (u8)
- 67 backupCipherLen (u8)
- 68..69 relayerKeyEpoch (u16 LE)
- 70..277 primaryEncryptedContact (208B)
- 278..485 backupEncryptedContact (208B)
- 486..487 [2B tail pad = 0]

**getHeirCommitment_output — 184 bytes** (was 112). Existing fields unchanged: found@0, state@1, activeBeneficiaryCommitHash@8..40, pendingBeneficiaryCommitHash@40..72, pendingBeneficiaryActivationEpoch@72..74, revealedBeneficiary@80..112. NEW appended fields:
- 112..143 salt32 (32B)
- 144..175 pendingSalt32 (32B)
- 176..177 graceEpochs (u16 LE)
- 178..179 nudgeEpochs (u16 LE)
- 180..181 challengeEpochs (u16 LE)
- 182..183 [pad]

## Tasks

### 1. Codec — src/lib/qkeep/codec.ts
- Update `SIZEOF_CREATE_VAULT_INPUT` 464→496, `SIZEOF_UPDATE_BENEFICIARY_INPUT` 456→488, `SIZEOF_GET_HEIR_COMMITMENT_OUTPUT` 112→184.
- `CreateVaultInputParams` += `salt32: Uint8Array` (required; exactly 32 bytes; zeros allowed — do NOT apply the NULL_ID check to salt).
- `UpdateBeneficiaryInputParams` += `newSalt32: Uint8Array` (same rules).
- Rework `encodeCreateVaultInput` / `encodeUpdateBeneficiaryInput` to the new offsets above (everything after the hash/salt shifts +32; update the doc comments' offset tables too).
- `DecodedHeirCommitment` += `salt32`, `pendingSalt32` (Uint8Array), `saltHex`, `pendingSaltHex` (strings), `graceEpochs`, `nudgeEpochs`, `challengeEpochs` (numbers). Update `decodeGetHeirCommitmentOutput` to read the new fields (guard: old-length inputs still decode core fields; new fields default to zeros when bytes are missing — chain nodes may lag).

### 2. Recovery kit — src/lib/qkeep/recovery-kit.ts
- `HeirRecoveryKitV1` += optional `heirSeed?: string` (55-char lowercase a-z seed, PLAINTEXT v1 — file IS the heir account). Schema string stays `qkeep-heir-recovery-kit-v1` (additive).
- `BuildRecoveryKitParams` += optional `heirSeed`; `buildHeirRecoveryKit` includes it when present.
- `parseAndVerifyHeirRecoveryKit`: accept + pass through optional `heirSeed`.
- NEW `rebuildKitFromChainCommitment(params)`: reconstruct a kit JSON from a `DecodedHeirCommitment` — inputs: commitment, contractIndex, networkLabel, principalIdentity, beneficiaryIdentity (from revealed or caller-known), optional heirSeed. Uses chain salt + chain epochs + chain commit hash; sets a `source: 'chain-redownload'` marker field (optional) so heirs know it was rebuilt.

### 3. Transactions — src/lib/qkeep/transactions.ts
- `submitCreateVaultTx` params += `salt32: Uint8Array` → forward to `encodeCreateVaultInput`.
- `submitUpdateBeneficiaryTx` params += `newSalt32: Uint8Array` → forward.

### 4. RPC client — src/lib/rpc/client.ts (and wherever queries live)
- Ensure a `getHeirCommitment(principalPublicKey32)` method exists (query function id 4, input 32B principal, output 184B decoded via the updated decoder). Follow the existing query-method pattern exactly (including the fetch-receiver bind fix pattern already in the file — never regress `this.fetchImpl`).

### 5. UI — heir wizard + fund wizard + checklist + session unlock
- **Heir wizard** (src/popup/VaultDashboardTab.tsx heir section, or a new component): three explicit paths, plain-language:
  1. **"Create one for me" (recommended)** — generate a fresh 55-char seed (reuse the existing seed generator from onboarding), derive its Qubic identity/address with the existing key derivation, show seed + address with a "write this down / this file IS the heir's account" warning, build kit with `heirSeed` embedded.
  2. **"Paste heir's seed"** — derive address from pasted seed, show for confirmation, kit embeds it.
  3. **"Paste heir's address"** — validate 60-char checksummed identity, random salt, kit WITHOUT seed (heir proves ownership by signing at claim).
  - All paths: kit download + confirmation-code entry flow stays as-is; `createVault` submission now also passes the kit's `salt32`; heir rotation (`updateBeneficiary`) passes the NEW kit's salt.
- **"Re-download heir kit" button** (vault dashboard, heir section): calls getHeirCommitment → `rebuildKitFromChainCommitment` → downloads JSON. Tooltip: works even if the original kit file is lost (salt lives on-chain now).
- **Fund wizard** (pre-creation and top-up): show the principal's Qubic identity address + QR code + copy button; "Any exchange that supports Qubic (QU) withdrawals works"; live balance polling using the existing balance read; when balance ≥ MIN_VAULT_DEPOSIT_QU, highlight/pulse the deposit action; deposit amount input + one-click deposit via existing `submitDepositTx`. QR: add a small dependency (`qrcode` npm pkg rendering to data-URL) or hand-rolled SVG — keep bundle lean.
- **Setup checklist** (first-run experience replacing the flat button grid when vault is not yet created): steps ① Password set ✓ ② Fund your vault (address+QR, balance watcher) ③ Lock your deposit (createVault with heir) ④ Heir kit saved (download confirmation) ⑤ Done — reminders on. Derive state from storage + chain vault query. Once vault exists, collapse to the existing dashboard with a "Setup complete" summary line.
- **Session unlock persistence**: cache the decrypted seed in `chrome.storage.session` (memory-only while the browser runs; never on disk) after a successful passphrase unlock; `requirePassphrase` paths check the cache first, fall back to the passphrase prompt, then re-cache. Clear cache on explicit lock/logout. Add a code comment documenting the tradeoff. Keep the existing Argon2id keystore flow untouched otherwise.
- **Plain-language microcopy pass** (light touch, keep existing labels recognizable): Vacation Mode → "Going away? Pause the countdown"; show human dates next to epochs where a date helper exists or is trivial to add from network epoch duration; nudge counter → "warning lights 0/3" style tooltip. Do not rename procedures/keys.

### 6. Scripts — scripts/e2e-onchain.mjs
- The createVault input builder there must match the new 496B layout (salt32 at offset 32; grace/nudge/challenge shift +32; contacts shift +32). Add a random 32B salt. Keep the script's status/fire flows working against the local chain.

### 7. Tests — src/__tests__/
- Update `qkeep-codec-and-rpc.test.ts`: size pins (496/488/184), salt field round-trips for both encoders, decoder new-field tests (incl. short-input default behavior), kit rebuild-from-chain test, heirSeed kit parse/serialize test.
- `k12-golden.test.ts` must stay untouched and green (preimage unchanged).
- Add unit tests for pure wizard helpers (seed→address derivation for generated heir, address validation for paste path) and the checklist state machine if you extract it as a pure function.
- Acceptance: `npm test` fully green (all previous 21 + new), `npm run build` green, no TypeScript errors.

## Ground-truth references (read-only)
- Contract: ~/aio-qubic-dev-kit/core-lite/src/contracts/QKeep.h (v0.2 — salt32 fields, getHeirCommitment output)
- Layout pins: ~/aio-qubic-dev-kit/core-lite/test/contract_qkeep.cpp → WireLayoutPins_V02SaltFields
- Mirror: ~/qkeep/QKeep.h + ~/qkeep/tests/contract_qkeep.cpp

## Working style
- Commit per milestone (codec / kit / tx / rpc / ui / scripts / tests).
- Run `npm test` and `npm run build` yourself before finishing; report final counts.
- Keep the existing code style (named exports, explicit types, no `any`).
- If something in the brief contradicts the actual code, the code wins — adapt and note the deviation in your final summary.