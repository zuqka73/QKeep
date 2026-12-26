# QAirgap v0.1 — Full Implementation Hand-Off Specification

**Status:** Approved Build Spec (Standalone Hand-Off for Zero-Context Implementer)  
**Target Release:** `QAirgap v0.1.0` (MIT License)  
**Date:** December 25, 2026  
**Sibling Reference Repo:** `qkeep-extension` (this working directory — all file paths below are relative to `qkeep-extension/` unless prefixed with `qairgap/`)

> **Goal in one sentence:** Ship two zero-install, single-file HTML applications — **`QAirgap_Watch.html`** (online watch-only builder/broadcaster) and **`QAirgap_Signer.html`** (100% offline air-gapped QR signer + CSPRNG/dice 55-char seed generator + weak-seed auditor) — so any Qubic holder can generate verifiable cold seeds and sign standard transfers or **QKeep `QKP1` heartbeats** via QR/USB with zero hot keys and zero hardware-wallet blind signing.

---

## Authoritative Mainnet Ground Truth (Do Not Re-Derive)

These facts are already proven on Qubic mainnet and MUST be treated as hard invariants:

1. **Feeless Custom-Payload Anchors Live on Mainnet:** `0-Qu` EOA self-transfers carrying `inputType = 20811` (`0x514B`, ASCII `"QK"`) and 64-byte `"QKP1"` binary payloads are mined, archived permanently in `/query/v1/getTransactionsForIdentity`, and verifiable via FourQ `SchnorrQ` (`src/lib/qkeep/offchain-anchor.ts`, `DIVERGENCES.md` §7). Zero-balance source addresses have `0-Qu` transactions silently dropped — source address must hold `>= 1 Qu` (`docs/HOWTO.md` §2.4).
2. **Empirical `targetTick` Drop Floor (Dec 24, 2026 Mainnet Sweep):** A mainnet broadcast targeting `liveTick + 30` was accepted by `rpc.qubic.org` and **silently dropped** by consensus; `liveTick + 60` included immediately. Cause: the RPC `tick-info` snapshot lags the live network tick, and Qubic has no open retry mempool — missed `targetTick` transactions are permanently dropped. **Hard rule:** QAirgap MUST fetch a fresh tick immediately before building AND before broadcasting, reject any lead `< +60` ticks on mainnet, and default to **`+240` ticks** (with a **`+120 / +240 / +360` 3-Tick Safety Net**).
3. **Future Tick Horizon (`docs.qubic.org`):** Qubic's pending transaction pool restricts future `targetTick` scheduling to roughly **~10 minutes in advance** (~300–600 ticks at 1–2s/tick; `[VERIFY #1: exact maximum future targetTick delta accepted by mainnet nodes / rpc.qubic.org without rejection or eviction]`).
4. **Chain Timing & Endpoints:** Tick rate `~1–2s/tick`; `1 epoch = 604,800 ticks` (weekly, Wed 12:00 UTC; `HOURS_PER_EPOCH = 168`). Primary mainnet endpoints: `https://rpc.qubic.org/live/v1/tick-info`, `/live/v1/balances/{id}`, `/live/v1/broadcast-transaction`, `/query/v1/getTransactionByHash`, `/query/v1/getTransactionsForIdentity`; fallback: `https://api.qubic.org`.
5. **Transaction Size Limits (`@qubic-labs/core@1.0.3` vs `qubic/core`):** `TRANSACTION_HEADER_SIZE = 80`, `SIGNATURE_LENGTH = 64`, `MAX_TRANSACTION_SIZE = 1024`, `MAX_INPUT_SIZE = 880` (`1024 - 80 - 64`) in `@qubic-labs/core` (`qubic/core` allows up to `1024B` input). QAirgap v0.1 enforces `MAX_INPUT_SIZE = 880` globally and `MAX_SINGLE_QR_INPUT_BYTES = 300` for QR transport (larger payloads `301..880B` use USB/JSON file transport).
6. **Cryptography:** Qubic uses **FourQ `SchnorrQ`** over 32-byte **KangarooTwelve (`K12`)** digests — NOT Ed25519 (`DIVERGENCES.md` §1). Golden acceptance vectors live in `src/__tests__/k12-golden.test.ts` and `src/__tests__/qubic-signing.test.ts` (60-test Vitest baseline).
7. **Oct 2026 Weak-Seed Reality (Web-Verified Dec 25, 2026):** Qubic deliberately did **not** publish a bulk CSV/JSON of the 1,404 drained wallets (to protect victims from phishing). Official verification is hosted at **`https://weak-seed-reclaim.qubic.org`** (read-only address check, deadline **May 1, 2027**). QAirgap's offline auditor therefore combines deterministic statistical/pattern heuristics with an optional user-loaded local watchlist file — never trusting unofficial bulk victim dumps.
8. **Ledger Hardware Contrast (Web-Verified Dec 25, 2026):** `LedgerHQ/app-qubic` parses standard transfers and uses BIP32 key derivation, requiring optional **blind signing** for arbitrary custom transactions (`[VERIFY #2: exact max payload byte size and inputType handling in LedgerHQ/app-qubic blind-signing mode]`). QAirgap's differentiator is **human-readable offline decoding of `QKP1` (and future `QSH1`) payloads** + native 55-char Qubic seed support with zero hardware cost.

---

## 1. Architecture & QKeep Reuse Map

### 1.1 Repository & Runtime Topology

QAirgap is built as a standalone Vite + React 19 + TypeScript + Tailwind v4 project (`qairgap/`, or a sibling workspace using the exact `package.json` dependency versions from `qkeep-extension/package.json`) that compiles to **two strictly isolated single-file HTML artifacts** sharing one pure-TypeScript core library:

```text
qairgap/
├── package.json                       # Same versions as qkeep-extension + `jsqr` (1 pure-JS QR decoder)
├── signer.html                        # Offline Signer shell (HARD CSP: connect-src 'none')
├── watch.html                         # Online Watch-Only shell (allows HTTPS/localhost RPC only)
├── scripts/
│   └── build-airgap.mjs               # Adapted from qkeep-extension/scripts/build-heir-tool.mjs
├── src/
│   ├── core/                          # Pure TS, ZERO DOM/fetch/chrome.* imports (shared by both apps + tests)
│   │   ├── encoding.ts                # COPIED verbatim from qkeep-extension/src/lib/encoding.ts
│   │   ├── k12.ts                     # COPIED verbatim from qkeep-extension/src/lib/crypto/k12.ts
│   │   ├── qubic-keys.ts              # COPIED verbatim from qkeep-extension/src/lib/crypto/qubic-keys.ts
│   │   ├── offchain-types.ts          # COPIED verbatim from qkeep-extension/src/lib/qkeep/offchain-types.ts
│   │   ├── offchain-anchor.ts         # COPIED verbatim from qkeep-extension/src/lib/qkeep/offchain-anchor.ts
│   │   ├── constants.ts               # COPIED subset from qkeep-extension/src/lib/qkeep/constants.ts
│   │   ├── tx-codec.ts                # NEW: Raw 80B header + payload serializer/deserializer & verifier
│   │   ├── bundle-schema.ts           # NEW: Unsigned/Signed QR & JSON envelopes + K12 checksums + size guard
│   │   ├── review-decoder.ts          # NEW: Plain-English tx reviewer (standard transfer, QKP1, unknown warn)
│   │   ├── tick-lead.ts               # NEW: Tick-lead engine (+240 default, +120/+240/+360 3-Tick Safety Net)
│   │   ├── entropy.ts                 # NEW: CSPRNG XOR K12(dice) seed generator (rejection sampling < 234)
│   │   └── seed-auditor.ts            # NEW: Offline Shannon entropy + pattern + local watchlist auditor
│   ├── net/                           # ONLINE ONLY — NEVER imported by src/signer/ (enforced by build check!)
│   │   ├── rpc-helpers.ts             # COPIED verbatim from qkeep-extension/src/lib/rpc/rpc-helpers.ts
│   │   ├── rpc-client.ts              # ADAPTED from qkeep-extension/src/lib/rpc/client.ts (drop SC/storage deps)
│   │   └── standalone-settings.ts     # ADAPTED from qkeep-extension/src/heir/standalone-settings.ts
│   ├── shared-ui/                     # Offline-safe React components (QR render, QR scan, badges, copy)
│   │   ├── QrDisplay.tsx              # Renders QR using `qrcode` (already in qkeep-extension)
│   │   ├── QrScannerModal.tsx         # Camera getUserMedia + native BarcodeDetector -> `jsqr` fallback + File/JSON upload
│   │   └── TxReviewCard.tsx           # Shared plain-English review renderer (used in Watch preview & Signer confirm)
│   ├── signer/                        # OFFLINE APP (-> dist/QAirgap_Signer.html)
│   │   ├── main.tsx
│   │   ├── SignerApp.tsx              # Mobile-first tabs: Sign Tx | Generate Seed | Audit Seed
│   │   └── SeedUnlockPanel.tsx        # Ephemeral RAM-only seed entry + optional Qubic.NET/.qubic-vault import
│   ├── watch/                         # ONLINE APP (-> dist/QAirgap_Watch.html)
│   │   ├── main.tsx
│   │   ├── WatchApp.tsx               # Watch identity, Build Transfer / Build QKP1 Heartbeat, Broadcast & Poll
│   │   └── BroadcastPanel.tsx         # Verify-before-broadcast, freshness re-check, 3-Tick Safety Net runner
│   └── __tests__/                     # Vitest suites (mirrors qkeep-extension acceptance gate style)
└── dist/
    ├── QAirgap_Signer.html            # Standalone offline artifact (verified zero network code & hard CSP)
    └── QAirgap_Watch.html             # Standalone online watch-only artifact
```

### 1.2 Exact QKeep Reuse Matrix (Copy vs. Adapt vs. New)

| QKeep Source File | Exact Symbols Reused | Strategy in QAirgap v0.1 |
|---|---|---|
| `src/lib/encoding.ts` | `bytesToHex`, `hexToBytes`, `bytesToBase64`, `base64ToBytes`, `utf8ToBytes`, `bytesToUtf8`, `concatBytes`, `zeroize`, `writeU16LE`, `writeU32LE`, `writeU64LE`, `writeI64LE`, `readU16LE`, `readU32LE`, `readU64LE`, `readI64LE` | **Copy verbatim** to `src/core/encoding.ts` |
| `src/lib/crypto/k12.ts` | `k12Hash`, `buildHeirCommitPreimage`, `computeHeirCommitHash`, `QKEEP_HEIR_DOMAIN_TAG` | **Copy verbatim** to `src/core/k12.ts` |
| `src/lib/crypto/qubic-keys.ts` | `parseAndValidateSeedInput`, `generateRandomQubicSeed55`, `withDerivedSubSeed`, `deriveAccountFromSeedInput`, `isValidQubicAddress`, `isValidQubicTxId`, `addressToPublicKey32`, `publicKey32ToIdentity`, `isNullPublicKey32`, `verifyRawMessageSignature`, `buildAndSignQubicTransaction`, `SeedKind` | **Copy verbatim** to `src/core/qubic-keys.ts` |
| `src/lib/qkeep/offchain-types.ts` | `QKEEP_OFFCHAIN_INPUT_TYPE` (`0x514B` = `20811`), `QKEEP_OFFCHAIN_MAGIC` (`0x31504B51`), `OffchainAnchorOpcode`, `OffchainAnchorFlags`, `DecodedOffchainAnchor`, `DecodedHeartbeatAnchor`, `ArchivedTransactionRecord` | **Copy verbatim** to `src/core/offchain-types.ts` |
| `src/lib/qkeep/offchain-anchor.ts` | `tryDecodeOffchainAnchor`, `encodeOffchainHeartbeatAnchor`, `encodeOffchainExtendGraceAnchor`, `computeKitCheckTag4`, `verifyArchivedTxSignature`, `decodeRpcInputData`, `decodeRpcSignature64`, `SIZEOF_OFFCHAIN_*` | **Copy verbatim** to `src/core/offchain-anchor.ts` |
| `src/lib/qkeep/constants.ts` | `HOURS_PER_EPOCH`, `formatEpochsAsDuration`, `formatQu`, `MIN/MAX_*_EPOCHS` | **Copy pure constants/helpers** (omit SC procedure maps) |
| `src/lib/keystore/qubic-net-import.ts` | Vault-file decryption helpers (optional offline seed import) | **Copy verbatim** (offline-only, zero network calls) |
| `src/lib/keystore/vault-keystore.ts` | `toArrayBuffer`, `DEFAULT_ARGON2ID_PARAMS` (NOTE: QAirgap Signer v0.1 is **RAM-only, never persists seeds to disk/localStorage** — do NOT copy `saveEncryptedKeystore` / `chrome.storage` adapters!) | **Import/copy `toArrayBuffer` only** if needed for `.qubic-vault` import |
| `src/lib/rpc/client.ts` | `QKeepRpcClient` (`getTickSnapshot`, `getBalance`, `broadcastTransaction`, `getTransactionByHash`, `getTransactionsForIdentity`), `MAINNET_OFFCHAIN_PRESET`, `LOCAL_TESTNET_PRESET` | **Adapt** into `src/net/rpc-client.ts` (strip `extensionStorage` and smart-contract query methods; keep `fetchImpl.bind(globalThis)` fix!) |
| `src/lib/rpc/rpc-helpers.ts` | `transactionIdFromBytes`, `addressToPublicKey32` | **Copy verbatim** to `src/net/rpc-helpers.ts` |
| `src/heir/standalone-settings.ts` | `buildStandaloneSettings`, `StandalonePresetChoice` | **Adapt** into `src/net/standalone-settings.ts` |
| `scripts/build-heir-tool.mjs` | Entire single-file Vite inliner + self-containment regex assertions | **Adapt** into `scripts/build-airgap.mjs` (parameterized to build both `signer.html` and `watch.html` + offline build-boundary assertion) |

**Hard Build-Time Isolation Boundary:** `scripts/build-airgap.mjs` MUST assert that the compiled `QAirgap_Signer.html` bundle contains:
- Zero imports from `src/net/`
- Zero occurrences of `rpc.qubic.org` or `api.qubic.org` in executable code (only allowed as plain instructional text if needed, or omit entirely from Signer!)
- Exact `<meta http-equiv="Content-Security-Policy" ... connect-src 'none' ...>` tag present in `<head>`.

**New Runtime Dependency Budget:** Exactly **one** tiny pure-JS dependency added beyond QKeep's `package.json`: `jsqr` (`^1.4.0`, zero transitive deps, pure JS, strict CSP safe without WASM) as a fallback when `window.BarcodeDetector` is unavailable (Firefox / older Safari).

---

## 2. Exact Core Library API Signatures

### 2.1 Raw Transaction Serializer / Deserializer (`src/core/tx-codec.ts`)

Exact Qubic binary transaction layout (`@qubic-labs/core@1.0.3` verified):

| Byte Offset | Length | Field | Endianness / Type | Validation Rule |
|---:|---:|---|---|---|
| `0..31` | `32B` | `sourcePublicKey32` | raw 32B FourQ pubkey | Must be non-zero (`!isNullPublicKey32`) |
| `32..63` | `32B` | `destinationPublicKey32` | raw 32B FourQ pubkey / contract ID | Must be non-zero (`!isNullPublicKey32`) |
| `64..71` | `8B` | `amount` | `int64` LE (`readI64LE`) | `0n <= amount <= 9_223_372_036_854_775_807n` (`MAX_I64`) |
| `72..75` | `4B` | `tick` (`targetTick`) | `uint32` LE (`readU32LE`) | `tick >= 1 && tick <= 0xffffffff` |
| `76..77` | `2B` | `inputType` | `uint16` LE (`readU16LE`) | `0..65535` (`0` = standard transfer; `20811` = `QKP1`) |
| `78..79` | `2B` | `inputSize` | `uint16` LE (`readU16LE`) | `0..880` (`MAX_INPUT_SIZE`); MUST equal `raw.byteLength - 80` (unsigned) or `raw.byteLength - 144` (signed) |
| `80 .. 80+inputSize-1` | `inputSize` B | `inputBytes` | raw binary payload | Exact length `inputSize` |
| `80+inputSize .. 143+inputSize` | `64B` | `signature64` *(signed only)* | FourQ `SchnorrQ` sig | Valid over `K12(raw[0..80+inputSize-1], 32)` |

```ts
// src/core/tx-codec.ts
import { MAX_INPUT_SIZE, SIGNATURE_LENGTH, TRANSACTION_HEADER_SIZE } from '@qubic-labs/core'

export const QAIRGAP_HEADER_SIZE = TRANSACTION_HEADER_SIZE // 80
export const QAIRGAP_SIGNATURE_SIZE = SIGNATURE_LENGTH     // 64
export const QAIRGAP_MAX_INPUT_SIZE = MAX_INPUT_SIZE       // 880
export const QAIRGAP_MAX_QR_INPUT_SIZE = 300               // Single-QR ceiling (v0.1)

export interface DecodedUnsignedTx {
  sourcePublicKey32: Uint8Array       // 32B
  sourceIdentity: string              // 60-char uppercase A-Z
  destinationPublicKey32: Uint8Array  // 32B
  destinationIdentity: string         // 60-char uppercase A-Z
  amountQu: bigint                    // >= 0n
  tick: number                        // uint32 targetTick
  inputType: number                   // uint16
  inputSize: number                   // uint16 (0..880)
  inputBytes: Uint8Array              // exact slice [80 .. 80+inputSize]
  rawUnsignedBytes: Uint8Array        // exact length 80 + inputSize
}

export interface DecodedSignedTx extends DecodedUnsignedTx {
  signature64: Uint8Array             // exact slice [80+inputSize .. 144+inputSize]
  rawSignedBytes: Uint8Array          // exact length 144 + inputSize
  signatureValid: boolean             // verifyRawMessageSignature(sourcePk32, rawUnsignedBytes, signature64)
}

export interface EncodeUnsignedTxParams {
  sourceIdentity: string
  destinationIdentity: string
  amountQu: bigint
  tick: number
  inputType: number
  inputBytes?: Uint8Array
}

export function encodeUnsignedTx(params: EncodeUnsignedTxParams): Uint8Array
export function decodeUnsignedTx(rawBytes: Uint8Array): DecodedUnsignedTx
export function decodeSignedTx(rawBytes: Uint8Array): DecodedSignedTx
export function cloneUnsignedTxWithTick(rawUnsigned: Uint8Array, newTick: number): Uint8Array
export function assembleSignedTx(rawUnsigned: Uint8Array, signature64: Uint8Array): Uint8Array

/**
 * Signs an already-encoded unsigned tx using `@qubic-labs/core` `signTransaction`
 * via `withDerivedSubSeed`, enforcing that the seed's derived public key equals
 * `decoded.sourcePublicKey32` (prevents wrong-key signing). Zeroizes subseed in `finally`.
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

### 2.2 QR & File Bundle Schemas + K12 Checksum Conventions (`src/core/bundle-schema.ts`)

Both QR transport and `.qubic-unsigned.json` / `.qubic-signed.json` files use the **exact same canonical JSON schema**. To keep 3-Tick Safety Net QR codes compact and fast-scanning on phone cameras, variants share one `base` unsigned tx (`b`) and carry only distinct `ticks` (unsigned) or `{ t, s }` signature pairs (signed).

**K12 Bundle Checksum Convention (Domain-Separated):**
- Unsigned bundle checksum (`8` uppercase hex chars = `4` bytes):
  `chk = bytesToHex(k12Hash(utf8ToBytes("QAIRGAP-UB-V1|" + net + "|" + lt + "|" + ep + "|" + b + "|" + ts.join(",")), 4), true)`
- Signed bundle checksum (`8` uppercase hex chars = `4` bytes):
  `chk = bytesToHex(k12Hash(utf8ToBytes("QAIRGAP-SB-V1|" + net + "|" + b + "|" + sigs.map(x => `${x.t}:${x.s}`).join(",")), 4), true)`

```ts
// src/core/bundle-schema.ts
export type QAirgapNetworkCode = 'm' | 't' | 'c' // 'm' = mainnet, 't' = local-testnet, 'c' = custom

/** Unsigned transaction bundle (single tx OR 3-Tick Safety Net batch). */
export interface UnsignedBundleV1 {
  /** Wire format version (strictly 1). */
  v: 1
  /** Kind discriminator: 'u' = unsigned bundle. */
  k: 'u'
  /** Network code: 'm' (mainnet), 't' (testnet), 'c' (custom). */
  net: QAirgapNetworkCode
  /** Live tick observed by Watch immediately before bundle creation (uint32). */
  lt: number
  /** Chain epoch observed at `lt` (uint16). */
  ep: number
  /** Base64 of the canonical unsigned tx (80 + inputSize bytes); its header tick MUST equal `ts[0]`. */
  b: string
  /** Strictly ascending targetTicks to sign: length 1 (single) or 3 (3-Tick Safety Net). */
  ts: number[]
  /** Optional short human memo from Watch UI (<=48 ASCII chars, NOT signed on-chain, displayed as unverified note). */
  lbl?: string
  /** 8 uppercase hex chars: 4-byte K12 checksum over canonical bundle fields. */
  chk: string
}

export interface SignedTickVariantV1 {
  /** Target tick (uint32). */
  t: number
  /** Base64 of 64-byte FourQ SchnorrQ signature (88 ASCII chars). */
  s: string
}

/** Signed transaction bundle returned by Signer to Watch. */
export interface SignedBundleV1 {
  v: 1
  /** Kind discriminator: 's' = signed bundle. */
  k: 's'
  net: QAirgapNetworkCode
  /** Base64 of the base unsigned tx (80 + inputSize bytes); echoed verbatim from UnsignedBundleV1.b. */
  b: string
  /** 1 or 3 signed tick variants (strictly ascending `t`). */
  sigs: SignedTickVariantV1[]
  /** 8 uppercase hex chars: 4-byte K12 checksum over canonical signed fields. */
  chk: string
}

export type TransportRecommendation = 'qr-ok' | 'file-required'

export function createUnsignedBundle(params: {
  net: QAirgapNetworkCode
  liveTick: number
  epoch: number
  baseUnsignedTx: Uint8Array
  targetTicks: number[]
  label?: string
}): { bundle: UnsignedBundleV1; json: string; byteLength: number; transport: TransportRecommendation }

export function parseAndVerifyUnsignedBundle(rawText: string): {
  bundle: UnsignedBundleV1
  baseTx: DecodedUnsignedTx
  expandedTxs: DecodedUnsignedTx[] // length 1 or 3, each with exact tick from bundle.ts
}

export function createSignedBundle(params: {
  net: QAirgapNetworkCode
  baseUnsignedTx: Uint8Array
  variants: Array<{ tick: number; signature64: Uint8Array }>
}): { bundle: SignedBundleV1; json: string; byteLength: number; transport: TransportRecommendation }

export function parseAndVerifySignedBundle(rawText: string): Promise<{
  bundle: SignedBundleV1
  expandedSignedTxs: Array<{
    tick: number
    txId: string
    decoded: DecodedSignedTx // signatureValid MUST be true for every item or throw!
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
  monospace?: boolean
  emphasis?: 'normal' | 'highlight' | 'warn'
}

export interface PlainEnglishTxReview {
  classification: TxClassification
  headline: string                     // e.g. "QKeep Heartbeat (Feeless 0-Qu Self-Anchor)"
  riskLevel: RiskLevel
  warnings: string[]                   // Non-empty on unknown inputType, self-transfer w/ Qu, or danger flags
  summaryRows: ReviewFieldRow[]        // Source, Destination, Amount, Network, TargetTick(s)
  payloadRows: ReviewFieldRow[]        // Decoded QKP1 fields OR raw hex preview for unknown inputType
  rawPayloadHex: string                // Always shown in expandable/visible detail block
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
}): PlainEnglishTxReview
```

### 2.4 Seed Generator & Dice Entropy API (`src/core/entropy.ts`)

```ts
// src/core/entropy.ts
export type DiceEntropyMode = 'hybrid-csprng-xor-dice' | 'csprng-only' | 'dice-only-deterministic'

export interface GenerateSeedWithDiceParams {
  mode: DiceEntropyMode
  /** String of digits '1'..'6' (spaces/newlines ignored). Required for hybrid (>=50 rolls) and dice-only (>=100 rolls). */
  diceRolls?: string
  /** Optional extra user keyboard/passphrase salt mixed into the dice hash domain. */
  extraUserEntropy?: string
  /** Injectable CSPRNG for deterministic unit testing; defaults to `crypto.getRandomValues`. */
  getRandomValues?: (buf: Uint8Array) => Uint8Array
}

export interface GeneratedSeedResult {
  seed55: string                  // Exact /^[a-z]{55}$/
  identity: string                // Derived 60-char Qubic address
  publicKeyHex: string            // 64-char hex
  mode: DiceEntropyMode
  diceRollCount: number
  estimatedDiceBits: number       // diceRollCount * Math.log2(6)
  rejectionCount: number          // Telemetry for UI/test transparency
  k12FingerprintHex: string       // First 8 hex chars of K12("QAIRGAP-FP-V1" || publicKey32)
}

export function normalizeDiceRolls(raw: string): string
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
  /** Either raw 60-char uppercase identities OR 64-hex K12("QAIRGAP-WL-V1" || identityUtf8) hashes. */
  format: 'identities' | 'k12-hashes'
  entries: string[]
}

export interface LoadedWatchlist {
  label: string
  updatedAt: string
  format: 'identities' | 'k12-hashes'
  lookupSet: Set<string>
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
  seedKind: SeedKind
  derivedIdentity: string
  shannonEntropyBitsPerChar: number // For qubic55: max 4.7004; for hex64: max 4.0000
  uniqueCharCount: number
  maxConsecutiveRun: number
  maxCharFrequency: number
  chiSquaredStat: number
  findings: SeedAuditFinding[]
  watchlistChecked: string | null
  /** Always shown to user: explains why PASS cannot prove absence of Oct-2026 Math.random() origin. */
  provenanceDisclaimer: string
}

export function parseWatchlistSnapshot(rawJson: string): LoadedWatchlist
export function auditSeedOffline(params: {
  seedInput: string
  watchlist?: LoadedWatchlist | null
}): Promise<SeedAuditReport>
```

---

## 3. State Machine & Transition / Access Matrix

### 3.1 End-to-End Air-Gapped Signing State Machine

```text
[WATCH: IDLE]
   │ (1) Enter 60-char address -> fetch balance + liveTick
   ▼
[WATCH: READY] ────(liveTick stale >15s)────► auto-refresh tick
   │ (2) Build Transfer / QKP1 Heartbeat (fresh liveTick N; lead +240 or 3-Tick +120/+240/+360)
   ▼
[WATCH: UNSIGNED_EXPORTED] ──(tick >= ts[last] - 30)──► [WATCH: EXPIRED_BEFORE_SIGN] ─► Rebuild w/ fresh tick
   │ (3) QR scan OR USB `.qubic-unsigned.json`
   ▼
[SIGNER: IDLE] ──(camera denied/fail)──► [SIGNER: FILE_OR_PASTE_FALLBACK]
   │ (4) Scan QR / Load JSON -> parseAndVerifyUnsignedBundle()
   ├──(bad JSON / bad K12 chk / wrong net / inputSize > 880)──► [SIGNER: REJECTED_INVALID]
   ▼
[SIGNER: REVIEWING] (Plain-English review card; unknown inputType shows explicit RED DANGER banner)
   │ (5) User enters ephemeral seed (or unlocks imported vault in RAM) & taps "Sign"
   ├──(derived identity !== baseTx.sourceIdentity)──► [SIGNER: WRONG_KEY_ERROR] (blocks sign!)
   ▼
[SIGNER: SIGNED_EXPORTED] (Display Signed QR + Download `.qubic-signed.json`; seed zeroized from subseed buffer)
   │ (6) Scan Signed QR / Upload JSON on Watch
   ▼
[WATCH: VERIFYING_SIGNED] -> parseAndVerifySignedBundle() + fetch FRESH liveTick M
   ├──(bad K12 chk OR invalid SchnorrQ sig)──► [WATCH: SIG_VERIFY_FAILED] (hard block)
   ├──(all variants have t <= M + 30)────────► [WATCH: EXPIRED_ALL_VARIANTS] (hard block -> rebuild)
   ├──(txId already in local broadcast log)──► [WATCH: DUPLICATE_WARNING] (require explicit override or abort)
   ▼
[WATCH: BROADCASTING] -> POST /live/v1/broadcast-transaction for FIRST valid variant (t >= M + 60 preferred, else >= M + 35 with warning)
   │ (7) Broadcast accepted -> record txId in session log -> enter polling
   ▼
[WATCH: POLLING_INCLUSION] (every 4s: getTickSnapshot + getTransactionByHash(txId))
   ├──(found on-chain at tick == t)──────────► [WATCH: CONFIRMED] (offer `.qairgap-receipt.json` download)
   ├──(liveTick > t + 10 AND not found AND next 3-tick variant t_next >= liveTick + 60)
   │                                         ► [WATCH: AUTO_FAILOVER_NEXT_VARIANT] -> broadcast t_next
   └──(liveTick > ts[last] + 10 AND not found)► [WATCH: DROPPED_ON_CHAIN] -> Rebuild w/ higher lead
```

### 3.2 Transition & Failure Handling Matrix

| Stage | Actor / Device | Trigger / Failure Condition | Exact System Action | Recovery Path |
|---|---|---|---|---|
| Watch Build | Online (`Watch`) | `amountQu === 0n && balanceQu < 1n` | **Hard warn / block** with Qubic zero-balance drop rule (`HOWTO.md` §2.4) | Fund address with `>= 1 Qu` first |
| Watch Build | Online (`Watch`) | `inputSize > 300` (`<= 880`) | Auto-switch transport badge to **`USB / JSON File Only`** (disable dense QR) | Download `.qubic-unsigned.json` |
| Watch Build | Online (`Watch`) | `targetTick - liveTick < 60` (mainnet) | **Reject** in `tick-lead.ts` (enforces Dec 24 `+30`-drop ground truth) | Reset lead to `+240` (min `+60`) |
| Signer Import | Offline (`Signer`) | Camera permission denied / no webcam / `file://` mobile quirk | Automatic non-blocking fallback to **Upload `.qubic-unsigned.json`** or **Paste JSON** | Use USB stick / microSD / text paste |
| Signer Import | Offline (`Signer`) | Corrupted QR / truncated JSON / K12 `chk` mismatch | Transition to `REJECTED_INVALID`; show expected vs actual `chk` | Re-scan QR or re-copy file |
| Signer Review | Offline (`Signer`) | `inputType !== 0 && inputType !== 20811` (and not `20819`) | Show **RED `UNKNOWN CUSTOM PAYLOAD`** banner + full hex dump + mandatory confirmation checkbox | Verify raw hex or abort |
| Signer Sign | Offline (`Signer`) | Loaded seed's address `!== tx.sourceIdentity` | **Hard block (`WRONG_KEY_ERROR`)** — show expected vs loaded address | Load matching seed |
| Watch Verify | Online (`Watch`) | `verifyRawMessageSignature === false` on ANY variant | **Hard block (`SIG_VERIFY_FAILED`)** — refuse broadcast | Re-sign on Signer |
| Watch Verify | Online (`Watch`) | Fresh `liveTick M` makes variant `t <= M + 30` | Mark variant **EXPIRED** (unbroadcastable); automatically advance to next viable variant in 3-Tick batch | If none remain, rebuild with fresh tick |
| Watch Broadcast | Online (`Watch`) | `txId` already broadcast in current session (`sessionStorage` + in-memory Set) | Show **`DUPLICATE_WARNING`** (prevents double-click re-broadcast) | Inspect existing poll status or explicitly retry |
| Watch Poll | Online (`Watch`) | RPC CORS error on `file://` (`Origin: null`) | Show QKeep's exact fallback guide (`python3 -m http.server 8080` -> `http://localhost:8080/QAirgap_Watch.html`) | Serve over localhost |
| Watch Poll | Online (`Watch`) | Variant 1 (`+120`) not found after `liveTick > t1 + 10` | **3-Tick Safety Net** auto-broadcasts Variant 2 (`+240`) if `t2 >= liveTick + 60` | Falls back to Variant 3 (`+360`) if needed |

---

## 4. Plain-English Transaction Review Spec (Signer Screen)

The Signer MUST **never** rely on unverified metadata from `UnsignedBundleV1` for critical fields. Every field below MUST be decoded directly from `baseUnsignedTx` bytes (`decodeUnsignedTx`)!

### 4.1 Always-Visible Header Strip (Every Transaction)
- **Action Badge:**
  - `STANDARD QU TRANSFER` (blue) when `inputType === 0 && inputSize === 0`
  - `QKEEP ANCHOR (QKP1)` (emerald) when `inputType === 20811` AND `tryDecodeOffchainAnchor(inputBytes) !== null`
  - `UNKNOWN CUSTOM PAYLOAD` (crimson/red) for ANY other `inputType` or malformed `20811` payload
- **Network Pill:** `MAINNET` / `LOCAL TESTNET` / `CUSTOM` (from `bundle.net`; highlighted amber if non-mainnet)
- **From (Signer Address):** full 60-char address formatted in 4-char visual groups (`AAAA BBBB ...`) with first 8 + last 8 bolded
- **To (Destination Address):** full 60-char address + explicit pill:
  - `SELF-TRANSFER (Same as From)` (emerald) when `dest === source`
  - `EXTERNAL RECIPIENT` (amber) when `dest !== source`
- **Amount:** exact `formatQu(amountQu)` (e.g., `0 Qu (Feeless)` or `1,000,000 Qu`), large font
- **Target Tick(s):**
  - Single mode: `Tick 86,000,240` + `(+240 ticks from Watch snapshot 86,000,000 ≈ 4–8 min)`
  - 3-Tick Safety Net: `3 Staggered Ticks: 86,000,120 • 86,000,240 • 86,000,360` + explicit note: *"Only ONE will be broadcast at a time; Watch fails over only if the prior tick misses inclusion."*
- **Unverified Watch Memo (if `bundle.lbl` present):** rendered in a muted gray box labeled `Unverified label from online device (not signed on-chain)`.

### 4.2 Case A: Standard Transfer (`inputType === 0 && inputSize === 0`)
- **Risk Level:** `normal` (or `caution` if `amountQu === 0n` — warns *"0-Qu standard transfer has no payload; did you mean to send an anchor?"*)
- **Payload Section:** `No payload (inputType = 0, 0 bytes)`

### 4.3 Case B: QKeep `QKP1` Anchor (`inputType === 20811`, valid `tryDecodeOffchainAnchor`)
Decode and render every protocol field using QKeep's exact `tryDecodeOffchainAnchor`:
- **Opcode Headline:**
  - `0x01`: `QKeep Heartbeat — Proves Liveness & Resets Grace Clock`
  - `0x02`: `QKeep Vacation Pause — Extends Grace by +N Epochs`
  - `0x03`: `QKeep Rotate Beneficiary — Updates Heir Commitment`
  - `0x04`: `QKeep Initiate Claim — Reveals Heir Address & Starts Challenge`
  - `0x05`: `QKeep Finalize Claim — Sweeps Vault to Heir`
  - `0x06`: `QKeep Cancel / Deactivate Vault`
- **Decoded Fields (for `HEARTBEAT` / `EXTEND_GRACE`, `64B`):**
  - `Vault Nonce:` `#<vaultNonce>`
  - `Grace / Nudge / Challenge:` `<g> ep (~<dur>) / <n> ep (~<dur>) / <c> ep (~<dur>)` (via `formatEpochsAsDuration`)
  - `Extra Vacation Grace:` `+<extraGraceEpochs> ep` (when opcode `0x02`)
  - `Kit Check Tag (4B):` `<kitCheckTagHex>` (8 uppercase hex chars — matches QKeep dashboard!)
  - `Heir Commitment (32B K12):` `<first 12 hex>…<last 6 hex>` (last 6 chars = QKeep Kit Code!)
  - `Kit Passphrase Flag:` `Passphrase-Protected` / `Bearer Kit`
  - `Anchor Epoch Hint:` `Epoch <anchorEpochHint>`
- **Sanity Guard Warning:** If opcode is `HEARTBEAT`/`EXTEND_GRACE`/`UPDATE_BENEFICIARY`/`CLAIM_INITIATE` and (`amountQu > 0n` OR `!isSelfTransfer`), elevate `riskLevel` to **`danger`** with red warning: *"Unexpected QU value or external destination on a QKeep 0-Qu self-anchor!"*
- **Raw Payload Hex:** Always inspectable below decoded fields (e.g., `514b50310101...`, 64 bytes).

### 4.4 Case C: Unknown `inputType` or Undecodable Payload (`inputType !== 0` & not valid `QKP1`)
- **Risk Level:** **`danger`** (crimson border + alert banner)
- **Warning Copy:** *"UNRECOGNIZED PAYLOAD (`inputType = <N>`, `<M>` bytes). QAirgap v0.1 cannot verify what contract or protocol action these bytes execute. Only sign if you generated and independently verified this exact hex."*
- **Displayed Fields:** `inputType` (decimal + `0x` hex), `inputSize`, full hex dump (grouped 16 bytes/row) + safe printable-ASCII preview.
- **Friction Gate:** Sign button stays **disabled** until user checks: *"I understand this payload is unrecognized and I verified the raw hex bytes."*

---

## 5. Tick-Lead Engine (`src/core/tick-lead.ts`)

### 5.1 Constants & Freshness Rules

```ts
export const MAINNET_MIN_SAFE_LEAD_TICKS = 60    // Hard floor from Dec 24 empirical mainnet drop at +30
export const MAINNET_HARD_EXPIRE_MARGIN_TICKS = 35 // Never broadcast if targetTick - freshTick < 35
export const DEFAULT_SINGLE_LEAD_TICKS = 240     // Default (~4–8 min at 1–2s/tick): comfortable QR scan window
export const SAFETY_NET_OFFSETS = [120, 240, 360] as const // 3-Tick Safety Net (~2–4m, ~4–8m, ~6–12m)
export const MAX_RECOMMENDED_LEAD_TICKS = 480    // Stays inside ~10-min core pool horizon [VERIFY #1]
export const TESTNET_MIN_SAFE_LEAD_TICKS = 10    // Local AIO devnet has near-zero RPC lag
export const TICK_SNAPSHOT_MAX_AGE_MS = 15_000   // Stale threshold for Watch UI tick cache
export const TICK_SEC_LOW = 1.0                  // Fast tick wall-clock bound (s/tick)
export const TICK_SEC_HIGH = 2.0                 // Slow tick wall-clock bound (s/tick)
export const INCLUSION_GRACE_TICKS = 10          // Ticks past targetTick before declaring variant missed
```

### 5.2 Exact API & Semantics

```ts
export type TickLeadMode = 'single' | 'safety-net-3'

export interface TickPlan {
  mode: TickLeadMode
  liveTickAtBuild: number
  targetTicks: number[]         // [N+lead] OR [N+120, N+240, N+360]
  estSecondsRange: Array<{ tick: number; minSec: number; maxSec: number }>
}

export function computeTickPlan(params: {
  liveTick: number
  net: QAirgapNetworkCode
  mode: TickLeadMode
  customLeadTicks?: number      // Only for 'single'; clamped/validated against min..max
}): TickPlan

export type VariantBroadcastEligibility =
  | { status: 'ready'; remainingTicks: number; warning: string | null }
  | { status: 'too-close-risky'; remainingTicks: number; warning: string } // 35 <= rem < 60 (mainnet)
  | { status: 'expired'; remainingTicks: number; reason: string }          // rem < 35 (mainnet)

export function evaluateVariantEligibility(params: {
  targetTick: number
  freshLiveTick: number
  net: QAirgapNetworkCode
}): VariantBroadcastEligibility

export function pickNextBroadcastVariant(params: {
  variants: Array<{ tick: number; txId: string }>
  attemptedTxIds: ReadonlySet<string>
  freshLiveTick: number
  net: QAirgapNetworkCode
}): { tick: number; txId: string; eligibility: VariantBroadcastEligibility } | null
```

### 5.3 Mandatory Freshness & 3-Tick Safety Net Rules
1. **Fresh Tick at Build:** Clicking **Build Unsigned QR** ALWAYS calls `rpc.getTickSnapshot()` fresh first — never uses a tick older than `TICK_SNAPSHOT_MAX_AGE_MS` (15s).
2. **Fresh Tick at Broadcast:** Scanning/loading a signed bundle ALWAYS calls `rpc.getTickSnapshot()` fresh before enabling the **Broadcast** button — never trusts `bundle.lt`!
3. **Live Countdown UX (Watch):** After displaying the unsigned QR, Watch polls `getTickSnapshot()` every `5s` and shows a live progress bar for `remainingTicks = targetTick - liveTick` (`green` >= 90 ticks, `amber` 60–89 ticks, `crimson` < 60 ticks).
4. **3-Tick Safety Net Semantics (`+120 / +240 / +360`):**
   - **NEVER broadcast all 3 variants simultaneously!** (Broadcasting multiple variants at once could execute a value transfer twice if the user has >=2x balance — catastrophic for QU transfers!)
   - **Sequential Failover Protocol:**
     1. Watch picks the **earliest** unattempted variant whose `remainingTicks >= 60` (e.g., `+120` if user scanned in <60 ticks; otherwise skips straight to `+240`!).
     2. Broadcasts ONLY that single variant and polls `getTransactionByHash(txId)` + `getTickSnapshot()` every `4s`.
     3. **Stop condition (Success):** As soon as `getTransactionByHash(txId)` returns the confirmed tx, **HALT permanently** — discard remaining signed variants and wipe them from memory.
     4. **Failover condition (Confirmed Miss):** ONLY after `freshLiveTick > variant.tick + INCLUSION_GRACE_TICKS` (`+10` ticks past its target) AND `getTransactionByHash(txId)` returns `null` (and for QU transfers, balance/outgoing transfer count check confirms no silent spend), Watch offers/triggers failover to the next eligible variant (`+240`, then `+360`). Because Qubic transactions are pinned to a single exact `targetTick`, once `liveTick > t1 + 10` without inclusion, `t1` is **mathematically dead on consensus** and can never execute later!

---

## 6. Dice-Roll Entropy Design (`src/core/entropy.ts`)

### 6.1 Exact Mixing Order & Cryptographic Proof

**Objective:** Generate a uniform 55-character `[a-z]` seed (`55 × log2(26) = 258.524 bits` entropy) that remains cryptographically unguessable **even if `crypto.getRandomValues()` is completely broken or backdoored** (like Oct 2026's `Math.random()` failure), AND remains unguessable even if the user's physical dice are moderately biased.

**Step-by-step algorithm:**
1. **Normalize dice input:** Strip whitespace/hyphens from `diceRolls`; assert every remaining char is in `'1'..'6'`.
   - In `hybrid-csprng-xor-dice` mode: require `>= 50` rolls (`129.25 bits`), recommend **`100` rolls** (`258.50 bits`, full seed-space coverage; UI displays a live bit meter `rolls × 2.585 bits`).
   - In `dice-only-deterministic` mode (opt-in auditor toggle): require `>= 100` rolls (`258.50 bits`).
2. **Collect OS CSPRNG (64 bytes = 512 bits):**
   - If `mode !== 'dice-only-deterministic'`: `csprng64 = getRandomValues(new Uint8Array(64))`.
   - If `mode === 'dice-only-deterministic'`: `csprng64 = new Uint8Array(64)` (all zeros).
3. **Hash Physical Dice Input via K12 (64 bytes = 512 bits):**
   - Construct domain-separated preimage:
     `dicePreimage = utf8ToBytes("QAIRGAP-DICE-V1|" + normalizedDice + "|" + (extraUserEntropy ?? ""))`
   - If `mode === 'csprng-only'`: `diceHash64 = new Uint8Array(64)` (all zeros).
   - Else: `diceHash64 = k12Hash(dicePreimage, 64)`.
4. **Independent XOR Combine:**
   - `mixed64[i] = csprng64[i] ^ diceHash64[i]` for `i = 0..63`.
   - **Why XOR survives a broken CSPRNG:** For any two independent random variables `X` (`csprng64`) and `Y` (`diceHash64`), `H_min(X XOR Y) >= max(H_min(X), H_min(Y))`. Even if an adversary knows `csprng64` with 100% certainty (constant, predictable PRNG, or browser bug), `mixed64` retains the full min-entropy of `diceHash64` (~258.5 bits at 100 fair d6 rolls). Conversely, if the user's die is worn/biased, `csprng64` independently supplies full OS entropy.
5. **Deterministic K12 Stream Expansion + Unbiased Rejection Sampling (Zero Modulo Bias):**
   - Maintain `counter = 0` (`uint32` LE), `chars: string[] = []`, `rejectionCount = 0`.
   - Loop while `chars.length < 55`:
     - Build 85-byte block input: `utf8ToBytes("QAIRGAP-SEED55-V1")` (17B) `|| mixed64` (64B) `|| writeU32LE(counter)` (4B).
     - `block64 = k12Hash(blockInput, 64)`.
     - For each byte `b` in `block64` while `chars.length < 55`:
       - **If `b < 234` (`234 = 9 × 26`):** `chars.push(String.fromCharCode(97 + (b % 26)))` — every letter `a..z` maps to **exactly 9 byte values** (`P = 9/234 = 1/26` exactly; zero modulo bias; matches QKeep's `generateRandomQubicSeed55()` in `src/lib/crypto/qubic-keys.ts:70`).
       - **Else (`234 <= b <= 255`):** increment `rejectionCount` and discard `b` (`22/256 = 8.59%` discard rate; expected total bytes read = `60.17B`, so `counter` reaches `0` or `1`).
     - Zeroize `blockInput` and `block64`; increment `counter`.
6. **Cleanup:** `zeroize(csprng64, diceHash64, mixed64, dicePreimage)` in `finally`. Derive `identity` via `deriveAccountFromSeedInput(seed55)` (which zeroizes `subSeed32` in its own `finally`).

---

## 7. Offline Weak-Seed Auditor (`src/core/seed-auditor.ts`)

### 7.1 Concrete Statistical & Pattern Thresholds (55-Char `[a-z]` Seed)

Reference baselines for a uniform random 55-char `[a-z]` seed:
- Max alphabet entropy: `log2(26) = 4.7004 bits/char`.
- Empirical finite-sample mean for `N=55, k=26`: `H ≈ 4.35 bits/char`, expected unique chars `E[U] = 26 × (1 - (25/26)^55) = 23.00`, `E[count per letter] = 55/26 = 2.115`.

| Check Code | Metric Formula | `FAIL` Threshold | `WARN` Threshold | False-Positive Rate on True Random |
|---|---|---|---:|---:|
| `LOW_SHANNON_ENTROPY` | `H = -sum(p_i * log2(p_i))` | `H < 3.50` bits/char | `3.50 <= H < 3.90` | `< 10^-7` (FAIL) / `< 10^-3` (WARN) |
| `LOW_UNIQUE_CHARS` | Distinct chars in 55-char seed | `< 14` unique chars | `14..16` unique chars | `< 10^-9` (FAIL) / `< 5×10^-4` (WARN) |
| `LONG_CHAR_RUN` | Longest consecutive identical char (`aaaaa`) | `>= 5` | `4` | `< 4×10^-6` (FAIL) |
| `REPEATING_PERIOD` | Max fraction matched by any period `p ∈ 1..11`: `s[i] === s[i % p]` | `>= 0.60` (33/55 chars) | `>= 0.45` (25/55 chars) | `< 10^-10` (FAIL) |
| `ALPHABET_SEQUENCE` | Longest contiguous `+1` or `-1` ASCII run (`abcdef` / `fedcba`) | `>= 6` | `5` | `< 3×10^-6` (FAIL) |
| `KNOWN_TEST_OR_KEYBOARD_SEED` | Exact match against built-in dev seeds (`abcdefghijklmnopqrstuvwxyz...`, `qkeepdevseed...`) OR `>= 8` contiguous chars from QWERTY rows (`qwertyuiop`, `asdfghjkl`, `zxcvbnm`) | Match (`FAIL`) | — | `< 10^-8` |
| `SKEWED_CHAR_DISTRIBUTION` | `maxFreq` (single letter count) OR Pearson `chi2 = sum((O_i - 2.115)^2 / 2.115)` (`df=25`) | `maxFreq >= 12` | `maxFreq >= 9` OR `chi2 > 52.62` (`p < 0.001`) | `< 10^-6` (FAIL) / `< 10^-3` (WARN) |
| `WATCHLIST_MATCH` | Derived 60-char address matches loaded `WatchlistSnapshotV1` | Match (`FAIL`) | — | `0` |

*(For `hex64` raw subseed inputs, scale `LOW_SHANNON_ENTROPY` to `FAIL < 3.00`, `WARN < 3.40`, `LOW_UNIQUE_CHARS` to `FAIL < 10`, `WARN < 13`, `chi2 > 37.70` for `df=15`.)*

### 7.2 Watchlist Snapshot & Oct-2026 Official Portal Policy
- **Why no bundled victim list:** Web verification confirmed Qubic did **not** publish a bulk CSV/JSON download of the 1,404 Oct-2026 compromised wallets (privacy & anti-phishing). Official checks live solely at **`https://weak-seed-reclaim.qubic.org`** (open until **May 1, 2027**; `[VERIFY #3: confirm whether Qubic Foundation later publishes a signed K12-hashed Bloom filter or hash list for offline auditing before May 1, 2027]`).
- **Offline Watchlist Support:** `QAirgap_Signer.html` accepts an optional local JSON file (`WatchlistSnapshotV1`) via file picker so power users can check addresses offline against personal/community drainer lists or a future official hash list without ever touching the network.
- **Mandatory Honest Provenance Banner (Always Displayed):**
  > *"Statistical checks catch human-made, repetitive, or biased seeds — NOT a broken browser PRNG (like Oct 2026's `Math.random()`). If this seed was created on Safari/iOS/iPadOS before Oct 18, 2026, rotate to a fresh QAirgap dice-mixed seed immediately and check your public address (never your seed!) at `https://weak-seed-reclaim.qubic.org`."*

---

## 8. Storage Layouts, Byte Counts & QR Capacity Budget

### 8.1 File Formats (Zero Persistent Seed Storage!)

QAirgap **never** writes private seeds to `localStorage`, `IndexedDB`, or cookies. All files exchanged are strictly **public/signed artifacts**:

1. **`.qubic-unsigned.json`** — `UnsignedBundleV1` JSON (UTF-8, single-line minified for QR parity; pretty-printed optional for download):
   - Filename: `QAirgap_Unsigned_<SRC8>_tick<T0>.qubic-unsigned.json`
2. **`.qubic-signed.json`** — `SignedBundleV1` JSON:
   - Filename: `QAirgap_Signed_<SRC8>_tick<T0>.qubic-signed.json`
3. **`.qairgap-receipt.json`** — Broadcast & Inclusion Receipt saved by Watch after confirmation (designed to be forward-compatible with future QStamp):
   ```ts
   export interface QAirgapReceiptV1 {
     schema: 'qairgap-receipt-v1'
     txId: string                 // 60-char lowercase Qubic txId
     sourceIdentity: string       // 60-char uppercase
     destinationIdentity: string  // 60-char uppercase
     amountQu: string             // decimal string
     targetTick: number
     confirmedEpoch: number
     inputType: number
     inputSize: number
     inputDataHex: string
     signatureHex: string         // 128-char hex (64B SchnorrQ)
     signedTxK12Hex: string       // 64-char hex K12(signedTx, 32)
     endpointUsed: string
     confirmedAtIso: string
   }
   ```
   - Size: ~`720–950 bytes` (standard transfer / QKP1 heartbeat).

### 8.2 Field-by-Field Byte Counts & QR Capacity Budget (ECC Level M = 15%)

QR Byte-Mode ECC-M capacities: **V10-M = 213B**, **V15-M = 412B**, **V20-M = 666B**, **V25-M = 997B** (practical mobile-camera ceiling: **<= 950 bytes / Version 25-M**).

| Scenario | Raw Tx Bytes | `b` (Base64) | `ts` / `sigs` Overhead | JSON + `chk` Overhead | Total Wire Bytes | QR Version (ECC-M) | Transport (v0.1) |
|---|---:|---:|---:|---:|---:|---|---|
| **Unsigned — Std Transfer (1 tick)** | `80B` | `108B` | `10B` | `58B` | **`176B`** | V9-M (53×53) | **Single QR** (instant) |
| **Unsigned — Std Transfer (3-Tick Net)** | `80B` | `108B` | `30B` | `58B` | **`196B`** | V10-M (57×57) | **Single QR** (instant) |
| **Unsigned — QKP1 Heartbeat (1 tick, 64B)** | `144B` | `192B` | `10B` | `58B` | **`260B`** | V12-M (65×65) | **Single QR** (instant) |
| **Unsigned — QKP1 Heartbeat (3-Tick Net)** | `144B` | `192B` | `30B` | `58B` | **`280B`** | V12-M (65×65) | **Single QR** (instant) |
| **Signed — Std Transfer (1 tick)** | `144B` | `108B` | `104B` | `46B` | **`258B`** | V12-M (65×65) | **Single QR** (instant) |
| **Signed — Std Transfer (3-Tick Net)** | `3×144B` | `108B` | `314B` | `46B` | **`468B`** | V17-M (85×85) | **Single QR** (fast) |
| **Signed — QKP1 Heartbeat (1 tick, 64B)** | `208B` | `192B` | `104B` | `46B` | **`342B`** | V14-M (73×73) | **Single QR** (fast) |
| **Signed — QKP1 Heartbeat (3-Tick Net)** | `3×208B` | `192B` | `314B` | `46B` | **`552B`** | V18-M (89×89) | **Single QR** (reliable) |
| **Signed — Max Single-QR Payload (300B, 1 tick)** | `444B` | `508B` | `104B` | `46B` | **`658B`** | V20-M (97×97) | **Single QR** (reliable) |
| **Signed — Max Single-QR Payload (300B, 3-Tick)** | `3×444B` | `508B` | `314B` | `46B` | **`868B`** | V24-M (113×113) | **Single QR** (ceiling) |
| **Custom SC Payload (`301..880B`)** | `445..1024B` | `512..1280B` | `104..314B` | `46B` | `662..1640B` | `> V25-M` | **USB / JSON File** (v0.1; Animated UR QR deferred to v0.2) |

*Note:* Deduplicating the shared `b` unsigned base cuts a 3-Tick Signed QKP1 Heartbeat from `892B` (V24-M) down to **`552B` (V18-M)** — scanning cleanly on any budget phone or 720p laptop webcam!

---

## 9. Worked Numeric Timeline (Real-World Run)

**Scenario:** Principal wants to sign a **QKeep `QKP1` Heartbeat** (`0 Qu`, `inputType = 20811`, `64B` payload) from an airplane-mode phone using **3-Tick Safety Net** mode. Assume mainnet tick rate is **1.5s/tick** (wall-clock range `1.0s–2.0s/tick`), RPC snapshot lag is `~15 ticks`.

| Wall Clock | True Chain Tick | RPC `tick-info` | What Happens | Active Variant / State |
|---:|---:|---:|---|---|
| `T + 0s` | `86,000,015` | `86,000,000` (`N`) | User clicks **Build QKeep Heartbeat (3-Tick Safety Net)** on `QAirgap_Watch.html`. Watch fetches fresh `N = 86,000,000` (Ep `232`), verifies `balance >= 1 Qu`, generates `UnsignedBundleV1` (`280B`, V12-M QR) with `ts = [86000120, 86000240, 86000360]`. | `UNSIGNED_EXPORTED` (`t1=N+120`, `t2=N+240`, `t3=N+360`) |
| `T + 25s` | `86,000,032` | `86,000,017` | User opens `QAirgap_Signer.html` on airplane-mode phone, scans QR (`280B`). Signer validates `chk`, decodes `QKP1` `HEARTBEAT` (`Grace 4 ep`, `Nonce #1`, `Kit Tag A1B2C3D4`), confirms `0 Qu` self-transfer. | `SIGNER: REVIEWING` |
| `T + 55s` | `86,000,052` | `86,000,037` | User enters/unlocks vault seed in RAM, taps **Sign 3 Variants**. FourQ `SchnorrQ` signs all 3 ticks in `<30ms`, zeroizes `subSeed32`, renders Signed QR (`552B`, V18-M). | `SIGNER: SIGNED_EXPORTED` |
| `T + 80s` | `86,000,068` | `86,000,053` (`M1`) | User scans Signed QR into `QAirgap_Watch.html`. Watch verifies all 3 `SchnorrQ` signatures locally (`PASS`), fetches fresh tick `M1 = 86,000,053`. Remaining ticks: `t1: +67` (`>=60` READY!), `t2: +187`, `t3: +307`. | `WATCH: BROADCASTING` — selects **`t1 = 86,000,120`** |
| `T + 82s` | `86,000,070` | `86,000,055` | Watch broadcasts `t1` ONLY (`POST /live/v1/broadcast-transaction`), records `txId_1` in session dedup set, begins 4s polling. *(Fast-path win: if `t1` lands at `T+158s`, DONE!)* | `POLLING_INCLUSION` (`t1`) |
| `T + 185s` | `86,000,138` | `86,000,123` | **Suppose RPC lag/congestion caused `t1` to miss `86,000,120`.** Watch waits until `liveTick > t1 + 10` (`86,000,130`). | `POLLING_INCLUSION` (grace window) |
| `T + 196s` | `86,000,146` | `86,000,131` (`M2`) | `M2 > t1 + 10` and `getTransactionByHash(txId_1) === null` -> **`t1` is permanently dead on consensus.** Watch checks `t2 = 86,000,240`: `remaining = +109` (`>=60` READY!). Watch automatically broadcasts **`t2`**! | `AUTO_FAILOVER` -> selects **`t2 = 86,000,240`** |
| `T + 365s` | `86,000,258` | `86,000,243` | `getTransactionByHash(txId_2)` returns confirmed record at tick `86,000,240`! Watch verifies returned signature, **discards `t3`**, marks `CONFIRMED`, offers `.qairgap-receipt.json`. | **`WATCH: CONFIRMED`** (`t2` wins; `t3` never broadcast) |

**Single-Tick (`+240`) Wall-Clock Window Summary:**
- At `1.0s/tick` (fast chain): `+240` ticks = **4m 00s** total window (`180s` usable signing time before hitting the `+60` broadcast floor).
- At `2.0s/tick` (slow chain): `+240` ticks = **8m 00s** total window (`360s` usable signing time before hitting the `+60` broadcast floor).
- At `3-Tick Safety Net` (`+360` outer bound): **6m–12m** total resilience window — still safely inside Qubic's ~10-minute future-tick pool horizon (`[VERIFY #1]`).

---

## 10. Security Analysis & Hardening

### 10.1 Threat Model Table

| Threat | Protected By QAirgap? | Mechanism / Residual Trust |
|---|---|---|
| Compromised online PC stealing private seed | **YES** | Seed NEVER enters `QAirgap_Watch.html` or touches an internet-connected device. |
| Malicious online PC altering destination / amount / payload | **YES** | `QAirgap_Signer.html` decodes raw 80B header + payload independently and renders plain-English fields + `QKP1` decode before signing. |
| Exfiltration from `QAirgap_Signer.html` over network | **YES (Defense-in-Depth)** | Physical air-gap **PLUS** hard CSP `connect-src 'none'`, zero `fetch`/`XMLHttpRequest`/`WebSocket` code in bundle (build-time assertion). |
| Compromised browser CSPRNG (Oct 2026 `Math.random()` replay) | **YES** | `generateSeedWithDice('hybrid-csprng-xor-dice')` XORs 64B CSPRNG with `K12(diceRolls, 64)` (258.5 bits physical entropy at 100 d6 rolls). |
| Wrong-seed signing / address typo | **YES** | Signer blocks signing if loaded seed's derived identity `!== tx.sourceIdentity`; Watch validates 18-bit K12 address checksums. |
| Corrupted QR or tampered signed bundle before broadcast | **YES** | K12 `chk` verified on both sides + Watch verifies FourQ `SchnorrQ` signature over every signed variant before enabling Broadcast. |
| Double-spend via 3-Tick Safety Net | **YES** | Strict sequential broadcast: Watch NEVER broadcasts `t_{i+1}` until `freshLiveTick > t_i + 10` AND archive lookup confirms `t_i` missed inclusion (dead tick). |
| Compromised air-gapped device OS / hardware keylogger | **NO (Out of Scope)** | Offline device OS, browser, and physical display are trusted TCB. |
| Compromised downloaded `QAirgap_Signer.html` file | **PARTIAL** | Mitigated via SHA-256 checksums in GitHub Release notes (and future QStamp L1 attestation). User must verify file hash before moving to air-gap. |
| Malicious RPC lying about account balance or omitting tx in poll | **PARTIAL** | RPC cannot forge a signed tx or steal funds; worst case is false balance display or missed inclusion confirmation (user can cross-check on `explorer.qubic.org` or configure a custom RPC; multi-RPC quorum ships in future QVerity). |

### 10.2 Exact Hardened CSP Meta Tags

**`signer.html` (Offline Signer — STRICT ZERO-NETWORK CSP):**
```html
<meta
  http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src mediastream:; connect-src 'none'; font-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';"
/>
```
*(Note: `'unsafe-inline'` on `script-src`/`style-src` is required ONLY because a standalone single-file `.html` opened from `file://` embeds its single bundled `<script type="module">` and `<style>` inline; there is NO `unsafe-eval`, NO `'wasm-unsafe-eval'`, NO external origins, and `connect-src 'none'` hard-blocks `fetch`, `XHR`, `WebSocket`, and `EventSource` at the browser engine level! Verify `media-src mediastream:` allows `getUserMedia` camera QR scanning across Chrome/Safari/Firefox `[VERIFY #4: test getUserMedia webcam QR scanning under strict file:// CSP in Chrome, Edge, Safari iOS, and Firefox]`.)*

**`watch.html` (Online Watch-Only Companion):**
```html
<meta
  http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src mediastream:; connect-src https: http://127.0.0.1:* http://localhost:*; font-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';"
/>
```

### 10.3 Additional Security Controls
- **Camera-Permission UX:** Request `{ video: { facingMode: 'environment' } }` ONLY when user taps **Scan QR** (never on page load); immediately stop all `MediaStreamTrack`s on scan completion, modal close, or unmount so the camera LED turns off.
- **Clipboard & USB Fallback Hygiene:**
  - Never auto-copy a generated seed to the clipboard (user must explicitly tap **Copy Seed**, which triggers a visible amber warning *"Clear clipboard after pasting"* and offers a 30s auto-clear button).
  - USB JSON files contain ONLY unsigned or already-signed public transactions — never seeds. Still enforce strict JSON size cap (`<= 64 KB`) and prototype-pollution-safe field allowlisting in `parseAndVerify*Bundle()`.
- **RAM Zeroization & Panic Wipe:** On Signer, keep raw seed string only in React component state (never `localStorage`/`sessionStorage`), clear state on **Lock / Wipe Session** button or optional 5-minute idle timer, and unconditionally zeroize `subSeed32` / entropy `Uint8Array` buffers in `finally`.

---

## 11. Test Plan (Vitest Acceptance Suite)

Mirror QKeep's Vitest acceptance-gate discipline (`npm test` runs in `< 5s`, zero network required by default; live mainnet smoke gated behind `QAIRGAP_LIVE_SMOKE=1`):

1. **`src/__tests__/k12-and-schnorrq-golden.test.ts` (Reused Acceptance Gate):**
   - Exact QKeep K12 golden vector (`2E5BC343...D4C26D7E` + `00..09` vector).
   - Exact `QubicCryptTests.cs` SchnorrQ signed packet & identity checksum vectors (`BAAA...RMID`, `UGQL...DNMA`).
   - Exact `signUnsignedTxWithSeed` parity against `buildAndSignQubicTransaction` (byte-for-byte identical signed tx + `txId`).
   - Rejects signing when loaded seed does not match `tx.sourceIdentity`.
2. **`src/__tests__/tx-codec-fuzz.test.ts` (10,000-Combination Property Fuzzing):**
   - Deterministic seeded PRNG (`mulberry32`) generates **10,000** random transactions across: `amountQu` (`0n`, `1n`, random 64-bit, `MAX_I64`), `tick` (`1`, `86_000_240`, `0xffffffff`), `inputType` (`0`, `1`, `20811`, `65535`), `inputSize` (`0`, `1`, `64`, `300`, `880`), random source/dest keys.
   - Asserts lossless `encodeUnsignedTx -> decodeUnsignedTx` round-trip, exact `80 + inputSize` byte length, exact LE offsets (`64`, `72`, `76`, `78`), `cloneUnsignedTxWithTick` mutating ONLY bytes `72..75`, and rejection of truncated/oversized (`inputSize > 880`), negative `amount`, or `NULL_ID` inputs.
3. **`src/__tests__/bundle-schema-and-qr.test.ts`:**
   - Single-tx and 3-Tick Safety Net round-trip for standard transfers, `QKP1` heartbeats, and max-QR `300B` payloads.
   - Asserts exact wire byte lengths stay `<= 950B` for all QR-eligible bundles and `transport === 'file-required'` for `inputSize = 301..880`.
   - Rejects single-bit mutations in `b`, `ts`, `sigs`, or `chk`; rejects unsorted/duplicate ticks; rejects invalid SchnorrQ signature inside `parseAndVerifySignedBundle`.
4. **`src/__tests__/dice-entropy.test.ts`:**
   - **Uniformity test:** Generate `5,000` seeds (`275,000` characters) across mock CSPRNG + dice rolls; assert chi-squared over `a..z` passes (`chi2 < 44.31`, `df=25`, `p=0.01`), max letter frequency deviation `< 1.5%` from `1/26`, confirming **zero modulo bias** (`b < 234`).
   - **Broken-CSPRNG survival test:** Inject all-zero constant `getRandomValues` + 100 distinct dice roll strings -> assert 100% unique valid 55-char seeds passing `auditSeedOffline` with `verdict === 'PASS'`.
   - **Determinism test:** `dice-only-deterministic` mode with identical 100-roll input yields bit-for-bit identical seed & identity.
   - **Validation test:** Rejects `< 50` rolls in hybrid mode, `< 100` rolls in dice-only mode, or digits outside `1..6`.
5. **`src/__tests__/seed-auditor.test.ts`:**
   - Asserts `FAIL` on `abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc`, `qkeepdevseed...`, `a`.repeat(55), `abc`.repeat(18)+'a', QWERTY walks, and watchlist matches (both `identities` and `k12-hashes` formats).
   - Asserts `PASS` on 100 fresh `generateRandomQubicSeed55()` samples (0% false-fail rate).
6. **`src/__tests__/tick-lead.test.ts`:**
   - Enforces mainnet `+60` floor (rejects `+30` and `+59`), `+240` default, and `[+120, +240, +360]` 3-Tick Safety Net.
   - Tests exact boundary conditions: `remainingTicks === 60` (`ready`), `remainingTicks === 59` (`too-close-risky`), `remainingTicks === 35` (`too-close-risky`), `remainingTicks === 34` (`expired`).
   - Tests `pickNextBroadcastVariant` skipping expired `t1`, selecting `t2`, rejecting already-attempted `txId`, and returning `null` when all variants expired.
7. **`src/__tests__/review-decoder.test.ts`:**
   - Verifies plain-English output for standard transfer, all 6 `QKP1` opcodes (`0x01..0x06`), `danger` alert on `amountQu > 0` QKP1 heartbeat, and `danger` alert + raw hex dump on unknown `inputType = 999`.

---

## 12. UI Spec (Mobile-First Signer + Desktop/Mobile Watch)

Design language: exact QKeep dark palette (`bg-slate-950`, cards `bg-slate-900 border-slate-800`, emerald healthy `#10b981`, amber caution `#f59e0b`, crimson danger `#ef4444`, monospace for addresses/hex/ticks).

### 12.1 `QAirgap_Signer.html` (Mobile-First, `max-w-md mx-auto`, Offline Badge Always Pinned)

Top persistent banner: **`AIR-GAPPED OFFLINE SIGNER • NETWORK BLOCKED (CSP)`** (emerald lock icon). If `navigator.onLine === true`, show a dismissible amber banner: *"Device reports network connectivity — enable Airplane Mode before entering real seeds."*

**Bottom/Top 3-Tab Navigation:**
1. **Tab 1: Sign Tx (Default)**
   - *State `IDLE`:* Large primary button **`Scan Unsigned QR`** + secondary **`Load .qubic-unsigned.json`** / **`Paste JSON`**.
   - *State `SCANNING`:* Full-width square camera viewfinder with corner reticles + **`Cancel`** + **`Switch to File Upload`**.
   - *State `REVIEWING`:* Renders **`TxReviewCard`** (Section 4 layout: Action Badge, From/To grouped in 4-char blocks, Large Amount, TargetTick(s) list, Decoded QKP1 fields OR Red Unknown-Payload Warning + checkbox). Below card: **Seed Input Accordion** (Paste 55-char/64-hex seed OR Import `.qubic-vault` / `Qubic.NET.Wallet` file — shows live derived 60-char address match checkmark green/red). Primary button: **`Sign Transaction (1 or 3 Ticks)`**.
   - *State `SIGNED_EXPORTED`:* Large high-contrast **Signed QR** on white quiet-zone card (`p-4 bg-white rounded-xl`) + **`Download .qubic-signed.json`** + **`Copy JSON`** + **`Wipe Seed & Done`** (clears RAM state immediately).
   - *States `REJECTED_INVALID` / `WRONG_KEY_ERROR`:* Crimson card explaining exact mismatch (`chk` failure or address mismatch) + **`Scan Again`**.
2. **Tab 2: Generate Seed**
   - Mode selector: **`Hybrid: CSPRNG + Dice (Recommended)`** | `CSPRNG Only` | `Pure Dice (Deterministic)`.
   - Interactive 6-button die pad (`[1] [2] [3] [4] [5] [6]`) + keyboard input + live progress bar (`Rolls: 42 / 100 • 108.6 / 258.5 physical bits`).
   - Output card: 55-char seed grouped in 11 blocks of 5 (`abcde fghij ...`) for error-free handwriting + derived 60-char Qubic identity + QR of public address + **`Run Offline Audit`** badge + **`Clear Screen`**.
3. **Tab 3: Audit Seed**
   - Paste any 55-char/64-hex seed + optional **`Load Offline Watchlist (.json)`** button.
   - Displays `PASS` / `WARN` / `FAIL` badge, Shannon entropy meter, unique char count, findings list, and the mandatory **Oct-2026 provenance disclaimer**.

### 12.2 `QAirgap_Watch.html` (Online Companion, `max-w-2xl mx-auto`)

Top bar (adapted from `HeirClaimStandaloneApp.tsx`): **RPC Preset Pill** (`Mainnet rpc.qubic.org` / `Local Testnet` / `Custom`), live **`Ep 232 • Tick 86,000,000`** heartbeat dot, and CORS `file://` helper banner if POST fails. Footer includes read-only link: *"Created a wallet before Oct 18, 2026? Check eligibility at `weak-seed-reclaim.qubic.org`."*

**Main 2-Column / Stacked Flow:**
1. **Watched Identity Card:** Input 60-char Qubic address -> displays live balance (`formatQu`), `>=1 Qu` anchor-readiness pill, and latest on-chain `QKP1` heartbeat (if any, fetched via `getTransactionsForIdentity(inputTypeFilter: 20811)`!).
2. **Build Unsigned Transaction Card (2 Tabs):**
   - *Tab A — Standard Transfer:* Destination 60-char address (live K12 checksum validation), Amount (`Qu` + `Max` button).
   - *Tab B — QKeep `QKP1` Heartbeat:* Auto-populates from last on-chain `QKP1` anchor (same `commitHash32`, `kitCheckTag4`, `vaultNonce`, `grace/nudge/challenge` epochs!) OR allows pasting a `Heir_Recovery_Kit.json` / manual params to sign a cold-vault heartbeat in 1 click!
   - *Tick-Lead Selector:* **`3-Tick Safety Net (+120 / +240 / +360) — Recommended`** | `Single Tick (+240 default, editable 60..480)`.
   - Primary button: **`Generate Unsigned QR`** (fetches fresh tick -> shows QR + live tick countdown bar + **`Download .qubic-unsigned.json`**).
3. **Broadcast & Track Card:**
   - **`Scan Signed QR`** / **`Upload .qubic-signed.json`** -> verifies all SchnorrQ signatures locally -> shows **`TxReviewCard`** + live eligibility pill for each variant (`t1: +67 ticks READY`, `t2: +187 ticks STANDBY`, `t3: +307 ticks STANDBY`).
   - Primary button: **`Verify & Broadcast Variant 1`** -> transitions to `POLLING_INCLUSION` (live tick progress bar, explorer link, auto-failover banner if `t1` misses `t1 + 10`) -> `CONFIRMED` (**`Download .qairgap-receipt.json`**).

---

## 13. Build, Deploy & Per-Milestone Gates

### 13.1 Single-File Bundling (`scripts/build-airgap.mjs`)
Directly adapt `qkeep-extension/scripts/build-heir-tool.mjs` into a loop over two targets:
1. `signer.html` -> `dist/QAirgap_Signer.html`
   - **Hard assertions:**
     - Zero `<script src=...>` or `<link rel="stylesheet">` tags; exactly 1 `</script>` tag.
     - `<meta http-equiv="Content-Security-Policy"` contains `connect-src 'none'`.
     - Compiled JS chunk contains **zero** occurrences of `rpc.qubic.org`, `api.qubic.org`, `broadcast-transaction`, or `getTransactionsForIdentity`.
2. `watch.html` -> `dist/QAirgap_Watch.html`
   - **Hard assertions:**
     - Zero external script/stylesheet links; exactly 1 `</script>` tag.
     - Contains `https://rpc.qubic.org`.

### 13.2 Optional CLI Wrapper (`npx qairgap`)
Defer interactive CLI to v0.2, OR optionally include a 40-line `bin/qairgap.mjs` in v0.1 that simply serves `dist/QAirgap_Watch.html` on `http://127.0.0.1:8080` (solving the `file://` CORS friction in one command!).

### 13.3 Per-Milestone Verification Gates (Mandatory Before Any Commit/Tag)
```bash
npm run typecheck          # tsc --noEmit (0 errors)
npm test                   # vitest run (all unit + golden + 10,000-combo fuzz tests green)
npm run build              # builds dist/QAirgap_Signer.html + dist/QAirgap_Watch.html + runs CSP/isolation assertions
sha256sum dist/QAirgap_Signer.html dist/QAirgap_Watch.html > dist/SHA256SUMS.txt
```

### 13.4 GitHub Release Checklist (`v0.1.0`)
- Attach `QAirgap_Signer.html`, `QAirgap_Watch.html`, and `SHA256SUMS.txt` directly to the GitHub Release (and optionally a `.zip` containing both + `README.md`).
- Embed `sha256sum` values in Release Notes (on-chain `QStamp` attestation will wrap these releases once QStamp ships).
- Live mainnet verification before tagging: execute (a) 1 standard QU transfer and (b) 1 `0-Qu` `QKP1` heartbeat signed on an airplane-mode phone via `QAirgap_Signer.html` and broadcast via `QAirgap_Watch.html`, recording real mainnet tx IDs in `TESTING.md`.

---

## 14. QKeep v0.2 Integration Points (Deferred — Designed-In Now)

Do **not** modify QKeep v0.1.3 during QAirgap v0.1, but preserve these exact contracts so QKeep v0.2 plugs in cleanly:
1. **QKeep Watch-Only Vault Mode:** QKeep v0.2 adds a "Watch-Only (Air-Gapped Seed)" onboarding option (stores only the 60-char `identity`, zero keystore ciphertext). When the user clicks **I'm Alive — Send Heartbeat**, QKeep generates the exact **`UnsignedBundleV1`** (`k: 'u'`, `ts: [N+120, N+240, N+360]`) as a QR inside the MV3 popup, scans back **`SignedBundleV1`** (`k: 's'`), and submits it via `QKeepRpcClient.broadcastTransaction()`!
2. **Zero-Divergence Handoff Format:** Because `QAirgap_Watch.html` uses QKeep's exact `encodeOffchainHeartbeatAnchor` (`64B`, `inputType = 20811`) and `UnsignedBundleV1` / `SignedBundleV1`, a user can **already** heartbeat an existing QKeep v0.1.3 vault via `QAirgap_Watch.html` + `QAirgap_Signer.html` on Day 1 without waiting for QKeep v0.2!
3. **Future `@qkeep/anchor` Extraction Candidates:** `src/core/encoding.ts`, `k12.ts`, `qubic-keys.ts`, `offchain-types.ts`, `offchain-anchor.ts`, `tx-codec.ts`, `bundle-schema.ts`, `tick-lead.ts`, and `src/net/rpc-client.ts` are intentionally kept free of React/UI imports so extracting `@qkeep/anchor` next is a pure folder move.

---

## 15. First 3 Commits & Milestone Gates

### Commit 1 — Core Crypto, Binary Tx Codec, Bundle Schema, Tick Engine & Entropy/Auditor (`core + tests`)
- **Files:**
  - `package.json`, `tsconfig.json`, `vite.config.ts`
  - `src/core/encoding.ts`, `src/core/k12.ts`, `src/core/qubic-keys.ts`, `src/core/offchain-types.ts`, `src/core/offchain-anchor.ts`, `src/core/constants.ts` (copied from QKeep)
  - `src/core/tx-codec.ts`, `src/core/bundle-schema.ts`, `src/core/review-decoder.ts`, `src/core/tick-lead.ts`, `src/core/entropy.ts`, `src/core/seed-auditor.ts`
  - All 7 Vitest suites in `src/__tests__/` (including K12/SchnorrQ golden gates + 10,000-combo fuzz test + 5,000-seed dice uniformity test)
- **Gate:** `npm run typecheck && npm test` (100% green).

### Commit 2 — Offline Signer App (`QAirgap_Signer.html`) & Single-File Build Pipeline
- **Files:**
  - `signer.html` (hard CSP `connect-src 'none'`)
  - `src/core/qubic-net-import.ts` (copied from QKeep for optional vault import)
  - `src/shared-ui/QrDisplay.tsx`, `src/shared-ui/QrScannerModal.tsx`, `src/shared-ui/TxReviewCard.tsx`
  - `src/signer/main.tsx`, `src/signer/SignerApp.tsx`, `src/signer/SeedUnlockPanel.tsx`
  - `scripts/build-airgap.mjs` (Signer target + zero-network CSP/bundle assertions)
- **Gate:** `npm run typecheck && npm test && npm run build` -> verify `dist/QAirgap_Signer.html` opens offline via `file://`, generates dice seeds, audits seeds, and signs fixture `.qubic-unsigned.json` cleanly.

### Commit 3 — Online Watch App (`QAirgap_Watch.html`), 3-Tick Safety Net Broadcaster & E2E Mainnet Verification
- **Files:**
  - `watch.html`
  - `src/net/rpc-helpers.ts`, `src/net/rpc-client.ts`, `src/net/standalone-settings.ts`
  - `src/watch/main.tsx`, `src/watch/WatchApp.tsx`, `src/watch/BroadcastPanel.tsx`
  - Update `scripts/build-airgap.mjs` (add Watch target), `README.md`, `TESTING.md`
- **Gate:** `npm run typecheck && npm test && npm run build && sha256sum dist/QAirgap_*.html` + live mainnet E2E (sign standard transfer & `QKP1` heartbeat on airplane-mode phone -> broadcast via `QAirgap_Watch.html` -> confirm on `explorer.qubic.org`).

---

## 16. Open Questions & `[VERIFY]` Ledger

### Resolved via Web Research (Dec 25, 2026)
- **Oct-2026 Compromised-Address List:** Confirmed **no bulk public CSV/JSON download exists** (deliberately withheld for victim privacy). Official check is `https://weak-seed-reclaim.qubic.org` (deadline May 1, 2027). Spec updated: Signer uses an optional local `WatchlistSnapshotV1` file; Watch links read-only to the official portal.
- **Ledger Qubic App Arbitrary Payloads:** Confirmed `LedgerHQ/app-qubic` parses standard transfers + uses BIP32 derivation and requires **blind signing** for custom payloads (does NOT human-readably decode `QKP1`).
- **Future `targetTick` Horizon:** Confirmed `docs.qubic.org` documents a pending-tx pool ceiling of roughly **~10 minutes ahead** (~300–600 ticks) and 4,096 tx/tick cap with no auto-retry.

### Remaining `[VERIFY]` Items (Empirical Mainnet / Device Checks Before v0.1.0 Tag)
1. **`[VERIFY #1]` — Exact maximum future `targetTick` delta accepted on mainnet:** Before locking `SAFETY_NET_OFFSETS = [120, 240, 360]` and `MAX_RECOMMENDED_LEAD_TICKS = 480`, run an empirical mainnet test broadcasting `0-Qu` self-transfers at `+120`, `+240`, `+360`, and `+480` ticks via `rpc.qubic.org/live/v1/broadcast-transaction` and confirm all include (or clamp `SAFETY_NET_OFFSETS` down to `[100, 180, 260]` if mainnet evicts `>= +360`).
2. **`[VERIFY #2]` — `LedgerHQ/app-qubic` exact blind-signing payload limit:** Check `LedgerHQ/app-qubic` APDU buffer cap if comparing QAirgap vs. Ledger in launch docs/README.
3. **`[VERIFY #3]` — Future official K12-hashed Oct-2026 audit snapshot:** Monitor `qubic.org` before May 1, 2027 in case Qubic publishes a signed privacy-preserving hash list compatible with `WatchlistSnapshotV1`.
4. **`[VERIFY #4]` — `getUserMedia` camera QR scanning under `file://` + strict CSP on mobile browsers:** Test `dist/QAirgap_Signer.html` opened directly from local storage on Android Chrome, iOS Safari (Files app), and desktop Firefox/Edge to confirm whether `file://` restricts camera access (some mobile WebViews block `getUserMedia` on `file://` — if so, document the zero-network local-server fallback or instant `.qubic-unsigned.json` file-picker path prominently in the scanner modal).
5. **`[VERIFY #5]` — `QAirgap_Watch.html` `file://` CORS behavior on `rpc.qubic.org`:** Mirrors QKeep `README.md` (`[VERIFY #6]`): double-clicking `QAirgap_Watch.html` from `file://` may fail `POST` requests (`broadcast-transaction` / `getTransactionsForIdentity`); reuse QKeep's exact `python3 -m http.server 8080` fallback banner in `WatchApp.tsx`.
