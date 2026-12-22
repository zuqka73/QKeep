import { privateKeyFromSeed } from '@qubic-labs/core'
import { describe, expect, it } from 'vitest'
import {
  addressToPublicKey32,
  buildAndSignQubicTransaction,
  contractIndexToPublicKey32,
  deriveAccountFromSeedInput,
  generateRandomQubicSeed55,
  isValidQubicAddress,
  isValidQubicTxId,
  parseAndValidateSeedInput,
  publicKey32ToIdentity,
  signRawMessageWithSeed,
  verifyRawMessageSignature,
} from '../lib/crypto/qubic-keys'
import { base64ToBytes, bytesToHex, hexToBytes, readI64LE, readU16LE, readU32LE, readU64LE } from '../lib/encoding'
import { encodeHeartbeatInput } from '../lib/qkeep/codec'
import { QKeepProcedureId } from '../lib/qkeep/constants'

describe('Qubic Address Derivation, Checksum & SchnorrQ Signing', () => {
  const TEST_SEED_55 = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'

  it('validates Qubic 60-char identities and rejects bad checksums (QubicIdentityTests.cs)', () => {
    // Contract index 1 identity: 'B' (=1) in first base-26 digit, zeros thereafter, checksum 'RMID'
    const contractOneIdentity = 'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARMID'
    expect(isValidQubicAddress(contractOneIdentity)).toBe(true)

    const pk = addressToPublicKey32(contractOneIdentity)
    expect(pk.byteLength).toBe(32)
    expect(pk[0]).toBe(1)
    expect(Array.from(pk.subarray(1)).every((b) => b === 0)).toBe(true)
    expect(publicKey32ToIdentity(contractIndexToPublicKey32(1))).toBe(contractOneIdentity)

    // True 32-zero-byte NULL_ID round-trip
    const zeroId = publicKey32ToIdentity(new Uint8Array(32))
    expect(isValidQubicAddress(zeroId)).toBe(true)
    expect(Array.from(addressToPublicKey32(zeroId)).every((b) => b === 0)).toBe(true)

    // Corrupted checksum (AAAA instead of RMID)
    expect(
      isValidQubicAddress('BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'),
    ).toBe(false)
    expect(() =>
      addressToPublicKey32('BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'),
    ).toThrow()
  })

  it('matches QubicCryptTests.cs human-readable tx digest vector', () => {
    const digest = hexToBytes('29A49B5FF4119B698E4F7508A3C5F38686BE4460C7C27D5E84063639A8153C5D')
    const txId = publicKey32ToIdentity(digest, true)
    expect(txId).toBe('ddcokqjpjphtbdahocnutrzglxxdcswdqzqkohcjtceotbgjrqhxkksctpee')
    expect(isValidQubicTxId(txId)).toBe(true)
  })

  it('verifies real Qubic network SchnorrQ signed packet from QubicCryptTests.cs', () => {
    const identity = 'UGQLSPXWWQORKDDJNOQVYRPYPWKDYLBCTOJCQTPRJFUXGTQXJAVACKSDDNMA'
    const publicKey32 = addressToPublicKey32(identity)
    const signedPacket = base64ToBytes(
      'SGFsbG9w3PrF3AvP1/epGGEbt79ZtwuDUP1UrxUKQSxw8Un31EKICNOIoqmuC9W/52M8Xg5islHGdAuPwOCS3OBjHwgA',
    )
    const message = signedPacket.subarray(0, signedPacket.byteLength - 64)
    const signature = signedPacket.subarray(signedPacket.byteLength - 64)

    expect(verifyRawMessageSignature(publicKey32, message, signature)).toBe(true)

    const tampered = new Uint8Array(message)
    tampered[0]! ^= 0xff
    expect(verifyRawMessageSignature(publicKey32, tampered, signature)).toBe(false)
  })

  it('derives identical Qubic identity from 55-char seed and equivalent 64-hex raw subseed', async () => {
    const subSeed32 = await privateKeyFromSeed(TEST_SEED_55, 0)
    const rawHex64 = bytesToHex(subSeed32, false)

    expect(parseAndValidateSeedInput(TEST_SEED_55).kind).toBe('qubic55')
    expect(parseAndValidateSeedInput(`0x${rawHex64}`).kind).toBe('hex64')

    const from55 = await deriveAccountFromSeedInput(TEST_SEED_55)
    const fromHex = await deriveAccountFromSeedInput(`0x${rawHex64.toUpperCase()}`)

    expect(from55.identity).toHaveLength(60)
    expect(isValidQubicAddress(from55.identity)).toBe(true)
    expect(fromHex.identity).toBe(from55.identity)
    expect(bytesToHex(fromHex.publicKey32)).toBe(bytesToHex(from55.publicKey32))
  })

  it('rejects malformed seed strings', () => {
    expect(() => parseAndValidateSeedInput('too_short')).toThrow()
    expect(() => parseAndValidateSeedInput('A'.repeat(55))).toThrow()
    expect(() => parseAndValidateSeedInput('zz'.repeat(32))).toThrow()

    const generated = generateRandomQubicSeed55()
    expect(generated).toMatch(/^[a-z]{55}$/)
  })

  it('signs and verifies raw messages and feeless QKeep heartbeat transactions', async () => {
    const msg = new Uint8Array([1, 2, 3, 4, 5])
    const rawSig = await signRawMessageWithSeed(TEST_SEED_55, msg)
    expect(rawSig.signature64.byteLength).toBe(64)
    expect(verifyRawMessageSignature(rawSig.publicKey32, msg, rawSig.signature64)).toBe(true)

    const destContract30 = contractIndexToPublicKey32(30)
    expect(readU64LE(destContract30, 0)).toBe(30n)
    expect(Array.from(destContract30.subarray(8)).every((b) => b === 0)).toBe(true)

    const heartbeatTx = await buildAndSignQubicTransaction({
      seedInput: TEST_SEED_55,
      destinationPublicKey32: destContract30,
      amount: 0n,
      tick: 123_456,
      inputType: QKeepProcedureId.heartbeat,
      inputBytes: encodeHeartbeatInput(),
    })

    // 80B header + 0B payload + 64B signature = 144B
    expect(heartbeatTx.signedTx.byteLength).toBe(144)
    expect(readI64LE(heartbeatTx.signedTx, 64)).toBe(0n)
    expect(readU32LE(heartbeatTx.signedTx, 72)).toBe(123_456)
    expect(readU16LE(heartbeatTx.signedTx, 76)).toBe(3) // heartbeat procedure ID
    expect(readU16LE(heartbeatTx.signedTx, 78)).toBe(0) // inputSize = 0
    expect(isValidQubicTxId(heartbeatTx.txId)).toBe(true)

    // Verify SchnorrQ signature on the 80-byte unsigned header
    const unsignedPart = heartbeatTx.signedTx.subarray(0, 80)
    const sigPart = heartbeatTx.signedTx.subarray(80, 144)
    expect(verifyRawMessageSignature(heartbeatTx.sourcePublicKey32, unsignedPart, sigPart)).toBe(
      true,
    )
  })
})
