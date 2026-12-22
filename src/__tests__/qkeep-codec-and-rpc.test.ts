import nacl from 'tweetnacl'
import { describe, expect, it, vi } from 'vitest'
import {
  cryptoBoxSeal,
  cryptoBoxSealOpen,
  encodeContactFieldsTo208,
  NOTIFY_FLAG_HEIR,
  NOTIFY_FLAG_PRINCIPAL,
} from '../lib/crypto/contact-seal'
import {
  buildAndSignQubicTransaction,
  contractIndexToPublicKey32,
  publicKey32ToIdentity,
} from '../lib/crypto/qubic-keys'
import { computeHeirCommitHash } from '../lib/crypto/k12'
import {
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  readU16LE,
  readU32LE,
  writeI64LE,
  writeU16LE,
  writeU32LE,
  writeU64LE,
} from '../lib/encoding'
import { BADGE_COLORS, evaluateVaultDeadline } from '../lib/monitor/deadline'
import {
  decodeGetHeirCommitmentOutput,
  decodeGetProtocolStatsOutput,
  decodeGetVaultContactBlobsOutput,
  decodeGetVaultOutput,
  describeInitializeHook,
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
  SIZEOF_CREATE_VAULT_INPUT,
  SIZEOF_GET_HEIR_COMMITMENT_OUTPUT,
  SIZEOF_GET_HEIR_COMMITMENT_OUTPUT_V01,
  SIZEOF_GET_PROTOCOL_STATS_OUTPUT,
  SIZEOF_GET_VAULT_CONTACT_BLOBS_OUTPUT,
  SIZEOF_GET_VAULT_OUTPUT,
  SIZEOF_INITIATE_CLAIM_INPUT,
  SIZEOF_UPDATE_BENEFICIARY_INPUT,
} from '../lib/qkeep/codec'
import { QKeepProcedureId, VaultState } from '../lib/qkeep/constants'
import {
  buildHeirRecoveryKit,
  parseAndVerifyHeirRecoveryKit,
  rebuildKitFromChainCommitment,
} from '../lib/qkeep/recovery-kit'
import { LOCAL_TESTNET_PRESET, MAINNET_PRESET, QKeepRpcClient } from '../lib/rpc/client'

function makeNonZeroId(seedByte: number): Uint8Array {
  const b = new Uint8Array(32)
  for (let i = 0; i < 32; i++) b[i] = (seedByte + i) & 0xff
  return b
}

describe('QKeep.h Binary Struct Layouts, Contact Seal, Deadline Badges & RPC Client', () => {
  it('encodes all 9 QKeep procedure inputs + INITIALIZE descriptor + QUtil burn matching v0.2 WireLayoutPins', () => {
    const commit = makeNonZeroId(0x21)
    const salt32 = makeNonZeroId(0x61)
    const newSalt32 = makeNonZeroId(0x81)
    const primary = new Uint8Array(208).fill(0xa5)
    const backup = new Uint8Array(208).fill(0x5a)

    // 1. createVault_input = 496B (v0.2: salt32 @ 32..64)
    const createBuf = encodeCreateVaultInput({
      beneficiaryCommitHash32: commit,
      salt32,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 3,
      notifyFlags: 3,
      primaryCipherLen: 96,
      backupCipherLen: 80,
      relayerKeyEpoch: 7,
      primaryEncryptedContact208: primary,
      backupEncryptedContact208: backup,
    })
    expect(createBuf.byteLength).toBe(SIZEOF_CREATE_VAULT_INPUT)
    expect(createBuf.byteLength).toBe(496)
    expect(bytesToHex(createBuf.subarray(0, 32))).toBe(bytesToHex(commit))
    expect(bytesToHex(createBuf.subarray(32, 64))).toBe(bytesToHex(salt32))
    expect(readU16LE(createBuf, 64)).toBe(4)
    expect(readU16LE(createBuf, 66)).toBe(2)
    expect(readU16LE(createBuf, 68)).toBe(3)
    expect(createBuf[70]).toBe(3)
    expect(createBuf[71]).toBe(96)
    expect(createBuf[72]).toBe(80)
    expect(createBuf[73]).toBe(0) // alignment padding byte @ 73
    expect(readU16LE(createBuf, 74)).toBe(7)
    expect(createBuf[76]).toBe(0xa5)
    expect(createBuf[283]).toBe(0xa5)
    expect(createBuf[284]).toBe(0x5a)
    expect(createBuf[491]).toBe(0x5a)
    expect(Array.from(createBuf.subarray(492, 496))).toEqual([0, 0, 0, 0]) // tail pad @ 492..495

    // All-zero salt32 is explicitly permitted (no NULL_ID restriction on salt), wrong length rejected
    const zeroSaltCreate = encodeCreateVaultInput({
      beneficiaryCommitHash32: commit,
      salt32: new Uint8Array(32),
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
    })
    expect(zeroSaltCreate.byteLength).toBe(496)
    expect(Array.from(zeroSaltCreate.subarray(32, 64))).toEqual(new Array(32).fill(0))
    expect(() =>
      encodeCreateVaultInput({
        beneficiaryCommitHash32: commit,
        salt32: new Uint8Array(31),
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
      }),
    ).toThrow(RangeError)

    // 2. deposit_input = 0B, 3. heartbeat_input = 0B, 9. cancelAndWithdraw_input = 0B
    expect(encodeDepositInput().byteLength).toBe(0)
    expect(encodeHeartbeatInput().byteLength).toBe(0)
    expect(encodeCancelAndWithdrawInput().byteLength).toBe(0)

    // 4. extendGrace_input = 2B
    const extBuf = encodeExtendGraceInput(12)
    expect(extBuf.byteLength).toBe(2)
    expect(readU16LE(extBuf, 0)).toBe(12)

    // 5. updateBeneficiary_input = 488B (v0.2: newSalt32 @ 32..64)
    const updBuf = encodeUpdateBeneficiaryInput({
      newBeneficiaryCommitHash32: commit,
      newSalt32,
      updateContactBlobs: true,
      notifyFlags: 1,
      primaryCipherLen: 64,
      backupCipherLen: 0,
      relayerKeyEpoch: 2,
      primaryEncryptedContact208: primary,
    })
    expect(updBuf.byteLength).toBe(SIZEOF_UPDATE_BENEFICIARY_INPUT)
    expect(updBuf.byteLength).toBe(488)
    expect(bytesToHex(updBuf.subarray(0, 32))).toBe(bytesToHex(commit))
    expect(bytesToHex(updBuf.subarray(32, 64))).toBe(bytesToHex(newSalt32))
    expect(updBuf[64]).toBe(1)
    expect(updBuf[65]).toBe(1)
    expect(updBuf[66]).toBe(64)
    expect(updBuf[67]).toBe(0)
    expect(readU16LE(updBuf, 68)).toBe(2)
    expect(updBuf[70]).toBe(0xa5)
    expect(updBuf[277]).toBe(0xa5)
    expect(updBuf[278]).toBe(0)
    expect(Array.from(updBuf.subarray(486, 488))).toEqual([0, 0]) // tail pad @ 486..487

    // All-zero newSalt32 allowed, wrong length rejected
    expect(
      encodeUpdateBeneficiaryInput({
        newBeneficiaryCommitHash32: commit,
        newSalt32: new Uint8Array(32),
      }).byteLength,
    ).toBe(488)
    expect(() =>
      encodeUpdateBeneficiaryInput({
        newBeneficiaryCommitHash32: commit,
        newSalt32: new Uint8Array(16),
      }),
    ).toThrow(RangeError)

    // 6. triggerNudge_input = 32B, 8. finalizeClaim_input = 32B
    const principal = makeNonZeroId(0x31)
    const heir = makeNonZeroId(0x41)
    const salt = makeNonZeroId(0x51)
    expect(encodeTriggerNudgeInput(principal).byteLength).toBe(32)
    expect(encodeFinalizeClaimInput(principal).byteLength).toBe(32)

    // 7. initiateClaim_input = 96B
    const claimBuf = encodeInitiateClaimInput({
      principalPublicKey32: principal,
      beneficiaryPublicKey32: heir,
      salt32: salt,
    })
    expect(claimBuf.byteLength).toBe(SIZEOF_INITIATE_CLAIM_INPUT)
    expect(claimBuf.byteLength).toBe(96)
    expect(bytesToHex(claimBuf.subarray(0, 32))).toBe(bytesToHex(principal))
    expect(bytesToHex(claimBuf.subarray(32, 64))).toBe(bytesToHex(heir))
    expect(bytesToHex(claimBuf.subarray(64, 96))).toBe(bytesToHex(salt))

    // System hook INITIALIZE + QUtil.BurnQubicForContract(30)
    const initDesc = describeInitializeHook()
    expect(initDesc.hook).toBe('INITIALIZE')
    expect(initDesc.userCallable).toBe(false)
    expect(initDesc.inputBytes.byteLength).toBe(0)

    const burnBuf = encodeQUtilBurnForContractInput(30)
    expect(burnBuf.byteLength).toBe(4)
    expect(readU32LE(burnBuf, 0)).toBe(30)
  })

  it('decodes getVault (160B), getVaultContactBlobs (422B), getProtocolStats (56B), and getHeirCommitment (184B + 112B v0.1 fallback)', () => {
    const rawVault = new Uint8Array(SIZEOF_GET_VAULT_OUTPUT)
    rawVault[0] = 1
    rawVault[1] = VaultState.ALIVE
    writeU64LE(rawVault, 8, 3n)
    writeI64LE(rawVault, 16, 1_500_000_000n)
    writeU16LE(rawVault, 24, 231)
    writeU16LE(rawVault, 26, 232)
    writeU16LE(rawVault, 28, 4)
    writeU16LE(rawVault, 30, 0)
    writeU16LE(rawVault, 32, 2)
    writeU16LE(rawVault, 34, 2)
    writeU16LE(rawVault, 36, 236)
    writeU16LE(rawVault, 38, 238)
    writeU16LE(rawVault, 40, 0)
    rawVault[42] = 0
    writeU16LE(rawVault, 44, 0)
    writeU32LE(rawVault, 48, 999)
    const activeCommit = makeNonZeroId(0x77)
    rawVault.set(activeCommit, 56)

    const decodedVault = decodeGetVaultOutput(rawVault)
    expect(decodedVault.found).toBe(true)
    expect(decodedVault.state).toBe(VaultState.ALIVE)
    expect(decodedVault.vaultNonce).toBe(3n)
    expect(decodedVault.balanceQu).toBe(1_500_000_000n)
    expect(decodedVault.effectiveGraceDeadlineEpoch).toBe(236)
    expect(decodedVault.claimOpenEpoch).toBe(238)
    expect(decodedVault.lastNudgeTick).toBe(999)
    expect(decodedVault.activeBeneficiaryCommitHex).toBe(bytesToHex(activeCommit, true))
    expect(decodedVault.revealedBeneficiaryIdentity).toBeNull()

    const rawStats = new Uint8Array(SIZEOF_GET_PROTOCOL_STATS_OUTPUT)
    writeU16LE(rawStats, 0, 231)
    writeU16LE(rawStats, 2, 233)
    writeI64LE(rawStats, 8, 10_000_000_000n)
    writeU64LE(rawStats, 16, 42n)
    writeI64LE(rawStats, 24, 99_000_000_000n)
    writeI64LE(rawStats, 32, 5_000_000_000n)
    writeI64LE(rawStats, 40, 12_500_000n)
    writeI64LE(rawStats, 48, 333n)

    const stats = decodeGetProtocolStatsOutput(rawStats)
    expect(stats.launchEpoch).toBe(231)
    expect(stats.currentEpoch).toBe(233)
    expect(stats.currentPerVaultCapQu).toBe(10_000_000_000n)
    expect(stats.activeVaultCount).toBe(42n)
    expect(stats.accumulatedFeeRemainderQu).toBe(333n)

    const rawBlobs = new Uint8Array(SIZEOF_GET_VAULT_CONTACT_BLOBS_OUTPUT)
    rawBlobs[0] = 1
    rawBlobs[1] = 3
    rawBlobs[2] = 88
    rawBlobs[3] = 0
    writeU16LE(rawBlobs, 4, 1)
    const blobs = decodeGetVaultContactBlobsOutput(rawBlobs)
    expect(blobs.found).toBe(true)
    expect(blobs.primaryCipherLen).toBe(88)
    expect(blobs.relayerKeyEpoch).toBe(1)

    // v0.2 184-byte getHeirCommitment_output with appended salt32, pendingSalt32, and epochs
    expect(SIZEOF_GET_HEIR_COMMITMENT_OUTPUT).toBe(184)
    const rawHeir = new Uint8Array(SIZEOF_GET_HEIR_COMMITMENT_OUTPUT)
    const chainSalt = makeNonZeroId(0x21)
    const pendingSalt = makeNonZeroId(0x32)
    rawHeir[0] = 1
    rawHeir[1] = VaultState.ALIVE
    rawHeir.set(activeCommit, 8)
    writeU16LE(rawHeir, 72, 240)
    rawHeir.set(chainSalt, 112)
    rawHeir.set(pendingSalt, 144)
    writeU16LE(rawHeir, 176, 6)
    writeU16LE(rawHeir, 178, 3)
    writeU16LE(rawHeir, 180, 2)
    const heirView = decodeGetHeirCommitmentOutput(rawHeir)
    expect(heirView.found).toBe(true)
    expect(heirView.activeBeneficiaryCommitHex).toBe(bytesToHex(activeCommit, true))
    expect(heirView.pendingBeneficiaryActivationEpoch).toBe(240)
    expect(bytesToHex(heirView.salt32, true)).toBe(bytesToHex(chainSalt, true))
    expect(heirView.saltHex).toBe(bytesToHex(chainSalt, true))
    expect(bytesToHex(heirView.pendingSalt32, true)).toBe(bytesToHex(pendingSalt, true))
    expect(heirView.pendingSaltHex).toBe(bytesToHex(pendingSalt, true))
    expect(heirView.graceEpochs).toBe(6)
    expect(heirView.nudgeEpochs).toBe(3)
    expect(heirView.challengeEpochs).toBe(2)

    // v0.1 112-byte lagging-node fallback: core fields decode, appended fields default to zeros
    const shortHeir = rawHeir.slice(0, SIZEOF_GET_HEIR_COMMITMENT_OUTPUT_V01)
    expect(shortHeir.byteLength).toBe(112)
    const legacyView = decodeGetHeirCommitmentOutput(shortHeir)
    expect(legacyView.found).toBe(true)
    expect(legacyView.activeBeneficiaryCommitHex).toBe(bytesToHex(activeCommit, true))
    expect(legacyView.pendingBeneficiaryActivationEpoch).toBe(240)
    expect(Array.from(legacyView.salt32)).toEqual(new Array(32).fill(0))
    expect(Array.from(legacyView.pendingSalt32)).toEqual(new Array(32).fill(0))
    expect(legacyView.saltHex).toBe('00'.repeat(32))
    expect(legacyView.pendingSaltHex).toBe('00'.repeat(32))
    expect(legacyView.graceEpochs).toBe(0)
    expect(legacyView.nudgeEpochs).toBe(0)
    expect(legacyView.challengeEpochs).toBe(0)
  })

  it('builds, parses, and rebuilds HeirRecoveryKitV1 with optional heirSeed and chain salt', () => {
    const principalPk = makeNonZeroId(0x11)
    const beneficiaryPk = makeNonZeroId(0x22)
    const salt32 = makeNonZeroId(0x33)
    const principalIdentity = publicKey32ToIdentity(principalPk)
    const beneficiaryIdentity = publicKey32ToIdentity(beneficiaryPk)
    const heirSeed = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'

    const built = buildHeirRecoveryKit({
      contractIndex: 30,
      networkLabel: 'Local Testnet',
      principalIdentity,
      beneficiaryIdentity,
      salt32,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      heirSeed,
    })
    expect(built.kit.schema).toBe('qkeep-heir-recovery-kit-v1')
    expect(built.kit.heirSeed).toBe(heirSeed)
    expect(bytesToHex(built.salt32, true)).toBe(bytesToHex(salt32, true))

    const parsed = parseAndVerifyHeirRecoveryKit(JSON.stringify(built.kit))
    expect(parsed.kit.heirSeed).toBe(heirSeed)
    expect(parsed.computedCommitHashHex).toBe(built.kit.commitHashHex)

    // Rebuild kit directly from a 184-byte getHeirCommitment_output
    const commitHash = computeHeirCommitHash(principalPk, beneficiaryPk, salt32)
    const rawCommitment = new Uint8Array(SIZEOF_GET_HEIR_COMMITMENT_OUTPUT)
    rawCommitment[0] = 1
    rawCommitment[1] = VaultState.ALIVE
    rawCommitment.set(commitHash, 8)
    rawCommitment.set(salt32, 112)
    writeU16LE(rawCommitment, 176, 8)
    writeU16LE(rawCommitment, 178, 3)
    writeU16LE(rawCommitment, 180, 2)

    const decoded = decodeGetHeirCommitmentOutput(rawCommitment)
    const rebuilt = rebuildKitFromChainCommitment({
      commitment: decoded,
      contractIndex: 30,
      networkLabel: 'Local Testnet',
      principalIdentity,
      beneficiaryIdentity,
    })
    expect(rebuilt.kit.schema).toBe('qkeep-heir-recovery-kit-v1')
    expect(rebuilt.kit.source).toBe('chain-redownload')
    expect(rebuilt.kit.saltHex).toBe(bytesToHex(salt32, true))
    expect(rebuilt.kit.commitHashHex).toBe(bytesToHex(commitHash, true))
    expect(rebuilt.kit.graceEpochs).toBe(8)
    expect(rebuilt.kit.nudgeEpochs).toBe(3)
    expect(rebuilt.kit.challengeEpochs).toBe(2)
    expect(rebuilt.kit.heirSeed).toBeUndefined()
    expect(rebuilt.commitMatches).toBe(true)

    const reParsed = parseAndVerifyHeirRecoveryKit(JSON.stringify(rebuilt.kit))
    expect(reParsed.kit.source).toBe('chain-redownload')
    expect(reParsed.computedCommitHashHex).toBe(bytesToHex(commitHash, true))
  })

  it('seals and opens libsodium-compatible crypto_box_seal contact blobs within 208 bytes', () => {
    const relayerKeys = nacl.box.keyPair()
    const pubHex = bytesToHex(relayerKeys.publicKey)

    const encoded = encodeContactFieldsTo208(
      {
        principalTelegram: '@sazan_qubic',
        principalEmail: 'sazan@example.org',
        heirTelegram: '@heir_qubic',
      },
      pubHex,
    )

    expect(encoded.bytes208.byteLength).toBe(208)
    expect(encoded.cipherLen).toBeGreaterThan(48)
    expect(encoded.cipherLen).toBeLessThanOrEqual(208)
    expect(encoded.notifyFlags).toBe(NOTIFY_FLAG_PRINCIPAL | NOTIFY_FLAG_HEIR)

    const sealedSlice = encoded.bytes208.subarray(0, encoded.cipherLen)
    const opened = cryptoBoxSealOpen(sealedSlice, relayerKeys.publicKey, relayerKeys.secretKey)
    const json = JSON.parse(bytesToUtf8(opened)) as Record<string, string>
    expect(json.pt).toBe('@sazan_qubic')
    expect(json.pe).toBe('sazan@example.org')
    expect(json.ht).toBe('@heir_qubic')

    // Direct primitive round-trip
    const directCipher = cryptoBoxSeal(new Uint8Array([9, 8, 7]), relayerKeys.publicKey)
    expect(
      Array.from(cryptoBoxSealOpen(directCipher, relayerKeys.publicKey, relayerKeys.secretKey)),
    ).toEqual([9, 8, 7])
  })

  it('computes green (>14d), amber (<=7d), and crimson (<=72h / NUDGING / CLAIMABLE) badge states', () => {
    const rawVault = new Uint8Array(SIZEOF_GET_VAULT_OUTPUT)
    rawVault[0] = 1
    rawVault[1] = VaultState.ALIVE
    writeU64LE(rawVault, 8, 1n)
    writeU16LE(rawVault, 36, 240) // effectiveGraceDeadlineEpoch
    writeU16LE(rawVault, 38, 242) // claimOpenEpoch
    writeU16LE(rawVault, 40, 244) // claimFinalizeEpoch
    const aliveVault = decodeGetVaultOutput(rawVault)

    // 3 epochs left = 21d (>14d) -> Green, no notification
    const green = evaluateVaultDeadline({ vault: aliveVault, currentEpoch: 237 })
    expect(green.urgency).toBe('healthy')
    expect(green.badgeColor).toBe(BADGE_COLORS.healthy)
    expect(green.badgeText).toBe('21d')
    expect(green.shouldNotify).toBe(false)

    // 1 epoch left = 7d (<=7d) -> Amber + warning notification
    const amber = evaluateVaultDeadline({ vault: aliveVault, currentEpoch: 239 })
    expect(amber.urgency).toBe('warning')
    expect(amber.badgeColor).toBe(BADGE_COLORS.warning)
    expect(amber.badgeText).toBe('7d')
    expect(amber.shouldNotify).toBe(true)

    // <=72h remaining -> Crimson + urgent notification
    const crimson72 = evaluateVaultDeadline({
      vault: aliveVault,
      currentEpoch: 239,
      remainingHoursOverride: 48,
    })
    expect(crimson72.urgency).toBe('critical')
    expect(crimson72.badgeColor).toBe(BADGE_COLORS.critical)
    expect(crimson72.badgeText).toBe('48h')
    expect(crimson72.shouldNotify).toBe(true)

    // CLAIMABLE -> Crimson VETO
    rawVault[1] = VaultState.CLAIMABLE
    const claimableEval = evaluateVaultDeadline({
      vault: decodeGetVaultOutput(rawVault),
      currentEpoch: 242,
    })
    expect(claimableEval.urgency).toBe('critical')
    expect(claimableEval.badgeText).toBe('VETO')
    expect(claimableEval.shouldNotify).toBe(true)
  })

  it('handles Bob JSON-RPC async nonce polling and automatic Live REST fallback', async () => {
    const statsBuf = new Uint8Array(SIZEOF_GET_PROTOCOL_STATS_OUTPUT)
    writeU16LE(statsBuf, 0, 231)
    writeU16LE(statsBuf, 2, 235)
    writeI64LE(statsBuf, 8, 10_000_000_000n)
    writeU64LE(statsBuf, 16, 7n)

    let seenNonce: number | undefined
    let pollCount = 0

    const mockJsonRpcFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        method: string
        params: Array<{ nonce?: number }>
      }
      if (body.method === 'qubic_querySmartContract') {
        pollCount++
        if (pollCount === 1) {
          seenNonce = body.params[0]?.nonce
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: { pending: true, data: null } }),
            { status: 200 },
          )
        }
        // Second poll must reuse exact same nonce
        expect(body.params[0]?.nonce).toBe(seenNonce)
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: { pending: false, data: bytesToHex(statsBuf) },
          }),
          { status: 200 },
        )
      }
      if (body.method === 'qubic_broadcastTransaction') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xaccepted' }), {
          status: 200,
        })
      }
      return new Response('Not found', { status: 404 })
    })

    const bobClient = new QKeepRpcClient(
      { ...LOCAL_TESTNET_PRESET, fallbackRpcUrls: [] },
      mockJsonRpcFetch as unknown as typeof fetch,
    )
    const stats = await bobClient.getProtocolStats()
    expect(pollCount).toBe(2)
    expect(stats.currentEpoch).toBe(235)
    expect(stats.activeVaultCount).toBe(7n)

    // Sign a real createVault tx (v0.2 496B input) and broadcast over JSON-RPC
    const signed = await buildAndSignQubicTransaction({
      seedInput: 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc',
      destinationPublicKey32: contractIndexToPublicKey32(30),
      amount: 100_000_000n,
      tick: 5000,
      inputType: QKeepProcedureId.createVault,
      inputBytes: encodeCreateVaultInput({
        beneficiaryCommitHash32: makeNonZeroId(0x99),
        salt32: makeNonZeroId(0xaa),
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
      }),
    })
    const receipt = await bobClient.broadcastTransaction(signed.signedTx)
    expect(receipt.txId).toBe(signed.txId)
    expect(receipt.endpointUsed).toBe('http://127.0.0.1:50420/qubic')

    // Verify getHeirCommitment (fn 4, 184B v0.2 output) accepts both Uint8Array and identity string
    const rawCommitment = new Uint8Array(SIZEOF_GET_HEIR_COMMITMENT_OUTPUT)
    const expectedSalt = makeNonZeroId(0x42)
    rawCommitment[0] = 1
    rawCommitment[1] = VaultState.ALIVE
    rawCommitment.set(makeNonZeroId(0x99), 8)
    rawCommitment.set(expectedSalt, 112)
    writeU16LE(rawCommitment, 176, 4)
    writeU16LE(rawCommitment, 178, 2)
    writeU16LE(rawCommitment, 180, 2)

    const mockCommitmentFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { inputType?: number; inputSize?: number }
      expect(body.inputType).toBe(4)
      expect(body.inputSize).toBe(32)
      return new Response(JSON.stringify({ responseData: bytesToBase64(rawCommitment) }), {
        status: 200,
      })
    })
    const commitClient = new QKeepRpcClient(
      { ...LOCAL_TESTNET_PRESET, primaryRpcUrl: 'http://127.0.0.1:41841', fallbackRpcUrls: [] },
      mockCommitmentFetch as unknown as typeof fetch,
    )
    const principalPk32 = makeNonZeroId(0x55)
    const fromPk = await commitClient.getHeirCommitment(principalPk32)
    expect(fromPk.found).toBe(true)
    expect(fromPk.saltHex).toBe(bytesToHex(expectedSalt, true))
    expect(fromPk.graceEpochs).toBe(4)

    const fromId = await commitClient.getHeirCommitment(publicKey32ToIdentity(principalPk32))
    expect(fromId.saltHex).toBe(bytesToHex(expectedSalt, true))

    // Verify automatic fallback from 404 `/qubic` to `/live/v1/querySmartContract` on rpc.qubic.org
    const mockFallbackFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/qubic')) {
        return new Response('Not Found', { status: 404 })
      }
      if (url.endsWith('/live/v1/querySmartContract')) {
        return new Response(JSON.stringify({ responseData: bytesToBase64(statsBuf) }), {
          status: 200,
        })
      }
      return new Response('Unexpected URL', { status: 500 })
    })

    const mainnetClient = new QKeepRpcClient(
      MAINNET_PRESET,
      mockFallbackFetch as unknown as typeof fetch,
    )
    const fallbackStats = await mainnetClient.getProtocolStats()
    expect(fallbackStats.currentEpoch).toBe(235)
  })
})

it('QKeepRpcClient calls fetch with the global receiver (Chrome Illegal-invocation guard)', async () => {
  // Real-Chrome bug (found via LevelDB forensics of Sazan's popup): calling the stored
  // fetch reference as a client method threw "Failed to execute 'fetch': Illegal invocation"
  // because native fetch requires the global receiver. Mocks ignore `this`, so only a
  // strict-receiver mock reproduces it.
  const strictFetch = function (this: unknown): Promise<Response> {
    if (this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch': Illegal invocation")
    }
    return Promise.resolve(
      new Response(JSON.stringify({ responseData: bytesToBase64(new Uint8Array(56)) }), {
        status: 200,
      }),
    )
  }
  const client = new QKeepRpcClient(
    { ...LOCAL_TESTNET_PRESET, primaryRpcUrl: 'http://127.0.0.1:41841', fallbackRpcUrls: [] },
    strictFetch as unknown as typeof fetch,
  )
  await expect(client.getProtocolStats()).resolves.toBeDefined()
})
