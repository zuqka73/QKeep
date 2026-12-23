import { type DecodedVaultView } from './codec'

export type QKeepVaultMode = 'contract' | 'offchain'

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

// ---------------------------------------------------------------------------
// Storage schemas & key prefixes (OFFCHAIN_SPEC.md §7.2)
// ---------------------------------------------------------------------------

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
  watermarkTick: number
  watermarkEpochInitialTick: number
  watermarkEpoch: number
  confirmedEvents: SerializedVerifiedOffchainEvent[]
  droppedPendingTxIds: string[]
  updatedAt: string
}

export interface CachedTickIntervalsRecordV1 {
  schemaVersion: 1
  rpcOrigin: string
  highestEpoch: number
  intervals: ProcessedTickInterval[]
  fetchedAt: string
}

export interface EncryptedLocalKitRecoveryV1 {
  schemaVersion: 1
  identity: string
  kitCheckTagHex: string
  ivB64: string
  cipherB64: string
  updatedAt: string
}
