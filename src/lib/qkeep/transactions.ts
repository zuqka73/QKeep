import {
  encodeContactFieldsTo208,
  type ContactNotificationInput,
} from '../crypto/contact-seal'
import {
  addressToPublicKey32,
  buildAndSignQubicTransaction,
  contractIndexToPublicKey32,
  isValidQubicAddress,
  type SignedQubicTxResult,
} from '../crypto/qubic-keys'
import { type KeyValueStorage } from '../keystore/storage'
import { withUnlockedSeedOrSession } from '../keystore/vault-keystore'
import { type BroadcastReceipt, QKeepRpcClient, type QKeepNetworkSettings } from '../rpc/client'
import {
  encodeCancelAndWithdrawInput,
  encodeCreateVaultInput,
  encodeDepositInput,
  encodeExtendGraceInput,
  encodeFinalizeClaimInput,
  encodeHeartbeatInput,
  encodeInitiateClaimInput,
  encodeQUtilBurnForContractInput,
  encodeTriggerNudgeInput,
  encodeUpdateBeneficiaryInput,
} from './codec'
import {
  MIN_VAULT_DEPOSIT_QU,
  QKeepProcedureId,
  QUTIL_CONTRACT_INDEX,
  QUTIL_PROC_BURN_FOR_CONTRACT,
} from './constants'

export interface SubmittedQKeepTx {
  signed: SignedQubicTxResult
  receipt: BroadcastReceipt
  procedureName: string
}

async function resolveTargetTick(
  rpc: QKeepRpcClient,
  settings: QKeepNetworkSettings,
  explicitTick?: number,
): Promise<number> {
  if (explicitTick !== undefined) return explicitTick
  const snap = await rpc.getTickSnapshot()
  const offset = Math.max(2, Math.min(60, settings.tickOffset || 5))
  return snap.tick + offset
}

async function signAndBroadcastProcedure(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  procedureName: string
  destinationContractIndex?: number
  inputType: number
  inputBytes: Uint8Array
  amountQu: bigint
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  const targetTick = await resolveTargetTick(params.rpc, params.settings, params.explicitTick)
  const destPk32 = contractIndexToPublicKey32(
    params.destinationContractIndex ?? params.settings.contractIndex,
  )

  const signed = await withUnlockedSeedOrSession(
    params.passphrase,
    (seedInput) =>
      buildAndSignQubicTransaction({
        seedInput,
        destinationPublicKey32: destPk32,
        amount: params.amountQu,
        tick: targetTick,
        inputType: params.inputType,
        inputBytes: params.inputBytes,
      }),
    params.storage,
  )

  const receipt = await params.rpc.broadcastTransaction(signed.signedTx)
  return {
    signed,
    receipt,
    procedureName: params.procedureName,
  }
}

export async function submitHeartbeatTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'heartbeat',
    inputType: QKeepProcedureId.heartbeat,
    inputBytes: encodeHeartbeatInput(),
    amountQu: 0n,
  })
}

export async function submitCreateVaultTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  depositAmountQu: bigint
  beneficiaryCommitHash32: Uint8Array
  salt32: Uint8Array
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  contacts?: ContactNotificationInput
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  if (params.depositAmountQu < MIN_VAULT_DEPOSIT_QU) {
    throw new RangeError(`Initial vault deposit must be >= ${MIN_VAULT_DEPOSIT_QU} Qu`)
  }

  const primarySlot = encodeContactFieldsTo208(
    params.contacts ?? {},
    params.settings.primaryRelayerPubKeyHex,
  )
  const backupSlot = encodeContactFieldsTo208(
    params.contacts ?? {},
    params.settings.backupRelayerPubKeyHex,
  )

  const inputBytes = encodeCreateVaultInput({
    beneficiaryCommitHash32: params.beneficiaryCommitHash32,
    salt32: params.salt32,
    graceEpochs: params.graceEpochs,
    nudgeEpochs: params.nudgeEpochs,
    challengeEpochs: params.challengeEpochs,
    notifyFlags: primarySlot.notifyFlags | backupSlot.notifyFlags,
    primaryCipherLen: primarySlot.cipherLen,
    backupCipherLen: backupSlot.cipherLen,
    relayerKeyEpoch:
      primarySlot.cipherLen > 0 || backupSlot.cipherLen > 0
        ? params.settings.relayerKeyEpoch
        : 0,
    primaryEncryptedContact208: primarySlot.bytes208,
    backupEncryptedContact208: backupSlot.bytes208,
  })

  return signAndBroadcastProcedure({
    passphrase: params.passphrase,
    rpc: params.rpc,
    settings: params.settings,
    procedureName: 'createVault',
    inputType: QKeepProcedureId.createVault,
    inputBytes,
    amountQu: params.depositAmountQu,
    explicitTick: params.explicitTick,
    storage: params.storage,
  })
}

export async function submitDepositTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  depositAmountQu: bigint
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  if (params.depositAmountQu <= 0n) {
    throw new RangeError('Deposit amount must be > 0 Qu')
  }
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'deposit',
    inputType: QKeepProcedureId.deposit,
    inputBytes: encodeDepositInput(),
    amountQu: params.depositAmountQu,
  })
}

/**
 * Plain principal -> arbitrary-address transfer. Used to top up a fresh heir
 * address with a small balance: the inclusion rule requires source balance > 0
 * for any 0-Qu tx the heir address itself later broadcasts. (The claim-initiate
 * is signed by the vault key and does not need this.)
 */
export async function submitHeirFundingTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  destinationIdentity: string
  amountQu: bigint
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  if (params.amountQu <= 0n) {
    throw new RangeError('Funding amount must be > 0 Qu')
  }
  if (!isValidQubicAddress(params.destinationIdentity)) {
    throw new RangeError('Invalid heir address')
  }
  const targetTick = await resolveTargetTick(params.rpc, params.settings, params.explicitTick)
  const signed = await withUnlockedSeedOrSession(
    params.passphrase,
    (seedInput) =>
      buildAndSignQubicTransaction({
        seedInput,
        destinationPublicKey32: addressToPublicKey32(params.destinationIdentity),
        amount: params.amountQu,
        tick: targetTick,
        inputType: 0,
        inputBytes: new Uint8Array(0),
      }),
    params.storage,
  )
  const receipt = await params.rpc.broadcastTransaction(signed.signedTx)
  return { signed, receipt, procedureName: 'heirFunding' }
}

export async function submitExtendGraceTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  extraEpochs: number
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'extendGrace',
    inputType: QKeepProcedureId.extendGrace,
    inputBytes: encodeExtendGraceInput(params.extraEpochs),
    amountQu: 0n,
  })
}

export async function submitUpdateBeneficiaryTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  newBeneficiaryCommitHash32: Uint8Array
  newSalt32: Uint8Array
  updateContactBlobs?: boolean
  contacts?: ContactNotificationInput
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  const updateBlobs = Boolean(params.updateContactBlobs)
  const primarySlot = updateBlobs
    ? encodeContactFieldsTo208(params.contacts ?? {}, params.settings.primaryRelayerPubKeyHex)
    : { bytes208: new Uint8Array(208), cipherLen: 0, notifyFlags: 0 }
  const backupSlot = updateBlobs
    ? encodeContactFieldsTo208(params.contacts ?? {}, params.settings.backupRelayerPubKeyHex)
    : { bytes208: new Uint8Array(208), cipherLen: 0, notifyFlags: 0 }

  const inputBytes = encodeUpdateBeneficiaryInput({
    newBeneficiaryCommitHash32: params.newBeneficiaryCommitHash32,
    newSalt32: params.newSalt32,
    updateContactBlobs: updateBlobs,
    notifyFlags: primarySlot.notifyFlags | backupSlot.notifyFlags,
    primaryCipherLen: primarySlot.cipherLen,
    backupCipherLen: backupSlot.cipherLen,
    relayerKeyEpoch:
      primarySlot.cipherLen > 0 || backupSlot.cipherLen > 0
        ? params.settings.relayerKeyEpoch
        : 0,
    primaryEncryptedContact208: primarySlot.bytes208,
    backupEncryptedContact208: backupSlot.bytes208,
  })

  return signAndBroadcastProcedure({
    passphrase: params.passphrase,
    rpc: params.rpc,
    settings: params.settings,
    procedureName: 'updateBeneficiary',
    inputType: QKeepProcedureId.updateBeneficiary,
    inputBytes,
    amountQu: 0n,
    explicitTick: params.explicitTick,
    storage: params.storage,
  })
}

export async function submitTriggerNudgeTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  principalIdentity: string
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  const principalPk32 = addressToPublicKey32(params.principalIdentity)
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'triggerNudge',
    inputType: QKeepProcedureId.triggerNudge,
    inputBytes: encodeTriggerNudgeInput(principalPk32),
    amountQu: 0n,
  })
}

export async function submitInitiateClaimTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  principalPublicKey32: Uint8Array
  beneficiaryPublicKey32: Uint8Array
  salt32: Uint8Array
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'initiateClaim',
    inputType: QKeepProcedureId.initiateClaim,
    inputBytes: encodeInitiateClaimInput({
      principalPublicKey32: params.principalPublicKey32,
      beneficiaryPublicKey32: params.beneficiaryPublicKey32,
      salt32: params.salt32,
    }),
    amountQu: 0n,
  })
}

export async function submitFinalizeClaimTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  principalPublicKey32: Uint8Array
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'finalizeClaim',
    inputType: QKeepProcedureId.finalizeClaim,
    inputBytes: encodeFinalizeClaimInput(params.principalPublicKey32),
    amountQu: 0n,
  })
}

export async function submitCancelAndWithdrawTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'cancelAndWithdraw',
    inputType: QKeepProcedureId.cancelAndWithdraw,
    inputBytes: encodeCancelAndWithdrawInput(),
    amountQu: 0n,
  })
}

/**
 * Funds QKeep's contract execution & OC fee reserve via `QUtil.BurnQubicForContract`
 * (`contractIndex = 4`, `inputType = 8`), matching `scripts/e2e-onchain.mjs`.
 */
export async function submitBurnForQKeepReserveTx(params: {
  passphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  burnAmountQu: bigint
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  if (params.burnAmountQu <= 0n) {
    throw new RangeError('Burn amount must be > 0 Qu')
  }
  return signAndBroadcastProcedure({
    ...params,
    procedureName: 'QUtil.BurnQubicForContract',
    destinationContractIndex: QUTIL_CONTRACT_INDEX,
    inputType: QUTIL_PROC_BURN_FOR_CONTRACT,
    inputBytes: encodeQUtilBurnForContractInput(params.settings.contractIndex),
    amountQu: params.burnAmountQu,
  })
}
