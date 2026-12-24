# QKeep Off-Chain Mode — Implementation Specification (`v1.0`)

**Status:** Implementation Hand-Off Spec  
**Target Repository:** `qkeep-extension` (Chromium MV3 + Standalone Heir Claim HTML)  
**Target Network:** Qubic Mainnet (`https://rpc.qubic.org`) — zero smart-contract deployment required  
**Contract-Mode Impact:** Dormant "Enforced Tier" preserved byte-for-byte (`vendor/QKeep.h` unmodified; all existing Vitest suites remain green)

---

## 0. Executive Overview & Draft Critique

### 0.1 Goal & Architecture

QKeep Off-Chain Mode delivers the full inheritance and self-custody deadman-vault UX on **Qubic mainnet today** without deploying `vendor/QKeep.h` (no `qubic/core` PR, no 451-computor vote, no IPO). Existing smart-contract mode remains intact behind a unified `VaultViewProvider` interface so users can upgrade to the on-chain **Enforced Tier** once `QKeep.h` is voted onto mainnet (contract index `32+`; mainnet `#30` is `QTREAT`).

```mermaid
flowchart TD
  UI["Popup UI (App / VaultDashboardTab / HeirClaimTab) & Standalone heir.html"]
  BG["MV3 Service Worker (background.ts • 15m chrome.alarms)"]
  DL["evaluateVaultDeadline (src/lib/monitor/deadline.ts — UNCHANGED)"]
  VP["VaultViewProvider (src/lib/qkeep/vault-provider.ts)"]
  CP["ContractVaultViewProvider (Dormant Enforced Tier)"]
  OP["OffchainVaultViewProvider (Mainnet Live Tier)"]
  SM["Pure Reconciler: reconcileOffchainVaultState (offchain-state.ts)"]
  RPC["QKeepRpcClient (src/lib/rpc/client.ts)"]
  QAPI["Mainnet Query + Live REST (https://rpc.qubic.org/query/v1/* & /live/v1/*)"]
  BOB["Bob JSON-RPC Fallback / Devnet (http://127.0.0.1:50420/qubic)"]

  UI --> VP
  BG --> VP
  VP --> DL
  VP --> CP
  VP --> OP
  CP -->|"querySmartContract (fn 1..4)"| RPC
  OP --> SM
  OP -->|"getTransactionsForIdentity + getProcessedTickIntervals + getBalance"| RPC
  RPC --> QAPI
  RPC --> BOB
```

### 0.2 Critique & Required Refinements to the Design Draft

Reviewing the initial design draft against `src/` and the Qubic protocol reference implementations (`ref/Qubic.Net`, `ref/wallet-extension`, `node_modules/@qubic-labs/core`, and `vendor/QKeep.h`) surfaced six structural gaps that this specification resolves:

1. **Vault Signing Key Material in the Off-Chain Heir Kit ("derives the vault key from the kit reveal"):**
   - *Draft gap:* In contract mode (`src/lib/qkeep/recovery-kit.ts:20-35`), `HeirRecoveryKitV1` stores `(principalIdentity, beneficiaryIdentity, saltHex, commitHashHex, heirSeed?)`. None of those fields can derive the **vault address's** FourQ private key (`vaultIdentity` is generated independently in `OnboardingView.tsx` and encrypted in `qkeep.keystore.v1`). Without a smart contract holding custody, **only a valid FourQ `SchnorrQ` signature under `vaultPublicKey32` can transfer QU out of `vaultIdentity` on Qubic L1** (`src/lib/crypto/qubic-keys.ts:238-262`).
   - *Refinement:* Extend `HeirRecoveryKitV1` additively with `offchainClaim?: OffchainKitClaimMaterialV1`, which wraps the vault's signing seed (`vaultSeedInput`) using WebCrypto `AES-256-GCM` (`AAD = commitHash32`) under either a random 32-byte kit-local wrap key (`wrapMode: 'kit-aes-gcm'`) or an optional principal-chosen **Kit Unlock Passphrase** via `Argon2id` (`wrapMode: 'passphrase-argon2id'`). The 112-byte K12 commitment preimage (`"QKEEP-HEIR-V1-01" || principalPk32 || beneficiaryPk32 || salt32`) stays **100% unchanged** (`src/lib/crypto/k12.ts:31-51`).
   - *Security consequence (must be surfaced in UI & docs):* Because Qubic L1 user accounts have no covenants or timelocks, an unlocked bearer kit grants raw L1 spending power over `vaultIdentity`. Furthermore, rotating a beneficiary on the same `vaultIdentity` (`OP_UPDATE_BENEFICIARY`) revokes honest-client authorization (`QK_ERR_COMMIT_MISMATCH`) **without** revoking raw L1 signing power from a previously delivered bearer kit; revoking a delivered bearer kit requires **hard rotation** (sweeping funds to a newly generated vault seed). See §5 and §6.

2. **Never Publish `salt32` in Off-Chain Heartbeat Payloads (Heir Privacy):**
   - *Draft gap:* Draft item 2 suggested *"embed the 32-byte K12 beneficiary commitment hash (+ salt or derived check value) in the heartbeat tx payload."*
   - *Critique:* Qubic's Spectrum tree holds at most $2^{24} = 16,777,216$ identities (`ref/Qubic.Net/src/Qubic.Core/QubicConstants.cs:495-500`). If `salt32` were published on-chain in heartbeats, any observer could hash all active Qubic identities through `K12("QKEEP-HEIR-V1-01" || vaultPk32 || candidatePk32 || salt32)` in seconds and **deanonymize the heir**. Unlike contract mode v0.2 (`vendor/QKeep.h:79`), the off-chain principal already holds `vaultSeed` locally and can mint/re-export a kit anytime without reading `salt32` from chain state.
   - *Refinement:* Embed **only** `beneficiaryCommitHash32` (`32B`) + a 4-byte derived check tag `kitCheckTag4 = K12("QKEEP-KIT-CHK-V1" || commitHash32 || salt32, 4)` in heartbeats. `salt32` remains off-chain until the heir broadcasts `OP_CLAIM_INITIATE`.

3. **Self-Contained On-Chain Timer Parameters for Zero-State Cold-Start Recovery:**
   - *Draft gap:* If heartbeats only anchored `commitHash32`, a cold-start client (fresh browser install after laptop loss, or the heir's client) could not derive `graceEpochs`, `nudgeEpochs`, `challengeEpochs`, `extraGraceEpochs` (vacation mode), or `vaultNonce` from chain history alone.
   - *Refinement:* Every `OP_HEARTBEAT` / `OP_EXTEND_GRACE` payload (`64` bytes total) embeds `(beneficiaryCommitHash32, kitCheckTag4, vaultNonce, graceEpochs, nudgeEpochs, challengeEpochs, extraGraceEpochs)`. Any client can reconstruct the full `VaultView` from chain history alone with zero local storage.

4. **Two-Step On-Chain Claim (`OP_CLAIM_INITIATE` → `OP_CLAIM_FINALIZE`) So `CLAIMABLE` & `VETO` Badges Work:**
   - *Draft gap:* `evaluateVaultDeadline` (`src/lib/monitor/deadline.ts:78-95`) only triggers the crimson `VETO` badge and `"URGENT: QKeep Inheritance Claim Initiated!"` desktop notification when `vault.state === VaultState.CLAIMABLE`. If an off-chain claim were a single immediate sweep at `claimOpenEpoch`, `CLAIMABLE` and `challengeEpochs` would never occur and the principal would have no observable claim window to veto.
   - *Refinement:* Mirror contract mode's two-step claim on-chain:
     1. `OP_CLAIM_INITIATE` (`0x04`): feeless `0-QU` self-transfer on `vaultIdentity` revealing `(beneficiaryPk32, salt32)`. Validated by reconcilers iff `txEpoch >= claimOpenEpoch` and `K12(preimage) === activeCommitHash32`. Transitions derived state to `CLAIMABLE` and wakes the principal's 15-minute `background.ts` monitor with `VETO`!
     2. `OP_CLAIM_FINALIZE` (`0x05`): full-balance transfer (`vaultIdentity -> beneficiaryIdentity`) after `challengeEpochs` elapse, gated by a mandatory pre-flight chain re-query that aborts if any principal `OP_HEARTBEAT` / `OP_CANCEL_WITHDRAW` landed after `claimInitiateTick`.

5. **Authoritative Tick-to-Epoch Resolution (`TransactionInfo` Lacks an `epoch` Field):**
   - *Protocol fact:* `POST /query/v1/getTransactionsForIdentity` returns `tickNumber` and `timestamp`, **not** `epoch` (`ref/Qubic.Net/src/Qubic.Rpc/Models/TransactionInfo.cs:6-18`). Dividing `tickNumber` by a constant is invalid on Qubic because empty ticks and variable tick durations make ticks-per-epoch non-constant.
   - *Refinement:* Map `tx.tickNumber -> txEpoch` deterministically via `GET /query/v1/getProcessedTickIntervals` (`[{ epoch, firstTick, lastTick }]`, `ref/Qubic.Net/src/Qubic.Rpc/QubicRpcClient.cs:256-263`) + `liveTickInfo.initialTick` (`GET /live/v1/tick-info`) for the active head epoch.

6. **Cryptographic RPC Verification & Dust-Spam Immunity:**
   - *Refinement:* Use dedicated `inputType = 20811` (`0x514B`, `"QK"`) and filter queries by `{ source: vaultIdentity, inputType: "20811" }` so third-party incoming dust transfers can never fake liveness or exhaust Archive V2's 10,000-hit pagination limit. Verify the 64-byte `SchnorrQ` `signature` returned in `TransactionInfo` against `vaultPublicKey32` (`verifyRawMessageSignature` in `src/lib/crypto/qubic-keys.ts:223-232`) so a compromised RPC cannot fabricate liveness or claim-initiation records.

### 0.3 Summary of Specific Architecture Decisions (Q1–Q6)

| Question | Decision | Key Evidence / Reference |
|---|---|---|
| **Q1 (Liveness API)** | **Official Mainnet Query V1 + Live V1 REST on `https://rpc.qubic.org`** (`POST /query/v1/getTransactionsForIdentity`, `GET /query/v1/getLastProcessedTick`, `GET /query/v1/getProcessedTickIntervals`, `GET /live/v1/tick-info`, `GET /live/v1/balances/{id}`). Fallbacks: `https://api.qubic.org` `[VERIFY: #4 — api.qubic.org /query/v1 route & CORS parity]`, Bob JSON-RPC (`http://127.0.0.1:50420/qubic` on devnet; optional `https://bobnet.qubic.li/qubic` `[VERIFY: #5 — bobnet.qubic.li SLA & CORS]`), or self-hosted `core-bob` (~$40–$80/mo). | `ref/Qubic.Net/src/Qubic.Rpc/QubicRpcClient.cs:243-382`; `ref/wallet-extension/src/pages/history.tsx:79`; §4 |
| **Q2 (`inputType` & Size)** | **`QKEEP_OFFCHAIN_INPUT_TYPE = 20811` (`0x514B`, `"QK"`)** `[VERIFY: #1 — mainnet user-destination non-zero inputType & payload admission]` (fallback `0`); payloads are **20–84 bytes**, well below `@qubic-labs/core@1.0.3`'s **880-byte** `MAX_INPUT_SIZE` (`1024 - 80 - 64`) and `qubic/core`'s **1024-byte** protocol `MaxInputSize`. | `node_modules/@qubic-labs/core/dist/src/transactions/transaction.js:5-8,48-50`; `ref/Qubic.Net/src/Qubic.Core/QubicConstants.cs:91`; §3 |
| **Q3 (Min Deposit)** | **`0 Qu` protocol floor** (`OFFCHAIN_MIN_VAULT_DEPOSIT_QU = 0n`) with non-blocking UI notice when unfunded. Allows anchoring and testing before funding. | Contract's `100M Qu` floor only guards the 16,384-slot contract `HashMap` (`vendor/QKeep.h:4-5`); §9.2 |
| **Q4 (Heir-Mode UX)** | **Ship BOTH** from the shared `src/lib/*` codebase: (1) mode-aware `HeirClaimTab` in the MV3 extension AND (2) a single-file zero-install **`QKeep_Heir_Claim_Tool.html`** (`heir.html` Vite target) bundled for heirs without Chrome. | `src/popup/HeirClaimTab.tsx`; `vite.config.ts:32-36`; §5.1, §10.4 |
| **Q5 (Kit Format)** | **Identical 112-byte K12 preimage (`QKEEP-HEIR-V1-01`)** across modes + additive optional fields (`vaultMode?: 'contract' \| 'offchain'`, `offchainClaim?: OffchainKitClaimMaterialV1`) on `HeirRecoveryKitV1`. | `src/lib/crypto/k12.ts:6-51`; `src/__tests__/k12-golden.test.ts`; §9.3 |
| **Q6 (Claim Fee)** | **Skip (`0 bps` / `0 Qu` fee).** 100% of `vaultBalanceQu` sweeps atomically to `beneficiaryIdentity`. | Contract's `25 bps` exists only for `qpi.distributeDividends` (`vendor/QKeep.h:1016`); §5.1 |

### 0.4 Trust Model Delta (Contract Enforced Tier vs. Off-Chain Mainnet Tier)

| Property | Contract Mode (Dormant Enforced Tier) | Off-Chain Mode (Live Mainnet Tier) |
|---|---|---|
| **Self-custody & Argon2id keystore** | Principal holds seed in `qkeep.keystore.v1`; QU locked in contract custody (`SC #30` / `#32+`). | **Kept:** Principal holds vault seed in `qkeep.keystore.v1`; QU sits directly in `vaultIdentity` balance. |
| **Feeless (`0 Qu`) 1-click heartbeats** | `0 Qu` `heartbeat` procedure call to contract. | **Kept:** `0 Qu` self-transfer (`vault -> vault`) with 64B `"QKP1"` payload. |
| **Public verifiable liveness & commit timeline** | Contract stores `lastHeartbeatEpoch` and `beneficiaryCommitHash`. | **Kept:** Every anchor tx is permanently timestamped in Qubic tick history and SchnorrQ-signed by `vaultIdentity`. |
| **Badge & desktop notification UX** | Driven by `evaluateVaultDeadline` over `getVault`. | **Kept:** Identical `evaluateVaultDeadline` driven by `OffchainVaultViewProvider` (`ALIVE` / `NUDGING 1..3` / `CLAIMABLE VETO`). |
| **K12 commit-reveal heir privacy** | Heir hidden behind 112B K12 preimage until `initiateClaim`. | **Strengthened while alive:** `salt32` is NOT published on-chain until `OP_CLAIM_INITIATE`, preventing 16M-address dictionary enumeration. |
| **Enforced timelock before `claimOpenEpoch`** | **Consensus-enforced** by `QKeep.h:924` (`QK_ERR_TOO_EARLY`). | **Lost at L1 (Client/Custodial):** Unlocked bearer kit contains wrapped vault key; mitigated via physical escrow or optional Argon2id Kit Unlock Passphrase. |
| **Enforced veto during `challengeEpochs`** | **Consensus-enforced:** Principal `heartbeat` overwrites `STATE_CLAIMABLE` on-chain (`QKeep.h:616-637`). | **Advisory (Honest-Client):** QKeep Heir Client checks chain liveness before `OP_CLAIM_FINALIZE` and aborts if principal checked in; malicious raw-L1 script could bypass. |
| **Beneficiary rotation revocation** | **Consensus-enforced:** Overwriting `beneficiaryCommitHash` invalidates old kit completely. | **Split:** Soft rotation (`OP_UPDATE_BENEFICIARY`) revokes honest clients; **hard rotation** (sweep to new vault seed) required to revoke L1 key from an already-delivered bearer kit. |
| **Outsourced Computation (OC) push alerts** | Computors emit `INVOKE_OC` (`QKeep.h:229`) to email/Telegram relayers. | **Lost:** No contract OC invocations; alerts are local `chrome.notifications` + toolbar badges when browser runs. |
| **On-chain global vault registry / stats** | `getProtocolStats()` tracks global `activeVaultCount` & `totalLockedQu`. | **Lost:** No global registry (`protocolStats` is `null` in off-chain UI). |

---

## 1. Exact API & Type Signatures

All new code lives in `src/lib/qkeep/` and `src/lib/rpc/` using strict TypeScript (`~5.9.3`), zero new runtime dependencies (optional dev-only single-file bundler plugin if desired for `heir.html`), and exact compatibility with existing exports.

### 1.1 Module Layout

| File | Action | Responsibility |
|---|---|---|
| `src/lib/rpc/client.ts` | **Extend** | Add `QKeepVaultMode`, `'mainnet-offchain'` preset, `MAINNET_OFFCHAIN_PRESET`, `resolveVaultMode`, Query V1 archive methods (`getLastProcessedTick`, `getProcessedTickIntervals`, `getTransactionsForIdentity`, `getTransactionByHash`), and Bob JSON-RPC transfer/tx fallbacks. |
| `src/lib/qkeep/offchain-types.ts` | **New** | Shared off-chain types (`OffchainAnchorOpcode`, `DecodedOffchainAnchor`, `ArchivedVaultTransaction`, `OffchainVaultProvenance`, `VaultView`, storage record interfaces). |
| `src/lib/qkeep/offchain-anchor.ts` | **New** | Binary encoders/decoders for `"QKP1"` payloads (`20B..84B`), `kitCheckTag4` K12 derivation, Base64/Hex `inputData` decoder, SchnorrQ archived-tx verifier. |
| `src/lib/qkeep/offchain-state.ts` | **New** | Pure deterministic chain-history reconciler (`reconcileOffchainVaultState`), `resolveEpochForTick`, lazy pending-beneficiary promotion, deterministic 3-stage `nudgeCount` derivation. |
| `src/lib/qkeep/vault-provider.ts` | **New** | `VaultViewProvider` interface, `ContractVaultViewProvider`, `OffchainVaultViewProvider`, and factory `createVaultViewProvider`. |
| `src/lib/qkeep/offchain-transactions.ts` | **New** | Principal off-chain tx builders (`submitOffchainHeartbeatTx`, `submitOffchainExtendGraceTx`, `submitOffchainUpdateBeneficiaryTx`, `submitOffchainCancelWithdrawTx`) reusing `buildAndSignQubicTransaction` + `withUnlockedSeedOrSession`. |
| `src/lib/qkeep/offchain-heir.ts` | **New** | Kit vault-key wrapping/unwrapping (`AES-256-GCM` + optional `Argon2id`), chain commitment verifier, `submitOffchainInitiateClaimTx`, advisory veto pre-flight guard, `submitOffchainFinalizeClaimTx`. |
| `src/lib/qkeep/recovery-kit.ts` | **Extend** | Add optional `vaultMode` and `offchainClaim` fields to `HeirRecoveryKitV1` (100% backward-compatible with existing tests). |
| `src/lib/qkeep/setup-checklist.ts` | **Extend** | Add optional `mode?: QKeepVaultMode` to `SetupChecklistInput` (`0 Qu` floor in `'offchain'` mode). |

### 1.2 RPC & Network Settings Extensions (`src/lib/rpc/client.ts`)

```ts
// Additions to src/lib/rpc/client.ts (all existing exports preserved unchanged)

export type QKeepVaultMode = 'contract' | 'offchain'

export type NetworkPresetId = 'local-testnet' | 'mainnet-offchain' | 'mainnet' | 'custom'

export interface QKeepNetworkSettings {
  preset: NetworkPresetId
  /**
   * Operating tier. Optional in type signature so all existing test literals
   * (`{ ...LOCAL_TESTNET_PRESET }`) remain valid without modification.
   * Defaults to `'offchain'` when `preset === 'mainnet-offchain'`, else `'contract'`.
   */
  vaultMode?: QKeepVaultMode
  networkLabel: string
  primaryRpcUrl: string
  fallbackRpcUrls: string[]
  /**
   * Optional dedicated Archive / Query V1 base URL (e.g. `'https://rpc.qubic.org'`).
   * When omitted, derived by stripping `'/qubic'` from `primaryRpcUrl` & `fallbackRpcUrls`.
   */
  queryApiBaseUrl?: string
  /** Unused (`0`) when `resolveVaultMode(settings) === 'offchain'`. */
  contractIndex: number
  tickOffset: number
  relayerKeyEpoch: number
  primaryRelayerPubKeyHex: string
  backupRelayerPubKeyHex: string
  relayerHealthUrl: string
}

export const MAINNET_OFFCHAIN_PRESET: QKeepNetworkSettings = {
  preset: 'mainnet-offchain',
  vaultMode: 'offchain',
  networkLabel: 'Qubic Mainnet (Off-Chain)',
  primaryRpcUrl: 'https://rpc.qubic.org',
  fallbackRpcUrls: ['https://api.qubic.org'],
  queryApiBaseUrl: 'https://rpc.qubic.org',
  contractIndex: 0,
  tickOffset: 10,
  relayerKeyEpoch: 1,
  primaryRelayerPubKeyHex: '',
  backupRelayerPubKeyHex: '',
  relayerHealthUrl: '',
}

export function resolveVaultMode(settings: QKeepNetworkSettings): QKeepVaultMode {
  if (settings.vaultMode === 'offchain' || settings.vaultMode === 'contract') {
    return settings.vaultMode
  }
  return settings.preset === 'mainnet-offchain' ? 'offchain' : 'contract'
}

export interface ChainTickSnapshot {
  tick: number
  epoch: number
  /** First tick of the current epoch when reported by `/live/v1/tick-info` or Bob `qubic_getCurrentEpoch`. */
  initialTick?: number
  endpointUsed: string
}

export interface AccountBalanceSnapshot {
  identity: string
  balanceQu: bigint
  incomingAmountQu: bigint
  outgoingAmountQu: bigint
  tick: number
  /** Spectrum entity metadata when reported by `/live/v1/balances/{id}` or `qubic_getBalance`. */
  latestIncomingTransferTick?: number
  latestOutgoingTransferTick?: number
  numberOfIncomingTransfers?: number
  numberOfOutgoingTransfers?: number
  endpointUsed: string
}

export interface ArchiverLastProcessedTick {
  tickNumber: number
  epoch: number
  intervalInitialTick: number
  endpointUsed: string
}

export interface ProcessedTickInterval {
  epoch: number
  firstTick: number
  lastTick: number
}

export interface ArchivedTransactionRecord {
  hash: string
  source: string
  destination: string
  amountQu: bigint
  tickNumber: number
  timestampMs: number | null
  inputType: number
  inputSize: number
  /** Decoded raw payload bytes (normalized across Query V1 Base64 and Bob Hex). */
  inputBytes: Uint8Array
  /** Decoded 64-byte SchnorrQ signature if provided by endpoint, else `null`. */
  signature64: Uint8Array | null
  /** `true` if `amount > 0` moved, `false` on `0 Qu` or failed transfer, `null` if omitted by Bob. */
  moneyFlew: boolean | null
}

export interface GetIdentityTransactionsParams {
  identity: string
  sourceFilter?: string
  destinationFilter?: string
  inputTypeFilter?: number
  minTick?: number
  maxTick?: number
  offset?: number
  size?: number
}

export interface IdentityTransactionsPage {
  validForTick: number
  totalHits: number
  from: number
  size: number
  transactions: ArchivedTransactionRecord[]
  endpointUsed: string
}

// New methods on class QKeepRpcClient:
export interface QKeepRpcClientOffchainMethods {
  getLastProcessedTick(): Promise<ArchiverLastProcessedTick>
  getProcessedTickIntervals(): Promise<ProcessedTickInterval[]>
  getTransactionsForIdentity(
    params: GetIdentityTransactionsParams,
  ): Promise<IdentityTransactionsPage>
  getTransactionByHash(txHash: string): Promise<ArchivedTransactionRecord | null>
  getTickEpoch(tickNumber: number): Promise<number>
}
```

### 1.3 Off-Chain Domain & `VaultView` Types (`src/lib/qkeep/offchain-types.ts`)

```ts
import { type DecodedVaultView } from './codec'
import { type VaultStateCode } from './constants'
import { type ProcessedTickInterval, type QKeepVaultMode } from '../rpc/client'

export const QKEEP_OFFCHAIN_INPUT_TYPE = 0x514b // 20811 ("QK" in ASCII)
export const QKEEP_OFFCHAIN_MAGIC = 0x31504b51 // "QKP1" u32 LE
export const QKEEP_OFFCHAIN_WIRE_VERSION = 1
export const OFFCHAIN_MIN_VAULT_DEPOSIT_QU = 0n

export const OffchainAnchorOpcode = {
  HEARTBEAT: 0x01,
  EXTEND_GRACE: 0x02,
  UPDATE_BENEFICIARY: 0x03,
  CLAIM_INITIATE: 0x04,
  CLAIM_FINALIZE: 0x05,
  CANCEL_WITHDRAW: 0x06,
} as const

export type OffchainAnchorOpcodeValue =
  (typeof OffchainAnchorOpcode)[keyof typeof OffchainAnchorOpcode]

export const OffchainAnchorFlags = {
  NONE: 0x00,
  HAS_KIT_PASSPHRASE: 0x01,
} as const

export interface OffchainAnchorHeader {
  magic: number
  version: number
  opcode: OffchainAnchorOpcodeValue
  flags: number
  anchorEpochHint: number
}

export interface DecodedHeartbeatAnchor extends OffchainAnchorHeader {
  opcode: typeof OffchainAnchorOpcode.HEARTBEAT | typeof OffchainAnchorOpcode.EXTEND_GRACE
  beneficiaryCommitHash32: Uint8Array
  beneficiaryCommitHex: string
  kitCheckTag4: Uint8Array
  kitCheckTagHex: string
  vaultNonce: bigint
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  extraGraceEpochs: number
}

export interface DecodedUpdateBeneficiaryAnchor extends OffchainAnchorHeader {
  opcode: typeof OffchainAnchorOpcode.UPDATE_BENEFICIARY
  newBeneficiaryCommitHash32: Uint8Array
  newBeneficiaryCommitHex: string
  newKitCheckTag4: Uint8Array
  newKitCheckTagHex: string
  vaultNonce: bigint
}

export interface DecodedClaimInitiateAnchor extends OffchainAnchorHeader {
  opcode: typeof OffchainAnchorOpcode.CLAIM_INITIATE
  beneficiaryPublicKey32: Uint8Array
  beneficiaryIdentity: string
  salt32: Uint8Array
  saltHex: string
  vaultNonce: bigint
}

export interface DecodedClaimFinalizeAnchor extends OffchainAnchorHeader {
  opcode: typeof OffchainAnchorOpcode.CLAIM_FINALIZE
  claimInitiateTxDigest32: Uint8Array
  claimInitiateTxId: string
  vaultNonce: bigint
}

export interface DecodedCancelWithdrawAnchor extends OffchainAnchorHeader {
  opcode: typeof OffchainAnchorOpcode.CANCEL_WITHDRAW
  vaultNonce: bigint
}

export type DecodedOffchainAnchor =
  | DecodedHeartbeatAnchor
  | DecodedUpdateBeneficiaryAnchor
  | DecodedClaimInitiateAnchor
  | DecodedClaimFinalizeAnchor
  | DecodedCancelWithdrawAnchor

export type OffchainAnchorStatus =
  | 'no-vault'
  | 'pending-confirmation'
  | 'anchored'
  | 'archive-lagging'

export interface OffchainVaultProvenance {
  mode: 'offchain'
  anchorStatus: OffchainAnchorStatus
  createdTick: number
  lastLivenessTxId: string | null
  lastLivenessTick: number
  kitCheckTagHex: string | null
  pendingKitCheckTagHex: string | null
  hasKitPassphraseHint: boolean
  claimInitiateTxId: string | null
  claimInitiateTick: number
  claimFinalizeTxId: string | null
  archiverProcessedTick: number
  liveTick: number
  droppedPendingTxIds: string[]
}

export interface ContractVaultProvenance {
  mode: 'contract'
  contractIndex: number
}

export type VaultProvenance = ContractVaultProvenance | OffchainVaultProvenance

/**
 * Unified VaultView consumed across Popup UI and background monitor.
 * Extends `DecodedVaultView` directly so `evaluateVaultDeadline({ vault, currentEpoch })`
 * in `src/lib/monitor/deadline.ts` works with zero modifications.
 */
export interface VaultView extends DecodedVaultView {
  mode: QKeepVaultMode
  provenance: VaultProvenance
}

export interface PendingOffchainProtocolTx {
  txId: string
  sourceIdentity: string
  destinationIdentity: string
  amountQuString: string
  targetTick: number
  signedAtEpoch: number
  inputType: number
  inputBytesHex: string
  createdAt: string
}

export interface VerifiedOffchainEvent {
  txId: string
  sourceIdentity: string
  destinationIdentity: string
  amountQu: bigint
  tickNumber: number
  epoch: number
  moneyFlew: boolean | null
  signatureVerified: boolean
  isOptimisticPending: boolean
  anchor: DecodedOffchainAnchor
}

export interface ReconcileOffchainParams {
  principalIdentity: string
  principalPublicKey32: Uint8Array
  events: VerifiedOffchainEvent[]
  currentEpoch: number
  currentTick: number
  currentEpochInitialTick?: number
  liveBalanceQu: bigint
  archiverProcessedTick: number
  intervals: ProcessedTickInterval[]
  droppedPendingTxIds?: string[]
}
```

### 1.4 Anchor Codec & Verification Signatures (`src/lib/qkeep/offchain-anchor.ts`)

```ts
import { type ArchivedTransactionRecord } from '../rpc/client'
import { type DecodedOffchainAnchor } from './offchain-types'

export const SIZEOF_OFFCHAIN_HEADER = 12
export const SIZEOF_OFFCHAIN_HEARTBEAT = 64
export const SIZEOF_OFFCHAIN_EXTEND_GRACE = 64
export const SIZEOF_OFFCHAIN_UPDATE_BENEFICIARY = 56
export const SIZEOF_OFFCHAIN_CLAIM_INITIATE = 84
export const SIZEOF_OFFCHAIN_CLAIM_FINALIZE = 52
export const SIZEOF_OFFCHAIN_CANCEL_WITHDRAW = 20

export const QKEEP_KIT_CHECK_DOMAIN_TAG = 'QKEEP-KIT-CHK-V1' // 16 ASCII bytes

/** Computes `K12("QKEEP-KIT-CHK-V1" || commitHash32 || salt32, 4)`. */
export function computeKitCheckTag4(commitHash32: Uint8Array, salt32: Uint8Array): Uint8Array

export interface EncodeHeartbeatAnchorParams {
  beneficiaryCommitHash32: Uint8Array
  kitCheckTag4: Uint8Array
  vaultNonce: bigint
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  /** `0` for `OP_HEARTBEAT`; `1..26` (`MAX_VACATION_EPOCHS`) for `OP_EXTEND_GRACE`. */
  extraGraceEpochs?: number
  flags?: number
  anchorEpochHint: number
}

export function encodeOffchainHeartbeatAnchor(params: EncodeHeartbeatAnchorParams): Uint8Array
export function encodeOffchainExtendGraceAnchor(
  params: EncodeHeartbeatAnchorParams & { extraGraceEpochs: number },
): Uint8Array

export function encodeOffchainUpdateBeneficiaryAnchor(params: {
  newBeneficiaryCommitHash32: Uint8Array
  newKitCheckTag4: Uint8Array
  vaultNonce: bigint
  flags?: number
  anchorEpochHint: number
}): Uint8Array

export function encodeOffchainClaimInitiateAnchor(params: {
  beneficiaryPublicKey32: Uint8Array
  salt32: Uint8Array
  vaultNonce: bigint
  anchorEpochHint: number
}): Uint8Array

export function encodeOffchainClaimFinalizeAnchor(params: {
  claimInitiateTxId: string
  vaultNonce: bigint
  anchorEpochHint: number
}): Uint8Array

export function encodeOffchainCancelWithdrawAnchor(params: {
  vaultNonce: bigint
  anchorEpochHint: number
}): Uint8Array

/**
 * Decodes a `"QKP1"` payload. Returns `null` (never throws) on non-QKeep bytes,
 * unknown magic, unsupported major wire version, truncated length, or out-of-range fields
 * so arbitrary non-QKeep transactions on the address are safely ignored during scan.
 */
export function tryDecodeOffchainAnchor(inputBytes: Uint8Array): DecodedOffchainAnchor | null

/**
 * Normalizes `inputData` string from either Archive Query V1 (Base64) or Bob JSON-RPC (Hex).
 */
export function decodeRpcInputData(rawInputData: string, declaredInputSize: number): Uint8Array

/**
 * Reconstructs the 80B unsigned Qubic transaction header + payload from an
 * `ArchivedTransactionRecord` and verifies `record.signature64` with FourQ `SchnorrQ`
 * (`verifyRawMessageSignature`). Returns `true` if valid, `false` if signature invalid,
 * or `null` if the endpoint omitted `signature64` (e.g. legacy Bob summary).
 */
export function verifyArchivedTxSignature(record: ArchivedTransactionRecord): boolean | null
```

### 1.5 Pure State Machine & Providers (`src/lib/qkeep/offchain-state.ts` & `vault-provider.ts`)

```ts
// src/lib/qkeep/offchain-state.ts
import { type ProcessedTickInterval } from '../rpc/client'
import { type ReconcileOffchainParams, type VaultView } from './offchain-types'

/**
 * Binary-searches `intervals` (`firstTick <= tick <= lastTick`) to resolve the exact Qubic
 * epoch of `tick`. If `tick > intervals[last].lastTick` and `liveEpochInitialTick` is known
 * with `tick >= liveEpochInitialTick`, returns `liveEpoch`. Otherwise returns `null`.
 */
export function resolveEpochForTick(
  tick: number,
  intervals: readonly ProcessedTickInterval[],
  liveEpoch?: number,
  liveEpochInitialTick?: number,
): number | null

/**
 * Deterministic nudge stage calculator (`1 | 2 | 3`) once `currentEpoch >= effectiveGraceDeadlineEpoch`,
 * mirroring `vendor/QKeep.h:849-869` (`NUDGE_MIN_TICK_SPACING = 175_000`).
 */
export function deriveOffchainNudgeProgress(params: {
  effectiveGraceDeadlineEpoch: number
  nudgeEpochs: number
  currentEpoch: number
  currentTick: number
  intervals: readonly ProcessedTickInterval[]
  currentEpochInitialTick?: number
}): {
  nudgeCount: 1 | 2 | 3
  lastNudgeEpoch: number
  lastNudgeTick: number
}

/**
 * Pure fold over chronologically sorted `VerifiedOffchainEvent[]` + current chain clock.
 * Never mutates storage; produces a complete `VaultView` compatible with `evaluateVaultDeadline`.
 */
export function reconcileOffchainVaultState(params: ReconcileOffchainParams): VaultView
```

```ts
// src/lib/qkeep/vault-provider.ts
import { type KeyValueStorage } from '../keystore/storage'
import { type DecodedProtocolStats } from './codec'
import { type QKeepNetworkSettings, type QKeepRpcClient, type QKeepVaultMode } from '../rpc/client'
import { type VaultView } from './offchain-types'

export interface VaultViewSnapshot {
  vault: VaultView
  protocolStats: DecodedProtocolStats | null
  walletBalanceQu: bigint
  currentEpoch: number
  currentTick: number
  endpointUsed: string
}

export interface FetchVaultViewOptions {
  /** Bypass incremental tx cache and perform a full cold-start scan from tick 0. */
  forceFullRescan?: boolean
}

export interface VaultViewProvider {
  readonly mode: QKeepVaultMode
  getVaultView(
    principalIdentity: string,
    options?: FetchVaultViewOptions,
  ): Promise<VaultViewSnapshot>
}

export class ContractVaultViewProvider implements VaultViewProvider {
  readonly mode = 'contract' as const
  constructor(
    private readonly rpc: QKeepRpcClient,
    private readonly settings: QKeepNetworkSettings,
  ) {}
  getVaultView(principalIdentity: string): Promise<VaultViewSnapshot>
}

export class OffchainVaultViewProvider implements VaultViewProvider {
  readonly mode = 'offchain' as const
  constructor(
    private readonly rpc: QKeepRpcClient,
    private readonly settings: QKeepNetworkSettings,
    private readonly storage?: KeyValueStorage,
  ) {}
  getVaultView(
    principalIdentity: string,
    options?: FetchVaultViewOptions,
  ): Promise<VaultViewSnapshot>
}

export function createVaultViewProvider(
  rpc: QKeepRpcClient,
  settings: QKeepNetworkSettings,
  storage?: KeyValueStorage,
): VaultViewProvider
```

### 1.6 Off-Chain Principal & Heir Client Signatures (`offchain-transactions.ts`, `offchain-heir.ts`, `recovery-kit.ts`)

```ts
// Additions to src/lib/qkeep/recovery-kit.ts
export type OffchainKitWrapMode = 'kit-aes-gcm' | 'passphrase-argon2id'

export interface OffchainKitClaimMaterialV1 {
  version: 1
  wrapMode: OffchainKitWrapMode
  /** Present when `wrapMode === 'kit-aes-gcm'`: 64-hex random 256-bit AES key (kept strictly off-chain). */
  wrapKeyHex?: string
  /** Present when `wrapMode === 'passphrase-argon2id'`: Argon2id KDF parameters + 32B salt. */
  argon2Params?: {
    memoryKiB: number
    timeCost: number
    parallelism: number
  }
  kdfSaltB64?: string
  /** 12-byte AES-256-GCM IV (Base64). */
  ivB64: string
  /** AES-256-GCM ciphertext + 16B tag over UTF-8 JSON `{ seed, seedKind }`, with `AAD = commitHash32`. */
  cipherB64: string
  /** 8-hex-char (`4B`) `computeKitCheckTag4(commitHash32, salt32)` for fast chain-match display. */
  kitCheckTagHex: string
}

export interface HeirRecoveryKitV1 {
  schema: 'qkeep-heir-recovery-kit-v1'
  domainTag: typeof QKEEP_HEIR_DOMAIN_TAG
  /** `'offchain'` for off-chain mode kits; `'contract'` (or omitted in legacy v0.1/v0.2 kits) for contract mode. */
  vaultMode?: 'contract' | 'offchain'
  contractIndex: number
  networkLabel: string
  principalIdentity: string
  beneficiaryIdentity: string
  saltHex: string
  commitHashHex: string
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  createdAt: string
  heirSeed?: string
  source?: 'chain-redownload' | 'local-regenerate'
  offchainClaim?: OffchainKitClaimMaterialV1
}
```

```ts
// src/lib/qkeep/offchain-transactions.ts
import { type KeyValueStorage } from '../keystore/storage'
import { type QKeepNetworkSettings, type QKeepRpcClient } from '../rpc/client'
import { type SubmittedQKeepTx } from './transactions'

export interface SubmitOffchainCreateOrHeartbeatParams {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  beneficiaryCommitHash32: Uint8Array
  kitCheckTag4: Uint8Array
  vaultNonce: bigint
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  hasKitPassphrase?: boolean
  explicitTick?: number
  storage?: KeyValueStorage
}

/**
 * Anchors a new off-chain vault (first heartbeat) OR refreshes/vetoes an existing off-chain vault.
 * Signs a 0-QU self-transfer (`source = dest = vaultIdentity`, `inputType = 0x514B`, 64B payload)
 * and records an optimistic `PendingOffchainProtocolTx` entry for immediate UI reconciliation.
 */
export function submitOffchainHeartbeatTx(
  params: SubmitOffchainCreateOrHeartbeatParams,
): Promise<SubmittedQKeepTx>

/** Vacation mode: 0-QU self-transfer with `OP_EXTEND_GRACE` (`extraEpochs = 1..26`). */
export function submitOffchainExtendGraceTx(
  params: SubmitOffchainCreateOrHeartbeatParams & { extraEpochs: number },
): Promise<SubmittedQKeepTx>

/** Schedules delayed beneficiary commitment activation (`txEpoch + max(1, floor(graceEpochs / 2))`). */
export function submitOffchainUpdateBeneficiaryTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  newBeneficiaryCommitHash32: Uint8Array
  newKitCheckTag4: Uint8Array
  vaultNonce: bigint
  hasKitPassphrase?: boolean
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx>

/**
 * Deactivates the off-chain vault (`OP_CANCEL_WITHDRAW` -> `STATE_VETOED_RESET`).
 * If `withdrawToIdentity` and `withdrawAmountQu > 0n` are supplied, sweeps QU to `withdrawToIdentity`
 * in the same atomic transaction (used for both vault closure and hard beneficiary key rotation).
 */
export function submitOffchainCancelWithdrawTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  vaultNonce: bigint
  withdrawToIdentity?: string
  withdrawAmountQu?: bigint
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx>
```

```ts
// src/lib/qkeep/offchain-heir.ts
import { type KeyValueStorage } from '../keystore/storage'
import { type QKeepNetworkSettings, type QKeepRpcClient } from '../rpc/client'
import { type OffchainKitClaimMaterialV1, type HeirRecoveryKitV1 } from './recovery-kit'
import { type VaultView } from './offchain-types'
import { type SubmittedQKeepTx } from './transactions'

export function buildOffchainClaimMaterial(params: {
  vaultSeedInput: string
  commitHash32: Uint8Array
  salt32: Uint8Array
  kitPassphrase?: string
}): Promise<OffchainKitClaimMaterialV1>

/**
 * Unwraps the vault signing seed strictly in memory, verifies derived identity === `kit.principalIdentity`,
 * invokes `fn(vaultSeedInput)`, and zeroizes all decrypted buffers in `finally`.
 */
export function withUnwrappedOffchainKitSeed<T>(
  kit: HeirRecoveryKitV1,
  kitPassphrase: string | undefined,
  fn: (vaultSeedInput: string) => Promise<T> | T,
): Promise<T>

export interface OffchainClaimVerificationReport {
  kitValid: boolean
  hasOffchainKeyMaterial: boolean
  requiresKitPassphrase: boolean
  vaultView: VaultView
  currentEpoch: number
  currentTick: number
  commitMatchesActive: boolean
  commitMatchesPending: boolean
  canInitiateClaim: boolean
  canFinalizeClaim: boolean
  vetoDetected: boolean
  blockingReason: string | null
}

/** Performs a fresh (`forceFullRescan: true`) chain inspection for an imported Heir Recovery Kit. */
export function verifyOffchainKitAgainstChain(params: {
  kitJsonText: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
}): Promise<OffchainClaimVerificationReport>

/**
 * Step 1 of off-chain claim (`OP_CLAIM_INITIATE`): broadcasts a 0-QU self-transfer signed by the
 * unwrapped vault key revealing `(beneficiaryPk32, salt32)` to open the `challengeEpochs` veto window.
 */
export function submitOffchainInitiateClaimTx(params: {
  kit: HeirRecoveryKitV1
  kitPassphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx>

/**
 * Step 2 of off-chain claim (`OP_CLAIM_FINALIZE`): performs a mandatory uncached pre-flight chain
 * query (`forceFullRescan: true`) to check for principal veto heartbeats and `challengeEpochs`
 * maturation; if clear, signs and broadcasts a 100% balance transfer (`0 Qu` fee) to `kit.beneficiaryIdentity`.
 */
export function submitOffchainFinalizeClaimTx(params: {
  kit: HeirRecoveryKitV1
  kitPassphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx & { sweptAmountQu: bigint }>
```

---

## 2. State Machine & Transition Matrix

### 2.1 Lifecycle States

Off-chain mode uses the exact `VaultState` numeric codes defined in `src/lib/qkeep/constants.ts:46-54` (mirrored from `vendor/QKeep.h:43-48`):

| Code | Constant | Off-Chain Meaning |
|---:|---|---|
| `0` | `EMPTY` | No valid `OP_HEARTBEAT` / `OP_EXTEND_GRACE` anchor exists in `vaultIdentity`'s history. |
| `1` | `ALIVE` | Active anchored vault with `currentEpoch < effectiveGraceDeadlineEpoch` and no active claim. |
| `2` | `NUDGING` | Grace deadline reached (`currentEpoch >= effectiveGraceDeadlineEpoch`), no valid `OP_CLAIM_INITIATE` yet; `nudgeCount` progresses `1 → 2 → 3`. |
| `3` | `CLAIMABLE` | Valid `OP_CLAIM_INITIATE` landed at `txEpoch >= claimOpenEpoch`; `challengeEpochs` veto window active (and after `claimFinalizeEpoch` until `OP_CLAIM_FINALIZE` lands). |
| `4` | `CLAIMED` | Valid `OP_CLAIM_FINALIZE` swept vault balance to `revealedBeneficiaryIdentity`. |
| `5` | `VETOED_RESET` | Principal explicitly closed/withdrew vault via `OP_CANCEL_WITHDRAW`. (Note: a principal heartbeat during `CLAIMABLE` resets directly to `ALIVE`, matching `vendor/QKeep.h:616-625`.) |

```mermaid
stateDiagram-v2
  [*] --> EMPTY
  EMPTY --> ALIVE : OP_HEARTBEAT / OP_EXTEND_GRACE (first anchor, nonce=1)
  ALIVE --> ALIVE : OP_HEARTBEAT (extraGrace=0) / OP_EXTEND_GRACE (extraGrace=1..26) / OP_UPDATE_BENEFICIARY
  ALIVE --> NUDGING : Clock reaches currentEpoch >= effectiveGraceDeadlineEpoch
  NUDGING --> ALIVE : OP_HEARTBEAT / OP_EXTEND_GRACE
  NUDGING --> CLAIMABLE : OP_CLAIM_INITIATE (txEpoch >= claimOpenEpoch & K12 match)
  ALIVE --> CLAIMABLE : OP_CLAIM_INITIATE (cold-start replay at txEpoch >= claimOpenEpoch & K12 match)
  CLAIMABLE --> ALIVE : OP_HEARTBEAT (Principal Veto!)
  CLAIMABLE --> CLAIMED : OP_CLAIM_FINALIZE (txEpoch >= claimFinalizeEpoch & dst == revealedHeir)
  ALIVE --> VETOED_RESET : OP_CANCEL_WITHDRAW
  NUDGING --> VETOED_RESET : OP_CANCEL_WITHDRAW
  CLAIMABLE --> VETOED_RESET : OP_CANCEL_WITHDRAW
  CLAIMED --> ALIVE : OP_HEARTBEAT (re-open vault, nonce + 1)
  VETOED_RESET --> ALIVE : OP_HEARTBEAT (re-open vault, nonce + 1)
```

### 2.2 Complete Transition Matrix

Every on-chain event `E` is first authenticated (`E.sourceIdentity === vaultIdentity`, `E.inputType === 0x514B`, `E.signatureVerified !== false`, `tryDecodeOffchainAnchor` non-null). Before evaluating `E` at `E.epoch`, **lazy pending-beneficiary promotion** (§2.3.4) executes at `evalEpoch = E.epoch`. Invalid/out-of-state events are **no-ops** (ignored during fold, just as rejected contract calls leave `VaultRecord` unchanged).

| Current State | Trigger (`Opcode` or Clock) | Guard Condition | Next State | Derived Record Mutations |
|---|---|---|---|---|
| `EMPTY` (`0`), `CLAIMED` (`4`), `VETOED_RESET` (`5`) | `OP_HEARTBEAT` (`0x01`) or `OP_EXTEND_GRACE` (`0x02`) | `dest == vault` ∧ timer bounds valid (`grace 2..52`, `nudge 1..12`, `challenge 1..12`, `extra 0` or `1..26`) ∧ `commitHash != NULL_ID` | `ALIVE` (`1`) | `vaultNonce = max(prevNonce + 1n, E.vaultNonce)`; `createdEpoch = E.epoch`; `lastHeartbeatEpoch = E.epoch`; `grace/nudge/challenge/extraGrace` from `E`; `activeCommit = E.commitHash`; `kitCheckTag = E.kitCheckTag4`; clear pending & claim fields |
| `ALIVE` (`1`), `NUDGING` (`2`) | `OP_HEARTBEAT` (`0x01`) | `dest == vault` ∧ `E.vaultNonce == vaultNonce` ∧ timer bounds valid | `ALIVE` (`1`) | `lastHeartbeatEpoch = E.epoch`; `extraGraceEpochs = 0`; update `grace/nudge/challenge` from `E`; keep `activeCommit` (unless promoted via §2.3.4); clear expired pending if `E.epoch >= oldGraceEnd`; `nudgeCount = 0` |
| `CLAIMABLE` (`3`) | `OP_HEARTBEAT` (`0x01`) *(Emergency Veto)* | `dest == vault` ∧ `E.vaultNonce == vaultNonce` ∧ timer bounds valid | `ALIVE` (`1`) | **Veto succeeds:** `lastHeartbeatEpoch = E.epoch`; `extraGraceEpochs = 0`; `claimInitiatedEpoch = 0`; `claimInitiateTick = 0`; `revealedBeneficiary = NULL_ID`; clear pending; `nudgeCount = 0` |
| `ALIVE` (`1`), `NUDGING` (`2`) | `OP_EXTEND_GRACE` (`0x02`) | `dest == vault` ∧ `E.vaultNonce == vaultNonce` ∧ `1 <= E.extraGraceEpochs <= 26` | `ALIVE` (`1`) | `lastHeartbeatEpoch = E.epoch`; `extraGraceEpochs = E.extraGraceEpochs`; `nudgeCount = 0` (Note: ignored in `CLAIMABLE`, matching `vendor/QKeep.h:678`) |
| `ALIVE` (`1`) | `OP_UPDATE_BENEFICIARY` (`0x03`) | `dest == vault` ∧ `E.vaultNonce == vaultNonce` ∧ `E.epoch < effectiveGraceDeadline` ∧ `E.newCommit != NULL_ID` | `ALIVE` (`1`) | `delay = max(1, floor(graceEpochs / 2))`; `pendingCommit = E.newCommit`; `pendingKitCheckTag = E.newKitCheckTag4`; `pendingActivationEpoch = E.epoch + delay` (`lastHeartbeatEpoch` unchanged, matching `QKeep.h:715-788`) |
| `ALIVE` (`1`), `NUDGING` (`2`) | `OP_CLAIM_INITIATE` (`0x04`) | `dest == vault` ∧ `E.vaultNonce == vaultNonce` ∧ `E.epoch >= claimOpenEpoch` ∧ `E.beneficiaryPk != NULL_ID` ∧ `K12(tag \|\| vaultPk \|\| E.beneficiaryPk \|\| E.salt32) == activeCommit` | `CLAIMABLE` (`3`) | `claimInitiatedEpoch = E.epoch`; `claimInitiateTick = E.tickNumber`; `claimInitiateTxId = E.txId`; `revealedBeneficiary = E.beneficiaryPk`; clear any unpromoted `pendingCommit` |
| `CLAIMABLE` (`3`) | `OP_CLAIM_FINALIZE` (`0x05`) | `E.vaultNonce == vaultNonce` ∧ `E.epoch >= claimInitiatedEpoch + challengeEpochs` ∧ `E.dest == revealedBeneficiaryIdentity` ∧ `(E.amountQu == 0n \|\| E.moneyFlew !== false)` | `CLAIMED` (`4`) | `claimFinalizeTxId = E.txId`; `balanceQu = 0n` |
| `ALIVE` (`1`), `NUDGING` (`2`), `CLAIMABLE` (`3`) | `OP_CANCEL_WITHDRAW` (`0x06`) | `E.vaultNonce == vaultNonce` ∧ `(E.amountQu == 0n \|\| E.moneyFlew !== false)` | `VETOED_RESET` (`5`) | Clear `extraGraceEpochs`, `nudgeCount`, `pendingCommit`, `claimInitiatedEpoch`, `revealedBeneficiary`; `balanceQu = 0n` |
| `ALIVE` (`1`) *(post-replay clock eval)* | Chain clock `(currentEpoch, currentTick)` | `currentEpoch >= effectiveGraceDeadlineEpoch` (and no valid `OP_CLAIM_INITIATE` landed) | `NUDGING` (`2`) | Derive `nudgeCount ∈ {1, 2, 3}`, `lastNudgeEpoch`, `lastNudgeTick` via §2.3.3 |

### 2.3 Timer Arithmetic & Epoch/Tick Formulas

All timer constants mirror `src/lib/qkeep/constants.ts:20-44` (`vendor/QKeep.h:13-22`):

- `HOURS_PER_EPOCH = 168` (~7 days, Wednesday ~12:00 UTC to Wednesday ~12:00 UTC on Qubic mainnet).
- Bounds: `graceEpochs ∈ [2, 52]` (default `4`), `nudgeEpochs ∈ [1, 12]` (default `2`), `challengeEpochs ∈ [1, 12]` (default `2`), `extraGraceEpochs ∈ [0, 26]`, `QKEEP_MAX_NUDGES = 3`, `NUDGE_MIN_TICK_SPACING = 175_000`.

#### 2.3.1 Deadline Epochs (`vendor/QKeep.h:121-135`)

$$\text{effectiveGraceDeadlineEpoch} = \text{lastHeartbeatEpoch} + \text{graceEpochs} + \text{extraGraceEpochs}$$

$$\text{claimOpenEpoch} = \text{effectiveGraceDeadlineEpoch} + \text{nudgeEpochs}$$

$$\text{claimFinalizeEpoch} = \begin{cases} \text{claimInitiatedEpoch} + \text{challengeEpochs} & \text{if } \text{state} = \text{CLAIMABLE} \\ 0 & \text{otherwise} \end{cases}$$

#### 2.3.2 Remaining Hours & Intra-Epoch Tick Refinement

By default, `evaluateVaultDeadline` (`src/lib/monitor/deadline.ts:73-76`) computes:

$$\text{remainingEpochsToGrace} = \text{effectiveGraceDeadlineEpoch} - \text{currentEpoch}$$

$$\text{remainingHoursEstimate} = \text{remainingEpochsToGrace} \times 168$$

**Intra-epoch precision (`computeIntraEpochRemainingHours`, optional helper for `remainingHoursOverride`):**  
Because epoch `effectiveGraceDeadlineEpoch` becomes overdue at its **first tick** (when `currentEpoch` flips from `effectiveGraceDeadlineEpoch - 1` to `effectiveGraceDeadlineEpoch`), when `currentEpoch === effectiveGraceDeadlineEpoch - 1` (the final epoch before grace expiry!), pure integer epoch subtraction yields `(1) * 168 = 168h` (`7d` amber badge) right up until the rollover tick, skipping the `<= 72h` crimson warning unless intra-epoch progress is estimated!

Using `initialTick` of `currentEpoch` (from `/live/v1/tick-info` or `intervals`) and the rolling average epoch tick span `avgTicksPerEpoch` from the last `<= 4` completed `ProcessedTickInterval` entries (`lastTick - firstTick + 1`, fallback `604_800` ticks at ~1s/tick):

$$\text{epochFractionElapsed} = \min\!\left(0.99,\; \max\!\left(0,\; \frac{\text{currentTick} - \text{currentEpochInitialTick}}{\text{avgTicksPerEpoch}}\right)\right)$$

$$\text{remainingHoursOverride} = \max\!\left(0,\; (\text{effectiveGraceDeadlineEpoch} - \text{currentEpoch} - \text{epochFractionElapsed}) \times 168\right)$$

Passing `remainingHoursOverride` into `evaluateVaultDeadline` unlocks smooth `72h → 48h → 12h → 1h` crimson badge countdowns during the final epoch before grace expiry without modifying `src/lib/monitor/deadline.ts` (`deadline.ts:35` already accepts `remainingHoursOverride?: number`!). When `initialTick` is unavailable (`0`), omit `remainingHoursOverride` so `deadline.ts` uses exact integer `remainingEpochsToGrace * 168`.

#### 2.3.3 Deterministic 3-Stage Nudge Derivation (`deriveOffchainNudgeProgress`)

In contract mode, external callers submit up to 3 `triggerNudge` txs spaced by `NUDGE_MIN_TICK_SPACING = 175_000` (`vendor/QKeep.h:849-869`). In off-chain mode, `nudgeCount` is derived purely from `(currentEpoch, currentTick)` once `currentEpoch >= effectiveGraceDeadlineEpoch`:

1. Let `graceStartTick` be `firstTick` of `effectiveGraceDeadlineEpoch` from `intervals` (or `currentEpochInitialTick` if `currentEpoch === effectiveGraceDeadlineEpoch`, else `currentTick`).
2. `ticksSinceGraceStart = Math.max(0, currentTick - graceStartTick)`.
3. **When `nudgeEpochs >= 2` (default `2`):**
   - `currentEpoch === effectiveGraceDeadlineEpoch` and `ticksSinceGraceStart < 2 * 175_000` (`350_000`) → `nudgeCount = 1`, `lastNudgeEpoch = effectiveGraceDeadlineEpoch`, `lastNudgeTick = graceStartTick`.
   - `currentEpoch === effectiveGraceDeadlineEpoch` and `ticksSinceGraceStart >= 350_000` → `nudgeCount = 2`, `lastNudgeEpoch = effectiveGraceDeadlineEpoch`, `lastNudgeTick = graceStartTick + 350_000` (mirrors `QKeep.h:855`: `2 * NUDGE_MIN_TICK_SPACING` within the same epoch).
   - `currentEpoch >= effectiveGraceDeadlineEpoch + 1` → `nudgeCount = 3`, `lastNudgeEpoch = effectiveGraceDeadlineEpoch + 1`, `lastNudgeTick = firstTick(effectiveGraceDeadlineEpoch + 1)` (mirrors `QKeep.h:862`).
4. **When `nudgeEpochs === 1` (`MIN_NUDGE_EPOCHS`):**
   - `ticksSinceGraceStart < 175_000` → `nudgeCount = 1`
   - `175_000 <= ticksSinceGraceStart < 350_000` → `nudgeCount = 2`
   - `ticksSinceGraceStart >= 350_000` or `currentEpoch >= effectiveGraceDeadlineEpoch + 1` → `nudgeCount = 3`

Because `evaluateVaultDeadline` (`src/lib/monitor/deadline.ts:109`) emits `notificationKey = "nudging:${vaultNonce}:${nudgeCount}"` and `background.ts:42-47` deduplicates against `LAST_NOTIFICATION_KEY_STORAGE`, this deterministic schedule fires **three distinct desktop notifications** (`Nudge 1/3`, `Nudge 2/3`, `Nudge 3/3`) automatically across the nudge window.

#### 2.3.4 Lazy Pending-Beneficiary Promotion Across Offline Gaps (`vendor/QKeep.h:148-163`)

Given an active vault record and evaluation epoch `evalEpoch`:

```ts
function promotePendingBeneficiaryIfMatured(rec: MutableOffchainRecord, evalEpoch: number): void {
  if (rec.pendingActivationEpoch === 0) return
  const graceEnd = rec.lastHeartbeatEpoch + rec.graceEpochs + rec.extraGraceEpochs
  if (
    (rec.state === VaultState.ALIVE || rec.state === VaultState.NUDGING) &&
    evalEpoch >= rec.pendingActivationEpoch &&
    rec.pendingActivationEpoch <= graceEnd
  ) {
    rec.activeCommitHash32 = rec.pendingCommitHash32
    rec.kitCheckTag4 = rec.pendingKitCheckTag4
    rec.pendingCommitHash32 = new Uint8Array(32)
    rec.pendingKitCheckTag4 = new Uint8Array(4)
    rec.pendingActivationEpoch = 0
    return
  }
  // If pendingActivationEpoch > graceEnd and graceEnd has now passed without a heartbeat,
  // the unmatured rotation expires (`QKeep.h:566-572`).
  if (evalEpoch >= graceEnd && rec.pendingActivationEpoch > graceEnd) {
    rec.pendingCommitHash32 = new Uint8Array(32)
    rec.pendingKitCheckTag4 = new Uint8Array(4)
    rec.pendingActivationEpoch = 0
  }
}
```

### 2.4 Cold-Start & Offline-Gap Reconciliation Algorithm

On cold start (fresh extension install with zero cached state, or waking after 6 months offline) and on every poll, `OffchainVaultViewProvider.getVaultView(identity)` derives truth from chain history:

1. **Parallel RPC Fetch:**
   - `tickSnap = await rpc.getTickSnapshot()` (`liveTick`, `currentEpoch`, `initialTick`)
   - `balSnap = await rpc.getBalance(identity)` (`liveBalanceQu`)
   - `lastProc = await rpc.getLastProcessedTick()` (`archiverProcessedTick`, `archiverEpoch`)
   - `intervals = await loadOrRefreshTickIntervals(rpc, tickSnap.epoch, storage)` (cached per RPC origin; re-fetched only when `cachedMaxEpoch < tickSnap.epoch`)
2. **Incremental or Cold-Start Transaction Scan:**
   - Load cached `OffchainObservationCacheV1` (`watermarkTick`, `confirmedEvents[]`).
   - If `forceFullRescan` or cache absent or `lastProc.tickNumber < cache.watermarkTick` (devnet chain reset!):
     - Paginate `rpc.getTransactionsForIdentity({ identity, sourceFilter: identity, inputTypeFilter: 0x514B, offset, size: 100 })` until all hits are fetched.
   - Else (incremental poll):
     - Fast-path optimization: if `balSnap.latestOutgoingTransferTick` is present and unchanged AND `cache.pendingTxs.length === 0`, still query `minTick = Math.max(0, cache.watermarkTick - 5)` (`size: 50`) because `0-QU` self-transfers may not advance `latestOutgoingTransferTick` `[VERIFY: #3 — Bob qubic_getTransfers & Spectrum latestOutgoingTransferTick on 0-QU self-transfers]`. One lightweight POST every 15 minutes (~200 bytes) keeps archive reconciliation authoritative.
3. **Authenticate, Decode & Resolve Epoch per Transaction:**
   - Filter `tx.source === identity && tx.inputType === 0x514B`.
   - Run `sigOk = verifyArchivedTxSignature(tx)`; drop if `sigOk === false`.
   - Run `anchor = tryDecodeOffchainAnchor(tx.inputBytes)`; drop if `null`.
   - Resolve `txEpoch = resolveEpochForTick(tx.tickNumber, intervals, tickSnap.epoch, tickSnap.initialTick) ?? (await rpc.getTickEpoch(tx.tickNumber))`.
   - Deduplicate by `tx.hash` and sort ascending by `(tickNumber, hash)`.
4. **Reconcile Local Optimistic Pending Queue (`qkeep.offchain.pendingTxs.v1.<identity>`):**
   - For each `p` in `pendingTxs`:
     - If `confirmedByHash.has(p.txId)` → remove `p` from `pendingTxs` (confirmed!).
     - Else if `lastProc.tickNumber > p.targetTick` → transaction missed its target tick and was never included (`ref/wallet-extension/src/lib/pending-transactions.ts:280`); remove `p` from `pendingTxs` and append `p.txId` to `droppedPendingTxIds` so UI alerts the user to retry.
     - Else (`lastProc.tickNumber <= p.targetTick`) → keep `p` in `pendingTxs` and append as an optimistic `VerifiedOffchainEvent` (`isOptimisticPending: true`, `epoch: p.signedAtEpoch || tickSnap.epoch`).
5. **Fold Pure State Machine (`reconcileOffchainVaultState`):**
   - Replay all `VerifiedOffchainEvent[]` in order through §2.2, run final clock evaluation at `(tickSnap.epoch, tickSnap.tick)`, set `anchorStatus` (`'no-vault'` | `'pending-confirmation'` | `'archive-lagging'` when `tickSnap.tick - lastProc.tickNumber > 120` | `'anchored'`), persist updated `OffchainObservationCacheV1`, and return `VaultViewSnapshot`.

### 2.5 Edge Cases

| Edge Case | Required Handling |
|---|---|
| **Wednesday Epoch Rollover & Inclusion Drift** | A tx signed at `epoch = E` near the epoch boundary may land in `tickNumber` belonging to `epoch = E + 1` (observed in `scripts/e2e-onchain.mjs:391`). Reconciliation ALWAYS uses the **inclusion tick's epoch** (`resolveEpochForTick(tx.tickNumber)`), never `anchorEpochHint`. In `submitOffchainFinalizeClaimTx`, if `currentEpoch === claimFinalizeEpoch` within the first 10 ticks of rollover, verify `tickSnap.epoch >= claimFinalizeEpoch` from live `tick-info` before signing. |
| **Target Tick Offset & Pending Window** | Mainnet `qubic/core` accepts future ticks up to **`800` ticks ahead** (~3 min), whereas `core-lite` devnet accepts only **`32` ticks ahead** (`ref/Qubic.Net/src/Qubic.Services/Networks/TickTargeting.cs:29-32`). `resolveTargetTick` clamps `tickOffset` to `2..25` on localhost devnet and `2..60` on mainnet (`MAINNET_OFFCHAIN_PRESET.tickOffset = 10`). |
| **Archiver Lag (`liveTick > archiverProcessedTick`)** | `rpc.qubic.org/query/v1` can lag `/live/v1/tick-info` by several ticks. Optimistic pending overlay (§2.4 step 4) keeps locally sent heartbeats active until `archiverProcessedTick > targetTick`. On the heir side, `submitOffchainFinalizeClaimTx` refuses to finalize if `liveTick - archiverProcessedTick > 60` (`QK_ERR_ARCHIVE_LAGGING`), preventing a claim from racing an unindexed principal veto heartbeat! |
| **Same-Tick Multiple Protocol Txs** | Ties at identical `tickNumber` are broken deterministically by lexicographical `tx.hash` ascending, except `OP_HEARTBEAT` / `OP_CANCEL_WITHDRAW` sorts **after** `OP_CLAIM_INITIATE` at the exact same tick (principal veto wins same-tick ties). |
| **RPC Endpoint Failover & Partial Outage** | `QKeepRpcClient.withFallback` tries `primaryRpcUrl` then `fallbackRpcUrls`. If `getTickSnapshot()` succeeds on `/live/v1` while `/query/v1` fails across all endpoints, `OffchainVaultViewProvider` falls back to last cached `VaultView` re-evaluated at the new `liveTick.epoch` with `provenance.anchorStatus = 'archive-lagging'` rather than wiping the toolbar countdown badge. |
| **Local Devnet Chain Reset** | `core-lite` restarts reset ticks/epochs (`ref/Qubic.NET.Wallet/docs/AIO_DEVNET_SUPPORT_PLAN.md:145-150`). If `tickSnap.tick < cache.watermarkTick` or `intervals[0]?.firstTick` changes for an existing epoch, purge `qkeep.offchain.cache.v1.<identity>` and `pendingTxs` and perform a full rescan. |

---

## 3. Transaction Encoding Details (Resolves Q2)

### 3.1 Qubic Transaction Wire Format & Size Limits

Every Qubic transaction has the following binary structure (`scripts/e2e-onchain.mjs:7`, `node_modules/@qubic-labs/core/dist/src/transactions/transaction.js:40-90`, `ref/Qubic.Net/src/Qubic.Core/Entities/QubicTransaction.cs:66-92`):

| Offset | Size | Type | Field |
|---:|---:|---|---|
| `0..31` | `32B` | `uint8[32]` | `sourcePublicKey32` (vault's 32-byte FourQ public key) |
| `32..63` | `32B` | `uint8[32]` | `destinationPublicKey32` (`vaultPublicKey32` for self-transfers; `beneficiaryPublicKey32` for `OP_CLAIM_FINALIZE`) |
| `64..71` | `8B` | `sint64 LE` | `amount` (`0n` for feeless self-transfers; `vaultBalanceQu` for `OP_CLAIM_FINALIZE`) |
| `72..75` | `4B` | `uint32 LE` | `tick` (target execution tick) |
| `76..77` | `2B` | `uint16 LE` | `inputType` (`0x514B` = `20811`) |
| `78..79` | `2B` | `uint16 LE` | `inputSize` (`inputBytes.byteLength`) |
| `80..80+N-1` | `N B` | `uint8[N]` | `inputBytes` (`"QKP1"` anchor payload, `20 <= N <= 84`) |
| `80+N..143+N` | `64B` | `uint8[64]` | `signature64` (FourQ `SchnorrQ` signature over `K12(bytes[0..80+N], 32)`) |

**Payload Size Limits (Two Distinct Ceilings — Both Satisfied):**
1. **`qubic/core` C++ protocol limit:** `MAX_INPUT_SIZE = 1024` bytes (`ref/Qubic.Net/src/Qubic.Core/QubicConstants.cs:91`; max wire tx = `80 + 1024 + 64 = 1168` bytes).
2. **`@qubic-labs/core@1.0.3` TypeScript SDK hard limit (active in `package.json`):** `MAX_TRANSACTION_SIZE = 1024` bytes total, enforcing **`MAX_INPUT_SIZE = 1024 - (80 + 64) = 880` bytes** (`node_modules/@qubic-labs/core/dist/src/transactions/transaction.js:7-8,48-50`, which throws `RangeError("inputBytes must be <= 880 bytes")` above `880` bytes).
3. **QKeep off-chain payloads:** `20` to `84` bytes (`164` to `228` bytes signed wire size) — `< 10%` of the 880-byte SDK ceiling.

### 3.2 `inputType` Choice (`0x514B` = `20811`) & Protocol Routing Rules

In `qubic/core`, `inputType` (`uint16`, `0..65535`) is **destination-scoped**:

1. **Burn / Null Address (`destination == NULL_ID`, `AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFXIB`):** `inputType` `1..10` invoke system handlers (`VoteCounter=1`, `MiningSolution=2`, `FileHeader=3..5`, `OracleReplyCommit=6`, `OracleReplyReveal=7`, `CustomMiningShareCounter=8`, `ExecutionFeeReport=9`, `OracleUserQuery=10`; `ref/Qubic.Net/src/Qubic.Core/CoreTransactionInputTypes.cs:19-88`). Notably, `(destination == NULL_ID, inputType == 6, amount == 0)` is treated as **ephemeral** by Qubic Archive V2 and pruned after 21 days — **never target `NULL_ID`!**
2. **Smart Contract Address (`destination == u64_le(1..1023) || 24 zero bytes`):** `inputType` selects `REGISTER_USER_PROCEDURE(proc, id)` (`scripts/e2e-onchain.mjs:8`).
3. **Standard User Identity (`destination == vaultPk32` or `beneficiaryPk32`):** No contract or `NULL_ID` handler executes.
   - Using `inputType = 0` causes Qubic wallets (`ref/wallet-extension/src/lib/transaction-status.ts:15-46` and `src/lib/dapp/signing.ts:95`) to treat `amount == 0` or `moneyFlew == false` as an invalid/failed simple transfer, and mixes protocol anchors with ordinary QU transfers.
   - Using **`QKEEP_OFFCHAIN_INPUT_TYPE = 0x514B` (`20811`, ASCII `'Q','K'`)**:
     - Causes `computeTransactionStatus` in Qubic wallets/explorers (`transaction-status.ts:44`) to render `0-QU` anchors as `'executed'` (green checkmark) rather than `'failure'`.
     - Enables exact server-side Archive V2 filtering: `filters: { source: vaultIdentity, inputType: "20811" }`.
     - **`[VERIFY: #1 — confirm mainnet qubic/core processTransaction admits inputType=20811 & 64B payload on 0-QU user self-transfer]` Contingency:** Before mainnet release, execute a single 0-QU self-transfer smoke test on mainnet with `inputType = 20811` and `64B` `"QKP1"` payload (see §11 `#1`). If mainnet `qubic/core` mempool/consensus restricts user-destination transfers to `inputType == 0`, set `QKEEP_OFFCHAIN_INPUT_TYPE = 0` (the `"QKP1"` 4-byte payload magic still disambiguates QKeep payloads deterministically). Also confirm multi-year archive retention for non-ephemeral user self-transfers `[VERIFY: #7 — confirm Archive V2 retains non-zero inputType user self-transfers beyond 21-day ephemeral window]`.

### 3.3 Common 12-Byte `"QKP1"` Anchor Header

All 6 off-chain opcodes share this 12-byte little-endian header (`SIZEOF_OFFCHAIN_HEADER = 12`):

| Byte Offset | Size | Type | Field | Value / Constraint |
|---:|---:|---|---|---|
| `0..3` | `4B` | `uint32 LE` | `magic` | `0x31504B51` (ASCII `"QKP1"`: `[0x51, 0x4B, 0x50, 0x31]`) |
| `4` | `1B` | `uint8` | `version` | `1` (`QKEEP_OFFCHAIN_WIRE_VERSION`; decoders reject `version !== 1`) |
| `5` | `1B` | `uint8` | `opcode` | `0x01..0x06` (`OffchainAnchorOpcode`) |
| `6` | `1B` | `uint8` | `flags` | Bit `0` (`0x01`): `HAS_KIT_PASSPHRASE` UX hint; bits `1..7` must be `0` on encode, ignored on decode |
| `7` | `1B` | `uint8` | `reserved0` | `0x00` |
| `8..9` | `2B` | `uint16 LE` | `anchorEpochHint` | Signer's observed `currentEpoch` (`0..9999`); advisory diagnostic only (never overrides chain tick->epoch) |
| `10..11` | `2B` | `uint16 LE` | `reserved1` | `0x0000` (aligns body to offset `12`) |

### 3.4 Per-Opcode Payload Layouts

#### 3.4.1 `OP_HEARTBEAT` (`0x01`) & `OP_EXTEND_GRACE` (`0x02`) — `64` Bytes Total

Used for initial vault creation/anchoring (`vaultNonce = 1n`), periodic feeless check-ins, emergency veto during `CLAIMABLE`, and vacation mode (`OP_EXTEND_GRACE`).

| Byte Offset | Size | Type | Field | Validation Rules |
|---:|---:|---|---|---|
| `0..11` | `12B` | `Header` | `header` | `opcode = 0x01` (`HEARTBEAT`) or `0x02` (`EXTEND_GRACE`) |
| `12..43` | `32B` | `uint8[32]` | `beneficiaryCommitHash32` | Non-zero (`!isNullPublicKey32`); `K12(112B preimage, 32)` |
| `44..47` | `4B` | `uint8[4]` | `kitCheckTag4` | `K12("QKEEP-KIT-CHK-V1" \|\| commitHash32 \|\| salt32, 4)` |
| `48..55` | `8B` | `uint64 LE` | `vaultNonce` | `>= 1n` |
| `56..57` | `2B` | `uint16 LE` | `graceEpochs` | `2..52` (`MIN_GRACE_EPOCHS..MAX_GRACE_EPOCHS`) |
| `58..59` | `2B` | `uint16 LE` | `nudgeEpochs` | `1..12` (`MIN_NUDGE_EPOCHS..MAX_NUDGE_EPOCHS`) |
| `60..61` | `2B` | `uint16 LE` | `challengeEpochs` | `1..12` (`MIN_CHALLENGE_EPOCHS..MAX_CHALLENGE_EPOCHS`) |
| `62..63` | `2B` | `uint16 LE` | `extraGraceEpochs` | Must be `0` if `opcode === 0x01`; must be `1..26` if `opcode === 0x02` |

- **Self-Transfer Construction:** `source = vaultPk32`, `destination = vaultPk32`, `amount = 0n`, `inputType = 0x514B`, `inputBytes = 64B` (`signedTx = 208B`).

#### 3.4.2 `OP_UPDATE_BENEFICIARY` (`0x03`) — `56` Bytes Total

Schedules delayed beneficiary commitment activation on the same `vaultIdentity` (soft rotation).

| Byte Offset | Size | Type | Field | Validation Rules |
|---:|---:|---|---|---|
| `0..11` | `12B` | `Header` | `header` | `opcode = 0x03` |
| `12..43` | `32B` | `uint8[32]` | `newBeneficiaryCommitHash32` | Non-zero (`!isNullPublicKey32`) |
| `44..47` | `4B` | `uint8[4]` | `newKitCheckTag4` | `4B` kit check tag for new kit |
| `48..55` | `8B` | `uint64 LE` | `vaultNonce` | Must match active `vaultNonce` |

- **Self-Transfer Construction:** `source = vaultPk32`, `destination = vaultPk32`, `amount = 0n`, `inputType = 0x514B`, `inputBytes = 56B` (`signedTx = 200B`).

#### 3.4.3 `OP_CLAIM_INITIATE` (`0x04`) — `84` Bytes Total

Broadcast by the heir client once `currentEpoch >= claimOpenEpoch` to reveal `(beneficiaryPublicKey32, salt32)` and start the `challengeEpochs` veto countdown.

| Byte Offset | Size | Type | Field | Validation Rules |
|---:|---:|---|---|---|
| `0..11` | `12B` | `Header` | `header` | `opcode = 0x04`, `flags = 0` |
| `12..43` | `32B` | `uint8[32]` | `beneficiaryPublicKey32` | Non-zero (`!isNullPublicKey32`) |
| `44..75` | `32B` | `uint8[32]` | `salt32` | 32-byte K12 salt from `Heir_Recovery_Kit.json` |
| `76..83` | `8B` | `uint64 LE` | `vaultNonce` | Must match active `vaultNonce` |

- **Self-Transfer Construction:** `source = vaultPk32` (signed with kit-unwrapped vault key so even an heir with `0 Qu` in their own wallet can initiate feelessly!), `destination = vaultPk32`, `amount = 0n`, `inputType = 0x514B`, `inputBytes = 84B` (`signedTx = 228B`).

#### 3.4.4 `OP_CLAIM_FINALIZE` (`0x05`) — `52` Bytes Total

Broadcast by the heir client once `currentEpoch >= claimFinalizeEpoch` and the pre-flight liveness re-query confirms zero principal veto activity.

| Byte Offset | Size | Type | Field | Validation Rules |
|---:|---:|---|---|---|
| `0..11` | `12B` | `Header` | `header` | `opcode = 0x05`, `flags = 0` |
| `12..43` | `32B` | `uint8[32]` | `claimInitiateTxDigest32` | 32-byte digest decoded from `claimInitiateTxId` (`publicKeyFromIdentity(txId.toUpperCase())`) |
| `44..51` | `8B` | `uint64 LE` | `vaultNonce` | Must match active `vaultNonce` |

- **Heir Sweep Transfer Construction:** `source = vaultPk32`, **`destination = beneficiaryPk32`** (the exact `revealedBeneficiary32` from `OP_CLAIM_INITIATE`), **`amount = liveVaultBalanceQu`** (`100%` sweep, `0 Qu` fee), `inputType = 0x514B`, `inputBytes = 52B` (`signedTx = 196B`).

#### 3.4.5 `OP_CANCEL_WITHDRAW` (`0x06`) — `20` Bytes Total

Broadcast by the principal to close/deactivate the off-chain vault (in-place `0 Qu` self-transfer OR full-balance sweep to an external/new vault address).

| Byte Offset | Size | Type | Field | Validation Rules |
|---:|---:|---|---|---|
| `0..11` | `12B` | `Header` | `header` | `opcode = 0x06`, `flags = 0` |
| `12..19` | `8B` | `uint64 LE` | `vaultNonce` | Must match active `vaultNonce` |

- **Construction:** `source = vaultPk32`, `destination = withdrawToPk32 ?? vaultPk32`, `amount = withdrawAmountQu ?? 0n`, `inputType = 0x514B`, `inputBytes = 20B` (`signedTx = 164B`).

---

## 4. Liveness Observation Layer (Resolves Q1)

### 4.1 Evaluation of Public Mainnet Candidates (Zero Self-Hosted Infrastructure)

| Candidate | Protocol & Endpoints | Per-Address Tx History + Payload? | Mainnet Verdict |
|---|---|---|---|
| **1. `https://rpc.qubic.org` (`/query/v1/*` + `/live/v1/*`)** | Official Qubic Foundation Archive V2 Query REST + Live REST (`ref/Qubic.Net/src/Qubic.Rpc/QubicRpcClient.cs:40-382`, `ref/wallet-extension/src/lib/config/constants.ts:1`) | **YES:** `POST /query/v1/getTransactionsForIdentity` returns full `inputType`, `inputSize`, `inputData` (Base64), `signature`, `tickNumber`, `moneyFlew`, plus server-side `filters`. Already whitelisted in `manifest.config.ts:28,39`. | **PRIMARY MAINNET ENDPOINT** |
| **2. `https://api.qubic.org`** | Official Qubic Query API alias backing explorer/archive services | **YES** (`/query/v1/*` archive service) `[VERIFY: #4 — confirm exact /query/v1 & /live/v1 base paths and CORS headers on api.qubic.org]` | **FALLBACK #1 (`MAINNET_OFFCHAIN_PRESET`)** |
| **3. `https://rpc.qubic.org/qubic` (JSON-RPC)** | Bob JSON-RPC 2.0 path | **NO on mainnet gateway:** Returns HTTP 404/405 on `rpc.qubic.org` (`DIVERGENCES.md §6`, `src/__tests__/qkeep-codec-and-rpc.test.ts:555`); `qubic_getBalance` has no `inputData` history. | **Do NOT use `/qubic` on `rpc.qubic.org` for history** |
| **4. `https://bobnet.qubic.li/qubic`** | Community public `core-bob` JSON-RPC instance (`ref/Qubic.Net/src/Qubic.Services/Networks/NetworkPresets.cs:20`) | **PARTIAL:** `qubic_getTransfers` + `qubic_getTransactionByHash` return `inputData` (hex), but third-party SLA/CORS is unverified `[VERIFY: #5 — confirm bobnet.qubic.li SLA, rate limits, and CORS]` and Bob log indexing may omit `0-QU` txs `[VERIFY: #3 — check core-bob 0-QU self-transfer log indexing]`. | **OPTIONAL USER-CONFIGURABLE FALLBACK** (not enabled by default; used on localhost `:50420/qubic` devnet) |
| **5. `explorer.qubic.org` Web UI** | HTML/frontend consumer of `rpc.qubic.org` / `api.qubic.org` | Undocumented internal UI routes; no separate SLA over `rpc.qubic.org/query/v1`. | **Use strictly for outbound tx links (`https://explorer.qubic.org/network/tx/{hash}`)** |
| **6. Self-hosted `core-bob` / custom indexer** | Docker `qubic/core-bob` exposing `:40420/qubic` JSON-RPC | **YES** (with `[VERIFY: #3 — core-bob 0-QU vs 1-QU self-transfer indexing]` check). Requires **4–8 vCPU, 21–32 GB RAM, 200+ GB NVMe** (`ref/Qubic.NET.Wallet/docs/AIO_DEVNET_SUPPORT_PLAN.md:273`) ≈ **$40–$80/mo** (Hetzner/OVH) or **$120–$180/mo** (AWS/GCP). | **DOCUMENTED INFRA FALLBACK** (users can paste their own URL into `Custom RPC`) |

### 4.2 Exact Wire Contracts on `https://rpc.qubic.org`

#### 1. `POST /query/v1/getTransactionsForIdentity` (`QubicRpcClient.cs:370-382`)
- **Request JSON:**
  ```json
  {
    "identity": "AFZPUAIYVPNUYGJRQVLUKOPPVLHAZQTGLYAAUUNBXFTVTAMSBKQBLEIEPCVJ",
    "filters": {
      "source": "AFZPUAIYVPNUYGJRQVLUKOPPVLHAZQTGLYAAUUNBXFTVTAMSBKQBLEIEPCVJ",
      "inputType": "20811"
    },
    "ranges": {
      "tickNumber": { "gte": "34150000" }
    },
    "pagination": {
      "offset": 0,
      "size": 100
    }
  }
  ```
  *(Defensive filter rule `[VERIFY: #2 — confirm Archive V2 compound filters { source, inputType } + ranges.tickNumber on rpc.qubic.org/query/v1/getTransactionsForIdentity]`: always re-apply `tx.source === identity && tx.inputType === 20811` client-side; if an archive mirror returns HTTP 400 on `filters`, retry once without `filters` and filter client-side.)*
- **Response JSON:**
  ```json
  {
    "validForTick": 34150225,
    "hits": { "total": 1, "from": 0, "size": 100 },
    "transactions": [
      {
        "hash": "ddcokqjpjphtbdahocnutrzglxxdcswdqzqkohcjtceotbgjrqhxkksctpee",
        "source": "AFZPUAIYVPNUYGJRQVLUKOPPVLHAZQTGLYAAUUNBXFTVTAMSBKQBLEIEPCVJ",
        "destination": "AFZPUAIYVPNUYGJRQVLUKOPPVLHAZQTGLYAAUUNBXFTVTAMSBKQBLEIEPCVJ",
        "amount": "0",
        "tickNumber": 34150220,
        "timestamp": "1719842400000",
        "inputType": 20811,
        "inputSize": 64,
        "inputData": "UUtQMQEBAA...[Base64 of 64 bytes]...",
        "signature": "...[Base64 of 64-byte SchnorrQ signature]...",
        "moneyFlew": false
      }
    ]
  }
  ```

#### 2. `GET /query/v1/getLastProcessedTick` (`QubicRpcClient.cs:243-250`)
- **Response JSON:** `{ "tickNumber": 34150225, "epoch": 235, "intervalInitialTick": 34000000 }`

#### 3. `GET /query/v1/getProcessedTickIntervals` (`QubicRpcClient.cs:256-263`)
- **Response JSON:** `[ { "epoch": 234, "firstTick": 33400000, "lastTick": 33999999 }, { "epoch": 235, "firstTick": 34000000, "lastTick": 34150225 } ]`

#### 4. `POST /query/v1/getTickData` (Single-Tick Fallback for Epoch Lookup, `QubicRpcClient.cs:305-320`)
- **Request:** `{ "tickNumber": 34150220 }` → **Response:** `{ "tickData": { "tickNumber": 34150220, "epoch": 235, ... } }`

#### 5. Local AIO Testnet / Bob JSON-RPC Adapter (`isJsonRpcEndpoint(ep)` — `:50420/qubic`)
Because `core-lite`'s `/query/v1/getTransactionsForIdentity` on `:41841` returns empty history (`ref/Qubic.NET.Wallet/docs/AIO_DEVNET_SUPPORT_PLAN.md:364`), when an endpoint ends in `/qubic`:
- `getLastProcessedTick` → `qubic_getCurrentEpoch` + `qubic_getTickNumber`.
- `getProcessedTickIntervals` → `qubic_getEpochInfo([epoch])` for recent epochs (`epoch - 16 .. epoch`).
- `getTransactionsForIdentity` → calls `qubic_getTransfers([identity, minTick])` + merges any locally tracked tx hashes via `qubic_getTransactionByHash([txHash])`, fetching full `inputType`/`inputSize`/`inputData` (hex) via `qubic_getTransactionByHash` for each candidate hash (`ref/Qubic.Net/src/Qubic.Bob/BobClient.cs:124-205`).

### 4.3 Base64 vs. Hex `inputData` Normalization

Archive Query V1 encodes `inputData` and `signature` as **Base64**, whereas Bob JSON-RPC encodes them as **Hex** (`ref/Qubic.Net/src/Qubic.Services/QubicBackendService.cs:333`). For all QKeep anchor sizes (`N ∈ {20, 52, 56, 64, 84}`), hex string length `2N` (`40, 104, 112, 128, 168`) **never equals** Base64 string length `4 * ceil(N / 3)` (`28, 72, 76, 88, 112`). `decodeRpcInputData(raw, expectedSize)`:
1. If `!raw` and `expectedSize === 0`, return `new Uint8Array(0)`.
2. Strip optional `0x` prefix; if `clean.length === expectedSize * 2` and `/^[0-9a-fA-F]+$/`, decode via `hexToBytes(clean)`.
3. Otherwise decode via `base64ToBytes(raw)`.
4. Verify `decoded.byteLength === expectedSize` (return empty / `null` if mismatched).

### 4.4 Polling Cadence & Cache Rules

| Context | Cadence | Queries Executed |
|---|---|---|
| **MV3 Background Service Worker (`background.ts`)** | `chrome.alarms` every **15 minutes** + `onStartup` + `onInstalled` + `QKEEP_SYNC_NOW` message (`src/extension/background.ts:152-181`) | `getTickSnapshot`, `getBalance`, `getLastProcessedTick`, incremental `getTransactionsForIdentity(minTick = watermarkTick - 5)`, cached `ProcessedTickInterval[]` (refreshed only on epoch change — 1 GET/week!). |
| **Popup Open (`App.tsx`)** | On popup mount + manual Refresh button + immediately after broadcasting any tx | Same incremental sync (`~2` lightweight requests). Full cold-start rescan button available in Settings / Troubleshooting. |
| **FundWizard (`FundWizard.tsx`)** | Every **8 seconds** while fund drawer is open (`src/popup/FundWizard.tsx:78`) | `getBalance(identity)` only (unchanged). |
| **Heir Claim Portal (`HeirClaimTab.tsx` / `heir.html`)** | On kit load (`forceFullRescan: true`), every **15 seconds** while waiting on confirmation, and **mandatory uncached pre-flight** immediately inside `submitOffchainFinalizeClaimTx` | Full uncached `getTransactionsForIdentity` + `getLastProcessedTick` + `getTickSnapshot` + `getBalance`. |

---

## 5. Heir Flow Step-by-Step (Resolves Q4 & Q6)

### 5.1 Design Decisions for Q4 (Heir Client Form Factor) & Q6 (Claim Fee)

- **Q4 Recommendation — Dual Delivery from One Codebase:**
  1. **Extension `HeirClaimTab` (`src/popup/HeirClaimTab.tsx`):** Auto-detects `kit.vaultMode === 'offchain'` (or `Boolean(kit.offchainClaim)`) vs `'contract'` and switches between the 2-step off-chain claim functions (`submitOffchainInitiateClaimTx` / `submitOffchainFinalizeClaimTx`) and existing contract procedures (`submitInitiateClaimTx` / `submitFinalizeClaimTx`).
  2. **Standalone Zero-Install Single-Page HTML (`heir.html` → `dist-heir/QKeep_Heir_Claim_Tool.html`):** A second Vite HTML entry mounting `<HeirClaimStandaloneApp />` (wrapping `HeirClaimTab` + an RPC URL selector defaulting to `https://rpc.qubic.org`, with zero `chrome.*` calls). When the principal downloads `Heir_Recovery_Kit.json`, the UI also offers **"Download Standalone Heir Claim Tool (.html)"** to save onto the same USB drive so an heir on Safari, Firefox, or a non-Chrome machine 10 years later can claim with zero extension store dependency `[VERIFY: #6 — verify Access-Control-Allow-Origin CORS headers on https://rpc.qubic.org from file:// and https:// origins]`.
- **Q6 Recommendation — Skip Claim Fee (`0 bps` / `0 Qu`) `[VERIFY: #8 — product sign-off on 0 bps off-chain claim fee]`:**
  - Contract mode's `25 bps` fee (`QK_CLAIM_ONLY_FEE_BPS = 25n`, `vendor/QKeep.h:26,995-1022`) exists solely to call `qpi.distributeDividends` to Qubic computors. Off-chain mode transfers `100%` of `liveVaultBalanceQu` directly to `kit.beneficiaryIdentity` in a single atomic transaction (`estFeeQu = 0n`, `estNetQu = grossQu`).

### 5.2 Step-by-Step Lifecycle & Failure Modes

#### Step 0 — Principal Kit Generation & Key Wrapping (Setup Time)
1. Principal selects heir via `HeirWizard` (`generate` | `paste-seed` | `paste-address`) and optionally enters a **Kit Unlock Passphrase** (recommended when handing the JSON file to an heir or third-party custodian while alive).
2. Extension unlocks `qkeep.keystore.v1` via `withUnlockedSeedOrSession`, obtains `vaultSeedInput`, and builds `HeirRecoveryKitV1`:
   - Computes `commitHash32 = computeHeirCommitHash(vaultPk32, beneficiaryPk32, salt32)` (`112B` `"QKEEP-HEIR-V1-01"` preimage) and `kitCheckTag4 = computeKitCheckTag4(commitHash32, salt32)`.
   - Encrypts UTF-8 JSON `{"seed": vaultSeedInput, "seedKind": ...}` with WebCrypto `AES-256-GCM` (`12B` random IV, `128-bit` tag, **`additionalData = commitHash32`**) under:
     - `wrapMode: 'kit-aes-gcm'`: random 32-byte key stored in `offchainClaim.wrapKeyHex`, OR
     - `wrapMode: 'passphrase-argon2id'`: `argon2idAsync(passphrase, kdfSalt32, { m: 32768, t: 3, p: 1, dkLen: 32 })` (`DEFAULT_ARGON2ID_PARAMS` from `src/lib/keystore/vault-keystore.ts:81-85`).
   - Zeroizes plaintext buffers immediately in `finally`.
3. Principal downloads `Heir_Recovery_Kit.json`, enters the 6-hex confirmation code, and clicks **"Anchor Off-Chain Vault (0 Qu, Feeless)"**, broadcasting the first `OP_HEARTBEAT` (`64B` payload).

#### Step 1 — Heir Kit Import & Local Cryptographic Validation
1. Heir opens `QKeep_Heir_Claim_Tool.html` (or QKeep Extension → **Heir Claim** tab) and loads `Heir_Recovery_Kit.json`.
2. Client calls `parseAndVerifyHeirRecoveryKit(jsonText)`:
   - Verifies JSON syntax, `schema === 'qkeep-heir-recovery-kit-v1'`, `domainTag === 'QKEEP-HEIR-V1-01'`, valid 60-char checksummed `principalIdentity` & `beneficiaryIdentity`, `saltHex` = 32 bytes, and `K12(preimage) === kit.commitHashHex`.
   - Verifies `kit.offchainClaim` is present (`version === 1`). If `kit.offchainClaim` is absent, displays a clear notice that this is a **Contract-Mode Recovery Kit** and switches to contract inspection.

#### Step 2 — Chain Record Discovery & Commitment Verification
1. Client calls `verifyOffchainKitAgainstChain({ kitJsonText, rpc, settings })` (`forceFullRescan: true`).
2. Fetches `vaultIdentity`'s complete `0x514B` history, verifies every FourQ `SchnorrQ` tx signature against `principalPublicKey32`, and runs `reconcileOffchainVaultState`.
3. Verifies `vaultView.found === true` and `vaultView.activeBeneficiaryCommitHex === computedCommitHashHex`.
   - If `computedCommitHashHex === vaultView.pendingBeneficiaryCommitHex`, reports exact `pendingBeneficiaryActivationEpoch` (rotation has not matured or expired before activation).

#### Step 3 — Vault Key Unwrap & Identity Cross-Check
1. When heir clicks **1. Initiate Claim** or **2. Finalize Payout**, if `offchainClaim.wrapMode === 'passphrase-argon2id'`, client prompts for the Kit Unlock Passphrase.
2. `withUnwrappedOffchainKitSeed` decrypts `cipherB64` with `AES-256-GCM` (`AAD = commitHash32`). Any tampering with `commitHashHex`, `beneficiaryIdentity`, or `saltHex` in the JSON causes `AES-GCM` authentication failure!
3. Derives FourQ public key from unwrapped `vaultSeedInput` (`deriveAccountFromSeedInput`) and asserts `derived.identity === kit.principalIdentity`.

#### Step 4 — Claim Step 1: Broadcast `OP_CLAIM_INITIATE` (`0 Qu`)
1. Guard checks: `vaultView.state === ALIVE || vaultView.state === NUDGING`, `currentEpoch >= vaultView.claimOpenEpoch`, `commitMatchesActive === true`.
2. Client signs a `0-QU` self-transfer (`source = vaultPk32`, `dest = vaultPk32`, `inputType = 0x514B`, `84B` `OP_CLAIM_INITIATE` payload revealing `beneficiaryPublicKey32` + `salt32` + `vaultNonce`) and broadcasts via `rpc.broadcastTransaction`.
3. Once archived (~5–15s), vault state becomes `CLAIMABLE` (`claimFinalizeEpoch = claimInitiatedEpoch + challengeEpochs`). If the principal is still alive, their extension's next 15-minute poll turns the toolbar badge crimson **`VETO`** and pops an urgent desktop notification.

#### Step 5 — Challenge Window & Advisory Veto Monitoring
1. During `currentEpoch < claimFinalizeEpoch`, the Heir Claim UI shows the live challenge countdown (`Finalize Eligible: Ep X (~Date)`).
2. If the principal broadcasts an `OP_HEARTBEAT` (or `OP_CANCEL_WITHDRAW`) during this window, chain reconciliation transitions `vaultView.state` back to `ALIVE` (or `VETOED_RESET`), `vetoDetected` becomes `true`, and the Heir Claim UI locks the Finalize button with `"Claim vetoed by principal liveness transaction at tick T"`.

#### Step 6 — Claim Step 2: Pre-Flight Veto Check & `OP_CLAIM_FINALIZE` Sweep
1. Once `currentEpoch >= claimFinalizeEpoch`, heir clicks **2. Finalize Payout (100% Sweep)**.
2. **Mandatory Pre-Flight Guard (inside `submitOffchainFinalizeClaimTx` immediately before signing):**
   - Executes an uncached full rescan (`forceFullRescan: true`) + fresh `getTickSnapshot()` + `getLastProcessedTick()` + `getBalance(principalIdentity)`.
   - Asserts `liveTick - archiverProcessedTick <= 60` (prevents racing an unindexed principal veto tx).
   - Asserts reconciled `vaultView.state === VaultState.CLAIMABLE` (no principal heartbeat landed after `claimInitiateTick`).
   - Asserts `currentEpoch >= vaultView.claimFinalizeEpoch` and `vaultView.revealedBeneficiaryIdentity === kit.beneficiaryIdentity`.
   - Asserts `liveBalanceQu > 0n`.
3. Signs `OP_CLAIM_FINALIZE` (`source = vaultPk32`, `destination = beneficiaryPk32`, `amount = liveBalanceQu`, `inputType = 0x514B`, `52B` payload referencing `claimInitiateTxId`), broadcasts, and zeroizes `vaultSeedInput`.
4. Heir receives `100%` of `liveBalanceQu` at `kit.beneficiaryIdentity` (whose seed is either the heir's own wallet or `kit.heirSeed` if generated via `HeirWizard` Path 1/2).

### 5.3 Heir Flow Failure-Mode Matrix

| Step | Failure Condition | Error Code / UI Message | Recovery Action |
|---|---|---|---|
| **1 (Import)** | Corrupted JSON or tampered `beneficiaryIdentity` / `saltHex` | `Recovery Kit commitHashHex does not match K12 preimage` | Re-obtain unmodified `Heir_Recovery_Kit.json` backup. |
| **1 (Import)** | Legacy contract-only kit imported in off-chain mode (`!kit.offchainClaim`) | `Kit has no off-chain signing key (created for Smart Contract SC #N)` | Switch to Contract Mode if vault is on-chain, or ask principal to export an off-chain kit. |
| **2 (Verify)** | `vaultView.found === false` | `No anchored off-chain vault found on-chain for this principal` | Principal created kit locally but never broadcast the initial `OP_HEARTBEAT` anchor tx, or wrong network selected. |
| **2 (Verify)** | `activeBeneficiaryCommitHex !== computedCommitHashHex` | `QK_ERR_COMMIT_MISMATCH: Principal rotated beneficiary on-chain` | This kit was superseded by a newer beneficiary commitment; contact executor for latest kit. |
| **3 (Unwrap)** | Wrong Kit Unlock Passphrase (`AES-GCM` decrypt throws) | `Incorrect Kit Unlock Passphrase` | Re-enter passphrase from principal's separate instructions/will. |
| **4 (Initiate)** | `currentEpoch < claimOpenEpoch` | `QK_ERR_TOO_EARLY: Claim opens at Ep N (~Date)` | Wait until grace + nudge epochs expire without principal liveness. |
| **4 / 6 (Tx)** | Target tick missed (`archiverProcessedTick > targetTick` without inclusion) | `Transaction expired in mempool before inclusion` | Click Retry (re-signs with fresh `currentTick + tickOffset`). |
| **6 (Finalize)** | Principal broadcast `OP_HEARTBEAT` after `claimInitiateTick` | `CLAIM VETOED: Principal checked in at Ep E (Tick T)` | Claim aborted permanently for this inactivity cycle. |
| **6 (Finalize)** | `liveTick - archiverProcessedTick > 60` | `QK_ERR_ARCHIVE_LAGGING: Archive is N ticks behind live chain` | Wait ~30–60s for archiver catch-up or add fallback Query API URL before finalizing. |
| **6 (Finalize)** | `liveBalanceQu === 0n` | `Vault balance is 0 Qu — nothing to sweep` | Check explorer history to see if funds were already claimed or withdrawn by principal. |

---

## 6. Security Analysis

### 6.1 Threat Matrix & Mitigations (Off-Chain vs. Contract Mode)

| # | Threat / Attack Scenario | Contract Mode Behavior | Off-Chain Mode Exposure | Off-Chain Mitigation in Spec |
|---:|---|---|---|---|
| **T1** | **Premature sweep by malicious heir holding kit while principal is alive** | **Impossible:** Contract rejects `initiateClaim` before `claimOpenEpoch` (`QKeep.h:924`). | **High if bearer kit delivered unencrypted early:** Kit contains wrapped `vaultSeed` needed to sign L1 transfer; rogue script could ignore QKeep timers and sign `inputType=0` transfer early. | **1.** Recommend `wrapMode: 'passphrase-argon2id'` (hand JSON to heir now; store passphrase in sealed will/executor letter) OR physical escrow of bearer kit.<br>**2.** UI warning banner during `HeirWizard` explicitly states bearer-kit power.<br>**3.** `background.ts` monitors `liveBalanceQu` drop to `0` while `ALIVE` and fires critical alert. |
| **T2** | **Revoked ex-heir sweeps vault after `updateBeneficiary`** | **Impossible:** Contract overwrites `beneficiaryCommitHash`. | **High for soft rotation if old bearer kit was already handed over without passphrase:** Old kit still unwraps `vaultIdentity`'s private key. | UI offers **Hard Rotation (Recommended when revoking a delivered kit):** generates a new vault seed, sweeps `100%` of QU via `OP_CANCEL_WITHDRAW` to the new vault address, and anchors the new heir commitment there. Soft rotation (`OP_UPDATE_BENEFICIARY`) is clearly labeled *"For lost/undelivered kits only"*. |
| **T3** | **Advisory veto bypass during `challengeEpochs`** | **Impossible:** Principal `heartbeat` resets contract state to `ALIVE`, blocking `finalizeClaim`. | **Medium:** Honest QKeep Heir Client aborts on veto (§5.2 Step 6), but a technical adversary holding an unlocked kit could broadcast raw L1 sweep without waiting `challengeEpochs`. | **1.** Same kit-custody / passphrase split as T1.<br>**2.** Principal emergency response during `CLAIMABLE` offers both **"Veto (0 Qu Heartbeat)"** (stops honest/mistaken heir claims) AND **"Emergency Sweep to Safe Address"** (moves QU out immediately if kit theft is suspected!). |
| **T4** | **Third-party fabricated liveness (griefing heir by keeping dead principal's vault `ALIVE`)** | **Impossible:** `heartbeat` checks `qpi.invocator() == vault.principal` (`QKeep.h:609`). | **Mitigated (Cryptographically Impossible):** Reconciler only accepts events with `tx.source === vaultIdentity` AND valid 64B FourQ `SchnorrQ` signature over `tx` header+payload (`verifyArchivedTxSignature`). | Incoming transfers (`tx.source !== vaultIdentity`) are unconditionally ignored by `reconcileOffchainVaultState`. |
| **T5** | **Incoming dust-spam DoS (>10,000 `1 Qu` incoming txs to overflow Archive V2 pagination)** | **Immune:** State lives in contract `HashMap`. | **Mitigated:** Archive V2 caps `offset + size <= 10,000`. Unfiltered queries could be drowned by incoming spam. | Queries pass `filters: { source: vaultIdentity, inputType: "20811" }`. Because an attacker cannot forge `source == vaultIdentity`, third-party txs consume **zero** query hits. |
| **T6** | **On-chain heir deanonymization (`16M` Spectrum dictionary enumeration)** | **Exposed in v0.2:** `QKeep.h:79` stores `salt32` publicly on-chain, allowing brute-force of `beneficiaryId` across all ~16M Qubic addresses. | **Stronger than Contract v0.2:** Heartbeats omit `salt32` (publishing only `32B commitHash` + `4B kitCheckTag4`). | With 256-bit `salt32` kept strictly off-chain until `OP_CLAIM_INITIATE`, `commitHash32` is computationally hiding even if the attacker knows all candidate Qubic addresses. |
| **T7** | **Malicious / compromised RPC fabricating fake heartbeats or fake `OP_CLAIM_INITIATE`** | Contract read outputs (`querySmartContract`) are unsigned by default on single RPC. | **Stronger than single-RPC SC query for forged txs:** Every archived tx includes the sender's 64B `SchnorrQ` `signature`. | `verifyArchivedTxSignature` verifies `SchnorrQ(vaultPublicKey32, K12(unsignedTx, 32), sig64)` locally. An RPC **cannot forge** any `OP_*` event; its worst-case attack is **withholding (omission)**, mitigated by multi-endpoint cross-query (`rpc.qubic.org` + `api.qubic.org`) before `OP_CLAIM_FINALIZE`. |
| **T8** | **Cross-nonce or cross-network transaction replay** | Guarded by `vaultNonce` / contract index. | Qubic transactions have no chain ID (`ref/Qubic.NET.Wallet/docs/AIO_DEVNET_SUPPORT_PLAN.md:161`). | **1.** Never reuse devnet seeds on mainnet (enforce public-computor-seed blocklist warning).<br>**2.** `OP_*` payloads bind `vaultNonce` (`uint64`) and K12 preimage binds `principalPk32`. |
| **T9** | **Lost Heir Recovery Kit** | Principal rebuilds from on-chain `salt32` (`rebuildKitFromChainCommitment`). | `salt32` is not on-chain. | **While principal is alive:** One-click **"Mint Replacement Kit"** generates a fresh `salt32`, wraps `vaultSeed` from `qkeep.keystore.v1`, and anchors via `OP_UPDATE_BENEFICIARY` (or cached encrypted `salt32` in local keystore metadata allows exact re-download on the same device!). **If principal is deceased AND all copies of kit + seed backup are lost:** Funds are unrecoverable (standard self-custody). |
| **T10** | **Extension memory / storage compromise** | Seed encrypted with Argon2id (32 MiB, `t=3`) + AES-256-GCM; session unlock in RAM-only `chrome.storage.session`. | **Identical:** Reuses `vault-keystore.ts` without modification; `withUnwrappedOffchainKitSeed` zeroizes all buffers in `finally` and never writes unwrapped kit seeds to `chrome.storage`. | Strict MV3 CSP (`script-src 'self'; object-src 'self'`) preserved (`manifest.config.ts:37-40`). |

---

## 7. Storage Layout

Off-chain mode reuses the existing Argon2id keystore (`qkeep.keystore.v1`) and RAM-only session cache (`qkeep.session.unlockedSeed.v1`) in `src/lib/keystore/vault-keystore.ts:15-17` **unchanged**. Because `vaultIdentity === keystoreMeta.identity`, no second seed format is introduced.

### 7.1 `chrome.storage.local` & `chrome.storage.session` Key Catalog

| Storage Area | Key Pattern | Owner Module | Purpose & Retention |
|---|---|---|---|
| `local` | `qkeep.network.settings.v1` | `src/lib/rpc/client.ts` | Active `QKeepNetworkSettings` (extended backward-compatibly with `vaultMode?` and `queryApiBaseUrl?`). |
| `local` | `qkeep.keystore.v1` | `src/lib/keystore/vault-keystore.ts` | **Unchanged:** Argon2id/PBKDF2 + AES-256-GCM encrypted vault seed (`AAD = "QKEEP-KEYSTORE-V1"`). |
| `session` | `qkeep.session.unlockedSeed.v1` | `src/lib/keystore/vault-keystore.ts` | **Unchanged:** Browser-RAM-only unlocked seed cache wiped on lock/browser exit. |
| `local` | `qkeep.monitor.snapshot.v1` | `src/extension/background.ts` | **Unchanged (+ optional `vaultMode` field):** Last badge/headline snapshot. |
| `local` | `qkeep.monitor.lastNotifiedKey.v1` | `src/extension/background.ts` | **Unchanged:** Deduplication key for `chrome.notifications`. |
| `local` | `qkeep.vault.uxmeta.v1.<identity>` | `src/lib/qkeep/heir-wizard.ts` | Extended with optional non-secret `lastKitCheckTagHex?: string` and `hasKitPassphrase?: boolean` (never stores plaintext `heirSeed` or `saltHex`). |
| `local` | `qkeep.offchain.kitrecovery.v1.<identity>` | `src/lib/qkeep/offchain-heir.ts` | **New (Optional convenience):** AES-256-GCM encrypted `{ saltHex, beneficiaryIdentity, graceEpochs, nudgeEpochs, challengeEpochs, hasKitPassphrase }` sealed under a key derived from the unlocked vault `subSeed32` (`K12("QKEEP-LOCAL-KITMETA-V1" \|\| subSeed32, 32)`). Allows 1-click **"Re-download exact kit"** on the principal's device without exposing `salt32` on-chain or in plaintext storage! |
| `local` | `qkeep.offchain.cache.v1.<identity>` | `src/lib/qkeep/vault-provider.ts` | **New:** Incremental chain observation cache (derived/disposable — deleting it triggers clean cold-start rescan). |
| `local` | `qkeep.offchain.pendingTxs.v1.<identity>` | `src/lib/qkeep/offchain-transactions.ts` | **New:** Optimistic unarchived protocol txs (`PendingOffchainProtocolTx[]`), auto-pruned once `archiverProcessedTick > targetTick`. |
| `local` | `qkeep.offchain.intervals.v1.<originHost>` | `src/lib/qkeep/vault-provider.ts` | **New:** Cached `ProcessedTickInterval[]` per RPC host so `/query/v1/getProcessedTickIntervals` is fetched once per epoch (~weekly). |

### 7.2 Exact Storage Record Schemas & Versioning

```ts
export const OFFCHAIN_CACHE_KEY_PREFIX = 'qkeep.offchain.cache.v1.'
export const OFFCHAIN_PENDING_TXS_KEY_PREFIX = 'qkeep.offchain.pendingTxs.v1.'
export const OFFCHAIN_INTERVALS_KEY_PREFIX = 'qkeep.offchain.intervals.v1.'
export const OFFCHAIN_KIT_RECOVERY_KEY_PREFIX = 'qkeep.offchain.kitrecovery.v1.'

export interface SerializedVerifiedOffchainEvent {
  txId: string
  sourceIdentity: string
  destinationIdentity: string
  amountQuString: string
  tickNumber: number
  epoch: number
  moneyFlew: boolean | null
  signatureVerified: boolean
  inputBytesHex: string
}

export interface OffchainObservationCacheV1 {
  schemaVersion: 1
  rpcOrigin: string
  identity: string
  /** Highest `archiverProcessedTick` covered by `confirmedEvents`. */
  watermarkTick: number
  /** First tick of `watermarkEpoch` for devnet chain-reset detection. */
  watermarkEpochInitialTick: number
  watermarkEpoch: number
  /** Cap at 512 most recent valid protocol events (older pre-nonce-reset events summarized or pruned). */
  confirmedEvents: SerializedVerifiedOffchainEvent[]
  droppedPendingTxIds: string[]
  updatedAt: string
}

export interface CachedTickIntervalsRecordV1 {
  schemaVersion: 1
  rpcOrigin: string
  highestEpoch: number
  intervals: Array<{ epoch: number; firstTick: number; lastTick: number }>
  fetchedAt: string
}

export interface EncryptedLocalKitRecoveryV1 {
  schemaVersion: 1
  identity: string
  kitCheckTagHex: string
  ivB64: string
  /** AES-256-GCM ciphertext over JSON `{ saltHex, beneficiaryIdentity, graceEpochs, nudgeEpochs, challengeEpochs }` keyed by `K12("QKEEP-LOCAL-KITMETA-V1" || vaultSubSeed32, 32)`. */
  cipherB64: string
  updatedAt: string
}
```

**Versioning & Quota Rules:**
- Every new record carries `schemaVersion: 1`. If `record?.schemaVersion !== 1`, loaders discard and rebuild from chain history.
- `BigInt` values serialize as decimal strings (`amountQuString`) so `chrome.storage.local` JSON serialization never throws `TypeError: Do not know how to serialize a BigInt`.
- Total per-vault storage footprint is `< 30 KB` (well within MV3's `10 MB` `chrome.storage.local` quota).

---

## 8. Test Plan

All existing test files (`src/__tests__/k12-golden.test.ts`, `qubic-signing.test.ts`, `keystore-and-import.test.ts`, `qkeep-codec-and-rpc.test.ts`, `wizard-and-checklist.test.ts`) MUST pass unmodified (`npm test && npm run typecheck`).

### 8.1 Unit Test Suites (Vitest)

1. **`src/__tests__/offchain-anchor-codec.test.ts` — Binary Anchor Codec & Signature Verification:**
   - Byte-exact layout & round-trip tests for all 6 opcodes (`64B` heartbeat, `64B` extendGrace, `56B` updateBeneficiary, `84B` claimInitiate, `52B` claimFinalize, `20B` cancelWithdraw).
   - `computeKitCheckTag4` determinism and domain separation (`"QKEEP-KIT-CHK-V1"`).
   - `tryDecodeOffchainAnchor` negative tests: empty bytes, random bytes, wrong magic (`"QKPR"`), `version = 2`, truncated buffers, `NULL_ID` `commitHash32`, `graceEpochs = 1` / `53`, `extraGraceEpochs = 0` on `OP_EXTEND_GRACE`, `extraGraceEpochs = 1` on `OP_HEARTBEAT` → all return `null` without throwing.
   - `decodeRpcInputData` parity across Base64 (Archive V1) and `0x`/bare Hex (Bob) for sizes `0, 20, 52, 56, 64, 84`.
   - `verifyArchivedTxSignature`: sign real `"QKP1"` transactions via `buildAndSignQubicTransaction`, verify `verifyArchivedTxSignature` returns `true`, and assert single-bit mutations in `amount`, `tick`, `destination`, or `inputBytes` return `false`.

2. **`src/__tests__/offchain-state-reconcile.test.ts` — Deterministic State Machine & Cold-Start Fixtures:**
   - **S1 (Empty address):** 0 txs, `1,000,000,000 Qu` balance → `found: false`, `state: EMPTY`, `evaluateVaultDeadline` → `'NO VAULT'`.
   - **S2 (Fresh anchor + healthy countdown):** `OP_HEARTBEAT` at `Ep 235` (`grace=4, nudge=2, challenge=2`), `currentEpoch=236` → `ALIVE`, `effectiveGraceDeadlineEpoch=239`, `21d` emerald badge.
   - **S3 (Cold start after 6-month offline gap):** Zero local storage; history has `OP_HEARTBEAT` at `Ep 210` (`grace=4, nudge=2`), `currentEpoch=236` → derives `state: NUDGING`, `nudgeCount: 3`, `claimOpenEpoch: 216`, crimson `'NUDG'` badge from chain history alone.
   - **S4 (3-stage deterministic nudges):** At `Ep 239` (`graceEnd`), tick `+10` → `NUDGING (1/3)`; tick `+350,000` → `NUDGING (2/3)`; `Ep 240` → `NUDGING (3/3)`; verify 3 distinct `notificationKey` values (`nudging:1:1`, `nudging:1:2`, `nudging:1:3`) for both `nudgeEpochs=2` and `nudgeEpochs=1`.
   - **S5 (Vacation mode `OP_EXTEND_GRACE`):** `extraGraceEpochs=8` at `Ep 235` → `effectiveGraceDeadlineEpoch = 235 + 4 + 8 = 247`; subsequent plain `OP_HEARTBEAT` at `Ep 240` resets `extraGraceEpochs = 0` (`deadline = 244`).
   - **S6 (Delayed beneficiary promotion & expiry):** `OP_UPDATE_BENEFICIARY` at `Ep 235` (`grace=4` → `activation=237 <= 239`): verify old commit active at `Ep 236`, new commit promoted at `Ep 237` (and across offline gap straight to `Ep 242`!). Negative case: `OP_UPDATE_BENEFICIARY` at `Ep 238` (`activation=240 > 239`) with no heartbeat before `Ep 239` → pending rotation expires and original heir retains claim rights at `Ep 241`.
   - **S7 (Full 2-step claim):** `OP_CLAIM_INITIATE` with wrong salt at `Ep 241` → ignored (`NUDGING`); `OP_CLAIM_INITIATE` with valid K12 reveal at `Ep 241` → `CLAIMABLE`, `evaluateVaultDeadline` emits crimson `'VETO'` badge; `OP_CLAIM_FINALIZE` at `Ep 242` (`< 243`) → ignored (`TOO_EARLY`); `OP_CLAIM_FINALIZE` at `Ep 243` to `beneficiaryIdentity` (`moneyFlew: true`) → `CLAIMED`.
   - **S8 (Emergency principal veto):** `OP_CLAIM_INITIATE` at `Ep 241` (`CLAIMABLE`) followed by `OP_HEARTBEAT` at `Ep 242` → resets to `ALIVE` (`deadline = 246`), subsequent stale `OP_CLAIM_FINALIZE` at `Ep 243` ignored!
   - **S9 (Third-party griefing & dust spam):** 500 incoming `1 Qu` transfers from foreign addresses + forged-signature event → all ignored; deadman timer expires on schedule.
   - **S10 (Optimistic pending overlay & dropped-tx rollback):** Unarchived pending heartbeat advances deadline while `archiverProcessedTick <= targetTick`, and automatically rolls back + records `droppedPendingTxIds` once `archiverProcessedTick > targetTick` without inclusion.
   - **S11 (Cancel & re-open nonce increment):** `OP_CANCEL_WITHDRAW` → `VETOED_RESET`; new `OP_HEARTBEAT` → `ALIVE` with `vaultNonce = 2n`.

3. **`src/__tests__/offchain-heir-and-kit.test.ts` — Kit Wrapping, Modes & Pre-Flight Veto Guard:**
   - Both `kit-aes-gcm` and `passphrase-argon2id` wrap/unwrap round-trips; tamper test proving mutating `beneficiaryIdentity` or `commitHashHex` fails AES-GCM `AAD` authentication.
   - Backward compatibility: existing v1 contract kits parse cleanly (`vaultMode` undefined → treated as `'contract'`).
   - Mock RPC test of `submitOffchainFinalizeClaimTx` proving that if a principal `OP_HEARTBEAT` lands between Step 4 and Step 6, `submitOffchainFinalizeClaimTx` aborts **before** broadcasting any transfer.

### 8.2 Integration Test Plan (`scripts/e2e-offchain.mjs` + Local AIO Testnet)

1. **Contract Regression Gate:** Run existing `node scripts/e2e-onchain.mjs fire` against local AIO testnet (`:50420/qubic` + `:41841`, `SC #30`) to verify contract mode remains untouched.
2. **Off-Chain E2E Script (`scripts/e2e-offchain.mjs`):**
   - Uses a fresh random vault seed (funded via `e2e-onchain.mjs` dev account transfer, zero `SC #30` interaction) and `vaultMode: 'offchain'` pointed at local Bob `:50420/qubic` (`EPOCH_TICK_CAPACITY=1349` fast-epoch config).
   - Executes: build off-chain kit → broadcast `OP_HEARTBEAT` (`0 Qu`, `inputType = 0x514B`, `64B`) → cold-start `OffchainVaultViewProvider.getVaultView(identity, { forceFullRescan: true })` asserts `ALIVE` → wait `grace + nudge` epochs → broadcast `OP_CLAIM_INITIATE` (`0 Qu`, `84B`) → assert `CLAIMABLE` & `evaluateVaultDeadline` badge === `'VETO'` → test veto branch (`OP_HEARTBEAT` resets to `ALIVE`) AND full finalize branch (`OP_CLAIM_FINALIZE` sweeps `100%` of QU to `heirIdentity`, final `heirAfter - heirBefore === vaultDepositQu`).

### 8.3 Golden Chain-History Fixture Format (`src/__tests__/fixtures/offchain-history.schema.ts`)

```json
{
  "fixtureVersion": 1,
  "description": "Cold-start reconciliation: create @ Ep 231, claim initiated @ Ep 238, vetoed @ Ep 239",
  "principalSeed": "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc",
  "heirSeed": "bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcd",
  "saltHex": "101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f",
  "clock": {
    "currentEpoch": 239,
    "currentTick": 35120500,
    "currentEpochInitialTick": 35100000,
    "archiverProcessedTick": 35120495,
    "liveBalanceQu": "2500000000"
  },
  "intervals": [
    { "epoch": 231, "firstTick": 30300000, "lastTick": 30899999 },
    { "epoch": 238, "firstTick": 34500000, "lastTick": 35099999 },
    { "epoch": 239, "firstTick": 35100000, "lastTick": 35120495 }
  ],
  "archivedTransactions": [
    {
      "tickNumber": 30300100,
      "opcode": "HEARTBEAT",
      "amountQu": "0",
      "graceEpochs": 4,
      "nudgeEpochs": 2,
      "challengeEpochs": 2,
      "vaultNonce": "1",
      "signWith": "principal"
    },
    {
      "tickNumber": 34500200,
      "opcode": "CLAIM_INITIATE",
      "amountQu": "0",
      "vaultNonce": "1",
      "signWith": "principal"
    },
    {
      "tickNumber": 35100300,
      "opcode": "HEARTBEAT",
      "amountQu": "0",
      "graceEpochs": 4,
      "nudgeEpochs": 2,
      "challengeEpochs": 2,
      "vaultNonce": "1",
      "signWith": "principal"
    }
  ],
  "expected": {
    "found": true,
    "state": 1,
    "vaultNonce": "1",
    "lastHeartbeatEpoch": 239,
    "effectiveGraceDeadlineEpoch": 243,
    "claimOpenEpoch": 245,
    "claimFinalizeEpoch": 0,
    "revealedBeneficiaryIdentity": null,
    "badgeUrgency": "healthy",
    "badgeText": "28d"
  }
}
```

---

## 9. Migration & Compatibility (Resolves Q3 & Q5)

### 9.1 Contract Mode Preservation Guarantees

1. `vendor/QKeep.h`, `src/lib/crypto/k12.ts`, `src/lib/crypto/contact-seal.ts`, `src/lib/qkeep/codec.ts`, `src/lib/monitor/deadline.ts`, and all 10 existing `submit*Tx` functions in `src/lib/qkeep/transactions.ts` remain **byte-for-byte unchanged**.
2. `LOCAL_TESTNET_PRESET` and `MAINNET_PRESET` retain `contractIndex: DEFAULT_QKEEP_CONTRACT_INDEX` (`30`) and resolve to `vaultMode = 'contract'`, so every existing unit test and local testnet script keeps its exact current behavior.
3. Fresh extension installs with no saved `qkeep.network.settings.v1` keep `LOCAL_TESTNET_PRESET` in `loadNetworkSettings()` so existing unit tests expecting `LOCAL_TESTNET_PRESET` pass; `OnboardingView.tsx` offers a 1-click **"Use Qubic Mainnet (Off-Chain — Live Today)"** default toggle on first human launch.

### 9.2 Nominal Minimum Deposit Decision (Q3)

- **Contract Mode:** `MIN_VAULT_DEPOSIT_QU = 100_000_000n` (enforced by `QKeep.h:451`).
- **Off-Chain Mode:** `OFFCHAIN_MIN_VAULT_DEPOSIT_QU = 0n`.
- **`computeSetupChecklistState` (`src/lib/qkeep/setup-checklist.ts:34-43`) compatibility:**
  ```ts
  export interface SetupChecklistInput {
    mode?: 'contract' | 'offchain' // defaults to 'contract'
    hasKeystore: boolean
    walletBalanceQu: bigint | null
    hasActiveVault: boolean
    kitDownloadedAndConfirmed: boolean
  }
  ```
  - When `mode === 'contract'` (or omitted): exact existing behavior (`walletBalanceQu >= 100_000_000n` required for Step 2 `'fund'`).
  - When `mode === 'offchain'`: Step 2 (`'fund'`) title becomes `"Fund your vault (any Qu amount)"`, marks `done` when `hasActiveVault || (walletBalanceQu !== null && walletBalanceQu > 0n)`, and does **not** block Step 3 (`"Anchor vault on-chain (0 Qu)"`) when `walletBalanceQu === 0n` (displays an amber reminder pill `"Vault anchored with 0 Qu — send Qu to your vault address anytime to protect funds"`).

### 9.3 Kit Format & 4×4 Cross-Mode Compatibility Matrix (Q5)

Because `HeirRecoveryKitV1` uses the **exact same 112-byte K12 preimage (`"QKEEP-HEIR-V1-01" || principalPk32 || beneficiaryPk32 || salt32`)** across both modes, `commitHash32` and `salt32` are cryptographically portable when upgrading an off-chain vault into the future mainnet `QKeep.h` smart contract!

| Kit Origin / Type | `vaultMode` Field | `heirSeed` Present? | `offchainClaim` Present? | Usable in **Off-Chain Claim**? | Usable in **Future Mainnet Contract Claim** (`SC #32+`)? |
|---|---|---|---|---|---|
| **1. Off-Chain Kit (`generate` / `paste-seed`)** | `'offchain'` | **Yes** (heir account seed) | **Yes** (wrapped vault key) | **YES (Full zero-wallet claim:** unwraps vault key to sweep QU, and gives heir `heirSeed` to spend received QU) | **YES!** If principal later migrates vault into `QKeep.createVault` reusing `(commitHash32, salt32)` from this kit, heir uses the **same untouched JSON file** (`heirSeed` signs `initiateClaim`/`finalizeClaim`; `offchainClaim` is ignored) |
| **2. Off-Chain Kit (`paste-address`)** | `'offchain'` | No (heir owns external wallet) | **Yes** (wrapped vault key) | **YES:** Unwraps vault key to sweep QU directly to `beneficiaryIdentity` (heir needs no seed during claim!) | **YES** (if migrated with same `commitHash32` + `salt32`; heir signs contract claim tx with their own wallet) |
| **3. Contract Kit (`generate` / `paste-seed`)** | `'contract'` or omitted | **Yes** | No | **NO** (`blockingReason`: lacks wrapped vault signing key; principal must export an off-chain kit) | **YES** (native contract flow) |
| **4. Contract Kit (`paste-address` / `chain-redownload`)** | `'contract'` or omitted | No | No | **NO** (lacks wrapped vault signing key) | **YES** (native contract flow) |

**Seamless Upgrade Path ("Off-Chain Today → Enforced Contract Tomorrow"):**
When `QKeep.h` launches on mainnet at `SC #32+`, a principal running an active off-chain vault clicks **"Upgrade to Enforced Contract Vault"** in `SettingsTab`:
1. Unlocks keystore + decrypts `qkeep.offchain.kitrecovery.v1.<identity>` (recovering existing `salt32` and `beneficiaryCommitHash32` — or prompts for a fresh kit if local recovery metadata is absent).
2. Broadcasts `submitCreateVaultTx` (`depositAmountQu = desiredLockQu`, **reusing the exact same `beneficiaryCommitHash32` and `salt32`**) + `submitOffchainCancelWithdrawTx` (`0 Qu` in-place off-chain deactivation) and switches `settings.vaultMode = 'contract'`.
3. **The physical `Heir_Recovery_Kit.json` already locked in the heir's safe deposit box remains 100% valid for the new contract vault without re-printing or re-delivering anything!**

### 9.4 `QKeepNetworkSettings` Migration Rules

`loadNetworkSettings` (`src/lib/rpc/client.ts:83-95`) migrates existing `qkeep.network.settings.v1` records in place:
- If `saved.vaultMode` is missing: infer `'offchain'` when `saved.preset === 'mainnet-offchain'`, else `'contract'`.
- If `saved.preset === 'mainnet'` and `saved.vaultMode === 'contract'` with `saved.contractIndex === 30`: display a non-blocking banner in `SettingsTab` noting *"Mainnet SC #30 is QTREAT; switch to Mainnet Off-Chain Mode until QKeep SC is voted in."*

---

## 10. UI Specification

All UI updates fit the existing `420×600px` dark-slate Tailwind v4 popup (`src/popup/*.tsx`).

### 10.1 Top Header Pill (`src/popup/App.tsx`)

- Replace hardcoded `SC #{settings.contractIndex}` badge (`App.tsx:135-137`) with mode-aware badge:
  - When `resolveVaultMode(settings) === 'offchain'`: emerald-tinted pill **`OFF-CHAIN`** (`bg-emerald-950/70 text-emerald-300 ring-1 ring-emerald-500/30`) + subtitle `Mainnet • Direct Custody` (or `Testnet • Off-Chain`).
  - When `resolveVaultMode(settings) === 'contract'`: existing **`SC #{settings.contractIndex}`** pill.
- `syncChainState` (`App.tsx:41-84`) delegates to `createVaultViewProvider(rpc, settings).getVaultView(meta.identity)` instead of calling `rpc.getVault` and `rpc.getProtocolStats` directly (eliminating failed `querySmartContract` calls on mainnet!).

### 10.2 Mode & Network Selector (`src/popup/SettingsTab.tsx`)

- Top preset grid expands from 2 buttons to **3 clear preset cards** + mode toggle for Custom/Testnet:
  1. **Mainnet Off-Chain (Live Today)** (`MAINNET_OFFCHAIN_PRESET`) — badge `RECOMMENDED`.
  2. **Local Testnet (:50420)** (`LOCAL_TESTNET_PRESET`, with sub-toggle `Contract SC #30` | `Off-Chain`).
  3. **Mainnet Contract (Dormant)** (`MAINNET_PRESET`, with tooltip *"Enforced smart-contract tier — use once QKeep SC #32+ is voted onto mainnet"*).
- When `resolveVaultMode(draft) === 'offchain'`:
  - **Hide** `QKeep Contract Index`, `Primary Relayer X25519 PubKey`, and the `Seed QKeep Execution / OC Reserve (QUtil #4)` card (`SettingsTab.tsx:180-258`).
  - **Show** `Archive Query API Base URL` (optional override, placeholder `Auto-derived from Primary RPC`) + a **"Force Cold-Start Chain Rescan"** diagnostic button + **"Upgrade to Enforced Contract Tier..."** collapsible card.

### 10.3 Principal Vault Dashboard (`src/popup/VaultDashboardTab.tsx` & `HeirWizard.tsx`)

1. **Setup Flow (Before First Anchor):**
   - `HeirWizard` adds an optional collapsible **"Protect Kit with Unlock Passphrase (Optional)"** input when `vaultMode === 'offchain'`, plus a concise trust-model callout: *"Off-chain kits carry wrapped vault claim authority. Store bearer kits in a safe/will, or set a Kit Passphrase delivered separately."*
   - Deposit amount input (`depositInputQu`) is **removed** from the off-chain Create/Anchor form (since funds stay right in `identity`'s own QU balance — no funds are locked away into a contract!). Primary CTA reads: **"Anchor Off-Chain Vault on Mainnet (0 Qu, Feeless)"**.
2. **Active Dashboard (`hasActiveVault`):**
   - Custody readout label changes from `"Locked Vault Custody"` to **`"Protected Vault Balance"`** (displaying `formatQu(walletBalanceQu ?? vault.balanceQu)`).
   - Provenance status strip beneath ring: `Anchored • Tick #34,150,220` (clickable `https://explorer.qubic.org/network/tx/{lastLivenessTxId}` link), or amber spinner `Pending Archive Confirmation (Target Tick #...)`, or rose banner `Last anchor tx missed target tick — click Send Heartbeat to retry`.
   - Quick-action bar (5 buttons):
     - **Fund** (opens `FundWizard` QR code — reminds user any QU sent to this address is automatically covered; no `deposit` tx required!).
     - **Pause** (`OP_EXTEND_GRACE`, `1–26` epochs vacation mode, `0 Qu`).
     - **Heir** (opens Beneficiary drawer offering: **(a)** *"Re-download Current Kit"* if `qkeep.offchain.kitrecovery.v1` exists, **(b)** *"Hard Rotate Heir & Vault Key (Recommended — revokes old kit)"* which generates/imports a new vault seed and sweeps balance, or **(c)** *"Soft Rotate Commitment on Same Address"* via `OP_UPDATE_BENEFICIARY`).
     - **Verify** (replaces manual `triggerNudge` button in off-chain mode — runs `forceFullRescan: true` and displays SchnorrQ verification summary).
     - **Close / Sweep** (`OP_CANCEL_WITHDRAW`: optional recipient address to sweep `100%` of QU out and mark vault `VETOED / RESET`).

### 10.4 Heir Claim Flow (`src/popup/HeirClaimTab.tsx` & Standalone `heir.html`)

- **Auto-Mode Detection:** Importing a kit inspects `kit.offchainClaim`:
  - Renders mode pill: **`OFF-CHAIN VAULT KIT`** (or **`CONTRACT VAULT KIT • SC #30`**).
  - Displays **4-row Verification Checklist**:
    1. `K12 Preimage`: `Valid (QKEEP-HEIR-V1-01)`
    2. `On-Chain Anchor & SchnorrQ Signatures`: `Verified (N signed events)`
    3. `Commitment Match`: `Matches Active Anchor (Tag #A1B2C3D4)`
    4. `Net Heir Payout (0% off-chain fee)`: `100% of balance` (`formatQu(grossQu)`)
- **Passphrase Prompt:** Shown only when `kit.offchainClaim.wrapMode === 'passphrase-argon2id'` (replaces the extension's own `keystore` passphrase prompt — **off-chain heir claims do NOT require the heir to even have an initialized QKeep extension keystore!** In `App.tsx`, expose a **"Claim an Inheritance (Heir Mode)"** link directly on `OnboardingView.tsx` so an heir installing the fresh extension can jump straight to `HeirClaimTab` without creating a dummy vault first!).
- **Two-Step Action Buttons:**
  - `1. Initiate Claim (0 Qu)` — enabled iff `canInitiateClaim`.
  - `2. Sweep Vault Balance` — enabled iff `canFinalizeClaim && !vetoDetected`.

### 10.5 Toolbar Badge & Notification Parity (`deadline.ts` & `background.ts`)

| State / Remaining Time | Badge Text | Badge Color | Desktop Notification | Contract vs. Off-Chain Difference |
|---|---|---|---|---|
| No keystore / `EMPTY` / `VETOED_RESET` / `CLAIMED` | `""` | `#64748b` (Slate) | None | Identical (`background.ts` switches from `rpc.getVault` to `createVaultViewProvider(rpc, settings).getVaultView`). |
| `ALIVE` (`> 14d`) | `"28d"` | `#10b981` (Emerald) | None | Identical (uses intra-epoch `remainingHoursOverride` when `initialTick` available). |
| `ALIVE` (`7d < rem <= 14d`) | `"11d"` | `#f59e0b` (Amber) | None | Identical. |
| `ALIVE` (`72h < rem <= 7d`) | `"6d"` | `#f59e0b` (Amber) | `warning-7d` | Identical. |
| `ALIVE` (`<= 72h`) | `"48h"` | `#e11d48` (Crimson) | `critical-72h` | Smoothly triggered on mainnet via intra-epoch tick progress (§2.3.2). |
| `NUDGING` (`currentEpoch >= graceEnd`) | `"NUDG"` | `#e11d48` (Crimson) | `nudging:<nonce>:1..3` | `nudgeCount` (`1→2→3`) derived deterministically from ticks/epochs (§2.3.3) rather than external OC `triggerNudge` txs. |
| `CLAIMABLE` (`OP_CLAIM_INITIATE` seen) | `"VETO"` | `#e11d48` (Crimson) | `claimable:<nonce>:<finEp>` | Identical UX; principalpopup adds secondary `"Emergency Sweep"` link alongside `"I'M ALIVE — VETO CLAIM NOW"`. |
| Unexpected balance drain while `ALIVE` | `"ALRT"` | `#e11d48` (Crimson) | `balance-drain:<nonce>` | **Off-chain addition in `background.ts`:** warns principal if `prevBalanceQu > 0n && liveBalanceQu === 0n` without `OP_CANCEL_WITHDRAW` (detects leaked bearer kit). |

---

## 11. Consolidated Open Questions & `[VERIFY]` Checklist

Every Qubic mainnet / infrastructure behavior that cannot be proven solely from local static source in this repository is tagged inline above and consolidated here with a concrete verification procedure and pre-designed fallback:

1. **`[VERIFY: #1 — Mainnet User-Destination Non-Zero inputType & Payload Admission]`** (Ref: §0.3, §3.2)
   - **What to check:** Confirm against `qubic/core` (`src/qubic.cpp` `processTransaction` / transaction pool validation) and a 1-tx live mainnet smoke test (`https://rpc.qubic.org/live/v1/broadcast-transaction`) that a `0 Qu` self-transfer (`source == destination == non-zero user identity`) with `inputType = 20811` (`0x514B`) and `inputSize = 64` lands in a tick and appears in `POST https://rpc.qubic.org/query/v1/getTransactionsForIdentity` with all 64 `inputData` bytes intact.
   - **Fallback if rejected:** If `qubic/core` requires `inputType == 0` on non-contract user destinations, set `QKEEP_OFFCHAIN_INPUT_TYPE = 0` (the 4-byte `"QKP1"` magic at payload offset `0..3` still uniquely identifies QKeep payloads). If `amount == 0` with payload is rejected on user destinations, use `amount = 1n` on self-transfer (`net balance change === 0 Qu`, still feeless, requires `>= 1 Qu` dust balance).

2. **`[VERIFY: #2 — Archive V2 Compound Filter Semantics on getTransactionsForIdentity]`** (Ref: §4.2)
   - **What to check:** Verify on live `POST https://rpc.qubic.org/query/v1/getTransactionsForIdentity` that passing `filters: { source: "<ID>", inputType: "20811" }` together with `ranges: { tickNumber: { gte: "<MIN>" } }` applies boolean `AND` filtering and returns results ordered descending by `tickNumber`.
   - **Fallback if unsupported:** `QKeepRpcClient.getTransactionsForIdentity` catches HTTP `400` or unexpected empty filter behavior, retries with `{ identity, ranges }` only, and applies `source` + `inputType` filtering client-side.

3. **`[VERIFY: #3 — Bob qubic_getTransfers & Spectrum latestOutgoingTransferTick on 0-QU Self-Transfers]`** (Ref: §2.4, §4.1, §4.2)
   - **What to check:** On local AIO testnet (`http://127.0.0.1:50420/qubic`), test whether `qubic_getTransfers([identity])` and `qubic_getBalance` (`latestOutgoingTransferTick`) index a `0-QU` self-transfer, or whether `core-bob` only indexes `QU_TRANSFER` (`logType = 0`) events where `amount > 0`.
   - **Fallback if `core-bob` skips `0-QU` transfers:** On Bob JSON-RPC endpoints (or if `vaultBalanceQu >= 1n` universally), either send `amount = 1n` self-transfers when `balanceQu >= 1n` (zero net cost, guarantees `moneyFlew: true` and `QU_TRANSFER` log emission!) or query `qubic_getTickByNumber` + `qubic_getTransactionByHash` on devnet.

4. **`[VERIFY: #4 — https://api.qubic.org Route Parity & CORS Headers]`** (Ref: §0.3, §1.2, §4.1)
   - **What to check:** Test `GET https://api.qubic.org/query/v1/getLastProcessedTick` and `GET https://api.qubic.org/live/v1/tick-info` to verify whether `api.qubic.org` serves the exact `/query/v1/*` and `/live/v1/*` path prefixes or root `/v1/*` paths.
   - **Fallback:** Adjust fallback URL normalization in `normalizeUrlList` (`src/lib/rpc/client.ts:107`) or keep `fallbackRpcUrls: []` on `MAINNET_OFFCHAIN_PRESET` until verified.

5. **`[VERIFY: #5 — Public Bob Instance https://bobnet.qubic.li/qubic SLA & CORS]`** (Ref: §0.3, §4.1)
   - **What to check:** Verify uptime, rate limits, and `Access-Control-Allow-Origin` headers on `https://bobnet.qubic.li/qubic` (referenced in `ref/Qubic.Net/src/Qubic.Services/Networks/NetworkPresets.cs:20`) before listing it as a built-in public fallback in a browser extension.
   - **Fallback:** Leave `bobnet.qubic.li` out of default `MAINNET_OFFCHAIN_PRESET` (avoid leaking user vault IPs/queries to third-party community operators by default, matching `ref/Qubic.NET.Wallet`'s egress-hygiene principle) and document it strictly as an opt-in custom fallback.

6. **`[VERIFY: #6 — Standalone Heir HTML Browser CORS on https://rpc.qubic.org]`** (Ref: §5.1, §10.4)
   - **What to check:** Open the built standalone `QKeep_Heir_Claim_Tool.html` from `file://` (`Origin: null`) and from an `https://` static origin in Safari/Firefox/Chrome, and verify `https://rpc.qubic.org/query/v1/*` and `/live/v1/*` respond with `Access-Control-Allow-Origin: *` on `OPTIONS` preflight (`Content-Type: application/json`).
   - **Fallback if `Origin: null` is blocked on `file://`:** Host `QKeep_Heir_Claim_Tool.html` on an official static `https://` GitHub Pages / IPFS mirror AND include a 1-line `npx serve` / `python3 -m http.server` local instruction + MV3 extension fallback.

7. **`[VERIFY: #7 — Archive V2 Long-Horizon Retention Policy (>1–5 Years) for Non-Zero inputType User Self-Transfers]`** (Ref: §3.2, §4.1)
   - **What to check:** Confirm with Qubic Archive V2 documentation / maintainers that ONLY `(destination == ZERO_ADDRESS, inputType == 6, amount == 0)` is subject to 21-day ephemeral pruning, and that user self-transfers (`destination == source != ZERO_ADDRESS`, `inputType = 20811`, `amount = 0`) are retained permanently across multi-year epoch archives.
   - **Fallback:** Since active vaults broadcast a fresh `64B` self-contained `OP_HEARTBEAT` every `graceEpochs` (default every `4` epochs ≈ 28 days, max `52` epochs ≈ 1 year) carrying **all** commitment and timer parameters, even a rolling multi-month archive window always contains the latest self-contained anchor!

8. **`[VERIFY: #8 — Claim Fee Policy Confirmation (Product Decision Q6)]`** (Ref: §0.3, §5.1)
   - **What to check:** Confirm product sign-off on `0 bps` (`0 Qu`) off-chain claim fee (recommended in §5.1) vs. an optional protocol treasury/burn output.
   - **Current spec default:** `0 bps` (`100%` single-transaction atomic sweep to `beneficiaryIdentity`).
