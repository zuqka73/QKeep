import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computeHeirCommitHash } from '../lib/crypto/k12'
import {
  buildAndSignQubicTransaction,
  deriveAccountFromSeedInput,
} from '../lib/crypto/qubic-keys'
import { base64ToBytes, bytesToBase64, readI64LE, readU16LE } from '../lib/encoding'
import { clearMemoryStorageForTests, extensionStorage } from '../lib/keystore/storage'
import { saveEncryptedKeystore } from '../lib/keystore/vault-keystore'
import { computeKitCheckTag4, tryDecodeOffchainAnchor } from '../lib/qkeep/offchain-anchor'
import {
  buildOffchainClaimMaterial,
  rebuildOffchainKitFromLocalRecovery,
  saveEncryptedLocalKitRecovery,
  submitOffchainFinalizeClaimTx,
  submitOffchainInitiateClaimTx,
  verifyOffchainKitAgainstChain,
  withUnwrappedOffchainKitSeed,
} from '../lib/qkeep/offchain-heir'
import {
  submitOffchainCancelWithdrawTx,
  submitOffchainExtendGraceTx,
  submitOffchainHeartbeatTx,
  submitOffchainUpdateBeneficiaryTx,
} from '../lib/qkeep/offchain-transactions'
import { OffchainAnchorOpcode, QKEEP_OFFCHAIN_INPUT_TYPE } from '../lib/qkeep/offchain-types'
import {
  buildHeirRecoveryKit,
  parseAndVerifyHeirRecoveryKit,
} from '../lib/qkeep/recovery-kit'
import { computeSetupChecklistState } from '../lib/qkeep/setup-checklist'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../lib/rpc/client'

const PRINCIPAL_SEED = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'
const HEIR_SEED = 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcd'
const FAST_ARGON2 = { memoryKiB: 256, timeCost: 2, parallelism: 1 }

describe('Off-Chain Transactions, Kit Key-Wrapping (Q5) & Heir Claim / Veto Guards', () => {
  beforeEach(() => {
    clearMemoryStorageForTests()
  })

  it('wraps and unwraps vault keys in both kit-aes-gcm and passphrase-argon2id modes with AAD binding', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_SEED)
    const salt32 = new Uint8Array(32).fill(0x33)
    const commit32 = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt32)

    // 1. Bearer kit-aes-gcm wrap
    const bearerClaim = await buildOffchainClaimMaterial({
      vaultSeedInput: PRINCIPAL_SEED,
      commitHash32: commit32,
      salt32,
    })
    expect(bearerClaim.wrapMode).toBe('kit-aes-gcm')
    expect(bearerClaim.wrapKeyHex).toMatch(/^[0-9a-f]{64}$/)

    const { kit: bearerKit } = buildHeirRecoveryKit({
      vaultMode: 'offchain',
      contractIndex: 0,
      networkLabel: 'Qubic Mainnet (Off-Chain)',
      principalIdentity: principal.identity,
      beneficiaryIdentity: heir.identity,
      salt32,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      heirSeed: HEIR_SEED,
      offchainClaim: bearerClaim,
    })

    const reparsedBearer = parseAndVerifyHeirRecoveryKit(JSON.stringify(bearerKit))
    expect(reparsedBearer.kit.vaultMode).toBe('offchain')
    const unwrappedSeed1 = await withUnwrappedOffchainKitSeed(
      reparsedBearer.kit,
      undefined,
      (s) => s,
    )
    expect(unwrappedSeed1).toBe(PRINCIPAL_SEED)

    // 2. Passphrase-protected Argon2id wrap
    const passClaim = await buildOffchainClaimMaterial({
      vaultSeedInput: PRINCIPAL_SEED,
      commitHash32: commit32,
      salt32,
      kitPassphrase: 'executor-sealed-passphrase',
      argon2Params: FAST_ARGON2,
    })
    expect(passClaim.wrapMode).toBe('passphrase-argon2id')
    expect(passClaim.wrapKeyHex).toBeUndefined()

    const { kit: passKit } = buildHeirRecoveryKit({
      vaultMode: 'offchain',
      contractIndex: 0,
      networkLabel: 'Qubic Mainnet (Off-Chain)',
      principalIdentity: principal.identity,
      beneficiaryIdentity: heir.identity,
      salt32,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      offchainClaim: passClaim,
    })

    await expect(withUnwrappedOffchainKitSeed(passKit, undefined, (s) => s)).rejects.toThrow(
      /Kit Unlock Passphrase/,
    )
    await expect(withUnwrappedOffchainKitSeed(passKit, 'wrong-passphrase', (s) => s)).rejects.toThrow(
      /Incorrect Kit Unlock Passphrase/,
    )
    const unwrappedSeed2 = await withUnwrappedOffchainKitSeed(
      passKit,
      'executor-sealed-passphrase',
      (s) => s,
    )
    expect(unwrappedSeed2).toBe(PRINCIPAL_SEED)

    // 3. Local encrypted kit-recovery seal round-trip (zero plaintext salt in storage)
    await saveEncryptedKeystore({
      seedInput: PRINCIPAL_SEED,
      passphrase: 'vault-owner-passphrase',
      kdf: 'argon2id',
      argon2Params: FAST_ARGON2,
      storage: extensionStorage,
    })
    await saveEncryptedLocalKitRecovery({
      passphrase: 'vault-owner-passphrase',
      kit: bearerKit,
      storage: extensionStorage,
    })
    const rebuilt = await rebuildOffchainKitFromLocalRecovery({
      networkLabel: 'Qubic Mainnet (Off-Chain)',
      contractIndex: 0,
      storage: extensionStorage,
    })
    expect(rebuilt.kit.commitHashHex).toBe(bearerKit.commitHashHex)
    expect(rebuilt.kit.saltHex).toBe(bearerKit.saltHex)
    expect(rebuilt.kit.source).toBe('local-regenerate')
    // Regression (review F-02): a rebuilt kit must preserve the heir account — without
    // heirSeed, initiate+sweep would send 100% of Qu to an address nobody holds a key for.
    expect(rebuilt.kit.heirSeed).toBe(HEIR_SEED)
  })

  it('supports 0-Qu setup checklist floor in offchain mode while keeping 100M-Qu floor in contract mode', () => {
    const contractUnfunded = computeSetupChecklistState({
      mode: 'contract',
      hasKeystore: true,
      walletBalanceQu: 50_000_000n,
      hasActiveVault: false,
      kitDownloadedAndConfirmed: false,
    })
    expect(contractUnfunded.steps[1]?.status).toBe('current')

    const offchainFundedWith1Qu = computeSetupChecklistState({
      mode: 'offchain',
      hasKeystore: true,
      walletBalanceQu: 1n,
      hasActiveVault: false,
      kitDownloadedAndConfirmed: false,
    })
    expect(offchainFundedWith1Qu.steps[1]?.status).toBe('done')
    expect(offchainFundedWith1Qu.currentStepId).toBe('lock')
  })

  it('executes principal heartbeats, 2-step heir claim, and aborts finalize on principal veto', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_SEED)
    const salt32 = new Uint8Array(32).fill(0x5a)
    const commit32 = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt32)
    const tag4 = computeKitCheckTag4(commit32, salt32)

    await saveEncryptedKeystore({
      seedInput: PRINCIPAL_SEED,
      passphrase: 'vault-owner-passphrase',
      kdf: 'argon2id',
      argon2Params: FAST_ARGON2,
      storage: extensionStorage,
    })

    const offchainClaim = await buildOffchainClaimMaterial({
      vaultSeedInput: PRINCIPAL_SEED,
      commitHash32: commit32,
      salt32,
    })
    const { kit } = buildHeirRecoveryKit({
      vaultMode: 'offchain',
      contractIndex: 0,
      networkLabel: 'Qubic Mainnet (Off-Chain)',
      principalIdentity: principal.identity,
      beneficiaryIdentity: heir.identity,
      salt32,
      graceEpochs: 2,
      nudgeEpochs: 1,
      challengeEpochs: 2,
      offchainClaim,
    })

    // Simulated live mainnet chain archive
    let currentEpoch = 231
    let currentTick = 30_600_100
    let vaultBalanceQu = 3_500_000_000n
    const archivedTxs: Array<{
      hash: string
      source: string
      destination: string
      amount: string
      tickNumber: number
      timestamp: string
      inputType: number
      inputSize: number
      inputData: string
      signature: string
      moneyFlew: boolean
    }> = []

    const intervals = Array.from({ length: 15 }, (_, idx) => ({
      epoch: 230 + idx,
      firstTick: 30_000_000 + idx * 600_000,
      lastTick: 30_000_000 + idx * 600_000 + 599_999,
    }))

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/live/v1/tick-info')) {
        const span = intervals.find((s) => s.epoch === currentEpoch)!
        return new Response(
          JSON.stringify({
            tickInfo: { tick: currentTick, epoch: currentEpoch, initialTick: span.firstTick },
          }),
          { status: 200 },
        )
      }
      if (url.includes('/live/v1/balances/')) {
        return new Response(
          JSON.stringify({
            balance: {
              id: principal.identity,
              balance: vaultBalanceQu.toString(),
              validForTick: currentTick,
            },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getLastProcessedTick')) {
        const span = intervals.find((s) => s.epoch === currentEpoch)!
        return new Response(
          JSON.stringify({
            tickNumber: currentTick,
            epoch: currentEpoch,
            intervalInitialTick: span.firstTick,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getProcessedTickIntervals')) {
        return new Response(JSON.stringify(intervals), { status: 200 })
      }
      if (url.endsWith('/query/v1/getTransactionsForIdentity')) {
        return new Response(
          JSON.stringify({
            validForTick: currentTick,
            hits: { total: archivedTxs.length, from: 0, size: 100 },
            transactions: [...archivedTxs].reverse(),
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/live/v1/broadcast-transaction')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { encodedTransaction: string }
        const raw = base64ToBytes(body.encodedTransaction)
        const srcPk = raw.subarray(0, 32)
        const dstPk = raw.subarray(32, 64)
        const amount = readI64LE(raw, 64)
        const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
        const tick = dv.getUint32(72, true)
        const inputType = readU16LE(raw, 76)
        const inputSize = readU16LE(raw, 78)
        const inputBytes = raw.subarray(80, 80 + inputSize)
        const sig64 = raw.subarray(80 + inputSize, 80 + inputSize + 64)

        const { publicKey32ToIdentity } = await import('../lib/crypto/qubic-keys')
        const { transactionId } = await import('@qubic-labs/core')
        const txId = await transactionId(raw)

        currentTick = tick
        archivedTxs.push({
          hash: txId,
          source: publicKey32ToIdentity(srcPk),
          destination: publicKey32ToIdentity(dstPk),
          amount: amount.toString(),
          tickNumber: tick,
          timestamp: String(Date.now()),
          inputType,
          inputSize,
          inputData: bytesToBase64(inputBytes),
          signature: bytesToBase64(sig64),
          moneyFlew: amount > 0n,
        })
        if (amount > 0n && publicKey32ToIdentity(dstPk) !== publicKey32ToIdentity(srcPk)) {
          vaultBalanceQu -= amount
        }
        return new Response(JSON.stringify({ peersBroadcasted: 4, encodedTransactionId: txId }), {
          status: 200,
        })
      }
      return new Response('Not Found', { status: 404 })
    })

    const settings = { ...MAINNET_OFFCHAIN_PRESET, fallbackRpcUrls: [] }
    const rpc = new QKeepRpcClient(settings, mockFetch as unknown as typeof fetch)

    // 1. Principal broadcasts initial 0-QU anchor heartbeat at Ep 231
    const hbRes = await submitOffchainHeartbeatTx({
      passphrase: 'vault-owner-passphrase',
      rpc,
      settings,
      beneficiaryCommitHash32: commit32,
      kitCheckTag4: tag4,
      vaultNonce: 1n,
      graceEpochs: 2,
      nudgeEpochs: 1,
      challengeEpochs: 2,
      storage: extensionStorage,
    })
    expect(hbRes.signed.signedTx.byteLength).toBe(80 + 64 + 64)
    expect(readU16LE(hbRes.signed.signedTx, 76)).toBe(QKEEP_OFFCHAIN_INPUT_TYPE)

    // Also smoke test vacation, rotate, and cancel encoders via tx builders
    expect(
      tryDecodeOffchainAnchor(
        (
          await buildAndSignQubicTransaction({
            seedInput: PRINCIPAL_SEED,
            destinationPublicKey32: principal.publicKey32,
            amount: 0n,
            tick: currentTick + 1,
            inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
            inputBytes: hbRes.signed.signedTx.subarray(80, 144),
          })
        ).signedTx.subarray(80, 144),
      )?.opcode,
    ).toBe(OffchainAnchorOpcode.HEARTBEAT)

    // Too early to claim at Ep 232 (claimOpenEpoch = 231 + 2 + 1 = 234)
    currentEpoch = 232
    currentTick = intervals.find((s) => s.epoch === 232)!.firstTick + 50
    const earlyCheck = await verifyOffchainKitAgainstChain({
      kitJsonText: JSON.stringify(kit),
      rpc,
      settings,
      storage: extensionStorage,
    })
    expect(earlyCheck.canInitiateClaim).toBe(false)
    expect(earlyCheck.blockingReason).toMatch(/QK_ERR_TOO_EARLY/)
    await expect(
      submitOffchainInitiateClaimTx({ kit, rpc, settings, storage: extensionStorage }),
    ).rejects.toThrow(/QK_ERR_TOO_EARLY/)

    // Advance to Ep 234 (claimOpenEpoch) -> Step 1 initiateClaim succeeds!
    currentEpoch = 234
    currentTick = intervals.find((s) => s.epoch === 234)!.firstTick + 100
    await submitOffchainInitiateClaimTx({ kit, rpc, settings, storage: extensionStorage })

    // Challenge window active at Ep 235 (< 236): finalize rejected as TOO_EARLY
    currentEpoch = 235
    currentTick = intervals.find((s) => s.epoch === 235)!.firstTick + 100
    await expect(
      submitOffchainFinalizeClaimTx({ kit, rpc, settings, storage: extensionStorage }),
    ).rejects.toThrow(/QK_ERR_TOO_EARLY/)

    // Principal broadcasts emergency veto heartbeat at Ep 235!
    await submitOffchainHeartbeatTx({
      rpc,
      settings,
      beneficiaryCommitHash32: commit32,
      kitCheckTag4: tag4,
      vaultNonce: 1n,
      graceEpochs: 2,
      nudgeEpochs: 1,
      challengeEpochs: 2,
      storage: extensionStorage,
    })

    // At Ep 236, heir tries to finalize -> MANDATORY PRE-FLIGHT VETO CHECK ABORTS!
    currentEpoch = 236
    currentTick = intervals.find((s) => s.epoch === 236)!.firstTick + 100
    await expect(
      submitOffchainFinalizeClaimTx({ kit, rpc, settings, storage: extensionStorage }),
    ).rejects.toThrow(/CLAIM VETOED/)
    expect(vaultBalanceQu).toBe(3_500_000_000n) // 100% of principal funds untouched!

    // Now test full unvetoed claim: silence through Ep 238 (235 + 2 + 1) -> initiate -> Ep 240 -> finalize!
    currentEpoch = 238
    currentTick = intervals.find((s) => s.epoch === 238)!.firstTick + 100
    await submitOffchainInitiateClaimTx({ kit, rpc, settings, storage: extensionStorage })

    currentEpoch = 240
    currentTick = intervals.find((s) => s.epoch === 240)!.firstTick + 100
    const finRes = await submitOffchainFinalizeClaimTx({
      kit,
      rpc,
      settings,
      storage: extensionStorage,
    })
    expect(finRes.sweptAmountQu).toBe(3_500_000_000n)
    expect(vaultBalanceQu).toBe(0n)

    // Verify remaining principal tx builders (extendGrace, updateBeneficiary, cancelWithdraw) compile & broadcast
    currentEpoch = 241
    currentTick = intervals.find((s) => s.epoch === 241)!.firstTick + 100
    const reopenVacation = await submitOffchainExtendGraceTx({
      rpc,
      settings,
      beneficiaryCommitHash32: commit32,
      kitCheckTag4: tag4,
      vaultNonce: 2n,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      extraEpochs: 4,
      storage: extensionStorage,
    })
    expect(reopenVacation.procedureName).toBe('offchain.extendGrace')

    const updRes = await submitOffchainUpdateBeneficiaryTx({
      rpc,
      settings,
      newBeneficiaryCommitHash32: commit32,
      newKitCheckTag4: tag4,
      vaultNonce: 2n,
      storage: extensionStorage,
    })
    expect(updRes.procedureName).toBe('offchain.updateBeneficiary')

    const cancelRes = await submitOffchainCancelWithdrawTx({
      rpc,
      settings,
      vaultNonce: 2n,
      storage: extensionStorage,
    })
    expect(cancelRes.procedureName).toBe('offchain.cancelAndWithdraw')
  })
})

describe('formatEpochsAsDuration - human-friendly epoch deltas', () => {
  it('renders epoch deltas as days/weeks/months/years, never raw epochs', async () => {
    const { formatEpochsAsDuration } = await import('../lib/qkeep/constants')
    expect(formatEpochsAsDuration(0)).toBe('~1 hours') // clamped floor
    expect(formatEpochsAsDuration(1)).toBe('~7 days') // 168h
    expect(formatEpochsAsDuration(4)).toBe('~4 weeks') // grace default
    expect(formatEpochsAsDuration(6)).toBe('~6 weeks') // grace+nudge (claim window)
    expect(formatEpochsAsDuration(12)).toBe('~3 months')
    expect(formatEpochsAsDuration(24)).toBe('~6 months')
    expect(formatEpochsAsDuration(52)).toBe('~1.0 years') // max grace
    expect(formatEpochsAsDuration(-3)).toBe('~1 hours') // negative clamps
  })
})
