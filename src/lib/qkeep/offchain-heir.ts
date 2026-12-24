import { argon2idAsync } from '@noble/hashes/argon2'
import { computeHeirCommitHash, k12Hash } from '../crypto/k12'
import {
  addressToPublicKey32,
  buildAndSignQubicTransaction,
  deriveAccountFromSeedInput,
  parseAndValidateSeedInput,
  type SeedKind,
  withDerivedSubSeed,
} from '../crypto/qubic-keys'
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  concatBytes,
  hexToBytes,
  utf8ToBytes,
  zeroize,
} from '../encoding'
import { extensionStorage, type KeyValueStorage } from '../keystore/storage'
import {
  type Argon2idKdfParams,
  DEFAULT_ARGON2ID_PARAMS,
  toArrayBuffer,
  withUnlockedSeedOrSession,
} from '../keystore/vault-keystore'
import { type QKeepNetworkSettings, type QKeepRpcClient } from '../rpc/client'
import { VaultState, formatEpochsAsDuration } from './constants'
import {
  computeKitCheckTag4,
  encodeOffchainClaimFinalizeAnchor,
  encodeOffchainClaimInitiateAnchor,
} from './offchain-anchor'
import { resolveOffchainTargetTick } from './offchain-transactions'
import {
  type EncryptedLocalKitRecoveryV1,
  OFFCHAIN_KIT_RECOVERY_KEY_PREFIX,
  QKEEP_OFFCHAIN_INPUT_TYPE,
  type VaultView,
} from './offchain-types'
import {
  buildHeirRecoveryKit,
  type HeirRecoveryKitV1,
  type OffchainKitClaimMaterialV1,
  parseAndVerifyHeirRecoveryKit,
} from './recovery-kit'
import { type SubmittedQKeepTx } from './transactions'
import { OffchainVaultViewProvider, recordPendingOffchainTx } from './vault-provider'

const LOCAL_KITMETA_DOMAIN_BYTES = utf8ToBytes('QKEEP-LOCAL-KITMETA-V1')
const MAX_FINALIZE_ARCHIVE_LAG_TICKS = 60

interface WrappedVaultSecretPayload {
  seed: string
  seedKind: SeedKind
}

interface LocalKitRecoverySecretPayload {
  saltHex: string
  beneficiaryIdentity: string
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  hasKitPassphrase: boolean
  /** The heir account's own seed ('generate'/'paste-seed' modes). Without it a rebuilt
   *  kit could initiate+sweep to an address nobody holds the key for — fund burn.
   *  Stored inside the AES-GCM-sealed payload, same protection as the salt. */
  heirSeed?: string
}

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

/**
 * Wraps the vault signing seed with WebCrypto `AES-256-GCM` (`AAD = commitHash32`)
 * under either a random 256-bit off-chain key (`kit-aes-gcm`) or an optional Argon2id
 * Kit Unlock Passphrase (`passphrase-argon2id`).
 */
export async function buildOffchainClaimMaterial(params: {
  vaultSeedInput: string
  commitHash32: Uint8Array
  salt32: Uint8Array
  kitPassphrase?: string
  argon2Params?: Argon2idKdfParams
}): Promise<OffchainKitClaimMaterialV1> {
  if (params.commitHash32.byteLength !== 32) {
    throw new RangeError('commitHash32 must be 32 bytes')
  }
  if (params.salt32.byteLength !== 32) {
    throw new RangeError('salt32 must be 32 bytes')
  }

  const validated = parseAndValidateSeedInput(params.vaultSeedInput)
  const kitCheckTag4 = computeKitCheckTag4(params.commitHash32, params.salt32)
  const kitCheckTagHex = bytesToHex(kitCheckTag4, true)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintextBytes = utf8ToBytes(
    JSON.stringify({
      seed: validated.normalized,
      seedKind: validated.kind,
    } satisfies WrappedVaultSecretPayload),
  )

  const trimmedPass = params.kitPassphrase?.trim() ?? ''

  try {
    if (trimmedPass.length > 0) {
      if (trimmedPass.length < 8) {
        throw new Error('Kit Unlock Passphrase must be at least 8 characters')
      }
      const argon2Params = params.argon2Params ?? DEFAULT_ARGON2ID_PARAMS
      const kdfSalt = crypto.getRandomValues(new Uint8Array(32))
      const passBytes = utf8ToBytes(trimmedPass)
      let rawKey: Uint8Array | null = null
      try {
        rawKey = await argon2idAsync(passBytes, kdfSalt, {
          m: argon2Params.memoryKiB,
          t: argon2Params.timeCost,
          p: argon2Params.parallelism,
          dkLen: 32,
        })
        const aesKey = await crypto.subtle.importKey(
          'raw',
          toArrayBuffer(rawKey),
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt'],
        )
        const cipherBuf = await crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: toArrayBuffer(iv),
            additionalData: toArrayBuffer(params.commitHash32),
            tagLength: 128,
          },
          aesKey,
          toArrayBuffer(plaintextBytes),
        )
        return {
          version: 1,
          wrapMode: 'passphrase-argon2id',
          argon2Params,
          kdfSaltB64: bytesToBase64(kdfSalt),
          ivB64: bytesToBase64(iv),
          cipherB64: bytesToBase64(new Uint8Array(cipherBuf)),
          kitCheckTagHex,
        }
      } finally {
        zeroize(passBytes, rawKey)
      }
    }

    const wrapKey = crypto.getRandomValues(new Uint8Array(32))
    const wrapKeyHex = bytesToHex(wrapKey, false)
    try {
      const aesKey = await crypto.subtle.importKey(
        'raw',
        toArrayBuffer(wrapKey),
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt'],
      )
      const cipherBuf = await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(iv),
          additionalData: toArrayBuffer(params.commitHash32),
          tagLength: 128,
        },
        aesKey,
        toArrayBuffer(plaintextBytes),
      )
      return {
        version: 1,
        wrapMode: 'kit-aes-gcm',
        wrapKeyHex,
        ivB64: bytesToBase64(iv),
        cipherB64: bytesToBase64(new Uint8Array(cipherBuf)),
        kitCheckTagHex,
      }
    } finally {
      zeroize(wrapKey)
    }
  } finally {
    zeroize(plaintextBytes)
  }
}

/**
 * Unwraps the vault signing seed strictly in memory, verifies derived identity === `kit.principalIdentity`,
 * invokes `fn(vaultSeedInput)`, and zeroizes all decrypted buffers in `finally`.
 */
export async function withUnwrappedOffchainKitSeed<T>(
  kit: HeirRecoveryKitV1,
  kitPassphrase: string | undefined,
  fn: (vaultSeedInput: string) => Promise<T> | T,
): Promise<T> {
  const claim = kit.offchainClaim
  if (!claim) {
    throw new Error(
      `Kit has no signing key (created for Smart Contract custody mode #${kit.contractIndex}).`,
    )
  }

  const principalPk32 = addressToPublicKey32(kit.principalIdentity)
  const beneficiaryPk32 = addressToPublicKey32(kit.beneficiaryIdentity)
  const salt32 = hexToBytes(kit.saltHex)
  const commitHash32 = computeHeirCommitHash(principalPk32, beneficiaryPk32, salt32)
  const computedHex = bytesToHex(commitHash32, true)
  if (computedHex !== kit.commitHashHex.trim().toUpperCase()) {
    throw new Error('Recovery Kit commitHashHex does not match K12 preimage')
  }

  const iv = base64ToBytes(claim.ivB64)
  const cipher = base64ToBytes(claim.cipherB64)

  let rawKey: Uint8Array | null = null
  let plainBytes: Uint8Array | null = null
  try {
    if (claim.wrapMode === 'kit-aes-gcm') {
      if (!claim.wrapKeyHex) {
        throw new Error('Malformed offchainClaim: missing wrapKeyHex')
      }
      rawKey = hexToBytes(claim.wrapKeyHex)
    } else {
      const pass = kitPassphrase?.trim() ?? ''
      if (!pass) {
        throw new Error('Enter the Kit Unlock Passphrase required by this recovery kit.')
      }
      if (!claim.kdfSaltB64 || !claim.argon2Params) {
        throw new Error('Malformed offchainClaim: missing Argon2id parameters')
      }
      const passBytes = utf8ToBytes(pass)
      try {
        rawKey = await argon2idAsync(passBytes, base64ToBytes(claim.kdfSaltB64), {
          m: claim.argon2Params.memoryKiB,
          t: claim.argon2Params.timeCost,
          p: claim.argon2Params.parallelism,
          dkLen: 32,
        })
      } finally {
        zeroize(passBytes)
      }
    }

    const aesKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(rawKey),
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    )

    let plainBuf: ArrayBuffer
    try {
      plainBuf = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(iv),
          additionalData: toArrayBuffer(commitHash32),
          tagLength: 128,
        },
        aesKey,
        toArrayBuffer(cipher),
      )
    } catch {
      throw new Error(
        claim.wrapMode === 'passphrase-argon2id'
          ? 'Incorrect Kit Unlock Passphrase or tampered recovery kit.'
          : 'Failed to authenticate and unwrap recovery kit key.',
      )
    }

    plainBytes = new Uint8Array(plainBuf)
    const parsed = JSON.parse(bytesToUtf8(plainBytes)) as WrappedVaultSecretPayload
    const validated = parseAndValidateSeedInput(parsed.seed)
    const derived = await deriveAccountFromSeedInput(validated.normalized)
    if (derived.identity !== kit.principalIdentity.trim()) {
      throw new Error('Unwrapped vault key does not match kit principalIdentity')
    }

    return await fn(validated.normalized)
  } finally {
    zeroize(rawKey, plainBytes)
  }
}

/**
 * Seals `{ saltHex, beneficiaryIdentity, timers }` locally under a key derived from the
 * principal's vault subseed (`K12("QKEEP-LOCAL-KITMETA-V1" || vaultSubSeed32, 32)`), enabling
 * local kit re-export on the principal's device without storing `salt32` in plaintext or on-chain.
 */
export async function saveEncryptedLocalKitRecovery(params: {
  passphrase?: string
  kit: HeirRecoveryKitV1
  storage?: KeyValueStorage
}): Promise<void> {
  const store = params.storage ?? extensionStorage
  await withUnlockedSeedOrSession(
    params.passphrase,
    async (vaultSeedInput, meta) => {
      await withDerivedSubSeed(vaultSeedInput, async (subSeed32) => {
        const keyBytes = k12Hash(concatBytes(LOCAL_KITMETA_DOMAIN_BYTES, subSeed32), 32)
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const payload: LocalKitRecoverySecretPayload = {
          saltHex: params.kit.saltHex,
          beneficiaryIdentity: params.kit.beneficiaryIdentity,
          graceEpochs: params.kit.graceEpochs,
          nudgeEpochs: params.kit.nudgeEpochs,
          challengeEpochs: params.kit.challengeEpochs,
          hasKitPassphrase: params.kit.offchainClaim?.wrapMode === 'passphrase-argon2id',
          heirSeed: params.kit.heirSeed,
        }
        const plainBytes = utf8ToBytes(JSON.stringify(payload))
        try {
          const aesKey = await crypto.subtle.importKey(
            'raw',
            toArrayBuffer(keyBytes),
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt'],
          )
          const cipherBuf = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: toArrayBuffer(iv), tagLength: 128 },
            aesKey,
            toArrayBuffer(plainBytes),
          )
          const salt32 = hexToBytes(params.kit.saltHex)
          const commit32 = hexToBytes(params.kit.commitHashHex)
          const checkTagHex = bytesToHex(computeKitCheckTag4(commit32, salt32), true)

          await store.set<EncryptedLocalKitRecoveryV1>(
            `${OFFCHAIN_KIT_RECOVERY_KEY_PREFIX}${meta.identity}`,
            {
              schemaVersion: 1,
              identity: meta.identity,
              kitCheckTagHex: checkTagHex,
              ivB64: bytesToBase64(iv),
              cipherB64: bytesToBase64(new Uint8Array(cipherBuf)),
              updatedAt: new Date().toISOString(),
            },
          )
        } finally {
          zeroize(keyBytes, plainBytes)
        }
      })
    },
    store,
  )
}

export async function rebuildOffchainKitFromLocalRecovery(params: {
  passphrase?: string
  kitPassphrase?: string
  networkLabel: string
  contractIndex: number
  argon2Params?: Argon2idKdfParams
  storage?: KeyValueStorage
}): Promise<{ kit: HeirRecoveryKitV1; confirmationCode: string }> {
  const store = params.storage ?? extensionStorage
  return withUnlockedSeedOrSession(
    params.passphrase,
    async (vaultSeedInput, meta) => {
      const saved = await store.get<EncryptedLocalKitRecoveryV1>(
        `${OFFCHAIN_KIT_RECOVERY_KEY_PREFIX}${meta.identity}`,
      )
      if (!saved || saved.schemaVersion !== 1) {
        throw new Error(
          'No local kit seal found on this device. If you still have the original kit JSON, use that; otherwise "Rotate Beneficiary" mints a fresh one.',
        )
      }

      const secret = await withDerivedSubSeed(vaultSeedInput, async (subSeed32) => {
        const keyBytes = k12Hash(concatBytes(LOCAL_KITMETA_DOMAIN_BYTES, subSeed32), 32)
        let plainBytes: Uint8Array | null = null
        try {
          const aesKey = await crypto.subtle.importKey(
            'raw',
            toArrayBuffer(keyBytes),
            { name: 'AES-GCM', length: 256 },
            false,
            ['decrypt'],
          )
          const plainBuf = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(saved.ivB64)), tagLength: 128 },
            aesKey,
            toArrayBuffer(base64ToBytes(saved.cipherB64)),
          )
          plainBytes = new Uint8Array(plainBuf)
          return JSON.parse(bytesToUtf8(plainBytes)) as LocalKitRecoverySecretPayload
        } finally {
          zeroize(keyBytes, plainBytes)
        }
      })

      const salt32 = hexToBytes(secret.saltHex)
      const principalPk = addressToPublicKey32(meta.identity)
      const beneficiaryPk = addressToPublicKey32(secret.beneficiaryIdentity)
      const commitHash32 = computeHeirCommitHash(principalPk, beneficiaryPk, salt32)

      const offchainClaim = await buildOffchainClaimMaterial({
        vaultSeedInput,
        commitHash32,
        salt32,
        kitPassphrase: params.kitPassphrase,
        argon2Params: params.argon2Params,
      })

      const built = buildHeirRecoveryKit({
        vaultMode: 'offchain',
        contractIndex: params.contractIndex,
        networkLabel: params.networkLabel,
        principalIdentity: meta.identity,
        beneficiaryIdentity: secret.beneficiaryIdentity,
        salt32,
        graceEpochs: secret.graceEpochs,
        nudgeEpochs: secret.nudgeEpochs,
        challengeEpochs: secret.challengeEpochs,
        heirSeed: secret.heirSeed,
        source: 'local-regenerate',
        offchainClaim,
      })

      return { kit: built.kit, confirmationCode: built.confirmationCode }
    },
    store,
  )
}

/**
 * Performs a fresh (`forceFullRescan: true`) chain inspection for an imported Heir Recovery Kit.
 */
export async function verifyOffchainKitAgainstChain(params: {
  kitJsonText: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  storage?: KeyValueStorage
}): Promise<OffchainClaimVerificationReport> {
  const parsed = parseAndVerifyHeirRecoveryKit(params.kitJsonText)
  const provider = new OffchainVaultViewProvider(params.rpc, params.settings, params.storage)
  const snap = await provider.getVaultView(parsed.kit.principalIdentity, { forceFullRescan: true })

  const hasOffchainKeyMaterial = Boolean(parsed.kit.offchainClaim)
  const requiresKitPassphrase = parsed.kit.offchainClaim?.wrapMode === 'passphrase-argon2id'
  const vault = snap.vault

  const commitMatchesActive =
    vault.found && vault.activeBeneficiaryCommitHex === parsed.computedCommitHashHex
  const commitMatchesPending =
    vault.found &&
    vault.hasPendingBeneficiary &&
    vault.pendingBeneficiaryCommitHex === parsed.computedCommitHashHex

  let blockingReason: string | null = null
  let canInitiateClaim = false
  let canFinalizeClaim = false
  let vetoDetected = false

  if (!hasOffchainKeyMaterial) {
    blockingReason = `Kit has no signing key (created for Smart Contract custody mode #${parsed.kit.contractIndex}).`
  } else if (!vault.found || vault.state === VaultState.EMPTY) {
    blockingReason = 'No anchored vault found for this principal.'
  } else if (vault.state === VaultState.CLAIMED) {
    blockingReason = 'This vault has already been claimed.'
  } else if (vault.state === VaultState.VETOED_RESET) {
    vetoDetected = true
    blockingReason = 'Principal cancelled / deactivated this vault on-chain.'
  } else if (!commitMatchesActive) {
    blockingReason = commitMatchesPending
      ? `Pending beneficiary rotation has not activated yet (activates in ${formatEpochsAsDuration(vault.pendingBeneficiaryActivationEpoch - snap.currentEpoch)}, epoch ${vault.pendingBeneficiaryActivationEpoch}).`
      : 'QK_ERR_COMMIT_MISMATCH: Kit commitment does not match the active on-chain commitment.'
  } else if (vault.state === VaultState.CLAIMABLE) {
    if (
      vault.revealedBeneficiaryIdentity &&
      vault.revealedBeneficiaryIdentity !== parsed.kit.beneficiaryIdentity
    ) {
      blockingReason = 'Active claim on-chain is bound to a different beneficiary address.'
    } else if (snap.currentEpoch < vault.claimFinalizeEpoch) {
      blockingReason = `Challenge / veto window open for ${formatEpochsAsDuration(vault.claimFinalizeEpoch - snap.currentEpoch)} more (until epoch ${vault.claimFinalizeEpoch}).`
    } else if (snap.walletBalanceQu <= 0n) {
      blockingReason = 'Vault balance is 0 Qu — nothing to sweep.'
    } else {
      canFinalizeClaim = true
    }
  } else if (vault.state === VaultState.ALIVE || vault.state === VaultState.NUDGING) {
    if (snap.currentEpoch < vault.claimOpenEpoch) {
      blockingReason = `QK_ERR_TOO_EARLY: Vault is active; claim opens in ${formatEpochsAsDuration(vault.claimOpenEpoch - snap.currentEpoch)} (epoch ${vault.claimOpenEpoch}).`
    } else {
      canInitiateClaim = true
    }
  }

  return {
    kitValid: true,
    hasOffchainKeyMaterial,
    requiresKitPassphrase,
    vaultView: vault,
    currentEpoch: snap.currentEpoch,
    currentTick: snap.currentTick,
    commitMatchesActive,
    commitMatchesPending,
    canInitiateClaim,
    canFinalizeClaim,
    vetoDetected,
    blockingReason,
  }
}

/**
 * Step 1 of off-chain claim (`OP_CLAIM_INITIATE`): broadcasts a 0-QU self-transfer signed by the
 * unwrapped vault key revealing `(beneficiaryPk32, salt32)` to open the `challengeEpochs` veto window.
 */
export async function submitOffchainInitiateClaimTx(params: {
  kit: HeirRecoveryKitV1
  kitPassphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx> {
  const store = params.storage ?? extensionStorage
  const parsed = parseAndVerifyHeirRecoveryKit(JSON.stringify(params.kit))
  const provider = new OffchainVaultViewProvider(params.rpc, params.settings, store)
  const snap = await provider.getVaultView(parsed.kit.principalIdentity, { forceFullRescan: true })
  const vault = snap.vault

  if (!vault.found || vault.state === VaultState.EMPTY) {
    throw new Error('QK_ERR_VAULT_NOT_FOUND: No anchored vault found for this principal.')
  }
  if (vault.state !== VaultState.ALIVE && vault.state !== VaultState.NUDGING) {
    throw new Error(`QK_ERR_INVALID_STATE: Vault is not eligible for initiateClaim (state=${vault.state}).`)
  }
  if (vault.activeBeneficiaryCommitHex !== parsed.computedCommitHashHex) {
    throw new Error('QK_ERR_COMMIT_MISMATCH: Kit does not match active on-chain beneficiary commitment.')
  }
  if (snap.currentEpoch < vault.claimOpenEpoch) {
    throw new Error(
      `QK_ERR_TOO_EARLY: Claim window does not open for ${formatEpochsAsDuration(vault.claimOpenEpoch - snap.currentEpoch)} more (epoch ${vault.claimOpenEpoch}; current epoch ${snap.currentEpoch}).`,
    )
  }

  const { targetTick, currentEpoch } = await resolveOffchainTargetTick(
    params.rpc,
    params.settings,
    params.explicitTick,
  )

  const inputBytes = encodeOffchainClaimInitiateAnchor({
    beneficiaryPublicKey32: parsed.beneficiaryPublicKey32,
    salt32: parsed.salt32,
    vaultNonce: vault.vaultNonce,
    anchorEpochHint: currentEpoch || snap.currentEpoch,
  })

  const signed = await withUnwrappedOffchainKitSeed(
    parsed.kit,
    params.kitPassphrase,
    (vaultSeedInput) =>
      buildAndSignQubicTransaction({
        seedInput: vaultSeedInput,
        destinationPublicKey32: parsed.principalPublicKey32,
        amount: 0n,
        tick: targetTick,
        inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
        inputBytes,
      }),
  )

  const receipt = await params.rpc.broadcastTransaction(signed.signedTx)
  await recordPendingOffchainTx(
    {
      txId: signed.txId,
      sourceIdentity: signed.sourceIdentity,
      destinationIdentity: signed.sourceIdentity,
      amountQuString: '0',
      targetTick,
      signedAtEpoch: currentEpoch || snap.currentEpoch,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytesHex: bytesToHex(inputBytes, false),
      createdAt: new Date().toISOString(),
    },
    store,
  )

  return {
    signed,
    receipt,
    procedureName: 'offchain.initiateClaim',
  }
}

/**
 * Step 2 of off-chain claim (`OP_CLAIM_FINALIZE`): performs a mandatory uncached pre-flight chain
 * query (`forceFullRescan: true`) to check for principal veto heartbeats and `challengeEpochs`
 * maturation; if clear, signs and broadcasts a 100% balance transfer (`0 Qu` fee) to `kit.beneficiaryIdentity`.
 */
export async function submitOffchainFinalizeClaimTx(params: {
  kit: HeirRecoveryKitV1
  kitPassphrase?: string
  rpc: QKeepRpcClient
  settings: QKeepNetworkSettings
  explicitTick?: number
  storage?: KeyValueStorage
}): Promise<SubmittedQKeepTx & { sweptAmountQu: bigint }> {
  const store = params.storage ?? extensionStorage
  const parsed = parseAndVerifyHeirRecoveryKit(JSON.stringify(params.kit))
  const provider = new OffchainVaultViewProvider(params.rpc, params.settings, store)

  const [snap, lastProc] = await Promise.all([
    provider.getVaultView(parsed.kit.principalIdentity, { forceFullRescan: true }),
    params.rpc.getLastProcessedTick().catch(() => null),
  ])

  if (
    lastProc &&
    snap.currentTick > 0 &&
    lastProc.tickNumber > 0 &&
    snap.currentTick - lastProc.tickNumber > MAX_FINALIZE_ARCHIVE_LAG_TICKS
  ) {
    throw new Error(
      `QK_ERR_ARCHIVE_LAGGING: Archive is ${snap.currentTick - lastProc.tickNumber} ticks behind live chain; wait for catch-up before finalizing.`,
    )
  }

  const vault = snap.vault
  if (!vault.found || vault.state === VaultState.EMPTY) {
    throw new Error('QK_ERR_VAULT_NOT_FOUND: No anchored vault found for this principal.')
  }
  if (vault.state === VaultState.ALIVE || vault.state === VaultState.VETOED_RESET) {
    throw new Error(
      'CLAIM VETOED: Principal broadcast a liveness heartbeat or cancellation during the challenge window.',
    )
  }
  if (vault.state !== VaultState.CLAIMABLE) {
    throw new Error(`QK_ERR_INVALID_STATE: Vault is not in CLAIMABLE state (state=${vault.state}).`)
  }
  if (vault.activeBeneficiaryCommitHex !== parsed.computedCommitHashHex) {
    throw new Error('QK_ERR_COMMIT_MISMATCH: Kit commitment does not match active vault commitment.')
  }
  if (vault.revealedBeneficiaryIdentity !== parsed.kit.beneficiaryIdentity) {
    throw new Error('Revealed beneficiary on-chain does not match kit beneficiaryIdentity.')
  }
  if (snap.currentEpoch < vault.claimFinalizeEpoch) {
    throw new Error(
      `QK_ERR_TOO_EARLY: Challenge window remains open for ${formatEpochsAsDuration(vault.claimFinalizeEpoch - snap.currentEpoch)} more (epoch ${vault.claimFinalizeEpoch}; current epoch ${snap.currentEpoch}).`,
    )
  }
  if (snap.walletBalanceQu <= 0n) {
    throw new Error('Vault balance is 0 Qu — nothing to sweep.')
  }

  const claimInitiateTxId =
    vault.provenance.mode === 'offchain' ? vault.provenance.claimInitiateTxId : null
  if (!claimInitiateTxId) {
    throw new Error('Missing on-chain claimInitiateTxId in reconciled vault provenance.')
  }

  const { targetTick, currentEpoch } = await resolveOffchainTargetTick(
    params.rpc,
    params.settings,
    params.explicitTick,
  )

  const inputBytes = encodeOffchainClaimFinalizeAnchor({
    claimInitiateTxId,
    vaultNonce: vault.vaultNonce,
    anchorEpochHint: currentEpoch || snap.currentEpoch,
  })

  const sweptAmountQu = snap.walletBalanceQu
  const signed = await withUnwrappedOffchainKitSeed(
    parsed.kit,
    params.kitPassphrase,
    (vaultSeedInput) =>
      buildAndSignQubicTransaction({
        seedInput: vaultSeedInput,
        destinationPublicKey32: parsed.beneficiaryPublicKey32,
        amount: sweptAmountQu,
        tick: targetTick,
        inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
        inputBytes,
      }),
  )

  const receipt = await params.rpc.broadcastTransaction(signed.signedTx)
  await recordPendingOffchainTx(
    {
      txId: signed.txId,
      sourceIdentity: signed.sourceIdentity,
      destinationIdentity: parsed.kit.beneficiaryIdentity,
      amountQuString: sweptAmountQu.toString(),
      targetTick,
      signedAtEpoch: currentEpoch || snap.currentEpoch,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytesHex: bytesToHex(inputBytes, false),
      createdAt: new Date().toISOString(),
    },
    store,
  )

  return {
    signed,
    receipt,
    procedureName: 'offchain.finalizeClaim',
    sweptAmountQu,
  }
}
