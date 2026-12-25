# QAirgap v0.1 — Full Implementation Hand-Off Specification (v2)

**Status:** Reworked Spec v2 (Incorporating Adversarial Review + Empirical Probes + Noob-Readiness Overhaul)  
**Supersedes:** [`QAIRGAP_SPEC.md`](file:///home/zuqka/qkeep-extension/QAIRGAP_SPEC.md) (v1 retained for diffing)  
**Target Release:** `QAirgap v0.1.0` (MIT License)  
**Date:** December 25, 2026  
**Sibling Reference Repo:** `qkeep-extension` (this working directory — all relative repo paths below reference `qkeep-extension/` unless prefixed with `qairgap/`)

> **Goal in one sentence:** Ship two zero-install, single-file HTML applications — **`QAirgap_Watch.html`** (hosted HTTPS default + downloadable online watch-only builder/broadcaster) and **`QAirgap_Signer.html`** (100% offline air-gapped QR signer + CSPRNG⊕dice 55-char seed generator + weak-seed auditor) — so any Qubic holder can safely create cold seeds and sign transfers or **QKeep check-ins (`QKP1`)** via photo/camera QR or file transfer with zero hot keys and zero hardware blind signing.

---

## Changelog from v1 → v2 (Keyed to Review Findings)

| Finding / Directive | What Changed in v2 |
|---|---|
| **[P0-1] Archive-lag double-spend** | Added `getLastProcessedTick()` to `src/net/rpc-client.ts`; failover gate now requires `archiverProcessedTick >= t1` AND `getTransactionByHash(txId_1) === null`. Auto-failover restricted strictly to idempotent `0-Qu` self-anchors (`QKP1`). For `amountQu > 0n`, snapshot `beforeBal` prior to broadcast, verify `afterBal.tick >= t1 && unchanged outgoing counts/amounts`, and require an **explicit user click** after displaying the verified miss proof (§3, §5, §9, §11). |
| **[P0-2] `file://` empirical correction & mobile QR** | Corrected per Eve's Edge 159 CDP probe: desktop Chromium `file://` **is** a Secure Context (`isSecureContext === true`, `crypto.subtle`, `getUserMedia`, `clipboard` present). Kept vault-file import viable on desktop gated behind `Boolean(globalThis.crypto?.subtle)` + Argon2id OOM caps. Promoted `<input type="file" accept="image/*" capture="environment">` (**"Take Photo of QR Code"**) to the **primary** offline scan path for untested mobile `file://`, added a Milestone 2 physical mobile device-test gate (iOS Safari Files, Android Chrome), and replaced obsolete `media-src mediastream:` with `media-src 'none'` (§1, §3, §10, §12, §15, §16). |
| **[P0-3] Kit paste leak onto Watch** | Removed `Heir_Recovery_Kit.json` import from Watch Tab B. Tab B populates solely from on-chain `QKP1` history (`inputTypeFilter: 20811`) or public-only manual metadata. Any pasted/uploaded JSON containing `saltHex`, `heirSeed`, `wrapKeyHex`, or `offchainClaim` is immediately hard-rejected with a crimson security alert (§3, §10, §12). |
| **[P0-4] Unauthenticated `net` replay** | Documented `bundle.net` as an untrusted UI hint (Qubic's 80B tx header has no chain ID). Signer now shows a **persistent, non-dismissible warning** whenever `bundle.net !== 'm'` warning that Testnet/Custom signatures are valid on Mainnet (§4, §10, §12). |
| **[P1-1] Missing `moneyFlew` check** | Value transfers (`amountQu > 0n`) now require `record.moneyFlew === true` for `CONFIRMED`; added `WATCH: FAILED_ON_CHAIN` state for `moneyFlew === false` and added `moneyFlew: boolean \| null` to `QAirgapReceiptV1` (§3, §8, §11). |
| **[P1-2] Tick-margin contradictions** | Harmonized all sections to one canonical matrix: Mainnet build min `+60` / default `+240` / net `[120,240,360]` (VERIFIED Dec 25 mainnet: all three INCLUDED at exact target tick, moneyFlew=true), broadcast `<35` hard-blocked `expired`, `35..59` `too-close-risky`, `>=60` `ready`; added explicit Testnet (`'t'`) and Custom (`'c'`) constants (Ground Truth, §3, §5, §11). |
| **[P1-3] Broken verbatim imports** | Switched §1.2 to "Copy & update local imports", stripped `DecodedVaultView`/`VaultView` from `src/core/offchain-types.ts`, added `QKEEP_MAX_EPOCH` & `MAX_VACATION_EPOCHS` to `src/core/constants.ts`, added `getLastProcessedTick` & `getTickEpoch` to `src/net/rpc-client.ts`, dropped unused `DEFAULT_ARGON2ID_PARAMS`, synced `qubic-net-import.ts` into §1.1 & Commit 2 (§1, §15). |
| **[P1-4] Missing `BROADCASTING` errors** | Added `BROADCAST_REJECTED` (HTTP 4xx, e.g. `"greater than max tick"`) and `BROADCAST_UNCERTAIN` (timeout/5xx -> log dedup `txId` + enter `POLLING_INCLUSION`, blocking failover until archive confirms miss) (§3). |
| **[P1-5] `20819` leak & `QKP1` `0x03..0x06`** | Removed undefined `20819` from v0.1 whitelist; added full plain-English `payloadRows` for all 6 `QKP1` opcodes (`0x01..0x06`); defined crimson `danger` watchlist hit handling in `buildPlainEnglishReview` (§4, §11). |
| **[P1-6] Dice K12 whitening trap** | Added pre-K12 dice validation rejecting `< 5` distinct faces in `>= 50` rolls, dice Shannon entropy `< 2.0` bits/roll, identical run `>= 10`, or repeating period `p ∈ 1..6` matching `>= 60%` (§6, §11). |
| **[P1-7] Auditor `hex64` FPR & CI flake** | Added scaled `hex64` thresholds (`maxFreq` 12/16, `run` 5/6, hex sequence), fixed `REPEATING_PERIOD` loop to `i = p..len-1`, raised `qubic55` `maxFreq` WARN to `10`, fixed FPR table, enumerated exact built-in dev seeds, and fixed `seed-auditor.test.ts` to eliminate 61.5% CI flake (§7, §11). |
| **[P1-8] §8.2 QR byte math & bundle checks** | Updated §8.2 and §9 to verified `qrcode@1.5.4` wire sizes (`196B..896B`, 3-tick signed `QKP1` = `580B` V17-M); included `lbl ?? ""` in `UnsignedBundleV1.chk` + ASCII regex `/^[\x20-\x7E]{0,48}$/`; enforced `sigs.length === 1 \|\| 3`, `sigs[0].t === baseTx.tick`, `signedBundle.b === activeUnsignedBundle.b`, and `transport === 'qr-ok'` iff `inputSize <= 300 && byteLength <= 950` (§2, §8, §9, §11). |
| **[P1-9] 5-char seed spacing & mobile leaks** | Added `parseAirgapSeedInput()` stripping internal spaces/newlines (accepts own 11×5 paper blocks) + live `N / 55 letters` counter + Caps-Lock hint; mandated HTML autocomplete/autocorrect/password-manager off attributes + `visibilitychange`/`blur` auto-masking; removed "Copy Seed" from Generate tab; documented JS heap string limits (§2, §10, §12). |
| **[P2-1..P2-7] Polish & accuracy** | Fixed epoch duration (`1 epoch = 7d / 168h`, dynamic tick count, not fixed `604,800`), added module/navigation checks + `<link rel="icon" href="data:,">` in build assertions, fixed §9 lag timing (`T+180s+`) + Wed 12:00 UTC epoch-rollover warning, corrected K12 capacity wording + unified `\|` domain separators, switched dedup to `try/catch` `localStorage` + specified `explorer.qubic.org/network/tx/${txId}`, added QR render/scanner/Argon2id OOM caps, specified sibling repo layout + `uint32`/backward-tick guards (§1, §5, §6, §7, §9, §10, §12, §13, §15). |
| **[NOOB-1..10] Noob-readiness overhaul** | Folded all 10 simplifications as concrete UI requirements: Photo-QR primary path, hosted HTTPS Watch default, persistent 4-step cross-device bar, jargon-purged labels + collapsible Technical Details, actionable error copy, Airplane-Mode Pre-Flight Checklist, 11×5 grouped seed entry, human-readable Qu preview + `>=50%` confirm modal, Fullscreen Large QR + brightness tip, Practice Mode (`DEMO`), and 1-sentence "What is this?" microcopy (§12). |
| **[VERIFY] Ledger triage** | Marked `#2` & `#3` RESOLVED; `#4`, `#5`, `#6-NEW` RESOLVED-WITH-CAVEATS per Eve's CDP probe; `#1` & `#7-NEW` RESOLVED Dec 25 mainnet re-probe (§5, §16): +120/+240/+360/+480 ALL INCLUDED at exact target tick; archive-lag measured (steady ~0-2 ticks, post-halt backlog peak ~4,046, full recovery <75 min). |

---

## Authoritative Mainnet Ground Truth (Do Not Re-Derive)

1. **Feeless Custom-Payload Anchors Live on Mainnet:** `0-Qu` EOA self-transfers carrying `inputType = 20811` (`0x514B`, ASCII `"QK"`) and 64-byte `"QKP1"` binary payloads are mined, archived permanently in `/query/v1/getTransactionsForIdentity`, and verifiable via FourQ `SchnorrQ` (`src/lib/qkeep/offchain-anchor.ts`, `DIVERGENCES.md` §7). Zero-balance source addresses have `0-Qu` transactions silently dropped — source address must hold `>= 1 Qu` (`docs/HOWTO.md` §2.4).
2. **Empirical `targetTick` Drop Floor (Dec 24, 2026 Mainnet Sweep):** A mainnet broadcast targeting `liveTick + 30` was accepted by `rpc.qubic.org` and **silently dropped** by consensus; `liveTick + 60` included immediately. Cause: the RPC `tick-info` snapshot lags live consensus, and Qubic has no open retry mempool — missed `targetTick` transactions are permanently dropped. **Hard rule:** Always fetch a fresh tick at build AND broadcast time; enforce mainnet build min `+60`, default `+240`, Safety Net `[+120, +240, +360]` (upper bound VERIFIED Dec 25: `+480` INCLUDED at exact target tick), and broadcast hard-expiry `< +35` (with `35..59` risky warning, `>= +60` ready).
3. **Future Tick Horizon & Archive Lag (`docs.qubic.org` + Mainnet Probes):** Qubic's pending transaction pool restricts future `targetTick` scheduling to roughly ~10 minutes ahead (~4,096 tx/tick cap, no auto-retry). RESOLVED Dec 25: mainnet max lead (`[VERIFY #1]`) = `+480` INCLUDED at exact target tick (maxRecommendedLeadTicks clamped to 420 = 480−60); Query V1 archive-lag (`[VERIFY #7-NEW]`) steady ~0-2 ticks, post-halt backlog peak ~4,046 recovering <75 min — §5.1 table updated.
4. **Chain Timing & Endpoints:** Tick rate varies dynamically at **`~1–2s/tick`** (occasionally faster/slower); **`1 epoch = 7 days (168 hours, Wed 12:00 UTC)`** (`HOURS_PER_EPOCH = 168`). Ticks per epoch vary dynamically with tick speed (~300k–940k+ ticks/epoch; QKeep's `604_800` in `src/lib/qkeep/offchain-state.ts:22` is only a `1s/tick` estimate, NOT a protocol constant). Primary mainnet endpoints: `https://rpc.qubic.org/live/v1/tick-info`, `/live/v1/balances/{id}`, `/live/v1/broadcast-transaction`, `/query/v1/getLastProcessedTick`, `/query/v1/getTickData`, `/query/v1/getTransactionByHash`, `/query/v1/getTransactionsForIdentity`; fallback: `https://api.qubic.org`; explorer: `https://explorer.qubic.org/network/tx/${txId}`.
5. **Transaction Size Limits (`@qubic-labs/core@1.0.3` vs `qubic/core`):** `TRANSACTION_HEADER_SIZE = 80`, `SIGNATURE_LENGTH = 64`, `MAX_TRANSACTION_SIZE = 1024`, `MAX_INPUT_SIZE = 880` (`1024 - 80 - 64`) in `@qubic-labs/core` (`qubic/core` allows `1024B`). QAirgap v0.1 enforces `MAX_INPUT_SIZE = 880` globally and `QAIRGAP_MAX_QR_INPUT_SIZE = 300` (with wire `byteLength <= 950`) for single-QR transport.
6. **Cryptography:** Qubic uses **FourQ `SchnorrQ`** over 32-byte **KangarooTwelve (`K12` / KT128)** digests — NOT Ed25519 (`DIVERGENCES.md` §1). Golden acceptance vectors live in `src/__tests__/k12-golden.test.ts` and `src/__tests__/qubic-signing.test.ts` (60-test Vitest baseline).
7. **Oct 2026 Weak-Seed Reality (RESOLVED):** Qubic deliberately did **not** publish a bulk CSV/JSON of the 1,404 drained wallets. Official verification lives solely at **`https://weak-seed-reclaim.qubic.org`** (read-only address lookup, deadline **May 1, 2027**).
8. **Ledger Hardware Contrast (RESOLVED):** `LedgerHQ/app-qubic` uses BIP32 key derivation, clear-signs standard transfers, and requires optional **blind signing** for custom payloads (does NOT decode `QKP1`). QAirgap adds plain-English offline `QKP1` decoding + native 55-char seed support at $0 hardware cost.
9. **Desktop `file://` Secure Context (Empirical CDP Probe, Dec 25, 2026):** Edge 159 (Chromium) on `file://` provides `window.isSecureContext === true`, `crypto.subtle`, `navigator.mediaDevices.getUserMedia`, and `navigator.clipboard.writeText`. Mobile `file://` (iOS Safari Files, Android Chrome) remains empirically untested and is gated in Milestone 2; Photo-QR (`<input type="file" capture="environment">`) ensures mobile works regardless.

---

## 1. Architecture & QKeep Reuse Map

### 1.1 Repository & Runtime Topology

Create QAirgap as a sibling repository **`../qairgap/`** (parallel to `qkeep-extension/`) using identical Vite 7.2 / React 19.2 / TypeScript 5.9 / Tailwind v4.1 / Vitest 3.2 / `@qubic-labs/core@1.0.3` / `@qubic-labs/schnorrq@1.0.2` / `@noble/hashes@1.8.0` / `qrcode@1.5.4` / `lucide-react@0.563.0` versions, plus **`jsqr@^1.4.0`** (single new pure-JS dependency, zero transitive deps, zero WASM).

```text
../qairgap/
├── package.json                       # Same pinned deps as qkeep-extension + `jsqr@^1.4.0`
├── tsconfig.json                      # Strict TS (target ES2022, moduleResolution bundler, jsx react-jsx)
├── vite.config.ts                     # Vitest config + React/Tailwind v4 plugins
├── signer.html                        # Offline Signer shell (HARD CSP: connect-src 'none', data:, favicon)
├── watch.html                         # Online Watch-Only shell (HTTPS + localhost RPC)
├── scripts/
│   └── build-airgap.mjs               # Adapted from qkeep-extension/scripts/build-heir-tool.mjs
├── src/
│   ├── styles.css                     # `@import "tailwindcss";` + QR pixelated helper class
│   ├── core/                          # Pure TS, ZERO DOM/fetch/chrome.* imports (shared by both apps + tests)
│   │   ├── encoding.ts                # Copied from qkeep-extension/src/lib/encoding.ts
│   │   ├── k12.ts                     # Copied & local-import-updated from src/lib/crypto/k12.ts
│   │   ├── qubic-keys.ts              # Copied & local-import-updated from src/lib/crypto/qubic-keys.ts
│   │   ├── offchain-types.ts          # Copied subset from src/lib/qkeep/offchain-types.ts (NO DecodedVaultView/VaultView)
│   │   ├── offchain-anchor.ts         # Copied & local-import-updated from src/lib/qkeep/offchain-anchor.ts
│   │   ├── constants.ts               # Copied pure constants from src/lib/qkeep/constants.ts (+ QKEEP_MAX_EPOCH, MAX_VACATION_EPOCHS)
│   │   ├── qubic-net-import.ts        # Copied & hardened from src/lib/keystore/qubic-net-import.ts (+ Argon2id OOM cap + toArrayBuffer helper)
│   │   ├── tx-codec.ts                # NEW: Raw 80B header + payload serializer/deserializer & verifier
│   │   ├── bundle-schema.ts           # NEW: Unsigned/Signed QR & JSON envelopes + K12 checksums + size/label guards
│   │   ├── review-decoder.ts          # NEW: Plain-English tx reviewer (std transfer, all 6 QKP1 opcodes, unknown warn, watchlist, net warn)
│   │   ├── tick-lead.ts               # NEW: Canonical tick-lead engine (mainnet/testnet/custom) + archive-gated failover rules
│   │   ├── entropy.ts                 # NEW: Pre-validated dice rolls + CSPRNG XOR K12(dice) + unbiased <234 rejection sampling
│   │   ├── seed-auditor.ts            # NEW: Offline Shannon entropy + pattern + scaled hex64 + local watchlist auditor
│   │   └── practice-demo.ts           # NEW: Deterministic DEMO/NOT-REAL unsigned/signed practice transaction generator
│   ├── net/                           # ONLINE ONLY — NEVER imported by src/signer/ (enforced by build check!)
│   │   ├── rpc-helpers.ts             # Copied & local-import-updated from src/lib/rpc/rpc-helpers.ts
│   │   ├── rpc-client.ts              # Adapted from src/lib/rpc/client.ts (includes getLastProcessedTick & getTickEpoch)
│   │   ├── standalone-settings.ts     # Adapted from src/heir/standalone-settings.ts
│   │   └── dedup-store.ts             # NEW: try/catch localStorage (24h pruned, public txId+tick only) + in-memory Set fallback
│   ├── shared-ui/                     # Offline-safe React components
│   │   ├── StepProgressBar.tsx        # Persistent 4-step cross-device visual guide
│   │   ├── QrDisplay.tsx              # Pure #000/#FFF margin:4 pixelated QR + Fullscreen Large QR modal + brightness tip
│   │   ├── QrScannerModal.tsx         # PRIMARY: "Take Photo of QR Code" (<input capture>) + live camera (5-10 FPS) + JSON file/paste
│   │   └── TxReviewCard.tsx           # Shared plain-English review renderer + collapsible Technical Details
│   ├── signer/                        # OFFLINE APP (-> dist/QAirgap_Signer.html)
│   │   ├── main.tsx
│   │   ├── SignerApp.tsx              # Mobile-first: Pre-Flight Checklist, Practice Mode, Sign | Create Seed | Check Seed
│   │   └── SeedUnlockPanel.tsx        # 11x5 grouped seed entry, keyboard/visibility hardening, optional crypto.subtle-gated vault import
│   ├── watch/                         # ONLINE APP (-> dist/QAirgap_Watch.html)
│   │   ├── main.tsx
│   │   ├── WatchApp.tsx               # Watched address, Send Qu / QKeep Check-In (NO kit paste!), Practice Mode
│   │   └── BroadcastPanel.tsx         # Verify-before-broadcast, archive-gated failover, moneyFlew check, receipt download
│   └── __tests__/                     # 8 Vitest suites (including built-artifact isolation test)
└── dist/
    ├── QAirgap_Signer.html            # Standalone offline artifact (verified hard CSP & zero network modules)
    └── QAirgap_Watch.html             # Standalone online artifact (also deployed to read-only HTTPS GitHub Pages)
```

### 1.2 Exact QKeep Reuse Matrix (Compile-Clean — No Broken Imports)

| QKeep Source File | Exact Symbols Reused | Strategy in QAirgap v0.1 |
|---|---|---|
| `src/lib/encoding.ts` | `bytesToHex`, `hexToBytes`, `bytesToBase64`, `base64ToBytes`, `utf8ToBytes`, `bytesToUtf8`, `concatBytes`, `zeroize`, `writeU16LE`, `writeU32LE`, `writeU64LE`, `writeI64LE`, `readU16LE`, `readU32LE`, `readU64LE`, `readI64LE` | **Copy & keep pure** (`src/core/encoding.ts`) |
| `src/lib/crypto/k12.ts` | `k12Hash`, `buildHeirCommitPreimage`, `computeHeirCommitHash`, `QKEEP_HEIR_DOMAIN_TAG` | **Copy & update import** (`./encoding`) -> `src/core/k12.ts` |
| `src/lib/crypto/qubic-keys.ts` | `parseAndValidateSeedInput`, `generateRandomQubicSeed55`, `withDerivedSubSeed`, `deriveAccountFromSeedInput`, `isValidQubicAddress`, `isValidQubicTxId`, `addressToPublicKey32`, `publicKey32ToIdentity`, `isNullPublicKey32`, `verifyRawMessageSignature`, `buildAndSignQubicTransaction`, `SeedKind` | **Copy & update imports** (`./encoding`, `./k12`) -> `src/core/qubic-keys.ts` |
| `src/lib/qkeep/offchain-types.ts` | `QKEEP_OFFCHAIN_INPUT_TYPE` (`0x514B` = `20811`), `QKEEP_OFFCHAIN_MAGIC` (`0x31504B51`), `QKEEP_OFFCHAIN_WIRE_VERSION`, `OffchainAnchorOpcode`, `OffchainAnchorFlags`, `DecodedOffchainAnchor`, `DecodedHeartbeatAnchor`, `DecodedUpdateBeneficiaryAnchor`, `DecodedClaimInitiateAnchor`, `DecodedClaimFinalizeAnchor`, `DecodedCancelWithdrawAnchor`, `ArchivedTransactionRecord`, `ProcessedTickInterval` | **Copy subset & strip `DecodedVaultView` / `VaultView` / `./codec` import** -> `src/core/offchain-types.ts` |
| `src/lib/qkeep/offchain-anchor.ts` | `tryDecodeOffchainAnchor`, `encodeOffchainHeartbeatAnchor`, `encodeOffchainExtendGraceAnchor`, `computeKitCheckTag4`, `verifyArchivedTxSignature`, `decodeRpcInputData`, `decodeRpcSignature64`, `SIZEOF_OFFCHAIN_*` | **Copy & update imports** (`./k12`, `./qubic-keys`, `./encoding`, `./constants`, `./offchain-types`) -> `src/core/offchain-anchor.ts` |
| `src/lib/qkeep/constants.ts` | `HOURS_PER_EPOCH`, `formatEpochsAsDuration`, `formatQu`, `QKEEP_MAX_EPOCH`, `MAX_VACATION_EPOCHS`, `MIN_GRACE_EPOCHS`, `MAX_GRACE_EPOCHS`, `MIN_NUDGE_EPOCHS`, `MAX_NUDGE_EPOCHS`, `MIN_CHALLENGE_EPOCHS`, `MAX_CHALLENGE_EPOCHS` | **Copy pure constants/formatters** (omit SC procedure maps) -> `src/core/constants.ts` |
| `src/lib/keystore/qubic-net-import.ts` + `toArrayBuffer` from `vault-keystore.ts` | Vault-file decryption for `Qubic.NET.Wallet` V1/V2 & `.qubic-vault` | **Copy, update local imports, inline `toArrayBuffer`, add OOM cap (`MemoryKiB <= 262_144`, `TimeCost <= 10`), gate UI behind `Boolean(globalThis.crypto?.subtle)`** -> `src/core/qubic-net-import.ts` (do NOT copy `DEFAULT_ARGON2ID_PARAMS` or `chrome.storage` code!) |
| `src/lib/rpc/client.ts` | `QKeepRpcClient`: `getTickSnapshot`, `getBalance`, `broadcastTransaction`, `getLastProcessedTick`, `getTickEpoch`, `getTransactionByHash`, `getTransactionsForIdentity`; `MAINNET_OFFCHAIN_PRESET`, `LOCAL_TESTNET_PRESET` | **Adapt** -> `src/net/rpc-client.ts` (strip `extensionStorage` & SC query methods; keep `fetchImpl.bind(globalThis)` fix & backward-tick monotonic guard) |
| `src/lib/rpc/rpc-helpers.ts` | `transactionIdFromBytes`, `addressToPublicKey32` | **Copy & update import** (`../core/qubic-keys`) -> `src/net/rpc-helpers.ts` |
| `src/heir/standalone-settings.ts` | `buildStandaloneSettings`, `StandalonePresetChoice` | **Adapt** -> `src/net/standalone-settings.ts` |
| `scripts/build-heir-tool.mjs` | Single-file Vite bundler & self-containment regex checks | **Adapt** -> `scripts/build-airgap.mjs` (both targets + module graph & navigation exfiltration checks) |

---

## 2. Exact Core Library API Signatures

### 2.1 Raw Transaction Serializer / Deserializer (`src/core/tx-codec.ts`)

Exact Qubic binary transaction layout (`@qubic-labs/core@1.0.3` verified):

| Byte Offset | Length | Field | Endianness / Type | Validation Rule |
|---:|---:|---|---|---|
| `0..31` | `32B` | `sourcePublicKey32` | raw 32B FourQ pubkey | Non-zero (`!isNullPublicKey32`) |
| `32..63` | `32B` | `destinationPublicKey32` | raw 32B FourQ pubkey / contract ID | Non-zero (`!isNullPublicKey32`) |
| `64..71` | `8B` | `amount` | `int64` LE (`readI64LE`) | `0n <= amount <= 9_223_372_036_854_775_807n` (`MAX_I64`) |
| `72..75` | `4B` | `tick` (`targetTick`) | `uint32` LE (`readU32LE`) | `tick >= 1 && tick <= 0xffffffff` |
| `76..77` | `2B` | `inputType` | `uint16` LE (`readU16LE`) | `0..65535` (`0` = std transfer; `20811` = `QKP1`) |
| `78..79` | `2B` | `inputSize` | `uint16` LE (`readU16LE`) | `0..880` (`MAX_INPUT_SIZE`); MUST equal `raw.byteLength - 80` (unsigned) or `raw.byteLength - 144` (signed) |
| `80 .. 80+inputSize-1` | `inputSize` B | `inputBytes` | raw binary payload | Exact length `inputSize` |
| `80+inputSize .. 143+inputSize` | `64B` | `signature64` *(signed only)* | FourQ `SchnorrQ` sig | Valid over `K12(raw[0..80+inputSize-1], 32)` |

```ts
// src/core/tx-codec.ts
import { MAX_INPUT_SIZE, SIGNATURE_LENGTH, TRANSACTION_HEADER_SIZE } from '@qubic-labs/core'

export const QAIRGAP_HEADER_SIZE = TRANSACTION_HEADER_SIZE // 80
export const QAIRGAP_SIGNATURE_SIZE = SIGNATURE_LENGTH     // 64
export const QAIRGAP_MAX_INPUT_SIZE = MAX_INPUT_SIZE       // 880
export const QAIRGAP_MAX_QR_INPUT_SIZE = 300               // Single-QR payload cap (v0.1)
export const QAIRGAP_MAX_QR_WIRE_BYTES = 950               // Single-QR total JSON cap (<= QR V25-M)

export interface DecodedUnsignedTx {
  sourcePublicKey32: Uint8Array
  sourceIdentity: string
  destinationPublicKey32: Uint8Array
  destinationIdentity: string
  amountQu: bigint
  tick: number
  inputType: number
  inputSize: number
  inputBytes: Uint8Array
  rawUnsignedBytes: Uint8Array
}

export interface DecodedSignedTx extends DecodedUnsignedTx {
  signature64: Uint8Array
  rawSignedBytes: Uint8Array
  signatureValid: boolean
}

export interface EncodeUnsignedTxParams {
  sourceIdentity: string
  destinationIdentity: string
  amountQu: bigint
  tick: number
  inputType: number
  inputBytes?: Uint8Array
}

/**
 * Accepts QAirgap's own 11x5 grouped paper format ("abcde fghij ...") by stripping
 * internal spaces/tabs/newlines before delegating to `parseAndValidateSeedInput`.
 * Also returns diagnostic hints if uppercase letters or non-ASCII homoglyphs were typed.
 */
export function parseAirgapSeedInput(rawInput: string): {
  normalized: string
  kind: SeedKind
  hadWhitespace: boolean
}

export function encodeUnsignedTx(params: EncodeUnsignedTxParams): Uint8Array
export function decodeUnsignedTx(rawBytes: Uint8Array): DecodedUnsignedTx
export function decodeSignedTx(rawBytes: Uint8Array): DecodedSignedTx
export function cloneUnsignedTxWithTick(rawUnsigned: Uint8Array, newTick: number): Uint8Array
export function assembleSignedTx(rawUnsigned: Uint8Array, signature64: Uint8Array): Uint8Array

/**
 * Signs an unsigned tx via `@qubic-labs/core` `signTransaction` inside `withDerivedSubSeed`,
 * enforcing `derivedPublicKey32 === decoded.sourcePublicKey32` (hard wrong-key block).
 * Zeroizes `subSeed32` unconditionally in `finally`.
 */
export function signUnsignedTxWithSeed(params: {
  seedInput: string
  rawUnsignedBytes: Uint8Array
}): Promise<{
  signedTxBytes: Uint8Array
  signature64: Uint8Array
  txId: string
  sourceIdentity: string
  tick: number
}>
```

### 2.2 QR & File Bundle Schemas + Unified K12 Domain-Separated Checksums (`src/core/bundle-schema.ts`)

**Unified Domain-Separator Convention (trailing `|` on ALL tags):**
- Unsigned bundle checksum (`8` uppercase hex chars = `4B`):
  `chk = bytesToHex(k12Hash(utf8ToBytes("QAIRGAP-UB-V1|" + net + "|" + lt + "|" + ep + "|" + b + "|" + ts.join(",") + "|" + (lbl ?? "")), 4), true)`
- Signed bundle checksum (`8` uppercase hex chars = `4B`):
  `chk = bytesToHex(k12Hash(utf8ToBytes("QAIRGAP-SB-V1|" + net + "|" + b + "|" + sigs.map(x => `${x.t}:${x.s}`).join(",")), 4), true)`
- Seed fingerprint (`8` uppercase hex chars): `K12("QAIRGAP-FP-V1|" || publicKey32, 4)`
- Watchlist hash (`64` lowercase hex chars): `K12("QAIRGAP-WL-V1|" || identityUpperUtf8, 32)`

**Strict Input Hygiene:** Reject raw JSON text `> 65_536` bytes (`64 KB`), disallow `__proto__`/`constructor`/`prototype` keys via allowlist parsing, reject non-canonical Base64 (must round-trip without whitespace), enforce `lbl` matches `/^[\x20-\x7E]{0,48}$/` (blocks newlines & Unicode RTL-override spoofing), enforce `ts.length === 1 || ts.length === 3`, `sigs.length === 1 || sigs.length === 3`, strictly ascending ticks, `ts[0] === baseTx.tick`, and `sigs[0].t === baseTx.tick`. Cross-kind errors MUST return a typed error code (`WRONG_BUNDLE_KIND`) so UI tells the user *which device* to scan the QR on!

```ts
// src/core/bundle-schema.ts
export type QAirgapNetworkCode = 'm' | 't' | 'c' // Untrusted UI hint! NOT bound to Qubic 80B tx header.

export interface UnsignedBundleV1 {
  v: 1
  k: 'u'
  net: QAirgapNetworkCode
  lt: number        // Watch liveTick snapshot (uint32)
  ep: number        // Watch epoch snapshot (uint16)
  b: string         // Canonical Base64 of base unsigned tx (80 + inputSize bytes); header tick === ts[0]
  ts: number[]      // Strictly ascending targetTicks: length 1 OR 3
  lbl?: string      // Optional printable ASCII note (/^[\x20-\x7E]{0,48}$/), included in chk, NOT signed on-chain
  demo?: true       // Present ONLY in Practice Mode; Signer & Watch block real signing/broadcasting when true!
  chk: string       // 8 uppercase hex chars (4B K12 over canonical fields including lbl)
}

export interface SignedTickVariantV1 {
  t: number         // uint32 targetTick
  s: string         // Canonical Base64 of 64-byte SchnorrQ signature (88 chars)
}

export interface SignedBundleV1 {
  v: 1
  k: 's'
  net: QAirgapNetworkCode
  b: string         // Echoed verbatim from UnsignedBundleV1.b
  sigs: SignedTickVariantV1[] // length 1 OR 3; strictly ascending t; sigs[0].t === baseTx.tick
  demo?: true       // Present ONLY in Practice Mode; Watch NEVER broadcasts demo bundles!
  chk: string       // 8 uppercase hex chars (4B K12)
}

export type TransportRecommendation = 'qr-ok' | 'file-required'

export type BundleParseErrorCode =
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_JSON'
  | 'WRONG_BUNDLE_KIND'
  | 'SENSITIVE_KIT_DETECTED'
  | 'UNSUPPORTED_VERSION'
  | 'CHECKSUM_MISMATCH'
  | 'INVALID_STRUCTURE'
  | 'INVALID_SIGNATURE'

export class QAirgapBundleError extends Error {
  readonly code: BundleParseErrorCode
  constructor(code: BundleParseErrorCode, message: string)
}

export function detectSensitiveRecoveryKitJson(rawText: string): boolean
export function createUnsignedBundle(params: {
  net: QAirgapNetworkCode
  liveTick: number
  epoch: number
  baseUnsignedTx: Uint8Array
  targetTicks: number[]
  label?: string
  demo?: boolean
}): { bundle: UnsignedBundleV1; json: string; byteLength: number; transport: TransportRecommendation }
// transport === 'qr-ok' strictly iff inputSize <= QAIRGAP_MAX_QR_INPUT_SIZE && byteLength <= QAIRGAP_MAX_QR_WIRE_BYTES

export function parseAndVerifyUnsignedBundle(rawText: string): {
  bundle: UnsignedBundleV1
  baseTx: DecodedUnsignedTx
  expandedTxs: DecodedUnsignedTx[]
}

export function createSignedBundle(params: {
  net: QAirgapNetworkCode
  baseUnsignedTx: Uint8Array
  variants: Array<{ tick: number; signature64: Uint8Array }>
  demo?: boolean
}): { bundle: SignedBundleV1; json: string; byteLength: number; transport: TransportRecommendation }

export function parseAndVerifySignedBundle(
  rawText: string,
  expectedBaseB64?: string, // If Watch has active session, checks bundle.b === expectedBaseB64
): Promise<{
  bundle: SignedBundleV1
  matchesActiveSession: boolean | null
  expandedSignedTxs: Array<{
    tick: number
    txId: string
    decoded: DecodedSignedTx // signatureValid MUST be true (unless bundle.demo === true)
  }>
}>
```

### 2.3 Plain-English Review Decoder API (`src/core/review-decoder.ts`)

```ts
// src/core/review-decoder.ts
export type TxClassification = 'standard-transfer' | 'qkp1-anchor' | 'unknown-custom'
export type RiskLevel = 'normal' | 'caution' | 'danger'

export interface ReviewFieldRow {
  label: string
  value: string
  whatIsThis?: string            // One-sentence plain-English microcopy (Noob Requirement #10)
  monospace?: boolean
  emphasis?: 'normal' | 'highlight' | 'warn' | 'danger'
}

export interface PlainEnglishTxReview {
  classification: TxClassification
  headline: string               // Plain-English headline (e.g. "QKeep Check-In (\"I'm Alive\" Proof)")
  riskLevel: RiskLevel
  requiresExplicitDangerAck: boolean // true on unknown inputType, watchlist hit, or anomalous QKP1
  nonMainnetReplayWarning: string | null // Non-null whenever net !== 'm' (P0-4)
  watchlistAlert: string | null  // Non-null if source or destination hits offline watchlist (P1-5)
  warnings: string[]
  summaryRows: ReviewFieldRow[]
  payloadRows: ReviewFieldRow[]  // Populated for all 6 QKP1 opcodes or unknown-payload breakdown
  rawPayloadHex: string
  isSelfTransfer: boolean
  inputType: number
  inputSize: number
}

export function buildPlainEnglishReview(params: {
  baseTx: DecodedUnsignedTx
  targetTicks: number[]
  liveTickHint?: number
  epochHint?: number
  net: QAirgapNetworkCode
  watchlist?: LoadedWatchlist | null
  isDemo?: boolean
}): PlainEnglishTxReview
```

### 2.4 Seed Generator & Dice Entropy API (`src/core/entropy.ts`)

```ts
// src/core/entropy.ts
export type DiceEntropyMode = 'hybrid-csprng-xor-dice' | 'csprng-only' | 'dice-only-deterministic'

export interface DiceQualityCheck {
  valid: boolean
  rollCount: number
  distinctFaces: number
  shannonBitsPerRoll: number
  maxRun: number
  maxPeriodMatchRatio: number
  rejectionReason: string | null
}

export interface GenerateSeedWithDiceParams {
  mode: DiceEntropyMode
  diceRolls?: string
  extraUserEntropy?: string
  getRandomValues?: (buf: Uint8Array) => Uint8Array
}

export interface GeneratedSeedResult {
  seed55: string
  groupedSeed55: string          // "abcde fghij ... " (11 space-separated 5-char blocks)
  identity: string
  publicKeyHex: string
  mode: DiceEntropyMode
  diceRollCount: number
  estimatedDiceBits: number
  rejectionCount: number
  k12FingerprintHex: string      // First 8 uppercase hex chars of K12("QAIRGAP-FP-V1|" || publicKey32, 4)
}

export function normalizeDiceRolls(raw: string): string
export function validateDiceQuality(normalizedDice: string, minRolls: number): DiceQualityCheck
export function generateSeedWithDice(params: GenerateSeedWithDiceParams): Promise<GeneratedSeedResult>
```

### 2.5 Offline Weak-Seed Auditor API (`src/core/seed-auditor.ts`)

```ts
// src/core/seed-auditor.ts
export type AuditVerdict = 'PASS' | 'WARN' | 'FAIL'

export interface WatchlistSnapshotV1 {
  schema: 'qairgap-watchlist-v1'
  label: string
  updatedAt: string
  /** Raw 60-char identities (normalized uppercase) OR 64-hex K12("QAIRGAP-WL-V1|" || identityUpperUtf8, 32). */
  format: 'identities' | 'k12-hashes'
  entries: string[]
}

export interface LoadedWatchlist {
  label: string
  updatedAt: string
  format: 'identities' | 'k12-hashes'
  lookupSet: Set<string> // Normalized: uppercase for 'identities', lowercase hex for 'k12-hashes'
}

export interface SeedAuditFinding {
  code:
    | 'LOW_SHANNON_ENTROPY'
    | 'LOW_UNIQUE_CHARS'
    | 'LONG_CHAR_RUN'
    | 'REPEATING_PERIOD'
    | 'ALPHABET_SEQUENCE'
    | 'KNOWN_TEST_OR_KEYBOARD_SEED'
    | 'SKEWED_CHAR_DISTRIBUTION'
    | 'WATCHLIST_MATCH'
  severity: 'warn' | 'fail'
  message: string
  metricValue: string
}

export interface SeedAuditReport {
  verdict: AuditVerdict
  plainLabel: 'Strong' | 'Caution' | 'Weak — Do Not Use'
  seedKind: SeedKind
  derivedIdentity: string
  shannonEntropyBitsPerChar: number
  uniqueCharCount: number
  maxConsecutiveRun: number
  maxCharFrequency: number
  chiSquaredStat: number
  findings: SeedAuditFinding[]
  watchlistChecked: string | null
  provenanceDisclaimer: string
}

export function parseWatchlistSnapshot(rawJson: string): LoadedWatchlist
export function checkIdentityAgainstWatchlist(identity: string, watchlist: LoadedWatchlist): boolean
export function auditSeedOffline(params: {
  seedInput: string
  watchlist?: LoadedWatchlist | null
}): Promise<SeedAuditReport>
```

---

## 3. State Machine & Transition / Access Matrix

### 3.1 End-to-End State Machine (Zero Double-Spend & Complete Error Paths)

```text
[WATCH: IDLE]
   │ (1) Enter 60-char address -> fetch balance + fresh liveTick N
   ▼
[WATCH: READY] ──(tick stale >15s)──► auto-refresh tick (reject backward tick jump across fallback RPCs)
   │ (2) Build Transfer (w/ >=50% balance confirm) OR QKeep Check-In (from chain history / public fields ONLY)
   │     (reject if JSON contains saltHex/heirSeed/wrapKeyHex/offchainClaim)
   ▼
[WATCH: UNSIGNED_EXPORTED] ──(freshTick > ts[last] - hardExpireMargin)──► [WATCH: EXPIRED_BEFORE_SIGN] ─► Rebuild
   │ (3) Photo-QR / Live QR / `.qubic-unsigned.json`
   ▼
[SIGNER: PREFLIGHT / IDLE]
   │ (4) "Take Photo of QR Code" (PRIMARY) OR Live Camera OR File/Paste
   ├──(bad JSON / bad K12 chk / wrong kind / >64KB / inputSize >880)──► [SIGNER: REJECTED_INVALID]
   ▼
[SIGNER: REVIEWING] (Plain-English card; persistent warning if net !== 'm'; crimson ack if unknown/watchlist/anomalous)
   │ (5) Enter 11x5 grouped seed (or desktop vault file) & tap Sign
   ├──(derived identity !== baseTx.sourceIdentity)──► [SIGNER: WRONG_KEY_ERROR] (hard block)
   ▼
[SIGNER: SIGNED_EXPORTED] (Large QR + Fullscreen toggle + Download `.qubic-signed.json`; subSeed32 zeroized)
   │ (6) Scan Signed QR / Upload JSON on Watch
   ▼
[WATCH: VERIFYING_SIGNED] -> parseAndVerifySignedBundle(raw, activeBaseB64) + fetch FRESH liveTick M
   ├──(demo === true)──────────────────────────────► [WATCH: DEMO_COMPLETE] (NEVER broadcasts!)
   ├──(bad chk OR invalid SchnorrQ sig)────────────► [WATCH: SIG_VERIFY_FAILED] (hard block)
   ├──(all variants remaining < hardExpireMargin)──► [WATCH: EXPIRED_ALL_VARIANTS] (hard block -> rebuild)
   ├──(txId already in localStorage dedup log)─────► [WATCH: DUPLICATE_WARNING]
   ├──(signedBundle.b !== activeUnsignedBundle.b)──► [WATCH: SESSION_MISMATCH_WARN] (confirm to proceed)
   ▼
[WATCH: BROADCASTING] (Snapshot `beforeBal = getBalance(source)` first if amountQu > 0n!)
   ├──(HTTP 4xx deterministic reject, e.g. "greater than max tick")──► [WATCH: BROADCAST_REJECTED]
   ├──(timeout / network drop / HTTP 5xx)────────────────────────────► [WATCH: BROADCAST_UNCERTAIN] ─┐
   │                                                                  (record txId in dedup cache!)    │
   ▼ (HTTP 2xx accepted -> record txId in dedup cache)                                                ▼
[WATCH: POLLING_INCLUSION] (every 4s: getTickSnapshot + getLastProcessedTick + getTransactionByHash(txId))
   ├──(found at tick == t AND (amountQu === 0n || record.moneyFlew === true))──► [WATCH: CONFIRMED]
   ├──(found at tick == t AND amountQu > 0n AND record.moneyFlew === false)────► [WATCH: FAILED_ON_CHAIN]
   ├──(archiverProcessedTick >= t AND tx === null):
   │     ├──(amountQu === 0n && isSelfTransfer && next variant ready)──────────► [WATCH: AUTO_FAILOVER_0QU] ─► BROADCASTING
   │     ├──(amountQu > 0n && next variant ready && balanceProofUnchanged)─────► [WATCH: CONFIRM_MANUAL_FAILOVER] ─(user click)─► BROADCASTING
   │     └──(no viable variant left OR balance changed unexpectedly)───────────► [WATCH: DROPPED_OR_CHECK_BALANCE]
```

### 3.2 Complete Transition & Failure Matrix

| Stage | Device | Trigger / Failure Condition | Exact System Action | User-Facing Recovery Copy (What Happened + Next Step) |
|---|---|---|---|---|
| Watch Build | Online | `amountQu === 0n && balanceQu < 1n` | Hard block | *"Qubic requires at least 1 Qu in your wallet before it accepts a free check-in. Send 1+ Qu to this address first, then refresh."* |
| Watch Build | Online | `amountQu > 0n && amountQu * 2n >= balanceQu` | `>= 50%` balance confirmation modal | *"You are sending `X Qu` (`Y%` of your wallet balance) to `ABCD...WXYZ`. Double-check the address before continuing."* |
| Watch Build | Online | Pasted/uploaded JSON contains `saltHex`/`heirSeed`/`wrapKeyHex`/`offchainClaim` | Hard reject (`SENSITIVE_KIT_DETECTED`) | *"STOP — that file contains private recovery secrets. Never load `Heir_Recovery_Kit.json` on an online computer. Use 'Load from Blockchain' instead."* |
| Watch Build | Online | `inputSize > 300` OR `byteLength > 950` | Auto-switch to **`File Transfer Only`** | *"This payload is too large for one QR code. Download the `.qubic-unsigned.json` file and copy it via USB/SD card."* |
| Watch Build | Online | `lead < minSafeLead` (`60` mainnet / `10` testnet) | Hard reject in `tick-lead.ts` | *"Lead time is too short for Qubic's clock. Increased to the safe minimum."* |
| Signer Import | Offline | Live camera unavailable or denied | Photo-QR button already primary; show file upload | *"Use 'Take Photo of QR Code' (works offline without camera permissions) or tap 'Load File Instead'."* |
| Signer Import | Offline | Bad JSON / bad `chk` / `WRONG_BUNDLE_KIND` | `REJECTED_INVALID` | Bad `chk`: *"Couldn't read that QR clearly. Hold phone slightly further back, raise brightness to 80%+, or tap 'Use File Instead'."* Wrong kind: *"That's a Signed QR — scan it on your Online PC to send it, not here!"* |
| Signer Review | Offline | `bundle.net !== 'm'` | Non-dismissible replay banner | *"WARNING: Qubic signatures are NOT locked to Testnet. Any signature you make here can also work on MAINNET. Never use a Mainnet seed for Testnet."* |
| Signer Review | Offline | Unknown `inputType` OR `watchlist` hit OR anomalous `QKP1` | Crimson `danger` card + mandatory ack checkbox | *"UNRECOGNIZED ACTION (`inputType = N`). We cannot tell what this data does. Only sign if you built and checked these exact bytes."* |
| Signer Sign | Offline | Loaded seed address `!== baseTx.sourceIdentity` | Hard block (`WRONG_KEY_ERROR`) | *"Wrong wallet seed! This request belongs to `ABCD...WXYZ`, but your seed unlocks `EFGH...1234`. Check which wallet you meant to use."* |
| Watch Verify | Online | `verifyRawMessageSignature === false` | Hard block (`SIG_VERIFY_FAILED`) | *"Signature check failed — the QR may be damaged or tampered with. Nothing was sent. Re-scan or re-sign on your Offline Phone."* |
| Watch Verify | Online | `remainingTicks < hardExpireMargin` (`35` mainnet / `5` testnet) | Mark variant `EXPIRED` | *"That time slot expired before it was sent — **no funds moved and nothing was lost**. Tap 'Refresh & Rebuild QR' to try again."* |
| Watch Broadcast | Online | HTTP 4xx (e.g. `"greater than max tick"`) | `BROADCAST_REJECTED` | *"The Qubic node rejected this time slot (`<reason>`). No funds moved. Wait ~1 minute or rebuild with a shorter window."* |
| Watch Broadcast | Online | Network drop / timeout / HTTP 5xx | `BROADCAST_UNCERTAIN` -> `POLLING_INCLUSION` | *"Connection dropped while sending — the network may still have received it. Watching the blockchain until tick `<t>` settles before allowing any retry."* |
| Watch Poll | Online | `amountQu > 0n && record.moneyFlew === false` | `FAILED_ON_CHAIN` | *"Transaction reached tick `<t>`, but **0 Qu moved** (insufficient balance or contract error). Check your balance before trying again."* |
| Watch Poll | Online | `archiverProcessedTick >= t1 && tx === null` (`amountQu === 0n` self-anchor) | `AUTO_FAILOVER_0QU` -> broadcast `t2` | *"Slot 1 missed a busy tick — automatically trying Slot 2 (`t2`) now..."* |
| Watch Poll | Online | `archiverProcessedTick >= t1 && tx === null` (`amountQu > 0n`) + balance unchanged at `afterBal.tick >= t1` | `CONFIRM_MANUAL_FAILOVER` (explicit user click!) | *"Verified: Slot 1 missed tick `<t1>` and your balance did NOT change. Click 'Send Slot 2 Now' to retry safely."* |

---

## 4. Plain-English Transaction Review Spec (Signer Screen)

Every field below MUST be decoded directly from `baseUnsignedTx` bytes (`decodeUnsignedTx`) — NEVER trusted from unsigned JSON helper fields!

### 4.1 Always-Visible Header Strip
- **Practice Banner (if `bundle.demo === true`):** Bright purple banner: **`PRACTICE MODE — FAKE TEST TRANSACTION (NEVER SENT ON-CHAIN)`**.
- **Non-Mainnet Warning (if `bundle.net !== 'm'`, P0-4):** Persistent non-dismissible crimson/amber banner explaining Qubic has no chain ID and any signature created here is valid on Mainnet.
- **Watchlist Alert (if `sourceIdentity` or `destinationIdentity` hits `watchlist`, P1-5):** Persistent crimson banner: **`WATCHLIST MATCH — <watchlist.label>`** (`riskLevel = 'danger'`, requires explicit danger acknowledgment).
- **Plain-English Action Badge:**
  - `Send Qu` (`inputType === 0 && inputSize === 0`, blue)
  - `QKeep Check-In / Vault Action` (`inputType === 20811` AND `tryDecodeOffchainAnchor(inputBytes) !== null`, emerald)
  - `UNRECOGNIZED CUSTOM ACTION` (crimson — for ALL other `inputType`s including `20819`, or `inputType === 0` with `inputSize > 0`, or malformed `20811`!)
- **From (Your Wallet):** full 60-char address in 4-char blocks (`AAAA BBBB ...`), first 8 & last 8 bolded.
- **To (Recipient):** full 60-char address + pill: `Your Own Wallet (Self-Transfer)` (emerald) or `External Wallet` (amber).
- **Amount:** large plain-English formatted amount (e.g., `0 Qu (Free — No Funds Leave Wallet)` or `1,000,000,000 Qu (1 Billion Qu)`).
- **Time Window:**
  - Single: `Valid for ~4 to 8 minutes` *(collapsible Technical Details: `Tick 86,000,240`, `+240 from 86,000,000`)*.
  - 3-Tick Safety Net: `Auto-Retry Safety Window (3 Time Slots)` — *"Only ONE slot is ever sent."* *(Technical Details lists exact 3 ticks)*.
- **Unverified Note (if `bundle.lbl` present):** muted gray box labeled `Unverified note from Online PC (not recorded on blockchain)`.

### 4.2 Case A: Standard Transfer (`inputType === 0 && inputSize === 0`)
- `riskLevel = 'normal'` (or `'caution'` if `amountQu === 0n`: *"0 Qu transfer with no data — did you mean to send a QKeep check-in?"*).

### 4.3 Case B: QKeep `QKP1` Anchor — All 6 Opcodes (`inputType === 20811`, valid `tryDecodeOffchainAnchor`)

| Opcode | Plain-English Headline | Decoded `payloadRows` (with "What is this?" Microcopy) | Anomaly -> `danger` Escalation |
|---|---|---|---|
| `0x01` `HEARTBEAT` (`64B`) | **QKeep Check-In ("I'm Alive" Proof)** | `Vault Instance (#nonce)`, `Grace Window` (*"Time before reminders start"*), `Reminder (Nudge) Window`, `Challenge Window`, `Heir Kit Code` (`kitCheckTagHex` — *"Matches the code printed on your Heir Recovery Kit"*), `Heir Commitment` (`first 12…last 6`), `Kit Security` (`Passphrase-Locked` / `Bearer`), `Epoch Hint` | Escalate to `danger` if `amountQu > 0n` OR `!isSelfTransfer` |
| `0x02` `EXTEND_GRACE` (`64B`) | **QKeep Vacation Pause (+N Weeks)** | All `0x01` fields PLUS **`Extra Pause Time:`** `+extraGraceEpochs ep (~duration)` (*"Extends your deadline while away"*) | Escalate to `danger` if `amountQu > 0n` OR `!isSelfTransfer` |
| `0x03` `UPDATE_BENEFICIARY` (`56B`) | **QKeep Change Heir (Rotate Beneficiary)** | `Vault Instance (#nonce)`, `New Heir Kit Code` (`newKitCheckTagHex`), `New Heir Commitment` (`newBeneficiaryCommitHex`), `New Kit Security` (`flags`), `Epoch Hint` (*"Takes effect after a safety delay"*) | Escalate to `danger` if `amountQu > 0n` OR `!isSelfTransfer` |
| `0x04` `CLAIM_INITIATE` (`84B`) | **QKeep Start Inheritance Claim** | `Vault Instance (#nonce)`, **`Revealed Heir Address:`** `beneficiaryIdentity` (*"Publishes your heir's address publicly on-chain and starts the veto countdown"*), `Commitment Salt` (`saltHex` in Technical Details), `Epoch Hint` | Escalate to `danger` if `amountQu > 0n` OR `!isSelfTransfer` |
| `0x05` `CLAIM_FINALIZE` (`52B`) | **QKeep Finalize Inheritance Sweep** | `Vault Instance (#nonce)`, `Linked Claim Tx` (`claimInitiateTxId`), **`Sweep Amount:`** `formatQu(amountQu)` to `destinationIdentity` (*"Moves vault funds to the heir after the challenge window"*) | Highlight `emphasis: 'warn'` if `amountQu > 0n` |
| `0x06` `CANCEL_WITHDRAW` (`20B`) | **QKeep Close / Deactivate Vault** | `Vault Instance (#nonce)`, `Action:` `Deactivate in place (0 Qu)` OR **`Close & Move <amountQu> to <destinationIdentity>`**, `Epoch Hint` | Highlight `emphasis: 'warn'` if `amountQu > 0n && !isSelfTransfer` |

### 4.4 Case C: Unknown `inputType` or Malformed Payload
- `riskLevel = 'danger'`, `requiresExplicitDangerAck = true`.
- Displays `inputType` (decimal + hex), `inputSize`, 16-byte-row hex dump + safe printable-ASCII preview.
- Sign button disabled until user checks: *"I understand QAirgap cannot read this data, and I personally verified the raw hex bytes."*

---

## 5. Canonical Tick-Lead Engine (`src/core/tick-lead.ts`)

### 5.1 Single Source of Truth Constants (Harmonized Across All Sections)

| Parameter | Mainnet (`'m'`) & Remote Custom (`'c'`) | Local Testnet (`'t'`) & Localhost Custom (`'c'`) | Notes / Probe Status |
|---|---:|---:|---|
| `minBuildLeadTicks` | **`60`** | **`10`** | Enforces Dec 24 `+30` mainnet drop ground truth |
| `defaultSingleLeadTicks` | **`240`** | **`30`** | ~4–8 min at 1–2s/tick |
| `safetyNetOffsets` | **`[120, 240, 360]`** (VERIFIED Dec 25) | **`[30, 60, 90]`** | Mainnet outer `+360` verified by `[VERIFY #1]` — all three INCLUDED at exact target tick |
| `maxRecommendedLeadTicks` | **`420`** | **`240`** | Clamped per `[VERIFY #1]` Dec 25: `maxIncludedDelta (480) − 60` |
| `broadcastReadyMinTicks` | **`60`** | **`10`** | `remaining >= 60` -> `ready` (green) |
| `broadcastHardExpireTicks` | **`35`** | **`5`** | `remaining < 35` -> hard-blocked `expired` (crimson); `35..59` -> `too-close-risky` (amber checkbox) |
| `tickSnapshotMaxAgeMs` | `15_000` | `5_000` | Auto-refresh before build & broadcast |
| `archiverLagWarnTicks` | `60` | `15` | Kept per `[VERIFY #7-NEW]` Dec 25: steady lag ~0-2; post-halt backlog may exceed briefly — P0-1 failover gates on archive PROGRESSION, not lag magnitude |

*(Guard: reject any computed `targetTick > 0xffffffff` to prevent `uint32` wraparound; Watch tracks `highestObservedTick` per network session and warns/retries if a lagging fallback RPC returns an older tick than already observed.)*

### 5.2 Archive-Gated Failover & Exact Signatures

```ts
export type TickLeadMode = 'single' | 'safety-net-3'

export interface NetworkTickProfile {
  minBuildLeadTicks: number
  defaultSingleLeadTicks: number
  safetyNetOffsets: readonly [number, number, number]
  maxRecommendedLeadTicks: number
  broadcastReadyMinTicks: number
  broadcastHardExpireTicks: number
}

export function resolveTickProfile(net: QAirgapNetworkCode, rpcUrl?: string): NetworkTickProfile
export function computeTickPlan(params: {
  liveTick: number
  net: QAirgapNetworkCode
  rpcUrl?: string
  mode: TickLeadMode
  customLeadTicks?: number
}): { mode: TickLeadMode; liveTickAtBuild: number; targetTicks: number[]; estSecondsRange: Array<{ tick: number; minSec: number; maxSec: number }> }

export type VariantBroadcastEligibility =
  | { status: 'ready'; remainingTicks: number; warning: string | null }
  | { status: 'too-close-risky'; remainingTicks: number; warning: string }
  | { status: 'expired'; remainingTicks: number; reason: string }

export function evaluateVariantEligibility(params: {
  targetTick: number
  freshLiveTick: number
  net: QAirgapNetworkCode
  rpcUrl?: string
}): VariantBroadcastEligibility

export interface BalanceSpendSnapshot {
  tick: number
  outgoingAmountQu: bigint
  numberOfOutgoingTransfers: number
  latestOutgoingTransferTick?: number
}

export type FailoverDecision =
  | { action: 'wait-for-archiver'; reason: string }
  | { action: 'auto-failover-0qu'; nextTick: number; nextTxId: string }
  | { action: 'require-manual-confirm'; nextTick: number; nextTxId: string; balanceProofSummary: string }
  | { action: 'halt-balance-changed'; reason: string }
  | { action: 'halt-no-variants'; reason: string }

/**
 * Enforces P0-1 double-spend lock:
 * 1. NEVER permits failover while `archiverProcessedTick < failedVariantTick`.
 * 2. Auto-failover ONLY when `amountQu === 0n && isSelfTransfer`.
 * 3. For `amountQu > 0n`, requires `afterBal.tick >= failedVariantTick` AND unchanged
 *    outgoing count & amount, and returns `require-manual-confirm` (NEVER auto-broadcasts).
 */
export function evaluateFailoverSafety(params: {
  failedVariantTick: number
  archiverProcessedTick: number
  txRecord: ArchivedTransactionRecord | null
  amountQu: bigint
  isSelfTransfer: boolean
  beforeBal?: BalanceSpendSnapshot | null
  afterBal?: BalanceSpendSnapshot | null
  variants: Array<{ tick: number; txId: string }>
  attemptedTxIds: ReadonlySet<string>
  freshLiveTick: number
  net: QAirgapNetworkCode
  rpcUrl?: string
}): FailoverDecision
```

**Epoch-Rollover Caution (Wed 12:00 UTC):** Qubic transitions epochs every Wednesday at 12:00 UTC, when ticks briefly pause and pending future-tick queues clear. Watch displays a non-blocking amber hint if local UTC time is within ±15 minutes of Wednesday 12:00 UTC: *"Weekly Qubic epoch changeover is near — wait a few minutes after 12:00 UTC before signing time-sensitive transactions."*

---

## 6. Dice-Roll Entropy Design (`src/core/entropy.ts`)

### 6.1 Pre-K12 Dice Validation (Defeats K12 Whitening Trap, P1-6)

Before hashing `normalizedDice` through `K12`, `validateDiceQuality()` MUST reject patterned/low-entropy inputs:
1. Length: `>= 50` rolls (`hybrid-csprng-xor-dice`, recommended `100` rolls = `258.5 bits`) or `>= 100` rolls (`dice-only-deterministic`). Only `'1'..'6'` allowed after stripping whitespace/hyphens.
2. **Distinct faces:** At least **5 distinct faces** (`1..6`) present (`P(<=4 faces in 50 fair d6 rolls) ≈ 2.4 × 10^-8`).
3. **Dice Shannon entropy:** `H_dice >= 2.00 bits/roll` (fair d6 = `2.585 bits/roll`; catches heavily loaded/biased entries).
4. **Identical run:** Max consecutive identical roll `< 10` (blocks `"1".repeat(100)`).
5. **Repeating period:** For every `p ∈ 1..6`, matching fraction over `i = p .. len - 1` divided by `(len - p)` MUST be `< 0.60` (blocks `"123456".repeat(17)`).

### 6.2 Exact Mixing Order & Unbiased Rejection Sampling

1. Collect `csprng64 = (mode === 'dice-only-deterministic') ? new Uint8Array(64) : getRandomValues(new Uint8Array(64))` (64 random bytes).
2. Hash physical dice via `K12` (KT128 XOF, 256-bit sponge capacity — 128-bit collision / 256-bit preimage security, matching Qubic's own 256-bit K12 subseed derivation):
   - `dicePreimage = utf8ToBytes("QAIRGAP-DICE-V1|" + normalizedDice + "|" + (extraUserEntropy ?? ""))`
   - `diceHash64 = (mode === 'csprng-only') ? new Uint8Array(64) : k12Hash(dicePreimage, 64)` (64 XOF bytes).
3. **Independent XOR Combine:** `mixed64[i] = csprng64[i] ^ diceHash64[i]` (`i = 0..63`).
   - **Broken-CSPRNG Proof:** For independent `X` (`csprng64`) and `Y` (`diceHash64`), `H_min(X XOR Y) >= max(H_min(X), H_min(Y))`. Even if `csprng64` is completely predictable/zeroed (like Oct 2026's `Math.random()`), `mixed64` retains the full min-entropy of 100 physical d6 rolls (~258.5 bits).
4. **K12 Counter Stream + Unbiased Rejection Sampling (`< 234`):**
   - While `chars.length < 55`:
     - `blockInput = concatBytes(utf8ToBytes("QAIRGAP-SEED55-V1|"), mixed64, u32le(counter))` (86 bytes)
     - `block64 = k12Hash(blockInput, 64)`
     - For each byte `b` in `block64`: if `b < 234` (`9 × 26`, exact match to `qubic-keys.ts:70`), emit `String.fromCharCode(97 + (b % 26))`; else increment `rejectionCount` and discard (`22/256 = 8.59%` discard -> zero modulo bias).
     - `zeroize(blockInput, block64)`; increment `counter`.
5. `zeroize(csprng64, diceHash64, mixed64, dicePreimage)` in `finally`.

---

## 7. Offline Weak-Seed Auditor (`src/core/seed-auditor.ts`)

### 7.1 Concrete Thresholds (`qubic55` & Scaled `hex64`, Verified by Monte Carlo)

| Check Code | Metric Formula | `qubic55` FAIL / WARN | `hex64` FAIL / WARN | True-Random FPR (`qubic55`) |
|---|---|---|---|---:|
| `LOW_SHANNON_ENTROPY` | `H = -sum(p_i * log2(p_i))` | `< 3.50` / `< 3.90` | `< 3.00` / `< 3.40` | `< 10^-7` / `< 10^-3` |
| `LOW_UNIQUE_CHARS` | Distinct chars in seed | `< 14` / `14..16` | `< 10` / `10..12` | `< 10^-9` / `< 5×10^-4` |
| `LONG_CHAR_RUN` | Longest consecutive identical char | `>= 5` / `4` | `>= 6` / `5` | `~1.07×10^-4` / `~2.5×10^-3` |
| `REPEATING_PERIOD` | Max over `p ∈ 1..11` of `count(s[i]===s[i-p], i=p..len-1) / (len-p)` | `>= 0.60` / `>= 0.45` | `>= 0.60` / `>= 0.45` | `< 10^-10` / `< 10^-5` |
| `ALPHABET_SEQUENCE` | Contiguous `+1`/`-1` run in `a..z` (`qubic55`) or `0..9a..f` (`hex64`) | `>= 6` / `5` | `>= 7` / `6` | `~1.8×10^-5` / `~4×10^-4` |
| `KNOWN_TEST_OR_KEYBOARD_SEED` | Exact match against enumerated built-in list OR `>= 8` contiguous QWERTY row chars | Match (`FAIL`) | Match (`FAIL`) | `< 10^-8` |
| `SKEWED_CHAR_DISTRIBUTION` | `maxFreq` OR Pearson `chi2` (`df=25` / `df=15`) | `maxFreq >= 12` / `maxFreq >= 10` or `chi2 > 52.62` | `maxFreq >= 16` / `maxFreq >= 12` or `chi2 > 37.70` | `< 10^-6` / `~1.5×10^-3` |
| `WATCHLIST_MATCH` | `checkIdentityAgainstWatchlist(derivedIdentity, watchlist)` | Match (`FAIL`) | Match (`FAIL`) | `0` |

*(Combined true-random `any_warn` rate for `qubic55` is `~0.3%`, and for `hex64` is `< 0.5%`.)*

**Exact Built-In Known Dev/Weak Seeds (Enumerated — No Ellipses):**
- `'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'` (QKeep test seed)
- `'qkeepdevseeddonotuseonmainnetxxxxxxxxxxxxxxxxxxxxxxxxxx'` (QKeep devnet seed)
- All 26 constant seeds `'a'.repeat(55)` .. `'z'.repeat(55)` and all 16 constant hex seeds `'0'.repeat(64)` .. `'f'.repeat(64)`
- Any `>= 8`-char contiguous substring (forward or reversed) of `'qwertyuiop'`, `'asdfghjkl'`, `'zxcvbnm'`

### 7.2 Watchlist Normalization & Mandatory Oct-2026 Disclaimer
- `parseWatchlistSnapshot`: normalizes `'identities'` entries via `.trim().toUpperCase()` (validates `isValidQubicAddress`), normalizes `'k12-hashes'` entries via `.trim().toLowerCase()` (validates `/^[0-9a-f]{64}$/`). Lookups compute `bytesToHex(k12Hash(utf8ToBytes("QAIRGAP-WL-V1|" + identity.trim().toUpperCase()), 32), false)` for hash watchlists.
- **Mandatory Provenance Disclaimer (Always Displayed):** *"This randomness check catches human-typed, repetitive, or biased seeds — NOT a hidden browser bug like Oct 2026's `Math.random()`. If this wallet was created on Safari/iPhone/iPad before Oct 18, 2026, move to a fresh QAirgap dice seed and check your public address (never your seed!) at `https://weak-seed-reclaim.qubic.org` (deadline May 1, 2027)."*

---

## 8. Storage Layouts, Verified Byte Counts & QR Capacity Budget

### 8.1 File Formats (Zero Persistent Seed Storage)
- **`.qubic-unsigned.json`:** `UnsignedBundleV1` (`QAirgap_Unsigned_<SRC8>_tick<T0>.qubic-unsigned.json`).
- **`.qubic-signed.json`:** `SignedBundleV1` (`QAirgap_Signed_<SRC8>_tick<T0>.qubic-signed.json`).
- **`.qairgap-receipt.json`:**
  ```ts
  export interface QAirgapReceiptV1 {
    schema: 'qairgap-receipt-v1'
    txId: string
    sourceIdentity: string
    destinationIdentity: string
    amountQu: string
    targetTick: number
    confirmedEpoch: number       // Resolved via rpc.getTickEpoch(targetTick) (P1-3)
    moneyFlew: boolean | null    // Verified === true for amountQu > 0n (P1-1)
    inputType: number
    inputSize: number
    inputDataHex: string
    signatureHex: string
    signedTxK12Hex: string
    endpointUsed: string
    confirmedAtIso: string
  }
  ```

### 8.2 Verified Wire Byte Counts & QR Capacity Budget (`qrcode@1.5.4`, ECC Level M = 15%)

Practical single-QR ceiling: **`inputSize <= 300` AND `byteLength <= 950`** (`<=` QR V25-M = 997B). Verified directly against `qrcode@1.5.4`:

| Scenario | Raw Tx Bytes | `b` (Base64) | `ts` / `sigs` Bytes | Actual JSON Wire Bytes (No `lbl` / Max 48B `lbl`) | Actual `qrcode` ECC-M Ver | Transport (v0.1) |
|---|---:|---:|---:|---:|---|---|
| **Unsigned — Std Transfer (1 tick)** | `80B` | `108B` | `8B` | **`196B`** / `253B` | V9-M (53×53) | **Single QR** |
| **Unsigned — Std Transfer (3-Tick Net)** | `80B` | `108B` | `26B` | **`214B`** / `271B` | V9-M / V11-M | **Single QR** |
| **Unsigned — QKP1 Check-In (1 tick, 64B)** | `144B` | `192B` | `8B` | **`280B`** / `337B` | V11-M (61×61) | **Single QR** |
| **Unsigned — QKP1 Check-In (3-Tick Net)** | `144B` | `192B` | `26B` | **`298B`** / `355B` | V11-M (61×61) | **Single QR** |
| **Signed — Std Transfer (1 tick)** | `144B` | `108B` | `110B` | **`276B`** | V11-M (61×61) | **Single QR** |
| **Signed — Std Transfer (3-Tick Net)** | `3×144B` | `108B` | `332B` | **`496B`** | V15-M (77×77) | **Single QR** |
| **Signed — QKP1 Check-In (1 tick, 64B)** | `208B` | `192B` | `110B` | **`360B`** | V12-M (65×65) | **Single QR** |
| **Signed — QKP1 Check-In (3-Tick Net)** | `3×208B` | `192B` | `332B` | **`580B`** | V17-M (85×85) | **Single QR** |
| **Signed — Max Single-QR Payload (300B, 1 tick)** | `444B` | `508B` | `110B` | **`676B`** | V17-M (85×85) | **Single QR** |
| **Signed — Max Single-QR Payload (300B, 3-Tick)** | `3×444B` | `508B` | `332B` | **`896B`** | V21-M (101×101) | **Single QR** |
| **Custom SC Payload (`301..880B`, 3-Tick)** | `445..1024B` | `508..1280B` | `332B` | `896..1668B` | V21..V29-M | **File Transfer Only** (Animated UR QR deferred to v0.2) |

---

## 9. Worked Numeric Timeline (Archive-Gated Failover)

**Scenario:** Principal signs a **QKeep Check-In (`QKP1` `HEARTBEAT`, `0 Qu`, `64B`)** using **Auto-Retry Safety Window (`+120 / +240 / +360`)**. Assume live tick speed `1.5s/tick`, RPC live lag `15 ticks` (`22.5s`), and Query V1 archive lag `25 ticks` (`37.5s` behind consensus).

| Wall Clock | Consensus Tick | RPC `tick-info` | Archiver `lastProcessedTick` | What Happens | State |
|---:|---:|---:|---:|---|---|
| `T + 0s` | `86,000,015` | `86,000,000` (`N`) | `85,999,990` | Watch builds `UnsignedBundleV1` (`298B`, QR V11-M) with `ts = [86000120, 86000240, 86000360]`. | `UNSIGNED_EXPORTED` |
| `T + 25s` | `86,000,032` | `86,000,017` | `86,000,007` | User taps **"Take Photo of QR Code"** on airplane-mode phone (`QAirgap_Signer.html`), reviews plain-English QKeep Check-In card. | `SIGNER: REVIEWING` |
| `T + 55s` | `86,000,052` | `86,000,037` | `86,000,027` | User enters 11×5 grouped seed, taps **Sign 3 Time Slots** (`<30ms`), renders Signed QR (`580B`, V17-M) with Fullscreen toggle. | `SIGNER: SIGNED_EXPORTED` |
| `T + 80s` | `86,000,068` | `86,000,053` (`M1`) | `86,000,043` | Watch scans Signed QR, verifies `signedBundle.b === activeBase` + all 3 `SchnorrQ` sigs, fetches `M1`: `t1` has `+67` (`>=60` READY). | `BROADCASTING` (`t1`) |
| `T + 82s` | `86,000,070` | `86,000,055` | `86,000,045` | Watch broadcasts **`t1 = 86,000,120`** ONLY, logs `txId_1` in `localStorage` dedup cache. *(Fast-path win: `t1` lands on consensus at `T+157.5s` and becomes visible in Archive at `>= T+195s`.)* | `POLLING_INCLUSION` (`t1`) |
| `T + 185s` | `86,000,138` | `86,000,123` | `86,000,113` | `liveTick > t1`, **but `archiverProcessedTick (113) < t1 (120)`!** Watch displays *"Waiting for archive to catch up to tick 86,000,120..."* and **BLOCKS failover** (prevents P0-1 double-spend!). | `POLLING_INCLUSION` (archive wait) |
| `T + 198s` | `86,000,147` | `86,000,132` (`M2`) | `86,000,122` | Now **`archiverProcessedTick (122) >= t1 (120)`** AND `getTransactionByHash(txId_1) === null` -> **`t1` is provably dead.** Since this is an idempotent `0-Qu` self-anchor and `t2 = 86,000,240` has `+108` (`>=60` READY), Watch auto-broadcasts **`t2`**! *(If `amountQu > 0n`, Watch checks unchanged balance at `afterBal.tick >= t1` and pauses for explicit user click!)* | `AUTO_FAILOVER_0QU` -> `t2` |
| `T + 380s` | `86,000,268` | `86,000,253` | `86,000,243` | `getTransactionByHash(txId_2)` returns confirmed record at `86,000,240`; `getTickEpoch(86,000,240)` resolves Epoch `232`. Watch discards `t3` and offers `.qairgap-receipt.json`. | **`CONFIRMED`** (`t2` wins) |

---

## 10. Security Analysis & Hardening

### 10.1 Threat Model Table

| Threat | Protected? | Mechanism / Residual Trust |
|---|---|---|
| Compromised online PC stealing seed | **YES** | Seed never enters Watch; Watch hard-rejects pasted `Heir_Recovery_Kit.json` (`P0-3`). |
| Malicious Watch altering dest/amount/payload | **YES** | Signer decodes raw 80B header + `QKP1` independently; unknown `inputType` triggers crimson ack gate. |
| Malicious Watch spoofing Testnet (`"net": "t"`) to harvest Mainnet sig | **YES (UI Gate)** | `bundle.net` is explicitly untrusted (no chain ID in Qubic 80B header); Signer shows non-dismissible Mainnet replay warning whenever `net !== 'm'` (`P0-4`). |
| Archive-lag double-spend on 3-Tick Safety Net | **YES** | Failover requires `archiverProcessedTick >= t1` + tx null; value transfers also verify unchanged balance at `tick >= t1` and require manual user click (`P0-1`). |
| Network exfiltration from `QAirgap_Signer.html` | **YES** | Physical air-gap + hard CSP `connect-src 'none'` + build-time checks for zero `src/net/` modules and zero `XMLHttpRequest`/`WebSocket`/`sendBeacon`/`window.open`/`href="http` (`P2-2`). |
| Compromised browser CSPRNG (Oct 2026 `Math.random()`) | **YES** | Pre-validated physical dice mixed via `CSPRNG XOR K12(dice)` + unbiased `<234` rejection sampling (`P1-6`). |
| Mobile keyboard learning seed / OS app-switcher thumbnail leak | **YES** | `autocomplete/autocorrect/autocapitalize="off"`, `spellcheck={false}`, `data-lpignore`/`data-1p-ignore`, `type="password"` toggle, auto-mask on `visibilitychange`/`blur`/`pagehide`, NO "Copy Seed" on Generate tab (`P1-9`). |
| Compromised offline OS / JS immutable-string heap / swap | **NO (Documented)** | Offline OS/display is trusted TCB; `Uint8Array` subseeds are zeroized in `finally`, but JS string immutability means users should close the Signer tab after wiping session (`P1-9`). |

### 10.2 Exact Hardened CSP Meta Tags

**`signer.html` (Offline Signer — Strict Zero-Network CSP):**
```html
<meta
  http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src 'none'; connect-src 'none'; font-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';"
/>
<link rel="icon" href="data:," />
```
*(Obsolete `media-src mediastream:` removed per P0-2; `video.srcObject` does not require `media-src`.)*

**`watch.html` (Online Watch-Only Companion):**
```html
<meta
  http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src 'none'; connect-src https: http://127.0.0.1:* http://localhost:*; font-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';"
/>
```

### 10.3 Input, Vault & Dedup Hygiene
- **Vault-File Import (`qubic-net-import.ts`):** Shown only when `Boolean(globalThis.crypto?.subtle)` (verified present on desktop Chromium `file://` via Eve's CDP probe; gracefully hidden if unavailable on mobile `file://`). Enforces `MemoryKiB <= 262_144` (256 MiB) and `TimeCost <= 10` before `argon2idAsync` to prevent untrusted-JSON tab OOM DoS (`P2-6`).
- **Broadcast Dedup (`src/net/dedup-store.ts`):** Uses `try/catch` `localStorage` storing public `{ txId, targetTick, sentAtMs }` entries pruned after 24h, falling back cleanly to an in-memory `Set` if `localStorage` throws `SecurityError` (`P2-5`).

---

## 11. Test Plan (8 Vitest Suites)

All suites run via `npm test` in `< 5s` (offline, zero network); live mainnet probe gated behind `QAIRGAP_LIVE_SMOKE=1`:

1. **`src/__tests__/k12-and-schnorrq-golden.test.ts`:** Reused QKeep K12 (`2E5BC343...D4C26D7E`, `00..09`) + `QubicCryptTests.cs` SchnorrQ & identity vectors; `signUnsignedTxWithSeed` parity vs `buildAndSignQubicTransaction`; wrong-key block; `parseAirgapSeedInput` 11×5 whitespace grouping & homoglyph rejection.
2. **`src/__tests__/tx-codec-fuzz.test.ts`:** 10,000-combo deterministic PRNG fuzzing (`0n..MAX_I64`, `tick 1..0xffffffff`, `inputType 0..65535`, `inputSize 0..880`); asserts lossless round-trip, `cloneUnsignedTxWithTick` mutating only bytes `72..75`, rejection of `tick = 0`, `inputSize = 881`, `NULL_ID`, negative amount.
3. **`src/__tests__/bundle-schema-and-qr.test.ts`:** Exact verified wire byte counts (matching §8.2 table, including 3-tick signed `QKP1` = `580B`), `transport === 'qr-ok'` boundary at `300B`/`950B`, `lbl` included in `chk` + ASCII/RTL rejection, `WRONG_BUNDLE_KIND` cross-kind detection, `SENSITIVE_KIT_DETECTED` on `Heir_Recovery_Kit.json`, `__proto__` & `>64KB` rejection, `sigs.length === 0|2|4` rejection, `sigs[0].t !== baseTx.tick` rejection, `expectedBaseB64` mismatch detection.
4. **`src/__tests__/dice-entropy.test.ts`:** 5,000-seed uniformity test (`chi2 < 44.31`, zero `<234` modulo bias); broken all-zero CSPRNG survival test; `dice-only-deterministic` repeatability; **pre-K12 patterned-dice rejection** (`"1".repeat(100)`, `"123456".repeat(17)`, `< 5` faces, `< 50` / `< 100` rolls).
5. **`src/__tests__/seed-auditor.test.ts`:** Exact `FAIL` on all enumerated dev seeds + QWERTY walks + `REPEATING_PERIOD` (verified over `i = p..len-1`) + watchlist hits (`identities` & `k12-hashes` case-insensitive); **non-flaky random corpus tests**: `qubic55` (2,000 generated seeds: 0% `FAIL` on deterministic fixtures, empirical `warnRate < 0.02`) and `hex64` (2,000 generated keys: empirical `failRate < 0.002`, `warnRate < 0.02`).
6. **`src/__tests__/tick-lead.test.ts`:** Canonical mainnet (`60`/`35`/`240`), testnet (`10`/`5`/`30`), and custom (remote vs localhost) boundaries; `liveTick + lead > 0xffffffff` guard; backward tick jump rejection; **P0-1 failover lock tests** (blocks failover when `archiverProcessedTick < t1`, blocks when `afterBal.numberOfOutgoingTransfers > beforeBal.numberOfOutgoingTransfers`, returns `require-manual-confirm` for `amountQu > 0n`, returns `auto-failover-0qu` only for `0-Qu` self-anchor); **P1-1 `moneyFlew === false` -> `FAILED_ON_CHAIN`**.
7. **`src/__tests__/review-decoder.test.ts`:** Plain-English assertions for standard transfer, **all 6 `QKP1` opcodes (`0x01..0x06`)**, `danger` escalation on `inputType = 20819` & `999`, `danger` on `amountQu > 0` `QKP1` heartbeat, `watchlistAlert` hit, and `nonMainnetReplayWarning` when `net !== 'm'`.
8. **`src/__tests__/build-isolation.test.ts`:** Runs against compiled `dist/QAirgap_Signer.html` and asserts exact `connect-src 'none'` + `media-src 'none'` CSP, `<link rel="icon" href="data:,">`, single `</script>`, zero external tags, and zero `rpc.qubic.org`/`api.qubic.org`/`XMLHttpRequest`/`WebSocket`/`sendBeacon`/`window.open`/`href="http` tokens.

---

## 12. UI Spec (Noob-Friendly 9/10 Overhaul — Exact Labels & Copy)

Design language: QKeep dark palette (`bg-slate-950`, `bg-slate-900 border-slate-800`, emerald `#10b981`, amber `#f59e0b`, crimson `#ef4444`, purple `#a855f7` for Practice Mode).

### 12.1 Persistent Cross-Device Elements (Both Apps)
- **4-Step Visual Progress Bar (Top of Screen):**
  `[1. Build on Online PC] → [2. Sign on Offline Phone] → [3. Send from Online PC] → [4. Confirmed]`
  Active step highlighted emerald with a 1-sentence prompt (*e.g., Step 1 done -> "Now pick up your offline phone and take a photo of this QR code."*).
- **Plain-English Label Map (Collapsible "Technical Details" Holds Jargon):**
  - `Offline Safe Mode — No Internet Allowed` *(Technical Details: CSP `connect-src 'none'`)*
  - `Device + Real Dice (Safest)` / `Real Dice Only (Advanced)` *(Technical Details: `CSPRNG XOR K12(dice)`)*
  - `Randomness Check: Strong` *(Technical Details: Shannon entropy, χ², unique chars)*
  - `QKeep Check-In ("I'm Alive" Proof)` *(Technical Details: `QKP1` `inputType 20811`, 64B)*
  - `Valid for ~4 to 8 minutes` *(Technical Details: `Tick 86,000,240`, `+240`)*
  - `Auto-Retry Safety Window (Recommended)` — *"Signs 3 time slots so a busy network won't waste your scan. Only ONE is ever sent."*
- **Practice Mode (`Try Practice Run — Fake Test Tx`):** Visible button on first launch of both Watch & Signer. Runs a complete 4-step QR round-trip with purple **`DEMO / NOT REAL`** badges using a deterministic throwaway demo wallet so new users can rehearse before touching real keys.
- **QR Display (`QrDisplay.tsx`):** Pure `#000000` on `#FFFFFF`, `margin: 4`, `image-rendering: pixelated`, `>= 280px` width, plus **1-click `Fullscreen Large QR` button** displaying `"Tip: turn screen brightness up to 80%+"`.
- **QR Scanner (`QrScannerModal.tsx`):**
  1. **PRIMARY Button:** **`Take Photo of QR Code`** (`<input type="file" accept="image/*" capture="environment">`, decodes via offscreen `<canvas>` + `jsQR` — works offline on `file://`!).
  2. **Secondary Button (when `getUserMedia` available):** **`Live Camera Scanner`** (rear camera, non-mirrored, throttled `5–10 FPS` so `jsQR` never freezes budget phones; stops all tracks on close).
  3. **Tertiary Button:** **`Load File Instead (.json)`** / **`Paste Text`**.

### 12.2 `QAirgap_Signer.html` (Mobile-First, `max-w-md mx-auto`)
- **First-Open Airplane-Mode Pre-Flight Checklist:** 3 tap checkboxes (*1. Turn on Airplane Mode • 2. Turn OFF Wi-Fi & Bluetooth • 3. Make sure nobody can see your screen*) -> flips to green `Ready to Sign Offline`. If `navigator.onLine === true`, show persistent amber warning.
- **3 Bottom Tabs:**
  1. **`Sign Tx`:** `Take Photo of QR Code` (primary) -> Plain-English `TxReviewCard` (with 1-sentence *"What is this?"* microcopy under every field + collapsible `Technical Details`) -> Seed input accepting 11×5 spaces (`abcde fghij ...`, `type="password"` + eye toggle, live `35 / 55 letters` counter, Caps-Lock hint, auto-masks on tab blur/background, optional `Import Vault File` button shown ONLY if `Boolean(crypto?.subtle)`) -> **`Sign Transaction`** -> Large QR + `Fullscreen Large QR` + `Download File` + **`Wipe Seed & Done`**.
  2. **`Create Seed`:** Mode selector (`Device + Real Dice (Safest)` default) -> 6 large tactile die buttons `[1]..[6]` + live progress (`42 / 100 rolls • Strong physical randomness`) -> Generated seed displayed in **11×5 paper blocks** (NO "Copy Seed" button — paper backup only!) + derived 60-char public address QR + `Randomness Check` badge + `Clear Screen`.
  3. **`Check Seed`:** Paste seed (accepts 11×5 spacing, masked input) + optional `Load Local Watchlist (.json)` -> `Strong` / `Caution` / `Weak — Do Not Use` card + findings + mandatory Oct-2026 provenance disclaimer.

### 12.3 `QAirgap_Watch.html` (Hosted HTTPS Default on GitHub Pages + Downloadable HTML)
- **Zero-CLI Onboarding:** README & release notes recommend opening the **official read-only HTTPS Watch URL** (zero secrets ever enter Watch, zero `file://` CORS issues!). Downloadable `QAirgap_Watch.html` remains available for power users with QKeep's localhost fallback notice only if `file://` POST fails.
- **Top Bar:** Network pill (`Mainnet` / `Local Testnet` / `Custom`), live `Epoch • Tick` dot, `Practice Mode` toggle. Footer read-only link to `https://weak-seed-reclaim.qubic.org`.
- **Step 1 — Build Card:**
  - Enter watched 60-char address -> shows live balance (`formatQu`) + `>= 1 Qu` free check-in readiness pill + *"Qubic requires at least 1 Qu in your wallet before it accepts a free check-in."*
  - **Tab A (`Send Qu`):** Recipient address (live checksum) + Amount input with **live human-readable preview** (`1,000,000,000 Qu (1 Billion Qu)`) + `>= 50%` balance confirmation modal.
  - **Tab B (`QKeep Check-In`):** **`Load My Vault From Blockchain`** button (`getTransactionsForIdentity(inputTypeFilter: 20811)`) OR manual **public-only** fields (each with 1-sentence *"What is this?"* helper). Immediately hard-rejects pasted `Heir_Recovery_Kit.json` (`P0-3`).
  - Window toggle: **`Auto-Retry Safety Window (Recommended)`** | `Single Time Slot (~4–8 min)`.
  - **`Build Unsigned QR`** -> fresh tick -> `QrDisplay` + `Fullscreen Large QR` + live countdown bar + `Download .qubic-unsigned.json`.
- **Step 3/4 — Send & Track Card:**
  - **`Scan Signed QR`** (Photo / Live Camera / File) -> verifies `SchnorrQ` sigs + session match -> shows plain-English summary + fresh tick eligibility -> **`Send to Qubic Network`** -> live polling progress (`Waiting for tick...` / `Waiting for archive confirmation...`) -> **`Confirmed!`** (`https://explorer.qubic.org/network/tx/${txId}` + `Download Receipt (.json)`) OR `Failed On-Chain` OR archive-verified safe failover!

---

## 13. Build, Deploy & Per-Milestone Gates

### 13.1 Single-File Bundler (`scripts/build-airgap.mjs`)
Adapts `qkeep-extension/scripts/build-heir-tool.mjs` to emit `dist/QAirgap_Signer.html` and `dist/QAirgap_Watch.html` with hard build assertions on `QAirgap_Signer.html`:
1. Zero `<script src=...>` or `<link rel="stylesheet">`; exactly 1 `</script>` tag; `<link rel="icon" href="data:,">` present.
2. Exact CSP `<meta http-equiv="Content-Security-Policy"` containing `connect-src 'none'` and `media-src 'none'`.
3. Rollup module graph check: `Object.keys(jsChunks[0].modules)` contains **zero** paths matching `/src\/net\//`.
4. Output HTML contains **zero** occurrences of `rpc.qubic.org`, `api.qubic.org`, `broadcast-transaction`, `getTransactionsForIdentity`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `window.open`, or `href="http`.

### 13.2 Hosting & Distribution
- **Online Watch (Default User Path):** Deploy `dist/QAirgap_Watch.html` as `index.html` on GitHub Pages (`https://zuqka73.github.io/qairgap/` — static, read-only, zero secrets) AND attach `QAirgap_Watch.html` to GitHub Releases for self-hosting.
- **Offline Signer:** Attach `dist/QAirgap_Signer.html` + `dist/SHA256SUMS.txt` to GitHub Releases. Optional 40-line `bin/qairgap.mjs` (`npx qairgap`) serves `QAirgap_Watch.html` locally on `http://127.0.0.1:8080`.

### 13.3 Mandatory Per-Milestone Gate Commands
```bash
npm run typecheck                                                 # tsc --noEmit (0 errors)
npm test                                                          # vitest run (all 8 suites green)
npm run build                                                     # emits both HTMLs + runs CSP/module/network assertions
sha256sum dist/QAirgap_Signer.html dist/QAirgap_Watch.html > dist/SHA256SUMS.txt
```

---

## 14. QKeep v0.2 Integration Points (Deferred — Designed-In Now)

1. **QKeep Watch-Only Mode:** QKeep v0.2 stores only the 60-char vault identity (no keystore), emits **`UnsignedBundleV1`** (`k: 'u'`, `QKP1` `HEARTBEAT`, 3-Tick Safety Net) as a QR in the MV3 popup, scans **`SignedBundleV1`**, and broadcasts via `QKeepRpcClient`.
2. **Day-1 Compatibility:** `QAirgap_Watch.html` Tab B reads live QKeep v0.1.3 mainnet vaults straight from `/query/v1/getTransactionsForIdentity`, so existing QKeep vaults can be heartbeated air-gapped on Day 1.
3. **Future `@qkeep/anchor` Extraction:** `src/core/{encoding,k12,qubic-keys,offchain-types,offchain-anchor,tx-codec,bundle-schema,tick-lead}.ts` and `src/net/rpc-client.ts` have zero React/UI imports, ready for clean extraction.

---

## 15. First 3 Commits & Milestone Gates

### Commit 1 — Standalone Scaffold, Core Crypto/Codec/Tick/Entropy/Auditor & Unit/Fuzz Suites
- **Files:** `package.json`, `tsconfig.json`, `vite.config.ts`, `src/styles.css`, `src/core/{encoding,k12,qubic-keys,offchain-types,offchain-anchor,constants,tx-codec,bundle-schema,review-decoder,tick-lead,entropy,seed-auditor,practice-demo}.ts`, `src/__tests__/{k12-and-schnorrq-golden,tx-codec-fuzz,bundle-schema-and-qr,dice-entropy,seed-auditor,tick-lead,review-decoder}.test.ts`.
- **Gate:** `npm run typecheck && npm test` (100% green, zero flakes across 5 consecutive runs).

### Commit 2 — Offline Signer (`QAirgap_Signer.html`), Shared QR/Review UI & Build Isolation Gate
- **Files:** `signer.html`, `src/core/qubic-net-import.ts`, `src/shared-ui/{StepProgressBar,QrDisplay,QrScannerModal,TxReviewCard}.tsx`, `src/signer/{main,SignerApp,SeedUnlockPanel}.tsx`, `scripts/build-airgap.mjs` (Signer target + full module/CSP assertions), `src/__tests__/build-isolation.test.ts`.
- **Gate:** `npm run typecheck && npm test && npm run build` + **Physical Mobile Device-Test Gate:** open `dist/QAirgap_Signer.html` locally on **iOS Safari (Files app)** and **Android Chrome** (airplane mode) and verify Photo-QR (`<input capture="environment">`) decodes a V17-M QR and signs cleanly without console errors.

### Commit 3 — Online Watch (`QAirgap_Watch.html`), Archive-Gated 3-Tick Broadcaster & Mainnet E2E
- **Files:** `watch.html`, `src/net/{rpc-helpers,rpc-client,standalone-settings,dedup-store}.ts`, `src/watch/{main,WatchApp,BroadcastPanel}.tsx`, update `scripts/build-airgap.mjs` (add Watch target), `README.md`, `TESTING.md`, `.github/workflows/pages.yml` (deploy read-only HTTPS Watch).
- **Gate:** Full CLI gates + `sha256sum` + live mainnet E2E (1 standard transfer + 1 `QKP1` heartbeat signed on airplane-mode phone -> broadcast via Watch -> confirmed with `moneyFlew` check on `explorer.qubic.org`).

---

## 16. Open Questions & `[VERIFY]` Ledger (Triaged)

| ID | Topic | Status | Resolution / Action Required |
|---|---|---|---|
| **`[VERIFY #1]`** | Exact max future `targetTick` delta accepted on mainnet (`SAFETY_NET_OFFSETS`, `MAX_RECOMMENDED_LEAD_TICKS`) | **RESOLVED (Dec 25 mainnet re-probe)** | Eve's mainnet probe tests `liveTick + 120`, `+240`, `+360`, `+480` via `rpc.qubic.org`. Fill exact ceiling into §5.1 (`SAFETY_NET_OFFSETS` & `maxRecommendedLeadTicks = maxIncludedDelta - 60`) before Commit 3 mainnet tag. **Result: +120/+240/+360/+480 ALL INCLUDED at exact target tick (moneyFlew=true); halt-era set DROPPED ×4 (mempool wipe during 7h stall — feeless idempotent re-broadcast confirmed mandatory). maxIncludedDelta = 480 → §5.1 updated: maxRecommendedLeadTicks = 420, safety-net offsets confirmed.** |
| **`[VERIFY #2]`** | `LedgerHQ/app-qubic` custom-payload & blind-signing behavior | **RESOLVED** | Confirmed `LedgerHQ/app-qubic` uses BIP32 + clear-signs standard transfers + requires blind signing for arbitrary payloads (no `QKP1` decoding). Do not quote an unverified APDU byte cap in README unless checked in `src/constants.h`. |
| **`[VERIFY #3]`** | Oct-2026 compromised-address list source & format | **RESOLVED** | Confirmed no public bulk CSV/JSON exists (privacy/anti-phishing). Sole official lookup is `https://weak-seed-reclaim.qubic.org` (deadline **May 1, 2027**). Watchlist loader remains optional. |
| **`[VERIFY #4]`** | Camera QR scanning under `file://` + strict CSP | **RESOLVED-WITH-CAVEATS** | Desktop Edge 159 (Chromium) verified via Eve's CDP probe: `isSecureContext === true`, `getUserMedia` present. Mobile `file://` (iOS Safari Files, Android Chrome) remains untested -> Photo-QR (`<input capture="environment">`) is now the primary scan path, with a mandatory Milestone 2 physical mobile device-test gate. |
| **`[VERIFY #5]`** | `QAirgap_Watch.html` `file://` CORS behavior on `rpc.qubic.org` | **RESOLVED-WITH-CAVEATS** | `file://` (`Origin: null`) commonly blocks JSON `POST` CORS preflights. Resolved for users by deploying a read-only HTTPS Watch copy on GitHub Pages as the default recommended path (Watch holds zero secrets), keeping downloadable HTML + localhost fallback for power users. |
| **`[VERIFY #6-NEW]`** | `crypto.subtle` availability on `file://` for vault-file import | **RESOLVED-WITH-CAVEATS** | Eve's Edge 159 CDP probe **disproved** the review's claim for desktop Chromium: `crypto.subtle` IS present on desktop `file://`. Keep `qubic-net-import.ts` viable on desktop gated cheaply behind `Boolean(globalThis.crypto?.subtle)` (plus Argon2id OOM caps); gracefully hide on mobile `file://` if `crypto.subtle` is absent. |
| **`[VERIFY #7-NEW]`** | Mainnet Query V1 archive-lag (`liveTick - archiverProcessedTick`) distribution | **RESOLVED (Dec 25)** | Eve's mainnet probe measures `liveTick - archiverProcessedTick` across normal/busy periods to tune `archiverLagWarnTicks` in §5.1 and verify that `t2` retains `>= +60` ticks after `archiverProcessedTick >= t1` unlocks P0-1 failover. **Result: steady-state lag ~0-2 ticks; post-halt backlog peaked ~4,046 ticks (live 94,572,759 vs archive 94,568,713), full recovery <75 min. archiverLagWarnTicks=60 kept for steady-state anomaly detection; all 4 live probes still INCLUDED at exact target despite archive lag during broadcast window — failover gating on archive progression validated.** |
