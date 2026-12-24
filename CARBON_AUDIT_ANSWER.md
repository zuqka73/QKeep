# QKeep v0.1.2 Pre-1.0 Cross-Check Audit Report (`carbon-high`, Falsify Format)

- **Repository:** `/home/zuqka/qkeep-extension` (`https://github.com/zuqka73/QKeep`)
- **Branch / HEAD:** `main` @ `3353fb0c6a76ac364dc0b77eeb0245f1c880a5be`
- **Release Tag:** `v0.1.2` @ `eb294ff8999d57d514e881d593e2aedbd9fbc5d0`
- **Release Asset SHA-256:** `cbf3edffc4a3b67877cb4a726638cd46616ddb0079e7da4ef17c8b16cbdd37a0` (`qkeep-extension-v0.1.2.zip`, `305,790` bytes — verified byte-identical between local workspace and GitHub Release `v0.1.2`)
- **Audit Mode:** Read-only code, git-history, live-RPC, and public-GitHub falsification audit (zero source files modified)

---

## FINAL VERDICT — Is `v0.1.2` Production-Ready for Public Sideload?

**Verdict: CONDITIONALLY READY FOR PUBLIC SIDELOAD (`0` blockers; `5` major, `7` minor, `1` nit to resolve in `v0.1.3` / before `v1.0` or Chrome Web Store submission).**

- **Blockers (`0`):** None. Under the default and enforced `MAINNET_OFFCHAIN_PRESET` (`https://rpc.qubic.org`), keystore encryption (Argon2id 32 MiB + AES-256-GCM + AAD), FourQ SchnorrQ transaction signing, KangarooTwelve `QKEEP-HEIR-V1-01` 112-byte commitments (`2E5BC343...D4C26D7E`), `QKP1` binary encoding/decoding (`20..84B`), AES-256-GCM heir-kit wrapping (`AAD = commitHash32`), two-step claim + pre-flight veto abort, strict MV3 `'self'` script CSP, and the sideload install path (`unzip qkeep-extension-v0.1.2.zip` → `Load unpacked` → card displays `0.1.2` with generic icons and `QKeep_Heir_Claim_Tool.html` at root) all work as specified and cannot cause unauthorized custody loss.
- **Why `v0.1.3` is recommended before `1.0`:** Falsification uncovered **5 major findings**:
  1. **Finding #1 (`major`, Front 11):** A real mainnet-funded Qubic seed (`xdcfinoy...` / `GOMLQU...`, currently holding `96,600 Qu` on live mainnet) is hardcoded in 6 committed test/script files and public git history (excluded from `dist/`, so sideload users are unaffected, but violates the public-repo zero-seed rule).
  2. **Finding #2 (`major`, Fronts 5 & 10):** `OffchainVaultViewProvider` accepts archived protocol transactions with missing, empty, or wrong-length `signature` fields as `signatureVerified: true`, allowing a malicious/custom/MITM'd RPC endpoint to forge anchors (e.g., fake principal veto blocking an heir claim) by omitting `signature`.
  3. **Finding #3 (`major`, Front 7):** The background monitor's unexpected-drain `ALRT` badge **self-clears back to a healthy GREEN badge** (`21d`) on the very next 15-minute alarm poll (or immediately on popup open via `QKEEP_SYNC_NOW`), and misses any drain leaving `>= 1 Qu` dust.
  4. **Finding #4 (`major`, Front 7):** On real Qubic mainnet epoch tick cadences (proven against live `rpc.qubic.org` Epochs 240–241: `331,593` and `343,662` ticks/epoch), the `<= 72h` crimson badge and urgent notification **never fire**, staying amber (`4d`) right up to grace expiry because fetched `intervals` are not passed to `computeIntraEpochRemainingHours` (which falls back to `604,800` ticks/epoch).
  5. **Finding #5 (`major`, Front 3):** `handleFundHeir` still permits **double-funding and emptying the vault to `0 Qu`** within Qubic's `+10`-tick execution window (and skips balance validation when `walletBalanceQu === null`).

---

## FINDINGS (Falsification Counterexamples & Discrepancies)

### Finding 1 — `[major]` (Front 11: Public Exposure Scan)
**Live-funded Qubic mainnet seed (`GOMLQU...`, currently holding `96,600 Qu`) hardcoded in 6 committed files and public GitHub history**

- **Evidence:**
  - `scripts/gen-demo-keystore.ts:20-21` (`seedInput: 'xdcfinoyaftbztxgqdkhieiegcisbkgmpwtlwlmldhtvymjlttixiqk'`, `passphrase: 'qkeep-demo-2026'`)
  - `src/__tests__/offchain-live-anchor.test.ts:19` (`TEST_VAULT_SEED = 'xdcfinoy...'`)
  - `src/__tests__/offchain-live-claim-e2e.test.ts:27` (`FUNDED_VAULT_SEED = 'xdcfinoy...'`)
  - `src/__tests__/offchain-live-heir.test.ts:29` (`FUNDED_VAULT_SEED = 'xdcfinoy...'`)
  - `src/__tests__/offchain-sweep-back.test.ts:15` (`VAULT_SEED = 'xdcfinoy...'`)
  - `src/__tests__/offchain-zerobal-experiment.test.ts:11` (`VAULT_SEED = 'xdcfinoy...'`)
- **Counterexample / Proof:**
  Querying live mainnet `GET https://rpc.qubic.org/live/v1/balances/GOMLQUAXTBIGOGWIBZLOCDSPEEIDVMSEHUJCUGTMFGTJXZLULUYBYDVDCFNH` returns:
  `{"balance":{"id":"GOMLQUAXTBIGOGWIBZLOCDSPEEIDVMSEHUJCUGTMFGTJXZLULUYBYDVDCFNH","balance":"96600","validForTick":94513242,"incomingAmount":"1100000","outgoingAmount":"1003400","numberOfIncomingTransfers":8,"numberOfOutgoingTransfers":16}}`.
  Although comments label this a throwaway test float (~$0.0001 in Qu) and Vite excludes `scripts/` and `src/__tests__/` from `dist/`, a live funded mainnet private seed is committed in plaintext to `https://github.com/zuqka73/QKeep` (present in git history since `a271388`), allowing any reader to drain the E2E float or pollute `GOMLQU...` history and tripping secret-scanning audits.
- **Minimal fix:**
  Sweep the remaining `96,600 Qu` out of `GOMLQU...`, treat `xdcfinoy...` as permanently burned, remove `scripts/gen-demo-keystore.ts`, and read `process.env.QKEEP_TEST_VAULT_SEED` in the opt-in `QKEEP_LIVE_*` tests (skipping when unset).

---

### Finding 2 — `[major]` (Fronts 5 & 10: Off-Chain Reconciliation / SchnorrQ Audit Bypass)
**`OffchainVaultViewProvider` accepts omitted or malformed-length RPC signatures as `signatureVerified: true`, defeating the documented SchnorrQ RPC-forgery defense**

- **Evidence:**
  - `src/lib/qkeep/offchain-anchor.ts:512-531` (`decodeRpcSignature64` returns `null` when `rawSignature` is empty, invalid Base64, or decodes to `!== 64` bytes; `verifyArchivedTxSignature` returns `null` when `!record.signature64`)
  - `src/lib/qkeep/vault-provider.ts:388-391, 421` (`const sigOk = verifyArchivedTxSignature(tx); if (sigOk === false) return null; ... signatureVerified: true`)
  - `src/popup/HeirClaimTab.tsx:338-341` (renders `"SchnorrQ Anchor Audit: Verified Signed History"`)
  - `docs/SECURITY.md:65-67` (claims *"a malicious RPC endpoint can lie about history (SchnorrQ verification of tx signatures limits forgery to omission/reordering, not balance theft)"*)
- **Counterexample:**
  A malicious custom/fallback RPC endpoint (or MITM on an `http://*` custom node allowed by `manifest.config.ts:34`) returns a fabricated `OP_HEARTBEAT` (forging a principal veto during the challenge window so `submitOffchainFinalizeClaimTx` aborts at `offchain-heir.ts:635`), or a fabricated `OP_CANCEL_WITHDRAW` (forcing `VaultState.VETOED_RESET` so `background.ts` stops deadline/drain monitoring), with `"signature": null`, `""`, or `"AAAA"` (3 bytes).
  1. `decodeRpcSignature64("AAAA")` checks `decoded.byteLength === 64 ? decoded : null` (`offchain-anchor.ts:520`) → returns `null`.
  2. `verifyArchivedTxSignature(tx)` sees `!record.signature64` (`offchain-anchor.ts:529`) → returns `null`.
  3. `vault-provider.ts:389` only rejects `sigOk === false` (`null` passes) and hardcodes `signatureVerified: true` at `vault-provider.ts:421`.
  4. `reconcileOffchainVaultState` folds the unsigned forged anchor, and `HeirClaimTab.tsx:340` displays `"SchnorrQ Anchor Audit: Verified Signed History"`.
- **Minimal fix:**
  1. In `decodeRpcSignature64` (`offchain-anchor.ts:512-523`), return a non-empty invalid sentinel (e.g., `new Uint8Array(1)`) whenever `trimmed.length > 0` fails hex/base64 decoding or `decoded.byteLength !== 64`, so `verifyArchivedTxSignature` returns `false`.
  2. In `vault-provider.ts:389`, require `sigOk === true` on all Query V1 REST endpoints (`!endpointUsed.endsWith('/qubic')`), allowing `sigOk === null` at most on localhost Bob JSON-RPC devnet nodes (`isLocalhostEndpoint`), and set `signatureVerified: sigOk === true`.

---

### Finding 3 — `[major]` (Front 7: Background Monitor — `ALRT` Self-Clears to Green + Dust Bypass)
**Unexpected balance-drain `ALRT` overwrites its own baseline with `0` on detection — reverting the badge to healthy GREEN (`21d`) on the next poll — and ignores drains that leave `>= 1 Qu`**

- **Evidence:**
  - `src/extension/background.ts:127-160` (`pollVaultAndSyncBadge`)
  - `src/popup/App.tsx:89-91` (dispatches `QKEEP_SYNC_NOW` on every popup refresh/open)
  - `src/__tests__/offchain-background-monitor.test.ts:126-141` (test stops after 2 polls and never asserts poll #3)
- **Counterexample:**
  1. **Self-clearing to green after 1 poll:** Vault is `ALIVE` (`21d` remaining → green `#10b981`) with `500,000,000 Qu`. An attacker holding an unwrapped bearer kit sweeps all `500,000,000 Qu` (`walletBalanceQu = 0n`).
     - Alarm Poll #1 (`t = +15m`): reads `prevQu = 500,000,000n`, **immediately overwrites `qkeep.monitor.lastBalance.v1.<id>` with `balanceQuString: "0"` at `background.ts:134`**, and sets badge `ALRT` (crimson).
     - Alarm Poll #2 (`t = +30m`, while user is away from desk — OR immediately when the user opens the popup and `App.tsx:90` sends `QKEEP_SYNC_NOW`): reads `prevQu = 0n`. `prevQu > 0n && walletBalanceQu === 0n` (`background.ts:142-143`) is now **`false`**, so `pollVaultAndSyncBadge` paints **healthy GREEN `21d` (`#10b981`)** over an empty, drained vault.
  2. **`1 Qu` dust bypass:** `background.ts:143` requires `walletBalanceQu === 0n`. If the attacker drains `499,999,999 Qu` and leaves `1 Qu` behind (`walletBalanceQu === 1n`), `ALRT` **never triggers even once** and the badge stays healthy green `21d`.
- **Minimal fix:**
  Store `{ highWaterQuString, drainLatchedForNonce: string | null }` in `StoredBalanceRecordV1`: latch `ALRT` whenever `walletBalanceQu === 0n && prevQu > 0n` (or when `walletBalanceQu < prevQu` without a principal-signed outgoing tx / cancellation), keep `drainLatchedForNonce` active across subsequent polls until `vault.vaultNonce` changes, `vault.state` leaves `ALIVE`/`NUDGING`, or `walletBalanceQu` is refunded.

---

### Finding 4 — `[major]` (Front 7: Background Monitor — `<= 72h` Crimson Threshold Skipped on Mainnet)
**`<= 72h` crimson badge and urgent desktop notification never fire on real Qubic mainnet epoch lengths because fetched `intervals` are omitted from `computeIntraEpochRemainingHours`**

- **Evidence:**
  - `src/lib/qkeep/vault-provider.ts:32-40, 368, 540-548` (`intervals` fetched at `L368` but omitted from `VaultViewSnapshot`)
  - `src/extension/background.ts:109-118` (calls `computeIntraEpochRemainingHours` without `intervals`)
  - `src/popup/VaultDashboardTab.tsx:214-222` (calls `computeIntraEpochRemainingHours` without `intervals`)
  - `src/lib/qkeep/offchain-state.ts:21, 116-153` (`DEFAULT_TICKS_PER_EPOCH_ESTIMATE = 604_800` when `intervals = []`)
  - `src/lib/monitor/deadline.ts:137-170` (`<= 72h` crimson vs `<= 168h` amber)
- **Counterexample (verified against live `https://rpc.qubic.org/query/v1/getProcessedTickIntervals`):**
  Live Qubic mainnet recent completed epochs span:
  - Epoch `240`: `firstTick = 91,910,000`, `lastTick = 92,241,592` → **`331,593` ticks**
  - Epoch `241`: `firstTick = 92,260,000`, `lastTick = 92,603,661` → **`343,662` ticks**
  - Epoch `242`: `477,813` ticks; Epoch `243`: `491,805` ticks; Epoch `244`: `538,528` ticks.
  In the final epoch before grace expiry (`effectiveGraceDeadlineEpoch - currentEpoch === 1`), at the **final tick** `331,592` of an Epoch-240-cadence epoch (seconds before grace expires):
  - Because `intervals` is omitted, `avgTicksPerEpoch` defaults to `604,800` (`offchain-state.ts:145`).
  - `fraction = 331,592 / 604,800 = 0.54827`.
  - `remainingHoursEstimate = (1 - 0.54827) * 168 = 75.89h > 72h`.
  Both `background.ts` and `VaultDashboardTab.tsx` stay in the **`warning` (amber `4d`)** branch (`deadline.ts:155`) for the entire final epoch and jump directly to `STATE_NUDGING`, **completely skipping the `<= 72h` crimson badge and `critical-72h` urgent desktop notification**.
- **Minimal fix:**
  Expose `intervals?: ProcessedTickInterval[]` on `VaultViewSnapshot` (`vault-provider.ts:32-40, 540`) and pass `intervals: viewSnap.intervals` (and `intervals` in `App.tsx`/`VaultDashboardTab.tsx`) to `computeIntraEpochRemainingHours`.

---

### Finding 5 — `[major]` (Front 3: Fund-Heir Validation — Double-Fund & Vault-Emptying Sequence)
**`handleFundHeir` still allows double-funding and emptying the vault to `0 Qu` across Qubic's `+10`-tick inclusion delay (and when `walletBalanceQu === null`)**

- **Evidence:**
  - `src/popup/VaultDashboardTab.tsx:346-393, 1519-1526`
  - `src/lib/qkeep/transactions.ts:40-49, 187-218` (`tickOffset = 10` on `MAINNET_OFFCHAIN_PRESET`)
- **Counterexample:**
  1. **Double-fund + vault drain within the `+10`-tick window:** Vault holds `20 Qu` (`walletBalanceQu === 20n`), default `heirFundingAmount` is `'10'`.
     - Click #1: `10n < 20n` passes (`L358-367`). `submitHeirFundingTx` broadcasts a `10 Qu` transfer scheduled for `targetTick = currentTick + 10` (~10–20s later).
     - `VaultDashboardTab.tsx:386` immediately calls `await onRefresh()`, querying `/live/v1/balances/{id}` **at `currentTick` before `targetTick` executes**, so `walletBalanceQu` remains **`20n`**.
     - `finally` (`L389-391`) immediately resets `fundHeirInFlight.current = false` and `setBusyAction(null)` (~300 ms after Click #1). The `"Send to heir"` button re-enables while the header still displays `20 Qu`.
     - Click #2 (1–2s later): `10n < 20n` passes again and broadcasts a second `10 Qu` transfer for `currentTick + 11`.
     - Once ticks `+10` and `+11` execute, **`20 Qu` has been sent (double-funded) and the vault balance is `0 Qu` (emptied)**, causing step `2. Sign & Anchor Vault (0 Qu, Feeless)` to silently fail on-chain inclusion.
  2. **`walletBalanceQu === null` bypass:** `VaultDashboardTab.tsx:358` guards balance checks with `if (walletBalanceQu !== null)`. If the initial RPC balance fetch failed/timed out (`walletBalanceQu === null`) on a `10 Qu` vault and connectivity recovers when clicking `Send to heir` (`10 Qu`), validation is bypassed and empties the vault to `0 Qu`.
- **Minimal fix:**
  Require `walletBalanceQu !== null` (`setError('Refresh balance before funding heir.')`), deduct `pendingHeirFundedQu` (accumulated per identity/tick window until reflected in `walletBalanceQu`) when checking `amount + pendingHeirFundedQu >= walletBalanceQu`, disable repeat sends for the same `pendingKit.beneficiaryIdentity` once funded (or require explicit "Send again"), and clear `setInfoNotice(null)` on early validation errors (`L351-367`).

---

### Finding 6 — `[minor]` (Front 1: Timer-Unit Math — `+Infinity` Wrong-End Clamp & `month` Boundary Mismatches)
**`clampEpochs(+Infinity)` maps to `min` (reachable via `<input>` float overflow `"1e308"` → `2` epochs), and `month` integer rounding causes 7/51 Grace epoch counts (`50, 51, 52` → `"12"`) to disagree or fail round-trip**

- **Evidence:**
  - `src/lib/qkeep/timer-units.ts:9-31`
  - `src/__tests__/timer-units.test.ts:48-52` (`expect(clampEpochs(Infinity, 1, 12)).toBe(1)`)
  - `src/popup/VaultDashboardTab.tsx:1441-1453`
- **Counterexamples:**
  1. **`clampEpochs` maps `+Infinity` / large inputs to `min` instead of `max`:**
     `clampEpochs` (`timer-units.ts:17`) executes `if (!Number.isFinite(value)) return min`, mapping `+Infinity` to the **lower** bound (`min`). From the UI `<input type="number">`, typing `"1e308"` with unit `year` (or `month`) yields `raw = parseFloat("1e308") = 1e308` (`Number.isFinite(raw) === true` at `VaultDashboardTab.tsx:1446`), then `raw * UNIT_TO_EPOCHS['year']` (`1e308 * 365 / 7`) overflows IEEE-754 double to `+Infinity`, and `clampEpochs(Infinity, 2, 52)` snaps a massive input down to **`2` epochs (14 days)** instead of `52` epochs! (Typing `"1e309"` gives `raw = Infinity`, fails `Number.isFinite(raw)`, and silently reverts instead of clamping to `52`.)
  2. **`month` boundary and round-trip disagreement (`v >= 10` integer rounding):**
     `unitBoundaryLabel('month', 52)` advertises max Grace as **`12 months`** (`52 / (30/7) = 12.133 → 12`). Entering **`12`** in `months` commits `clampEpochs(12 * 30 / 7, 2, 52) = Math.round(51.4286) = 51` epochs (`357d`), making `52` epochs (`364d`) unreachable via its advertised maximum label. Across Grace `2..52`, **7 epoch values fail display→clamp round-trip** in `month`: `44→10→43`, `45→11→47`, `46→11→47`, `48→11→47`, `49→11→47`, `50→12→51`, `52→12→51` (three distinct on-chain durations — `50, 51, 52` epochs / `350d..364d` — all display `12`).
- **Minimal fix:**
  1. In `clampEpochs`: `if (Number.isNaN(value) || value === -Infinity) return min; if (value === Infinity) return max;` and change `VaultDashboardTab.tsx:1446` from `if (Number.isFinite(raw))` to `if (!Number.isNaN(raw))`.
  2. In `epochsToUnitValue` and `unitBoundaryLabel`: change `if (v >= 10)` to `if (v >= 100)` (verified via exhaustive Node check: `0` round-trip mismatches across all `1..52` epochs for `hour`, `day`, `month`, and `year`).

---

### Finding 7 — `[minor]` (Fronts 7, 8 & 10: Unapplied `a24f7c3` Heir-Funding Copy Fix & 0-Balance Optimistic Green Badge)
**`a24f7c3` never applied its claimed heir-funding copy fix, and the setup flow still invites `0-Qu` vault anchoring (which paints a false-positive GREEN `28d` badge for 15 minutes before silently dropping)**

- **Evidence:**
  - Commit `a24f7c3` message vs diff (`git show a24f7c3 -- src/popup/VaultDashboardTab.tsx src/lib/qkeep/transactions.ts`)
  - `src/popup/VaultDashboardTab.tsx:408-455, 888-891, 1506-1508`
  - `src/lib/qkeep/transactions.ts:183-186`
  - `src/popup/FundWizard.tsx:222` & `src/lib/qkeep/setup-checklist.ts:61`
  - `src/lib/qkeep/vault-provider.ts:453-487`
- **Counterexample / Confirmation:**
  1. Commit `a24f7c3`'s commit log explicitly claims: *"heir-funding copy corrected: initiate is signed by the vault key, so the heir top-up is optional activation dust, not a claim prerequisite"*. Inspection of `git show a24f7c3` confirms **zero lines of that copy were modified**: `VaultDashboardTab.tsx:1506-1508` still states *"The heir needs a small balance to broadcast the 0-Qu claim-initiate anchor later — zero-balance identities cannot get it included on-chain"* (factually false: `submitOffchainInitiateClaimTx` at `offchain-heir.ts:563-576` signs with the **vault key**, not the heir key).
  2. Conversely, `FundWizard.tsx:222` (*"Anchor First (0 Qu) or Fund Anytime"*), `setup-checklist.ts:61`, and `handleCreateVault` (`VaultDashboardTab.tsx:408`, which has no `walletBalanceQu > 0n` guard) still invite anchoring an unfunded `0 Qu` vault — contradicting `README.md:128-130`. When a user anchors at `0 Qu`, `rpc.qubic.org` accepts the broadcast HTTP 200, `recordPendingOffchainTx` records an optimistic event, and `VaultDashboardTab` + `background.ts` render **"Setup complete — reminders on"** and a **healthy GREEN `28d` badge** until `archiverProcessedTick > targetTick` rolls the unincluded tx back to `NO VAULT` on the next alarm cycle (also: if `/query/v1` fails with `archiveQueryFailed = true`, `vault-provider.ts:453` never expires optimistic pending txs even when `currentTick >> p.targetTick`).
- **Minimal fix:**
  Update `VaultDashboardTab.tsx:1506-1508` and `transactions.ts:183-186` to describe heir funding as optional activation dust; require `walletBalanceQu !== null && walletBalanceQu > 0n` in `handleCreateVault` (updating `FundWizard.tsx:222` / `setup-checklist.ts:61` to match `README.md:128-130`); and avoid painting a healthy green toolbar badge while `vault.provenance.anchorStatus === 'pending-confirmation'`.

---

### Finding 8 — `[minor]` (Fronts 6 & 8: `HeirClaimTab` Contract-Kit Rejection Incomplete / Stale `targetVault` Leak)
**`HeirClaimTab` early-return for `"vaultMode": "contract"` kits fails to clear `targetVault` and still renders the contract-mode card (`SC #30` pill, passphrase field, claim buttons)**

- **Evidence:**
  - `src/popup/HeirClaimTab.tsx:55-82, 206-230, 287, 409-446`
- **Counterexample:**
  1. Loading or pasting a kit with `"vaultMode": "contract"` populates `kitText`, so `parsedKit` (`L55-62`) is non-null and `isOffchainKit` (`L67`: `return SHOW_SC_CUSTODY_MODE`) is `false`. Although `inspectTargetVault` sets `error` and returns at `L77-81`, `{parsedKit && (...)}` (`L287`) still renders the full contract claim UI (`SC #30` badge at `L229`, contract passphrase input at `L412`, and contract claim buttons at `L425-445`).
  2. Because `L77-81` returns **without** calling `setTargetVault(null); setOffchainReport(null)`, if the user previously inspected an off-chain vault sharing the same `commitHashHex`, `targetVault` survives in React state, `commitMatchesOnChain` (`L207`) becomes `true`, and `1. Initiate Claim` / `2. Finalize Payout` **become clickable**, invoking `submitInitiateClaimTx` / `submitFinalizeClaimTx` while `SHOW_SC_CUSTODY_MODE === false`.
- **Minimal fix:**
  Call `setTargetVault(null); setOffchainReport(null)` inside the `!SHOW_SC_CUSTODY_MODE` guard at `HeirClaimTab.tsx:77-81`, and hide `{parsedKit && ...}` whenever `parsedKit.kit.vaultMode === 'contract' && !SHOW_SC_CUSTODY_MODE`.

---

### Finding 9 — `[minor]` (Front 5: `OP_CLAIM_FINALIZE` Digest Binding & `0-Qu` Finalize Edge Case)
**`reconcileOffchainVaultState` ignores `anchor.claimInitiateTxId` and transitions to `CLAIMED` (`balanceQu = 0n`) even on a `0-Qu` `OP_CLAIM_FINALIZE` anchor**

- **Evidence:**
  - `src/lib/qkeep/offchain-state.ts:500-513, 588-591`
- **Counterexample:**
  1. `OP_CLAIM_FINALIZE` (`52B`) encodes the 32-byte `claimInitiateTxDigest32` (`anchor.claimInitiateTxId`), yet `offchain-state.ts:500-513` never compares `anchor.claimInitiateTxId` against `rec.claimInitiateTxId`. A finalize tx referencing an earlier vetoed initiate txId is still accepted in a later claim window for the same nonce.
  2. Line 506 checks `if (ev.amountQu > 0n && ev.moneyFlew === false) break`. A `0-Qu` `OP_CLAIM_FINALIZE` tx (`ev.amountQu === 0n`) sent to `expectedDest` transitions `rec.state` to `VaultState.CLAIMED`, causing line 588 to report `balanceQu = 0n` even while `liveBalanceQu > 0n` remains stranded at the vault address (blocking `HeirClaimTab` with `"This vault has already been claimed"` and collapsing `hasActiveVault` on the principal dashboard).
- **Minimal fix:**
  In `offchain-state.ts:500-507`, require `rec.claimInitiateTxId !== null && anchor.claimInitiateTxId === rec.claimInitiateTxId.trim().toLowerCase()` and `ev.amountQu > 0n && ev.moneyFlew !== false`.

---

### Finding 10 — `[minor]` (Front 2: Unawaited `onKeystoreCleared` Wipe Race & `extensionStorage` Bypass)
**`SettingsTab` reset triggers `void wipeActiveIdentityState()` without `await` (racing `clearEncryptedKeystore()`), bypasses `extensionStorage` in non-Chrome environments, and omits a `syncSeqRef` check in the `!meta` branch**

- **Evidence:**
  - `src/popup/SettingsTab.tsx:148-151` (`await clearEncryptedKeystore(); onKeystoreCleared()`)
  - `src/popup/App.tsx:61-72, 118-145, 359-369`
- **Counterexample:**
  1. `handleImportSeed` (`App.tsx:155`) properly `await`s `wipeActiveIdentityState()`, and `syncSeqRef` (`L59, 78`) properly blocks stale identity vault/balance writes. However, in `SettingsTab` (`App.tsx:360`), `onKeystoreCleared` invokes `void wipeActiveIdentityState()` **unawaited** while immediately mounting `<OnboardingView>`. Because `wipeActiveIdentityState` awaits `chrome.storage.local.get(null)` and `remove(staleKeys)` before calling `await clearEncryptedKeystore()` a second time (`L141`), a delayed storage read or fast programmatic import can have its newly written keystore wiped by the trailing `clearEncryptedKeystore()`.
  2. `wipeActiveIdentityState` (`App.tsx:125`) reads `chrome.storage.local` directly rather than `extensionStorage` (`src/lib/keystore/storage.ts`), so in `npm run dev` / Node test harnesses `memoryStore` retains `qkeep.offchain.*`, `uxmeta`, and `monitor` keys across seed switches.
  3. In `syncChainState` (`App.tsx:61-72`), when `!meta`, `rpc.getTickSnapshot()` mutates `currentTick`, `currentEpoch`, and `rpcOnline` without checking `if (syncSeqRef.current !== seq) return`.
- **Minimal fix:**
  Make `onKeystoreCleared` `async` and `await` it directly in `SettingsTab.handleResetIdentity` (removing the duplicate `clearEncryptedKeystore()` call in `SettingsTab.tsx:149`), add a `clearKeysByPrefix` method to `KeyValueStorage` / `extensionStorage`, and guard `App.tsx:64-70` with `if (syncSeqRef.current !== seq) return`.

---

### Finding 11 — `[minor]` (Fronts 8, 9 & 13: Shelved ECG Icon in `QKeep_Heir_Claim_Tool.html` & Broken `README.md` Zip Command)
**Shipped `QKeep_Heir_Claim_Tool.html` (in `dist/` and `qkeep-extension-v0.1.2.zip`) still embeds the shelved `B4-qubic-ecg-ice` icon, and `README.md`'s zip command fails inside `dist/`**

- **Evidence:**
  - `src/brand-icon.ts:1-4` & `src/heir/HeirClaimStandaloneApp.tsx:1, 83`
  - `scripts/gen-icons.mjs:81` (`BRAND_DIR = join(repoRoot, 'brand', 'qkeep-generic')`)
  - `README.md:191` (`cd dist && zip -r ../qkeep-extension-v$(node -p "require('./package.json').version").zip . && cd ..`)
- **Counterexample / Proof:**
  1. SHA-256 verification of the Base64 PNG inside `src/brand-icon.ts` (and inlined into `QKeep_Heir_Claim_Tool.html` inside `qkeep-extension-v0.1.2.zip`) is `da13948485bbb63fa3d7acefaddcfdf6eace8189413245f612ae6316fae3759e` (`brand/B4-qubic-ecg-ice/icon-48.png`), whereas `b115d43` reverted the extension icons to `brand/qkeep-generic/icon-48.png` (`d85a5b04c4e6309d364b91d3de6ac90f7b939b4d2b28db3fd84150fa01c70b34`).
  2. Running `README.md:191` verbatim enters `dist/` first, so `node -p "require('./package.json').version"` fails with `Error: Cannot find module './package.json'` (must be `'../package.json'`).
- **Minimal fix:**
  Have `scripts/gen-icons.mjs` emit `src/brand-icon.ts` from `join(BRAND_DIR, 'icon-48.png')` (or import `../public/icons/icon-48.png` directly in `HeirClaimStandaloneApp.tsx`), and update `README.md:191` to `require('../package.json').version`.

---

### Finding 12 — `[minor]` (Fronts 10, 12 & 13: Tag `v0.1.2` Attribution Drift, Stale Docs Claims & 122 Internal/Shelved Tracked Files)
**Tag `v0.1.2` points to `eb294ff` (`Sazan Avdiu`) instead of `main` `3353fb0` (`Eve/zuqka`), `README.md`/`SECURITY.md`/`DIVERGENCES.md` carry 5 factual drifts, and 122 internal/shelved files are tracked in the public repo**

- **Evidence:**
  - Tag `v0.1.2` (`eb294ff`, `LICENSE:3` & `README.md:210` = `Sazan Avdiu`) vs `main` (`3353fb0`, `LICENSE:3` & `README.md:210` = `Eve/zuqka`) vs GitHub Release `v0.1.2` notes (`MIT © 2026 Eve/zuqka`).
  - `README.md:3, 67, 70, 92, 113, 116-135, 198-199` vs `manifest.config.ts:28-35`, `SettingsTab.tsx:29, 160-203`, `client.ts:159-173`.
  - `docs/SECURITY.md:27` vs `src/lib/keystore/vault-keystore.ts:18, 266-285`.
  - `DIVERGENCES.md:48` vs `src/lib/qkeep/offchain-anchor.ts:51`.
  - 205 tracked blobs in `git ls-files` (identical to GitHub `zuqka73/QKeep` tree `3353fb0`).
- **Counterexamples / Discrepancies:**
  1. **Tag attribution drift (Fronts 12 & 13):** Downloading `Source code (zip/tar.gz)` from GitHub Release `v0.1.2` serves commit `eb294ff` (`Copyright (c) 2026 Sazan Avdiu`), disagreeing with `main` (`3353fb0`) and the release notes (`MIT © 2026 Eve/zuqka`). Git commit metadata across history also uses `Sazan <sazan@qkeep.local>`, and `README.md:113` hardcodes `/home/zuqka/qkeep-extension/dist`.
  2. **Docs-vs-code drifts (Front 10):**
     - `README.md:67, 116-135` documents clicking `Local Testnet`, `Mainnet Contract`, and `Burn for SC #30` in the `Network` tab — all of which are hidden (`SHOW_SC_CUSTODY_MODE = false`, `constants.ts:23`) and migrated back to `mainnet-offchain` on load (`client.ts:159-173`), making the Local Testnet UI walkthrough impossible without a code edit.
     - `README.md:198` lists `https://rpc.qubic.org/*` and `http://127.0.0.1/*` under `host_permissions` without disclosing that `manifest.config.ts:28-35` actually ships universal `<all_urls>` equivalents `https://*/*` and `http://*/*` (plus `https://api.qubic.org/*` and `http://localhost/*`).
     - `README.md:3, 70, 92` cites external paths `~/qkeep/QKeep.h` (repo path is `vendor/QKeep.h`), `QKEEP_SPEC.md`, and `TESTING.md` (absent from repo).
     - `docs/SECURITY.md:27` states session unlock storage is `"per-identity keyed"`; `vault-keystore.ts:18, 266-285` actually uses a single key `qkeep.session.unlockedSeed.v1` with an embedded `identity` match check (safe, wording imprecise).
     - `DIVERGENCES.md:48` writes `K12("QKEEP-KIT-TAG-V1" ...)` whereas `offchain-anchor.ts:51` uses `'QKEEP-KIT-CHK-V1'`.
  3. **Public repo hygiene (Front 12):** 122 of 205 tracked files are internal AI session logs, prompt briefs, scratch scripts, or shelved brand explorations (full Keep/Remove table below).
- **Minimal fix:**
  Cut `v0.1.3` from `main` so tag, `LICENSE`, `README.md`, and release notes match; qualify the Local Testnet / SC sections in `README.md` as requiring `SHOW_SC_CUSTODY_MODE = true` and explicitly disclose `https://*/*` / `http://*/*` in `README.md:198`; fix `vendor/QKeep.h` / `QKEEP-KIT-CHK-V1` / `README.md:113` paths; and `git rm` the 122 internal/shelved files before `1.0`.

---

### Finding 13 — `[nit]` (Front 8: `vacationEpochs` Keystroke Clamping + Confirmation of 2 Deferred Pass-1 Nits)
**`vacationEpochs` (`extendGrace`) input clamps on every keystroke (`onChange`), snapping Backspace-clear immediately to `1`**

- **Evidence:**
  - `src/popup/VaultDashboardTab.tsx:1166-1176`
- **Counterexample:**
  `vacationEpochs` defaults to `4`. Pressing Backspace to clear `4` produces `parseInt("", 10) = NaN`, immediately setting `vacationEpochs` to `1` (`onChange`), so typing `2` results in `12` (`+84 days`) instead of `2` (`+14 days`). (Note: the 2 documented deferred nits from Pass 1 are also confirmed unchanged: `HeirClaimStandaloneApp.tsx:170-177` typing `http://127.0.0.1:50420/qubic` while `Mainnet` is selected leaves `presetChoice = 'mainnet-offchain'` / `tickOffset: 10`; and `popup.html` / `heir.html` omit `<link rel="icon">`.)
- **Minimal fix:**
  Use a `vacationDraft: string | null` state committed with `clampEpochs(parseInt(draft, 10), 1, 26)` in `onBlur`, matching `timerDrafts` (`VaultDashboardTab.tsx:1441-1453`).

---

## SUPPORTING TABLES (Fronts 8, 10 & 12)

### A. Audit of the 13 Fixes in Commit `a24f7c3` (Front 8)

| # | Pass-1 Issue Targeted in `a24f7c3` | Status in `HEAD` (`3353fb0`) | Evidence & Regression Check |
|---:|---|---|---|
| 1 | Timer `<input>` clamp-on-keystroke clobbering multi-digit typing | **FIXED** (minor overflow edge case -> Finding #6) | `VaultDashboardTab.tsx:146-150, 1441-1461` (`timerDrafts` + `onBlur` commit; unit switch clears draft) |
| 2 | Sub-1 boundary rendering `"0 years"` | **FIXED** (`month` max round-trip remains -> Finding #6) | `timer-units.ts:21-31` (2-decimal branch for `v < 1`: `0.04 years`, `0.02 years`) |
| 3 | Heir-funding rationale copy & 0-Qu vault anchor rule | **NOT APPLIED IN CODE** (-> Finding #7) | `a24f7c3` commit message claimed copy fix, but `VaultDashboardTab.tsx:1506-1508` & `transactions.ts:183-186` were untouched |
| 4 | `handleFundHeir` balance check, session unlock, error clear, busy gate | **PARTIAL** (-> Finding #5) | Added `amount <= balance`, `leave >= 1 Qu`, `onSessionUnlocked(true)`, `fundHeirInFlight` ref, `busyAction !== null`; still vulnerable across `+10`-tick pre-settlement window and `walletBalanceQu === null` |
| 5 | `HeirClaimTab` reaching contract mode when `!SHOW_SC_CUSTODY_MODE` | **PARTIAL** (-> Finding #8) | `HeirClaimTab.tsx:67, 77-81` blocks lookup on `vaultMode === 'contract'`, but omits `setTargetVault(null)` and still renders `{parsedKit && ...}` contract UI |
| 6 | `handleImportSeed` / `onKeystoreCleared` full wipe + sync generation guard | **FIXED** (minor async race on `SettingsTab` -> Finding #10) | `App.tsx:53, 59, 78, 118-163, 290, 328, 359-369` + `400d8e1` `.kitrecovery.` preservation |
| 7 | Residual `"Off-Chain"` strings on VaultDashboardTab CTA & kit filename | **FIXED** | `VaultDashboardTab.tsx:591, 1400, 1608` |
| 8 | Residual `"Off-Chain"` / `"SC"` strings in `background.ts` & `offchain-heir.ts` | **FIXED** | `background.ts:152`; `offchain-heir.ts:210, 279, 467, 469, 535, 634` |
| 9 | `"Zero SC"` and `"Bob /qubic"` jargon in `SettingsTab.tsx` | **FIXED** | `SettingsTab.tsx:191, 223` (`Direct Custody`, `Live & Query REST base URL`) |
| 10 | Standalone Heir Claim Tool placeholder icon | **REGRESSED AFTER `b115d43`** (-> Finding #11) | `a24f7c3` added `src/brand-icon.ts` (`B4-qubic-ecg-ice`), but `b115d43` reverted extension to `qkeep-generic` without updating `src/brand-icon.ts` |
| 11 | `scripts/gen-icons.mjs` CWD-relative paths & silent partial fallback | **FIXED** | `scripts/gen-icons.mjs:80-99` (`import.meta.url` resolution + `process.exit(1)` on partial brand set) |
| 12 | `"1 epochs on-chain"` pluralization + `vacationEpochs` 1–26 clamp | **FIXED** (backspace nit -> Finding #13) | `VaultDashboardTab.tsx:1169-1174` (prevents `NaN`/`RangeError`), `VaultDashboardTab.tsx:1484` (`epoch${t.value === 1 ? '' : 's'}`) |
| 13 | `HeirWizard` & `setup-checklist` default `vaultMode` -> `'offchain'` | **FIXED** | `HeirWizard.tsx:60` (`vaultMode = 'offchain'`), `setup-checklist.ts:36` (`input.mode !== 'contract'`) |

### B. Docs-vs-Code Truth Table (`README.md` & `docs/SECURITY.md` — Front 10)

| Claim Location | Claim Summary | Verdict | Settling Code / Manifest Line |
|---|---|---|---|
| `README.md:6-7`, `116-117` | Mainnet off-chain mode is default and re-enforced on every load | **VERIFIED TRUE** | `client.ts:116-129, 152-175`; `constants.ts:23` (`SHOW_SC_CUSTODY_MODE = false`) |
| `README.md:9-10`, `SECURITY.md:36-38` | Seed re-import wipes previous identity caches while preserving per-identity sealed heir kits | **VERIFIED TRUE** | `App.tsx:118-145` (`!k.includes('.kitrecovery.')`); `offchain-heir.ts:302-363` |
| `README.md:92-99`, `SECURITY.md:30` | `QKEEP-HEIR-V1-01` 112B K12 golden vector = `2E5BC343513F85702E67238B66609491CA118852807A8836FAD18180D4C26D7E` | **VERIFIED TRUE** | `crypto/k12.ts:7-53`; `src/__tests__/k12-golden.test.ts:14-49` (passes) |
| `README.md:128-130`, `SECURITY.md:54-55` | Fund-before-anchor rule (`>= 1 Qu` needed for 0-Qu tx inclusion) | **TRUE CHAIN FACT / UI CONTRADICTS** | Proven in `offchain-zerobal-experiment.test.ts`, but `FundWizard.tsx:222`, `setup-checklist.ts:61`, and `VaultDashboardTab.tsx:408, 1506` still allow 0-Qu anchor & misattribute rule to heir (Finding #7) |
| `README.md:140`, `148` | Endpoints: `https://rpc.qubic.org` (`/live/v1/*` + `/query/v1/*`), `+10` tick offset, `0 Qu` off-chain / `100,000,000 Qu` contract floor | **VERIFIED TRUE** | `client.ts:116-129, 463-574, 761-1107`; `constants.ts:18`; `offchain-types.ts:8` |
| `README.md:141` | Wire anchor: `0 Qu` self-transfer, `inputType = 20811` (`0x514B`), `"QKP1"` `20..84B`, `OP_HEARTBEAT = 64B` | **VERIFIED TRUE** | `offchain-types.ts:5-7`; `offchain-anchor.ts:43-49, 169-309`; `offchain-transactions.ts:118-153` |
| `README.md:143`, `SECURITY.md:29` | Kit wraps vault seed with `AES-256-GCM` (`AAD = commitHash32`), bearer or `Argon2id` (32 MiB), `0 bps` off-chain sweep fee | **VERIFIED TRUE** | `offchain-heir.ts:86-198, 608-713`; `vault-keystore.ts:80-84` (`32 * 1024` KiB, `t=3, p=1`) |
| `README.md:67`, `116-126`, `133-135`, `148` | Selecting `Local Testnet` / `Mainnet Contract` / `Burn for SC #30` in `SettingsTab` UI | **STALE** | Hidden by `SHOW_SC_CUSTODY_MODE = false` (`SettingsTab.tsx:29, 160-203`) and migrated away by `loadNetworkSettings` (`client.ts:159-173`) (Finding #12) |
| `README.md:113` | Load unpacked path `/home/zuqka/qkeep-extension/dist` | **MACHINE-SPECIFIC** | Local author workstation path hardcoded in public docs (Finding #12) |
| `README.md:191` | `cd dist && zip -r ../qkeep-extension-v$(node -p "require('./package.json').version").zip . && cd ..` | **WRONG** | Inside `dist/`, `./package.json` throws `MODULE_NOT_FOUND`; needs `../package.json` (Finding #11) |
| `README.md:194` | Strict MV3 CSP `script-src 'self'; object-src 'self'`, no remote code / WASM eval | **VERIFIED TRUE** | `manifest.config.ts:40-43`; `dist/manifest.json:38-40` |
| `README.md:195-199`, `SECURITY.md:69` | Minimal permissions (`storage`, `alarms`, `notifications`) + `host_permissions` | **UNDERSTATED** | `permissions` exact (`manifest.config.ts:27`), but `host_permissions` (`manifest.config.ts:28-35`) ships wildcard `https://*/*` and `http://*/*` in addition to `rpc.qubic.org`, `api.qubic.org`, `127.0.0.1`, `localhost` (Finding #12) |
| `SECURITY.md:26` | Seed at rest: Argon2id (32 MiB) → AES-256-GCM in `chrome.storage.local` | **VERIFIED TRUE** | `vault-keystore.ts:80-84, 155-221` (with user-selectable PBKDF2-600k fallback) |
| `SECURITY.md:27` | Seed in use: `chrome.storage.session` cache, cleared on exit, `"per-identity keyed"` | **MINOR IMPRECISION** | `vault-keystore.ts:18, 266-285` uses single key `qkeep.session.unlockedSeed.v1` storing `{ identity, seed }` and validating `record.identity === expectedIdentity` (Finding #12) |
| `SECURITY.md:65-67` | Malicious RPC limited by SchnorrQ verification of archived tx signatures | **FALSE WHEN `signature` OMITTED** | `vault-provider.ts:388-391` permits `verifyArchivedTxSignature(tx) === null` (`signature` omitted or non-64B) as `signatureVerified: true` (Finding #2) |
| `DIVERGENCES.md:48` | `kitCheckTag4 = K12("QKEEP-KIT-TAG-V1" \|\| commitHash32 \|\| salt32)[0..3]` | **WRONG TAG STRING** | Code uses `'QKEEP-KIT-CHK-V1'` (`offchain-anchor.ts:51`) (Finding #12) |

### C. Repository Hygiene Classification (Front 12 — 205 Tracked Files)

| Path / Group | Count | Classification | Rationale |
|---|---:|---|---|
| `src/**`, `scripts/{gen-icons,build-heir-tool,e2e-onchain}.mjs`, `public/icons/*`, `brand/qkeep-generic/*`, `popup.html`, `heir.html`, `manifest.config.ts`, `vite.config.ts`, `package*.json`, `tsconfig*.json`, `.gitignore` | 77 | **KEEP** | Core extension, standalone heir tool, test suite (after replacing hardcoded `GOMLQU` seed with env var), and active build pipeline |
| `README.md`, `LICENSE`, `docs/SECURITY.md`, `OFFCHAIN_SPEC.md`, `DIVERGENCES.md`, `vendor/QKeep.h` | 6 | **KEEP** | Genuine architecture, security model, protocol specification, C++ reference contract, and MIT license |
| `agy_verify_dec24.{err,json}`, `agy_verify_dec24_answer.md`, `answer_r9.{err,json,md}`, `offchain_carbon_r1.{err,json}`, `offchain_impl_r1.{err,json}`, `offchain_impl_r2.{err,json}` | 12 | **REMOVE BEFORE 1.0** | Internal AI agent run transcripts/stderr dumps (also leak local `/home/zuqka/...` `file:///` paths) |
| `IMPL_BRIEF.md`, `OFFCHAIN_BRIEF.md`, `PROMPT_R9.md`, `RESUME_BRIEF.md`, `VERIFICATION_BRIEF.md` *(+ untracked `VERIFICATION_BRIEF_CARBON.md`, `agy_carbon_dec24.*`, `CARBON_AUDIT_ANSWER.md`)* | 5 *(+4)* | **REMOVE BEFORE 1.0** | Internal task/audit prompt briefs |
| `gen-test-account.mjs`, `scripts/gen-demo-keystore.ts` | 2 | **REMOVE BEFORE 1.0** | One-off scratch keygen / screenshot keystore injector (latter embeds `GOMLQU` seed) |
| `brand/{A-quantum-q,B-pulse-shield,B2a-shield-clean,B2b-shield-bars,B3-qubic-cyan,B3-qubic-ice,B3-qubic-mono,B4-qubic-ecg-ice,B4-qubic-ecg-small,B4-qubic-ecg-white,C-keyhole-pulse,D-pulse-heart,E-lighthouse,F-guardian-ghost,precision-amber}/**` | 103 | **REMOVE BEFORE 1.0** | 16 shelved icon/banner exploration directories not referenced by `gen-icons.mjs` (once `src/brand-icon.ts` points to `qkeep-generic`) |

---

## CHECKED AND CLEAN (Verified Surfaces & One-Line Proofs)

- **Front 1 — Base epoch conversion constants & exact-unit round-trips (`hour`, `day`, `year`):** Read `src/lib/qkeep/timer-units.ts:9-31`, ran `npx vitest run src/__tests__/timer-units.test.ts` (6/6 green), and executed an exhaustive Node sweep over `1..52` epochs proving `UNIT_TO_EPOCHS` (`hour = 1/168`, `day = 1/7`, `month = 30/7`, `year = 365/7`), `0` round-trip mismatches in `hour`, `day`, and `year`, non-zero sub-1 boundary labels (`0.02 years`, `0.04 years`), and singular/plural boundary formatting (`1 year`, `7 days`, `168 hours`).
- **Front 2 — MV3 `handleImportSeed` cache isolation, `.kitrecovery.` seal safety & vault `syncSeqRef` guard:** Read `src/popup/App.tsx:53-163, 286-331`, `src/lib/keystore/vault-keystore.ts:239-302`, and `src/lib/qkeep/offchain-heir.ts:302-430`; confirmed `handleImportSeed` awaits `wipeActiveIdentityState()`, increments `syncSeqRef` to drop in-flight `getVaultView` completions, deletes `qkeep.offchain.{cache,pendingTxs,intervals}.*`, `qkeep.vault.uxmeta.*`, and `qkeep.monitor.*`, clears `qkeep.keystore.v1` + `qkeep.session.unlockedSeed.v1`, resets `activeTab`/`protocolStats`/`walletBalanceQu`/`vault`/`importSeedMode`, and preserves per-identity `qkeep.offchain.kitrecovery.v1.<id>` encrypted under `K12("QKEEP-LOCAL-KITMETA-V1" || vaultSubSeed32, 32)` (undecryptable by any other seed).
- **Front 3 — Synchronous double-click lock, `>= 1 Qu` anchor reserve check (when `walletBalanceQu` is fresh), and session unlock update in `handleFundHeir`:** Read `src/popup/VaultDashboardTab.tsx:150, 346-393, 1519-1526` and `src/lib/qkeep/transactions.ts:187-218`; confirmed `fundHeirInFlight` ref blocks same-frame double-clicks, `disabled={busyAction !== null}` blocks concurrent vault actions, `amount >= walletBalanceQu` enforces leaving `>= 1 Qu` when balance is loaded, `onSessionUnlocked(true)` clears the unlock bar, and `submitHeirFundingTx` validates `amountQu > 0n` + 60-char checksummed destination address.
- **Front 4 — QKP1 binary wire codec (`20..84B`, `inputType = 20811` / `0x514B`, `OP_HEARTBEAT = 64B`, round-trip & malformed rejection):** Read `src/lib/qkeep/offchain-anchor.ts:43-507` and `src/lib/encoding.ts:1-129`, and ran `npx vitest run src/__tests__/offchain-anchor-codec.test.ts` (4/4 green); verified exact byte layouts for all 6 opcodes (`HEARTBEAT=64B`, `EXTEND_GRACE=64B`, `UPDATE_BENEFICIARY=56B`, `CLAIM_INITIATE=84B`, `CLAIM_FINALIZE=52B`, `CANCEL_WITHDRAW=20B`), strict encoder bounds, `null` return (never throw) on bad magic/version/opcode/length/zero-ID/zero-nonce/timer-bounds, and collision-free Hex vs Base64 length disambiguation across all `20..84B` sizes when `declaredInputSize > 0`.
- **Front 5 — Pure `reconcileOffchainVaultState` state machine (cold-start replay, offline gaps, 3-stage nudges, delayed heir promotion/expiry, same-tick principal veto priority):** Read `src/lib/qkeep/offchain-state.ts:1-708`, cross-checked against `vendor/QKeep.h:575-890`, and ran `npx vitest run src/__tests__/offchain-state-reconcile.test.ts` (5/5 green); confirmed txId deduplication (confirmed superseding pending), chronological tick + `sameTickOpcodeRank` sorting (principal `HEARTBEAT`/`CANCEL_WITHDRAW` outranking same-tick `CLAIM_INITIATE`), `QKeep.h`-identical `NUDGE_MIN_TICK_SPACING = 175_000` 1/3→2/3→3/3 progression, delayed beneficiary promotion across multi-month offline gaps (`pendingActivationEpoch <= graceEnd`), and veto reset of `CLAIMABLE → ALIVE`.
- **Front 6 — Heir kit cryptography (`AES-256-GCM` with `AAD = commitHash32`, bearer vs Argon2id, `QKEEP-HEIR-V1-01` 112B K12 preimage, pre-flight claim/veto checks):** Read `src/lib/crypto/k12.ts:1-75`, `src/lib/crypto/qubic-keys.ts:1-263`, `src/lib/qkeep/recovery-kit.ts:1-342`, and `src/lib/qkeep/offchain-heir.ts:86-714`, and ran `k12-golden.test.ts` (4/4 green), `qubic-signing.test.ts` (6/6 green), and `offchain-heir-and-kit.test.ts` (4/4 green); confirmed 12B random IVs, 32B random salts/wrapKeys, `AAD = commitHash32` binding ciphertext to `(principal, heir, salt)`, buffer `zeroize` in `finally`, derived-identity match against `kit.principalIdentity`, and `forceFullRescan: true` + `<= 60`-tick archive-lag + `claimOpenEpoch`/`claimFinalizeEpoch`/veto checks in both `submitOffchainInitiateClaimTx` and `submitOffchainFinalizeClaimTx`.
- **Front 7 — MV3 alarm registration & `evaluateVaultDeadline` badge/notification thresholds:** Read `src/extension/background.ts:18-245` and `src/lib/monitor/deadline.ts:1-204`, and ran `qkeep-codec-and-rpc.test.ts` and `offchain-background-monitor.test.ts`; confirmed 15-minute `chrome.alarms` registration on `onInstalled`/`onStartup`, deduplicated `LAST_NOTIFICATION_KEY_STORAGE` desktop alerts, and exact `evaluateVaultDeadline` thresholds (green `#10b981` `> 336h`, amber `#f59e0b` `<= 336h` with notification at `<= 168h`, crimson `#e11d48` at `<= 72h` / `DUE!` / `NUDG` / `VETO`).
- **Front 9 — Version & extension icon build integrity (`package.json` → `manifest.json` `0.1.2`, `brand/qkeep-generic` SHA-256 parity):** Read `package.json:4`, `vite.config.ts:8-21`, `manifest.config.ts:10-20`, and `scripts/gen-icons.mjs:80-102`, ran `npx tsc --noEmit` (`TSC_OK`) and `npx vitest run` (`60 passed | 7 live-gated skipped`), and ran `sha256sum` confirming `package.json` (`0.1.2`) === `dist/manifest.json` (`version` & `version_name`: `"0.1.2"`) and byte-identical PNG hashes across `brand/qkeep-generic/icon-{16,32,48,128}.png`, `public/icons/`, `dist/icons/`, and `qkeep-extension-v0.1.2.zip`.
- **Front 11 — Secret/token/PEM/`test-artifacts/` git-history scan & public GitHub tree parity:** Ran `git log --all --full-history -- "test-artifacts*"` (empty — `test-artifacts/` never entered git history; inspected `ls -la test-artifacts` names only, never file contents), scanned `git log --all -p` for `ghp_`, `github_pat_`, `sk-`, `AKIA`, `-----BEGIN * PRIVATE KEY-----`, 64-hex runs, and 55-char `[a-z]{55}` runs (clean except for Finding #1's `GOMLQU` test seed), and fetched `https://api.github.com/repos/zuqka73/QKeep/git/trees/3353fb0?recursive=1` confirming `205` public blobs === `205` local `git ls-files` (`0` path diffs).
- **Front 13 — Shipped `qkeep-extension-v0.1.2.zip` asset & sideload structure:** Fetched `https://api.github.com/repos/zuqka73/QKeep/releases` and verified the published `v0.1.2` asset (`305,790` bytes, `sha256:cbf3edffc4a3b67877cb4a726638cd46616ddb0079e7da4ef17c8b16cbdd37a0`) matches local `qkeep-extension-v0.1.2.zip` and `dist/` byte-for-byte, with `manifest.json` (`"version": "0.1.2"`), `popup.html`, `QKeep_Heir_Claim_Tool.html` (zero external `<script src>` or `<link rel="stylesheet">`), `icons/icon-{16,32,48,128}.png`, and `assets/{background.js,popup.js,deadline-*.js,popup-*.css}` at root for direct `Load unpacked` sideloading.
