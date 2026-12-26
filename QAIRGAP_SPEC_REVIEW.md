# QAirgap v0.1 Specification — Adversarial Cross-Check Review

**Reviewed Document:** [`QAIRGAP_SPEC.md`](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md) (916 lines)  
**Verified Against:** `qkeep-extension` (v0.1.3, 60-test Vitest baseline verified via `npx vitest run`) + browser/crypto specifications + web research  
**Review Date:** December 25, 2026

---

## Verdict

**`NEEDS-REWORK`** — Four P0 blockers (a 3-Tick Safety Net archive-lag double-spend bug, `file://` camera/WebCrypto breakage on mobile/desktop browsers, an air-gap-breaking `Heir_Recovery_Kit.json` paste flow on the online Watch app, and unauthenticated `net: "t"` testnet-spoofing replay) plus nine P1 math/build/state-machine defects and a **4/10 noob-readiness score** must be fixed in the spec before writing code.

| Severity | Count | Summary |
|---|---:|---|
| **P0 (Fund-loss / Blocker)** | **4** | Double-spend on archive lag, `file://` Secure Context breakage, Recovery Kit leak onto Watch, testnet-spoofing replay |
| **P1 (Must fix before build)** | **9** | Missing `moneyFlew` check, contradictory tick floors (`30`/`35`/`60`), broken verbatim-copy imports, missing `BROADCASTING` error states, undefined `20819` bypass & incomplete `QKP1` opcodes, unvalidated dice whitening, `hex64` 25% FPR & 61.5% flaky CI test, wrong §8.2 QR byte math & bundle gaps, 5-char seed spacing mismatch & keyboard-leak hygiene |
| **P2 (Polish / Accuracy / Hardening)** | **7** | `604,800` ticks/epoch myth, build-time isolation check gaps, timeline lag & epoch-rollover edge cases, K12 bit-strength wording, `sessionStorage` dedup & explorer URL, QR rendering/scanner ergonomics, vault Argon2id OOM cap & project boilerplate |
| **Noob-Readiness Score** | **4 / 10** | Heavy crypto jargon, broken `file://` UX with `python3` terminal fallback, no 4-step cross-device guide, seed input rejects its own 5-char paper grouping |

---

## Prioritized Findings

### P0 — Fund-Loss / Architecture Blockers

#### [P0-1] 3-Tick Safety Net Auto-Failover Can Double-Spend QU Transfers During Archive Lag
- **Spec lines:** [`QAIRGAP_SPEC.md` L430–L431](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L430-L431), [L453](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L453), [L523](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L523), [L566–L574](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L566-L574), [L705–L709](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L705-L709), [L728](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L728)
- **What's wrong:** Watch declares variant `t1` "mathematically dead on consensus" and auto-broadcasts `t2` as soon as `freshLiveTick > t1 + 10` AND `getTransactionByHash(txId_1) === null`. This conflates two different chain clocks:
  1. `freshLiveTick` comes from `/live/v1/tick-info` (live node).
  2. `getTransactionByHash` queries `/query/v1/getTransactionByHash` (the Query V1 **Archiver**), which lags behind live consensus (QKeep's own [`DIVERGENCES.md` §7](file:///home/zuqka/qkeep-extension/DIVERGENCES.md#L45-L52) enforces an archive-lag check of up to `<= 60` ticks, and [`src/lib/rpc/client.ts`](file:///home/zuqka/qkeep-extension/src/lib/rpc/client.ts#L761-L800) exposes `getLastProcessedTick()` specifically for this).
  - If `t1` **actually executed on-chain** at tick `t1` while `archiverProcessedTick` lags by 20–50 ticks, `getTransactionByHash(txId_1)` returns `null` at `liveTick == t1 + 11`, Watch automatically broadcasts `t2`, and **the user's QU transfer executes TWICE (permanent fund loss)**.
  - The parenthetical *"balance/outgoing transfer count check"* on L574 is completely absent from the state machine (L431), failure matrix (L453), and `pickNextBroadcastVariant` (L557–L562), and isn't checked against `balance.tick >= t1`.
- **Concrete fix:**
  1. Include `getLastProcessedTick()` in `src/net/rpc-client.ts` and poll it alongside `getTickSnapshot()`.
  2. **Hard failover gate:** Never declare `t1` missed until **`archiverProcessedTick >= t1`** (not merely `liveTick > t1 + 10`) AND `getTransactionByHash(txId_1) === null`.
  3. **Value-transfer (`amountQu > 0n`) double-spend lock:** Snapshot `beforeBal = getBalance(source)` (capturing `outgoingAmountQu`, `numberOfOutgoingTransfers`, `latestOutgoingTransferTick`) *before* broadcasting `t1`. Before offering failover to `t2`, also verify `afterBal.tick >= t1 && afterBal.numberOfOutgoingTransfers === beforeBal.numberOfOutgoingTransfers && afterBal.outgoingAmountQu === beforeBal.outgoingAmountQu`. **Never auto-broadcast `t2` for `amountQu > 0n`** — require an explicit user click after displaying the verified miss proof. Restrict automatic failover strictly to idempotent `0-Qu` self-anchors (`QKP1`).

#### [P0-2] `file://` Origin Breaks Core Offline Signer Capabilities (`getUserMedia` QR Camera, `crypto.subtle` Vault Import, `navigator.clipboard`)
- **Spec lines:** [L60](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L60), [L86–L87](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L86-L87), [L409](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L409), [L737–L742](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L737-L742), [L757](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L757), [L806–L807](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L806-L807), [L895](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L895), [L915](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L915)
- **What's wrong:** The spec's headline workflow is opening `QAirgap_Signer.html` directly from local storage (`file://`) on an airplane-mode phone and scanning QR codes with the camera. Under W3C Secure Contexts rules implemented by **Chrome Desktop, Chrome Android, Safari macOS, and Safari iOS**, `file://` is **NOT a Secure Context**:
  1. `navigator.mediaDevices.getUserMedia()` is blocked or `undefined` — live camera QR scanning fails immediately on mobile `file://`.
  2. `crypto.subtle` is `undefined` — `qubic-net-import.ts` ([`src/lib/keystore/qubic-net-import.ts`](file:///home/zuqka/qkeep-extension/src/lib/keystore/qubic-net-import.ts#L50-L92)) crashes with `TypeError` when trying to decrypt `.qubic-vault` or `Qubic.NET.Wallet` files on `file://`.
  3. `navigator.clipboard.writeText('')` (for the 30s clipboard auto-clear on L757) also fails outside a focused Secure Context.
  4. `media-src mediastream:` in the CSP (L739, L747) is an obsolete/unrecognized CSP scheme (modern browsers ignore it and log a console warning; `video.srcObject = stream` does not trigger `media-src`).
- **Concrete fix:**
  1. **First-class `file://`-safe mobile QR scanning:** Add `<input type="file" accept="image/*" capture="environment">` (**"Take Photo of QR Code"**) inside `QrScannerModal.tsx`. On iOS and Android opened via `file://`, tapping this opens the native OS camera, takes a crisp autofocused photo of the Watch QR, draws it to an offscreen `<canvas>`, and decodes it via `jsQR` — zero `getUserMedia`, zero server! Auto-detect `window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia)`: show live viewfinder when supported, and promote **"Take Photo of QR"** as the primary button when opened on `file://`.
  2. **Vault-file import on `file://`:** Either (a) drop `.qubic-vault`/`Qubic.NET.Wallet` import from v0.1 Signer (preferring direct 55-char seed entry so hot vault files are never copied onto the cold device), or (b) hide/disable vault import with a clear explanation when `!globalThis.crypto?.subtle` (or bundle pure-JS AES-GCM/PBKDF2 for `Qubic.NET.Wallet`).
  3. Replace `media-src mediastream:` with `media-src 'none'` in both `signer.html` and `watch.html`.

#### [P0-3] Online `QAirgap_Watch.html` Accepting `Heir_Recovery_Kit.json` Leaks Cold Vault & Heir Seeds Onto Hot PC
- **Spec lines:** [L830](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L830)
- **What's wrong:** Watch Tab B (*QKeep QKP1 Heartbeat*) instructs: *"allows pasting a `Heir_Recovery_Kit.json` / manual params to sign a cold-vault heartbeat in 1 click!"*
  - Inspecting [`src/lib/qkeep/recovery-kit.ts`](file:///home/zuqka/qkeep-extension/src/lib/qkeep/recovery-kit.ts#L16-L55) and [`docs/HOWTO.md` §2.6](file:///home/zuqka/qkeep-extension/docs/HOWTO.md#L162-L176) confirms that `Heir_Recovery_Kit.json` contains:
    - `saltHex` (exposing the heir identity to brute-force against the on-chain commitment),
    - `heirSeed` in **plaintext** (even on passphrase-locked kits!), and
    - For bearer off-chain kits (`wrapMode: 'kit-aes-gcm'`), BOTH `wrapKeyHex` AND `cipherB64` — i.e., **the directly decryptable vault private seed!**
  - Asking a user to paste `Heir_Recovery_Kit.json` into the **internet-connected Watch app** completely violates the air-gap threat model (§10.1 L722). Moreover, `HeirRecoveryKitV1` does **not** even contain a `vaultNonce` field (`recovery-kit.ts:40-55`).
- **Concrete fix:** **Never** accept `Heir_Recovery_Kit.json` in `QAirgap_Watch.html`. Populate Tab B exclusively by (1) auto-reading the latest on-chain `QKP1` heartbeat via `getTransactionsForIdentity(inputTypeFilter: 20811)`, or (2) manual entry of **public-only anchor metadata** (`commitHashHex`, `kitCheckTagHex`, `vaultNonce`, `graceEpochs`, `nudgeEpochs`, `challengeEpochs`, `hasPassphraseFlag`). If a user accidentally uploads/pastes JSON containing `saltHex`, `heirSeed`, or `offchainClaim`, **reject it immediately** with a crimson warning: *"STOP — that file contains private recovery secrets. Never load `Heir_Recovery_Kit.json` on an online computer."*

#### [P0-4] Cross-Network Replay / Testnet-Spoofing Attack (Unauthenticated `net` Field)
- **Spec lines:** [L200](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L200), [L471](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L471), [L720–L731](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L720-L731)
- **What's wrong:** Qubic's 80-byte binary transaction header (`source32 || dest32 || amount8 || tick4 || inputType2 || inputSize2`) has **no chain ID or network ID**. `UnsignedBundleV1.net` (`'m' | 't' | 'c'`) is an unauthenticated JSON claim supplied by the untrusted online PC. A compromised online PC can build a **real Mainnet fund-drain transaction** (using a real Mainnet `targetTick`) and simply set `"net": "t"`. `QAirgap_Signer.html` renders a `LOCAL TESTNET` pill, tricking a user into signing a transaction whose FourQ `SchnorrQ` signature is **100% valid on Qubic Mainnet**.
- **Concrete fix:**
  1. Whenever `bundle.net !== 'm'`, render a non-dismissible crimson/amber warning on Signer: *"WARNING: Qubic signatures are NOT locked to Testnet. Any signature you create here can also be broadcast on MAINNET. Never enter a Mainnet seed to sign a Testnet/Custom request."*
  2. Document in §10.1 that `bundle.net` is an untrusted UI hint from the online Watch device, not cryptographically bound to the signature.

---

### P1 — Must Fix Before Build

#### [P1-1] Polling Confirmation Ignores `moneyFlew` — Failed Value Transfers Shown as `CONFIRMED`
- **Spec lines:** [L430](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L430), [L652–L667](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L652-L667), [L708](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L708), [L837](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L837)
- **What's wrong:** Watch marks a transaction `CONFIRMED` and issues `.qairgap-receipt.json` as soon as `getTransactionByHash(txId)` returns a record at `tick == t`. On Qubic, an executed transaction can appear in tick `t` with **`moneyFlew === false`** when a value transfer fails (e.g., insufficient balance at execution tick), whereas `0-Qu` anchors legitimately have `moneyFlew === false` ([`src/lib/qkeep/offchain-types.ts:44`](file:///home/zuqka/qkeep-extension/src/lib/qkeep/offchain-types.ts#L44)). Failing to check `moneyFlew` will falsely report a failed transfer as `CONFIRMED`.
- **Concrete fix:** For `amountQu > 0n`, require `record.moneyFlew === true` to enter `CONFIRMED`; if `record.moneyFlew === false`, transition to a new **`WATCH: FAILED_ON_CHAIN`** state explaining that the tx was included in tick `t` but **0 Qu moved** (insufficient funds or execution failure). For `amountQu === 0n`, confirm on `record.tickNumber === t` (and verify returned `inputBytes` / signature). Add `moneyFlew: boolean | null` to `QAirgapReceiptV1`.

#### [P1-2] Direct Internal Contradictions in Tick Expiry Rules (`+30` vs `< 35` vs `< +60`) & Missing Testnet/Custom Constants
- **Spec lines:** [L17](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L17), [L407](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L407), [L425](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L425), [L428](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L428), [L450](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L450), [L514–L520](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L514-L520), [L551–L552](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L551-L552), [L792](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L792)
- **What's wrong:** Three incompatible rules appear in the same spec:
  - Ground Truth #2 (L17): *"reject any lead `< +60` ticks on mainnet"* (at both build AND broadcast).
  - §3 State Machine & Matrix (L407, L425, L450): expire at `<= M + 30` (30 ticks).
  - §5 `tick-lead.ts` & §11 tests (L515, L551–L552, L792): expire at `< 35` (35 ticks), allow `35..59` as `too-close-risky`.
  - Additionally, `TESTNET_HARD_EXPIRE_MARGIN_TICKS`, testnet `SAFETY_NET_OFFSETS`, testnet default lead, and `net === 'c'` (`custom`) rules are completely undefined.
- **Concrete fix:** Harmonize all sections to one canonical matrix:
  - **Mainnet (`'m'`):** Build minimum `+60`, default `+240`, Safety Net `[+120, +240, +360]` (pending `[VERIFY #1]`). Broadcast: `< +35` = hard-blocked `expired`, `35..59` = `too-close-risky` (explicit warning checkbox), `>= +60` = `ready`. Update L17, L407, L425, L450 to use `35` (not `30`).
  - **Testnet (`'t'`):** Build minimum `+10`, default `+30`, Safety Net `[+30, +60, +90]`, hard expire `< +5`.
  - **Custom (`'c'`):** Apply mainnet thresholds for remote HTTPS URLs, testnet thresholds only for `localhost`/`127.0.0.1`.

#### [P1-3] "Copy Verbatim" Reuse Matrix Fails `tsc --noEmit` (Broken Imports & Missing Symbols)
- **Spec lines:** [L45–L57](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L45-L57), [L80–L90](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L80-L90), [L660](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L660), [L888](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L888)
- **What's wrong:** Every code claim verified directly against `qkeep-extension` surfaced compile-breaking errors if followed literally:
  1. [`src/lib/qkeep/offchain-types.ts:1`](file:///home/zuqka/qkeep-extension/src/lib/qkeep/offchain-types.ts#L1) imports `type DecodedVaultView` from `./codec` (`VaultView extends DecodedVaultView` on L142), but `codec.ts` is not copied.
  2. [`src/lib/qkeep/offchain-anchor.ts:2-32`](file:///home/zuqka/qkeep-extension/src/lib/qkeep/offchain-anchor.ts#L2-L32) imports `../crypto/k12`, `../crypto/qubic-keys`, `../encoding` (all broken when flattened into `src/core/`) AND imports `QKEEP_MAX_EPOCH` and `MAX_VACATION_EPOCHS` from `./constants` — both **omitted** from L85!
  3. [`src/lib/crypto/k12.ts:2`](file:///home/zuqka/qkeep-extension/src/lib/crypto/k12.ts#L2), [`qubic-keys.ts:13`](file:///home/zuqka/qkeep-extension/src/lib/crypto/qubic-keys.ts#L13), [`qubic-net-import.ts:2-10`](file:///home/zuqka/qkeep-extension/src/lib/keystore/qubic-net-import.ts#L2-L10), and [`src/lib/rpc/rpc-helpers.ts:2`](file:///home/zuqka/qkeep-extension/src/lib/rpc/rpc-helpers.ts#L2) all use `../` relative paths that break when copied verbatim into `src/core/` and `src/net/`.
  4. `qubic-net-import.ts` appears in §1.2 (L86) and Commit 2 (L888) but is missing from the §1.1 directory tree (L45–L57).
  5. L87 lists `DEFAULT_ARGON2ID_PARAMS` from `vault-keystore.ts`, which QAirgap never uses (`qubic-net-import.ts` defaults to `64 * 1024` KiB, not QKeep's `32 * 1024` KiB).
  6. `QAirgapReceiptV1.confirmedEpoch` (L660) cannot be read from `getTransactionByHash()` because [`ArchivedTransactionRecord`](file:///home/zuqka/qkeep-extension/src/lib/qkeep/offchain-types.ts#L31-L45) has no `epoch` field — Watch needs `getTickEpoch()` (omitted from L88!).
- **Concrete fix:** Change §1.2 strategy from "Copy verbatim" to "Copy & update local import paths", remove `DecodedVaultView`/`VaultView` from `src/core/offchain-types.ts`, add `QKEEP_MAX_EPOCH` and `MAX_VACATION_EPOCHS` to `src/core/constants.ts`, add `getLastProcessedTick` and `getTickEpoch` to `src/net/rpc-client.ts`, drop unused `DEFAULT_ARGON2ID_PARAMS`, and sync §1.1 with Commit 2.

#### [P1-4] Missing `BROADCASTING` Error & Network-Timeout Transitions (Dead-End State + Failover Hazard)
- **Spec lines:** [L427–L432](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L427-L432), [L451–L453](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L451-L453)
- **What's wrong:** `[WATCH: BROADCASTING]` has **no failure transitions** in §3.1 or §3.2. In practice, `POST /live/v1/broadcast-transaction` fails in two distinct ways:
  - **Deterministic rejection** (HTTP 400 — including `"greater than max tick"`, which QKeep's own mainnet tests [`offchain-sweep-back.test.ts:49`](file:///home/zuqka/qkeep-extension/src/__tests__/offchain-sweep-back.test.ts#L49) and [`offchain-live-claim-e2e.test.ts:67`](file:///home/zuqka/qkeep-extension/src/__tests__/offchain-live-claim-e2e.test.ts#L67) explicitly catch!), and
  - **Ambiguous failure** (HTTP 502/504, client timeout, connection drop) where the node **may already have accepted and relayed the transaction**.
  - Leaving ambiguous timeouts unhandled risks letting a user re-trigger failover to `t2` while `t1` is already propagating to consensus.
- **Concrete fix:** Add two explicit states from `BROADCASTING`:
  - `BROADCAST_REJECTED` (deterministic HTTP 4xx): show exact reason + recovery action (e.g., if `greater than max tick`, wait until tick advances or rebuild with shorter lead).
  - `BROADCAST_UNCERTAIN` (network error / timeout / 5xx): record `txId` in dedup log and enter `POLLING_INCLUSION` automatically — do **not** allow failover until `archiverProcessedTick >= t1` proves non-inclusion.

#### [P1-5] Undefined `inputType = 20819` Whitelist Leak, Missing `QKP1` Opcodes `0x03..0x06`, & Unspecified `watchlist` Behavior
- **Spec lines:** [L23](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L23), [L302](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L302), [L447](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L447), [L482–L504](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L482-L504), [L796](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L796)
- **What's wrong:**
  1. L447 states `inputType !== 0 && inputType !== 20811 (and not 20819)`. `20819` (`0x5153`, likely planned `QSH1`) is **never defined anywhere else in the spec**. Whitelisting `20819` without a parser silently bypasses the crimson `UNKNOWN CUSTOM PAYLOAD` friction gate (blind-signing bug!).
  2. §4.3 (L482–L504) specifies `payloadRows` only for `0x01`/`0x02`, omitting `0x03` (`UPDATE_BENEFICIARY`), `0x04` (`CLAIM_INITIATE`), `0x05` (`CLAIM_FINALIZE`), and `0x06` (`CANCEL_WITHDRAW`), even though §11 test #7 (L796) requires plain-English decoding for all 6 opcodes.
  3. `buildPlainEnglishReview` (L302) takes `watchlist?: LoadedWatchlist | null`, but §4 never defines what to do when a source/destination matches the watchlist.
- **Concrete fix:** Delete `(and not 20819)` for v0.1 so every non-`0`, non-valid-`20811` tx triggers the crimson danger gate. Specify exact `payloadRows` for `0x03..0x06` (`newBeneficiaryCommitHex`/`newKitCheckTagHex`/`vaultNonce` for `0x03`; `beneficiaryIdentity`/`saltHex`/`vaultNonce` + *"Reveals heir address publicly on-chain"* note for `0x04`; `claimInitiateTxId`/`vaultNonce` + *"Sweeps vault funds to external recipient"* highlight for `0x05`; `vaultNonce` + external-sweep vs in-place-deactivate note for `0x06`). Define `watchlist` check in §4: if `sourceIdentity` or `destinationIdentity` hits `watchlist`, set `riskLevel = 'danger'` with a crimson watchlist alert.

#### [P1-6] Dice Entropy Generator Does Not Reject Low-Entropy / Patterned Dice Rolls (K12 Whitening Trap)
- **Spec lines:** [L585–L608](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L585-L608), [L784](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L784)
- **What's wrong:** `generateSeedWithDice()` checks only dice roll count (`>= 50` / `>= 100`) and digits `'1'..'6'`, then hashes `diceRolls` through `K12`. Because `K12` whitens any input into uniform-looking output, a user who enters `"1".repeat(100)` or `"123456".repeat(17)` in `dice-only-deterministic` mode (or on a broken CSPRNG in hybrid mode) gets a 55-char seed that **passes `auditSeedOffline()` with `PASS`** despite having ~0 bits of actual entropy (trivially crackable by dictionary-hashing `"QAIRGAP-DICE-V1|111..."`).
- **Concrete fix:** Validate `normalizedDice` *before* hashing: reject if (a) fewer than 5 distinct faces appear in `>= 50` rolls, (b) dice Shannon entropy `< 2.0` bits/roll (fair d6 = `2.585`), (c) identical roll run `>= 10`, or (d) repeating period `p ∈ 1..6` matches `>= 60%` of rolls after index `p`. Surface a friendly message: *"Those dice rolls look patterned or stuck — roll a real physical die randomly."*

#### [P1-7] Seed Auditor Statistical Threshold Bugs (`hex64` 25% False-Positive Rate + 61.5% Flaky CI Test)
- **Spec lines:** [L621–L631](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L621-L631), [L788](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L788)
- **What's wrong:** Verified via 50,000-trial Monte Carlo simulation and analytical calculation:
  1. **`hex64` (`L631`) broken:** `maxFreq` (`>= 9` WARN / `>= 12` FAIL) and `LONG_CHAR_RUN` (`4` / `>= 5`) were not scaled for 16-symbol hex (`E[count] = 64/16 = 4.0`, vs `2.115` for `qubic55`). Result on true uniform random 64-hex keys: **`25.06%` trigger `WARN`** (`maxFreq >= 9`) and **`0.82%` trigger `FAIL`** (`maxFreq >= 12`)!
  2. **Wrong FPR numbers for `qubic55`:** Analytical probability of `LONG_CHAR_RUN >= 5` in 55 chars is `~1.07 × 10^-4` (~1 in 9,300), **27× higher** than the spec's claimed `< 4 × 10^-6`. Combined `any_warn` rate on fresh random `qubic55` seeds is **`~0.95%`** (`maxFreq >= 9`: `0.63%`, `run === 4`: `0.25%`, `chi2 > 52.62`: `0.14%`).
  3. **Guaranteed CI test flake (`L788`):** `seed-auditor.test.ts` asserts `PASS` on 100 fresh `generateRandomQubicSeed55()` samples. Probability of at least one `WARN`/`FAIL` in 100 random seeds is `1 - (1 - 0.0095)^100 = 61.5%` — **CI will fail more often than it passes!**
  4. **`REPEATING_PERIOD` formula bug (`L624`):** Checking `s[i] === s[i % p]` over all `i = 0..54` gives `p` trivial free matches for `i < p` (`p = 11` gets 11/55 = 20% free matches).
  5. **Incomplete built-in dev-seed list (`L626`):** Ellipses (`"abcdefghijklmnopqrstuvwxyz..."`, `"qkeepdevseed..."`) leave the implementer guessing exact strings.
- **Concrete fix:**
  - Add explicit `hex64` thresholds: `maxFreq` WARN `>= 12`, FAIL `>= 16`; `LONG_CHAR_RUN` WARN `5`, FAIL `>= 6`; `ALPHABET_SEQUENCE` check against `"0123456789abcdef"`.
  - Compute `REPEATING_PERIOD` strictly over `i = p .. len - 1`, divided by `len - p`.
  - Fix FPR column in §7.1 and raise `qubic55` `maxFreq` WARN from `9` to `10` (cuts `any_warn` from `0.95%` to `~0.3%`).
  - Fix `L788` test: assert `verdict !== 'FAIL'` over deterministic fixtures + assert empirical `warnRate < 0.02` over 2,000 generated seeds.
  - Enumerate the exact built-in known dev seeds (e.g., `'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'`, `'qkeepdevseeddonotuseonmainnetxxxxxxxxxxxxxxxxxxxxxxxxxx'`, `'a'.repeat(55)`..`'z'.repeat(55)`).

#### [P1-8] Systematic Wire Byte-Budget Math Errors in §8.2 & Missing Bundle Validation Rules
- **Spec lines:** [L189–L191](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L189-L191), [L206–L233](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L206-L233), [L671–L688](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L671-L688), [L698–L700](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L698-L700)
- **What's wrong:** Direct serialization with the repo's `qrcode@1.5.4` proves **every row** of the §8.2 byte-budget table (and §9 timeline) undercounts actual JSON wire size by **18–28 bytes**:

| Scenario | Spec Wire Bytes | Actual Wire Bytes | Delta | Actual `qrcode` ECC-M Ver |
|---|---:|---:|---:|---|
| Unsigned Std 1-tick | `176B` | **`196B`** | `+20B` | V9-M (53×53) |
| Unsigned Std 3-tick (no `lbl` / max 48B `lbl`) | `196B` | **`214B`** / **`271B`** | `+18B` / `+75B` | V9-M / V11-M |
| Unsigned QKP1 1-tick | `260B` | **`280B`** | `+20B` | V11-M (61×61) |
| Unsigned QKP1 3-tick (`L678`, `L698`) | `280B` | **`298B`** | `+18B` | V11-M (61×61) |
| Signed Std 1-tick | `258B` | **`276B`** | `+18B` | V11-M (61×61) |
| Signed Std 3-tick | `468B` | **`496B`** | `+28B` | V15-M (77×77) |
| Signed QKP1 1-tick | `342B` | **`360B`** | `+18B` | V12-M (65×65) |
| Signed QKP1 3-tick (`L682`, `L700`) | `552B` | **`580B`** | `+28B` | V17-M (85×85) |
| Signed 300B 1-tick | `658B` | **`676B`** | `+18B` | V17-M (85×85) |
| Signed 300B 3-tick | `868B` | **`896B`** | `+28B` | V21-M (101×101) |
| Signed 880B 3-tick (`L685`) | `1640B` | **`1668B`** | `+28B` | V29-M (File Only) |

*(Note: each signed variant `{"t":86000120,"s":"<88B>"}` is 110B, so 3 variants + 2 commas = `332B`, not `314B`; and `301B` payload -> `381B` raw -> `508B` base64, not `512B`.)*
- **Additional schema gaps:**
  1. `lbl` is omitted from `UnsignedBundleV1.chk` (L189), leaving QR corruption in `lbl` undetected, and lacks a printable-ASCII filter (`0x20..0x7E`) to block newlines or Unicode RTL-override spoofing.
  2. `SignedBundleV1` does not explicitly enforce `sigs.length === 1 || sigs.length === 3` or `sigs[0].t === baseTx.tick`.
  3. Watch does not compare scanned `signedBundle.b` against the active session's `unsignedBundle.b` (allowing a swapped signed QR to slip past without a session-mismatch warning).
  4. `transport: 'qr-ok' | 'file-required'` is ambiguous at `inputSize = 301` (`byteLength` is still `896B <= 950B`!).
- **Concrete fix:** Update §8.2 and §9 to the verified byte counts; include `lbl ?? ""` in `UnsignedBundleV1.chk`; enforce `/^[\x20-\x7E]{0,48}$/` on `lbl`; enforce `sigs.length === 1 || sigs.length === 3`, strictly ascending `t`, and `sigs[0].t === baseTx.tick`; check `signedBundle.b === activeUnsignedBundle.b` in Watch; define `transport === 'qr-ok'` strictly as `inputSize <= QAIRGAP_MAX_QR_INPUT_SIZE && byteLength <= 950`.

#### [P1-9] Seed Entry Rejects QAirgap's Own 5-Char Paper Grouping & Misses Mobile Keyboard/Screenshot Leak Hardening
- **Spec lines:** [L82](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L82), [L753–L762](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L753-L762), [L807](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L807), [L813](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L813)
- **What's wrong:**
  1. Signer Tab 2 (L813) tells users to handwrite their seed in 11 space-separated blocks of 5 (`abcde fghij ...`). Yet Signer Tab 1 calls QKeep's [`parseAndValidateSeedInput`](file:///home/zuqka/qkeep-extension/src/lib/crypto/qubic-keys.ts#L52-L65), which only `.trim()`s leading/trailing whitespace and **rejects internal spaces**!
  2. §10.3 never mandates HTML input hardening (`autocomplete="off"`, `autocorrect="off"`, `autocapitalize="off"`, `spellcheck={false}`, `data-lpignore="true"`, `data-1p-ignore="true"`, masked `type="password"` with reveal toggle). Without these, Android Gboard / iOS QuickType learn the 55-char seed into the user's keyboard dictionary and **sync it to the cloud** once Airplane Mode is disabled.
  3. Mobile OS app-switchers capture **screen snapshots** when an app is backgrounded — unmasked seeds remain cached on disk in OS thumbnails unless masked on `visibilitychange` / `blur`.
  4. §10.3 claims "RAM-only" + "Copy Seed" with 30s auto-clear without warning that (a) JS strings are immutable in V8/JSC heap and cannot be zeroized, and (b) Windows Win+V, Android Gboard clipboard history, and Apple Universal Clipboard retain copied seeds permanently even after overwriting clipboard text.
- **Concrete fix:** Strip internal spaces/newlines when validating 55-char seeds (showing live `42 / 55 letters` counter and warning on accidental uppercase); require all input-hardening attributes on every seed input; auto-mask seed fields and clear clipboard warning on `visibilitychange`/`blur`/`pagehide`; remove "Copy Seed" from Signer's Generate tab (paper backup only) and document JS string heap/OS-swap limitations honestly in §10.3.

---

### P2 — Polish, Factual Accuracy & Edge-Case Hardening

1. **[P2-1] Ground Truth #4 Factual Error — `1 epoch = 604,800 ticks` ([L19](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L19)):** `604,800` is the number of **seconds** in 7 days (`7 × 86,400`), not a fixed tick count per epoch ([`src/lib/qkeep/offchain-state.ts:22`](file:///home/zuqka/qkeep-extension/src/lib/qkeep/offchain-state.ts#L22) marks it as an *estimate* at 1s/tick). Actual Qubic epochs vary dynamically with live tick speed (~300k–940k+ ticks/epoch). Fix L19 to state `1 epoch = 7 days (168 hours, Wed 12:00 UTC); ticks per epoch vary dynamically with tick rate`.
2. **[P2-2] Build-Time Zero-Network Assertions Contradict §10.1 & Miss Navigation Exfiltration ([L93–L96](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L93-L96), [L724](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L724), [L846–L850](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L846-L850)):** §10.1 claims a build-time check for zero `fetch`/`XMLHttpRequest`/`WebSocket`, but §13.1 only greps 4 endpoint strings and never checks `src/net/` imports or `href="http` / `window.open` (note: CSP `connect-src 'none'` does **not** block top-level navigation via `window.location` or `<a href>`!). **Fix:** In `scripts/build-airgap.mjs`, assert `Object.keys(jsChunks[0].modules)` contains zero `src/net/` files, assert zero `XMLHttpRequest`/`WebSocket`/`sendBeacon`/`window.open`/`href="http` in `QAirgap_Signer.html`, and add `<link rel="icon" href="data:,">` to `signer.html`.
3. **[P2-3] Worked Timeline Lag Discrepancy & Epoch-Rollover Edge Case ([L703](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L703), [L712](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L712)):** Table math at `1.5s/tick` with 15-tick lag is arithmetically consistent (`±0.33` ticks), **except** L703's parenthetical *"if `t1` lands at `T+158s`, DONE!"* — at 15-tick RPC lag (22.5s), `t1 = 86,000,120` lands on consensus at `T+157.5s` but Watch cannot see it in RPC/Archive until `>= T+180s`. Also add a warning/note for Wednesday 12:00 UTC epoch rollovers, when consensus pauses and pending future ticks are cleared.
4. **[P2-4] K12 Security-Strength Overstatement & Domain-Separator Inconsistency ([L342](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L342), [L356](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L356), [L593](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L593)):** `k12Hash(dicePreimage, 64)` produces 64 bytes of XOF output from KT128's 256-bit capacity (128-bit collision / 256-bit preimage security, not "512 bits" of cryptographic strength — fine because Qubic's own subseed derivation is 256-bit K12, just fix the prose). Also standardize whether `QAIRGAP-FP-V1` (L342) and `QAIRGAP-WL-V1` (L356) omit `|` (unlike `QAIRGAP-UB-V1|`, `QAIRGAP-SB-V1|`, `QAIRGAP-DICE-V1|`), and specify uppercase/lowercase normalization for `WatchlistSnapshotV1` lookups.
5. **[P2-5] `sessionStorage` Dedup Fragility & Missing Explorer URL Template ([L451](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L451), [L837](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L837)):** `sessionStorage` resets on tab close and can throw `SecurityError` on `file://`. Use a `try/catch` `localStorage` cache (public `txId` + `targetTick` only, pruned after 24h) with in-memory `Set` fallback. Specify the exact explorer link format used in QKeep ([`src/popup/VaultDashboardTab.tsx:1042`](file:///home/zuqka/qkeep-extension/src/popup/VaultDashboardTab.tsx#L1042)): `https://explorer.qubic.org/network/tx/${txId}`.
6. **[P2-6] QR Rendering, Scanner Ergonomics & Vault Import OOM Cap ([L59–L60](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L59-L60), [L86](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L86)):** Specify `QrDisplay.tsx` requirements (`margin: 4`, pure `#000`/`#FFF`, `image-rendering: pixelated`, minimum `280px` width + fullscreen zoom modal for V17–V21 QRs on small screens). Specify `QrScannerModal.tsx` decode throttling (`5–10 FPS` so `jsQR` doesn't freeze budget phones), non-mirrored rear camera, and cross-kind QR error messages (e.g., scanning an Unsigned QR into Watch Broadcast). If keeping `qubic-net-import.ts`, cap untrusted vault JSON `MemoryKiB <= 262_144` and `TimeCost <= 10` before `argon2idAsync` to prevent tab OOM DoS.
7. **[P2-7] Standalone Project Boilerplate Ambiguities ([L36–L42](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L36-L42), [L883](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L883)):** Commit 1 references `tsconfig.json`, `vite.config.ts`, and Tailwind v4 without specifying exact location (`qairgap/` subfolder vs sibling repo) or `styles.css` (`@import "tailwindcss";`). Also guard against `uint32` tick wraparound (`liveTick + lead > 0xffffffff`) and backward tick jumps across fallback RPC endpoints (`rpc.qubic.org` vs `api.qubic.org`).

---

## Test Plan Adequacy Audit (§11)

The 7 Vitest suites in [`QAIRGAP_SPEC.md` §11](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L766-L796) cover basic happy-path codec, K12/SchnorrQ vectors, and dice uniformity well, **but would miss the highest-severity bugs found above**:

- **Broken test as written:** Suite #5 (`L788`) asserts `PASS` on 100 fresh random seeds -> **flakes >61% of runs** (see P1-7).
- **Missing test coverage to add before v0.1.0:**
  1. **Failover & archive-lag safety test (`tick-lead.test.ts`):** Prove failover is **blocked** while `archiverProcessedTick < t1`, blocked when `afterBal.numberOfOutgoingTransfers > beforeBal.numberOfOutgoingTransfers`, and triggers `FAILED_ON_CHAIN` (not `CONFIRMED`) when `amountQu > 0n && moneyFlew === false`.
  2. **Build-artifact isolation test (`build-isolation.test.ts`):** Run on built `dist/QAirgap_Signer.html` and assert hard CSP, zero `src/net` modules, zero `XMLHttpRequest`/`WebSocket`/`rpc.qubic.org`/`href="http`, and single `<script type="module">`.
  3. **Bundle adversarial/corruption fuzzing (`bundle-schema-and-qr.test.ts`):** Prototype pollution (`__proto__`), `> 64 KB` payload cap, Unicode/RTL/newline in `lbl`, cross-kind QR (`k: 'u'` passed to `parseAndVerifySignedBundle` and vice versa), `sigs.length === 0 | 2 | 4`, `sigs[0].t !== baseTx.tick`, non-canonical/whitespace Base64, truncated JSON.
  4. **Seed input & auditor edge cases (`seed-auditor.test.ts`):** Leading/trailing/internal spaces (`abcde fghij ...`), accidental uppercase, Cyrillic homoglyphs, `hex64` random corpus (0% false-fail, <1% false-warn), patterned dice inputs (`"1".repeat(100)`, `"123456".repeat(17)` rejected in `dice-entropy.test.ts`).
  5. **Clock skew & boundary tests (`tick-lead.test.ts` & `tx-codec-fuzz.test.ts`):** Fallback RPC returning an older tick than previous snapshot, stale `> 15s` snapshot forcing refresh, `tick = 0` rejected, `liveTick + offset > 0xffffffff` rejected, `inputSize = 880` (pass) vs `881` (reject), `NULL_ID` source/dest rejected, `amountQu === 0n && balanceQu === 0n` zero-balance guard, and `buildPlainEnglishReview` watchlist hit + `net !== 'm'` cross-network replay warning.

---

## Noob-Readiness Pass (Standing Directive)

### Score: **4 / 10**

**Justification:** The spec gets three big fundamentals right — defaulting to the 3-Tick Safety Net (eliminating Qubic's #1 expired-tick failure), decoding `QKP1` into plain English instead of hex blind-signing, and grouping generated seeds into 11×5 blocks. However, a non-technical Qubic holder **cannot complete an end-to-end transaction today** from this spec: double-clicking `QAirgap_Signer.html` on a phone fails camera scanning on `file://`, double-clicking `QAirgap_Watch.html` hits `file://` CORS errors with a terminal `python3 -m http.server 8080` fallback (broken on Windows), every screen is loaded with developer jargon (`CSP`, `CSPRNG`, `Shannon entropy`, `chk`, `Nonce`, `QKP1`), there is no 4-step cross-device progress bar, and typing a seed back using the app's own 5-char spacing fails validation.

### Top-10 Concrete Simplifications to Reach 9/10

1. **Eliminate the `file://` cliff on BOTH apps:**
   - On **Signer**, add **"Take Photo of QR Code"** (`<input type="file" accept="image/*" capture="environment">`) so airplane-mode iPhone/Android users scan QRs straight from `file://` with zero terminal commands.
   - On **Watch** (which holds **zero secrets**), host an official read-only HTTPS copy (e.g., GitHub Pages) as the default recommended path for non-technical users, with downloadable HTML + 1-click launcher as the power-user option — never ask a noob to run `python3`.
2. **Add a persistent 4-Step Visual Progress Bar across both apps:**  
   `[1. Build on Online PC] → [2. Sign on Offline Phone] → [3. Send from Online PC] → [4. Confirmed]` — highlighting the current step with one-sentence instructions ("Now open your offline phone and scan this QR code").
3. **Purge crypto jargon from primary UI labels (keep technical terms in collapsible "Technical Details"):**
   - `AIR-GAPPED OFFLINE SIGNER • NETWORK BLOCKED (CSP)` → **`Offline Safe Mode — No Internet Allowed`**
   - `Hybrid: CSPRNG + Dice` / `Pure Dice (Deterministic)` → **`Device + Real Dice (Safest)`** / **`Real Dice Only (Advanced)`**
   - `Shannon entropy meter` → **`Randomness Check: Strong`** (with a 1-line *"What is this?"* popover)
   - `QKEEP ANCHOR (QKP1)` → **`QKeep Check-In ("I'm Alive" Proof)`**
   - `Target Tick 86,000,240 (+240 ticks)` → **`Valid for ~4 to 8 minutes`** *(Tick 86,000,240)*
   - `3-Tick Safety Net (+120/+240/+360)` → **`Auto-Retry Safety Window (Recommended)`** — *"Signs 3 time slots so a busy network won't waste your scan. Only ONE is ever sent."*
4. **Rewrite every error state to tell the user WHAT HAPPENED + WHAT TO DO NEXT:**
   - Bad `chk` → *"Couldn't read that QR clearly. Hold the phone slightly further back, turn up screen brightness, or tap 'Use File Instead'."*
   - Wrong key → *"Wrong wallet seed! This transaction belongs to `ABCD...WXYZ`, but your seed unlocks `EFGH...1234`. Check which wallet you meant to use."*
   - Expired tick → *"That QR code timed out before it was sent — **no funds moved and nothing was lost**. Tap 'Refresh & Rebuild QR' to try again."*
   - Cross-kind QR scan → *"That's an Unsigned QR — scan it on your Offline Phone, not here!"*
5. **Add an Airplane-Mode Pre-Flight Checklist on Signer first open:** Three quick checkboxes/pills (*1. Turn on Airplane Mode • 2. Turn OFF Wi-Fi & Bluetooth • 3. Make sure nobody is looking at your screen*) with an automatic green badge once confirmed.
6. **Accept 5-char grouped seed entry + live character progress (`35 / 55 letters`):** Match the exact 11×5 grouping generated in Tab 2, auto-ignore spaces/newlines, and show a friendly inline hint if Caps Lock / mobile auto-capitalization is active.
7. **Add live human-readable amount formatting on Watch Transfer:** Typing `1000000000` immediately previews **`1,000,000,000 Qu (1 Billion Qu)`** and prompts a confirmation step whenever sending `>= 50%` of the wallet balance.
8. **Add a 1-click "Fullscreen Large QR" button + brightness tip:** High-density V17–V21 QR codes are hard to scan in a narrow mobile card; tapping the QR expands it full-screen on pure white with *"Tip: turn screen brightness up to 80%+"*.
9. **Add a "Practice Mode (Fake Test Transaction)" button on first launch:** Lets nervous users complete the 2-device QR scan dance end-to-end with a clearly badged `DEMO / NOT REAL` transaction before ever entering a real seed.
10. **Add a 1-sentence "What is this?" microcopy line under every QKeep field:** E.g., under `Kit Check Tag (A1B2C3D4)`: *"Matches the code printed on your Heir Recovery Kit."* Under `Grace: 4 ep`: *"~4 weeks before QKeep starts reminding you."* Under `0-Qu balance guard`: *"Qubic requires at least 1 Qu in your wallet before it accepts a free check-in."*

---

## `[VERIFY]` Ledger Triage (§16)

> **Ledger count note:** `QAIRGAP_SPEC.md` **Section 16** (*"Open Questions & `[VERIFY]` Ledger"*, [L904–L916](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md#L904-L916)) contains **8 tracked items** (3 marked "Resolved via Web Research" + 5 "Remaining `[VERIFY]` Items", plus a cross-reference to QKeep `README.md` `[VERIFY #6]`) — not 16 separate open questions. Below is the full triage of all 8 items in §16 plus **2 newly discovered items** (`#6-NEW`, `#7-NEW`) that must be added before build.

| Ledger Item | Status / Triage Category | Resolution or Empirical Test Plan |
|---|---|---|
| **`[VERIFY #1]`** Exact max future `targetTick` delta accepted on mainnet (`L18`, `L518`, `L712`, `L912`) | **Needs Mainnet Empirical Test** *(web research confirms ~10 min pool cap; repo tests `offchain-sweep-back.test.ts:49` already hit `"greater than max tick"` on `rpc.qubic.org`)* | Broadcast 4 feeless `0-Qu` self-transfers from a funded (`>= 1 Qu`) throwaway mainnet address via `POST https://rpc.qubic.org/live/v1/broadcast-transaction` targeting `liveTick + 120`, `+240`, `+360`, and `+480`. Log both HTTP acceptance and archive inclusion via `/query/v1/getTransactionByHash` until `archiverProcessedTick > targetTick`. Clamp `SAFETY_NET_OFFSETS` and `MAX_RECOMMENDED_LEAD_TICKS` to `(maxIncludedDelta - 60)`. |
| **`[VERIFY #2]`** `LedgerHQ/app-qubic` exact blind-signing payload limit & `inputType` handling (`L23`, `L913`) | **Resolvable via Web/Source Inspection (Non-Blocking for v0.1 Code)** | Web research confirmed `LedgerHQ/app-qubic` supports BIP32 derivation, clear-signs standard transfers, and requires opt-in **blind signing** for custom payloads (no `QKP1` decoding). Do not quote an unverified APDU byte limit in README unless verified directly in `LedgerHQ/app-qubic`'s C headers (`src/constants.h`). |
| **`[VERIFY #3]`** Future official K12-hashed Oct-2026 audit snapshot before May 1, 2027 (`L634`, `L914`) | **Resolvable Now via Web Research (Confirmed None Exists) + Monitor** | Web-verified: `https://weak-seed-reclaim.qubic.org` is the sole official reclaim portal (deadline **May 1, 2027**, covering wallets created prior to v4.26.4 on affected browsers/Apple devices). No bulk CSV or hash list has been published. Keep `WatchlistSnapshotV1` optional. |
| **`[VERIFY #4]`** `getUserMedia` camera QR scanning under `file://` + strict CSP on mobile/desktop (`L742`, `L915`) | **RESOLVED NOW via Web Research — FAILS ON `file://` (Upgrade to P0-2 + Device Test)** | Web research confirms `file://` is **not** a Secure Context on Chrome Desktop/Android or Safari macOS/iOS, blocking `getUserMedia()` (and `mediastream:` CSP token is obsolete). **Action:** Implement `<input type="file" accept="image/*" capture="environment">` photo-QR fallback, then empirically test `dist/QAirgap_Signer.html` on physical iOS Safari (Files), Android Chrome, and Desktop Chrome/Firefox/Edge. |
| **`[VERIFY #5]`** *(QKeep `[VERIFY #6]`)* `QAirgap_Watch.html` `file://` CORS behavior on `rpc.qubic.org` (`L916`) | **RESOLVED NOW via Web Research + Already Documented in QKeep `README.md` + Quick Browser Check** | `file://` sends `Origin: null`, which commonly fails CORS preflight on JSON `POST` (`/live/v1/broadcast-transaction`, `/query/v1/*`). Test built `QAirgap_Watch.html` via `file://` in Chrome/Safari/Firefox, **and** host a read-only HTTPS copy of Watch (safe because Watch has zero seeds!) so non-technical users bypass `file://` CORS entirely. |
| **§16 Resolved #1:** Oct-2026 compromised-address list policy (`L907`) | **Already Answered by Ground Truth §7 & Re-Verified via Web** | Confirmed accurate (no public bulk list; official check at `weak-seed-reclaim.qubic.org`; deadline May 1, 2027). |
| **§16 Resolved #2:** Ledger Qubic app custom payloads (`L908`) | **Already Answered by Ground Truth §8 & Re-Verified via Web** | Confirmed accurate (`LedgerHQ/app-qubic` uses BIP32 + blind signing for non-standard payloads; does not decode `QKP1`). |
| **§16 Resolved #3:** Future `targetTick` pool ceiling (~10 min / 4,096 tx/tick / no retry) (`L909`) | **Partially Answered by Ground Truth #3 (Needs `[VERIFY #1]` for Exact Delta)** | Directionally confirmed by `docs.qubic.org`; exact mainnet delta still gated on `[VERIFY #1]`. Note Ground Truth #4's `1 epoch = 604,800 ticks` is **incorrect** (see P2-1). |
| **`[VERIFY #6-NEW]`** `crypto.subtle` availability on `file://` for vault-file import | **RESOLVED NOW via Web Research — UNDEFINED ON `file://` (See P0-2)** | `crypto.subtle` is `undefined` on `file://` in Chrome, Firefox, and Safari, breaking `qubic-net-import.ts`. Remove vault-file import from `file://` Signer, gate it behind `Boolean(crypto?.subtle)`, or use pure-JS crypto. |
| **`[VERIFY #7-NEW]`** Mainnet Query V1 archive lag (`liveTick - archiverProcessedTick`) distribution | **Needs Mainnet Empirical Test** | Poll `getTickSnapshot()` + `getLastProcessedTick()` on `https://rpc.qubic.org` every 10s for 30 minutes across normal/busy periods to confirm typical archive lag and verify whether `t2 = +240` still has `>= +60` ticks left after `archiverProcessedTick >= t1` (crucial for P0-1 safe failover timing). |
