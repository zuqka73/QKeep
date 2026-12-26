import {
  addressToPublicKey32,
  buildAndSignQubicTransaction,
  publicKey32ToIdentity,
} from '../crypto/qubic-keys'
import { bytesToHex } from '../encoding'
import { extensionStorage, type KeyValueStorage } from '../keystore/storage'
import { withUnlockedSeedOrSession } from '../keystore/vault-keystore'
import { broadcastWithMaxTickRetry } from './maxtick-retry'
import { type QKeepNetworkSettings, type QKeepRpcClient } from '../rpc/client'
import {
  encodeOffchainCancelWithdrawAnchor,
  encodeOffchainExtendGraceAnchor,
  encodeOffchainHeartbeatAnchor,
  encodeOffchainUpdateBeneficiaryAnchor,
} from './offchain-anchor'
import { OffchainAnchorFlags, QKEEP_OFFCHAIN_INPUT_TYPE } from './offchain-types'
import { type SubmittedQKeepTx } from './transactions'
import { recordPendingOffchainTx } from './vault-provider'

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

function isLocalhostEndpoint(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url.trim())
}

export async function resolveOffchainTargetTick(
  rpc: QKeepRpcClient,
  settings: QKeepNetworkSettings,
  explicitTick?: number,
): Promise<{ targetTick: number; currentEpoch: number }> {
  const snap = await rpc.getTickSnapshot()
  if (explicitTick !== undefined) {
    return { targetTick: explicitTick, currentEpoch: snap.epoch }
  }
  const maxOffset = isLocalhostEndpoint(settings.primaryRpcUrl) ? 25 : 60
  const offset = Math.max(2, Math.min(maxOffset, settings.tickOffset || 10))
  return {
    targetTick: snap.tick + offset,
    currentEpoch: snap.epoch,
  }
}

async function signBroadcastAndTrackOffchainTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  procedureName: string
  destinationPublicKey32?: Uint8Array
  amountQu: bigint
  targetTick: number
  currentEpoch: number
  inputBytes: Uint8Array
  /** MINOR-3: caller pinned an explicit tick → no auto-rebuild on max-tick rejection. */
  explicitTickPinned?: boolean
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  const store = params.storage ?? extensionStorage

  // v0.1.5: nodes reject a tx whose target tick <= their head with
  // "Target tick: X ... should be greater than max tick: Y". The endpoint
  // fallback loop retries OTHER endpoints with the SAME stale tx, so all of
  // them reject it and the heartbeat dies. The shared helper re-resolves a
  // fresh tick (anchored above the node's reported max), re-signs locally
  // (cheap — seed session cached after attempt 0), and retries.
  const { signed, receipt, finalTargetTick, finalEpoch } = await broadcastWithMaxTickRetry({
    rpc: params.rpc,
    settings: params.settings,
    initialTargetTick: params.targetTick,
    initialEpoch: params.currentEpoch,
    skipRetry: params.explicitTickPinned === true,
    signAt: (tick) =>
      withUnlockedSeedOrSession(
        params.passphrase,
        (seedInput, meta) => {
          const selfPk32 = addressToPublicKey32(meta.identity)
          return buildAndSignQubicTransaction({
            seedInput,
            destinationPublicKey32: params.destinationPublicKey32 ?? selfPk32,
            amount: params.amountQu,
            tick,
            inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
            inputBytes: params.inputBytes,
          })
        },
        store,
      ),
  })

  const destinationIdentity = params.destinationPublicKey32
    ? publicKey32ToIdentity(params.destinationPublicKey32)
    : signed.sourceIdentity

  await recordPendingOffchainTx(
    {
      txId: signed.txId,
      sourceIdentity: signed.sourceIdentity,
      destinationIdentity,
      amountQuString: params.amountQu.toString(),
      targetTick: finalTargetTick,
      signedAtEpoch: finalEpoch,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytesHex: bytesToHex(params.inputBytes, false),
      createdAt: new Date().toISOString(),
    },
    store,
  )

  return {
    signed,
    receipt,
    procedureName: params.procedureName,
  }
}

/**
 * Anchors a new off-chain vault (first heartbeat) OR refreshes/vetoes an existing off-chain vault.
 * Signs a 0-QU self-transfer (`source = dest = vaultIdentity`, `inputType = 0x514B`, 64B payload).
 */
export async function submitOffchainHeartbeatTx(
  params: SubmitOffchainCreateOrHeartbeatParams,
): Promise<SubmittedQKeepTx> {
  const { targetTick, currentEpoch } = await resolveOffchainTargetTick(
    params.rpc,
    params.settings,
    params.explicitTick,
  )
  const flags = params.hasKitPassphrase
    ? OffchainAnchorFlags.HAS_KIT_PASSPHRASE
    : OffchainAnchorFlags.NONE

  const inputBytes = encodeOffchainHeartbeatAnchor({
    beneficiaryCommitHash32: params.beneficiaryCommitHash32,
    kitCheckTag4: params.kitCheckTag4,
    vaultNonce: params.vaultNonce,
    graceEpochs: params.graceEpochs,
    nudgeEpochs: params.nudgeEpochs,
    challengeEpochs: params.challengeEpochs,
    flags,
    anchorEpochHint: currentEpoch,
  })

  return signBroadcastAndTrackOffchainTx({
    passphrase: params.passphrase,
    rpc: params.rpc,
    settings: params.settings,
    procedureName: 'offchain.heartbeat',
    amountQu: 0n,
    explicitTickPinned: params.explicitTick !== undefined,
    targetTick,
    currentEpoch,
    inputBytes,
    storage: params.storage,
  })
}

/**
 * Vacation mode: 0-QU self-transfer with `OP_EXTEND_GRACE` (`extraEpochs = 1..26`).
 */
export async function submitOffchainExtendGraceTx(
  params: SubmitOffchainCreateOrHeartbeatParams & { extraEpochs: number },
): Promise<SubmittedQKeepTx> {
  const { targetTick, currentEpoch } = await resolveOffchainTargetTick(
    params.rpc,
    params.settings,
    params.explicitTick,
  )
  const flags = params.hasKitPassphrase
    ? OffchainAnchorFlags.HAS_KIT_PASSPHRASE
    : OffchainAnchorFlags.NONE

  const inputBytes = encodeOffchainExtendGraceAnchor({
    beneficiaryCommitHash32: params.beneficiaryCommitHash32,
    kitCheckTag4: params.kitCheckTag4,
    vaultNonce: params.vaultNonce,
    graceEpochs: params.graceEpochs,
    nudgeEpochs: params.nudgeEpochs,
    challengeEpochs: params.challengeEpochs,
    extraGraceEpochs: params.extraEpochs,
    flags,
    anchorEpochHint: currentEpoch,
  })

  return signBroadcastAndTrackOffchainTx({
    passphrase: params.passphrase,
    rpc: params.rpc,
    settings: params.settings,
    procedureName: 'offchain.extendGrace',
    amountQu: 0n,
    explicitTickPinned: params.explicitTick !== undefined,
    targetTick,
    currentEpoch,
    inputBytes,
    storage: params.storage,
  })
}

/**
 * Schedules delayed beneficiary commitment activation (`txEpoch + max(1, floor(graceEpochs / 2))`).
 */
export async function submitOffchainUpdateBeneficiaryTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  newBeneficiaryCommitHash32: Uint8Array
  newKitCheckTag4: Uint8Array
  vaultNonce: bigint
  hasKitPassphrase?: boolean
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  const { targetTick, currentEpoch } = await resolveOffchainTargetTick(
    params.rpc,
    params.settings,
    params.explicitTick,
  )
  const flags = params.hasKitPassphrase
    ? OffchainAnchorFlags.HAS_KIT_PASSPHRASE
    : OffchainAnchorFlags.NONE

  const inputBytes = encodeOffchainUpdateBeneficiaryAnchor({
    newBeneficiaryCommitHash32: params.newBeneficiaryCommitHash32,
    newKitCheckTag4: params.newKitCheckTag4,
    vaultNonce: params.vaultNonce,
    flags,
    anchorEpochHint: currentEpoch,
  })

  return signBroadcastAndTrackOffchainTx({
    passphrase: params.passphrase,
    rpc: params.rpc,
    settings: params.settings,
    procedureName: 'offchain.updateBeneficiary',
    amountQu: 0n,
    explicitTickPinned: params.explicitTick !== undefined,
    targetTick,
    currentEpoch,
    inputBytes,
    storage: params.storage,
  })
}

/**
 * Deactivates the off-chain vault (`OP_CANCEL_WITHDRAW` -> `STATE_VETOED_RESET`).
 * Optionally sweeps `withdrawAmountQu` atomically to `withdrawToIdentity`.
 */
export async function submitOffchainCancelWithdrawTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  vaultNonce: bigint
  withdrawToIdentity?: string
  withdrawAmountQu?: bigint
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  const amountQu = params.withdrawAmountQu ?? 0n
  if (amountQu < 0n) {
    throw new RangeError('withdrawAmountQu cannot be negative')
  }
  const destId = params.withdrawToIdentity?.trim()
  if (amountQu > 0n && !destId) {
    throw new Error('withdrawToIdentity is required when withdrawAmountQu > 0')
  }
  const destPk32 = destId ? addressToPublicKey32(destId) : undefined

  const { targetTick, currentEpoch } = await resolveOffchainTargetTick(
    params.rpc,
    params.settings,
    params.explicitTick,
  )

  const inputBytes = encodeOffchainCancelWithdrawAnchor({
    vaultNonce: params.vaultNonce,
    anchorEpochHint: currentEpoch,
  })

  return signBroadcastAndTrackOffchainTx({
    passphrase: params.passphrase,
    rpc: params.rpc,
    settings: params.settings,
    procedureName: 'offchain.cancelAndWithdraw',
    destinationPublicKey32: destPk32,
    explicitTickPinned: params.explicitTick !== undefined,
    amountQu,
    targetTick,
    currentEpoch,
    inputBytes,
    storage: params.storage,
  })
}
