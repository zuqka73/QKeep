import { argon2idAsync } from '@noble/hashes/argon2'
import { beforeEach, describe, expect, it } from 'vitest'
import { deriveAccountFromSeedInput } from '../lib/crypto/qubic-keys'
import { bytesToBase64, utf8ToBytes } from '../lib/encoding'
import { importQubicVaultFile } from '../lib/keystore/qubic-net-import'
import { clearMemoryStorageForTests, extensionStorage } from '../lib/keystore/storage'
import {
  KEYSTORE_STORAGE_KEY,
  loadKeystoreRecord,
  saveEncryptedKeystore,
  toArrayBuffer,
  verifyKeystorePassphrase,
  withUnlockedSeed,
} from '../lib/keystore/vault-keystore'

// Fast Argon2id parameters strictly for unit-test speed (RFC 9106 valid minimum m >= 8*p)
const FAST_TEST_ARGON2 = { memoryKiB: 256, timeCost: 2, parallelism: 1 }

describe('Argon2id / AES-256-GCM Keystore & Qubic.NET.Wallet Vault Importers', () => {
  beforeEach(() => {
    clearMemoryStorageForTests()
  })

  it('encrypts 64-hex raw seed with Argon2id + AES-256-GCM without leaking plaintext into storage', async () => {
    const rawHexSeed = '11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff'
    const pass = 'correct-horse-battery-staple'

    const meta = await saveEncryptedKeystore({
      seedInput: `0x${rawHexSeed}`,
      passphrase: pass,
      label: 'Hex64 Test Identity',
      kdf: 'argon2id',
      argon2Params: FAST_TEST_ARGON2,
    })

    expect(meta.seedKind).toBe('hex64')
    expect(meta.kdf).toBe('argon2id')

    const rawStoredJson = JSON.stringify(await extensionStorage.get(KEYSTORE_STORAGE_KEY))
    expect(rawStoredJson).not.toContain(rawHexSeed)
    expect(rawStoredJson).not.toContain(pass)

    const record = await loadKeystoreRecord()
    expect(record?.cipherB64.length).toBeGreaterThan(32)

    const unlocked = await withUnlockedSeed(pass, (seed, m) => ({ seed, id: m.identity }))
    expect(unlocked.seed).toBe(rawHexSeed)
    expect(unlocked.id).toBe(meta.identity)

    expect(await verifyKeystorePassphrase(pass)).toBe(true)
    expect(await verifyKeystorePassphrase('wrong-passphrase')).toBe(false)
    await expect(withUnlockedSeed('wrong-passphrase', (s) => s)).rejects.toThrow()
  })

  it('supports PBKDF2-SHA256 fallback KDF in keystore', async () => {
    const seed55 = 'jvhbyzjinlyutyuhsweuxiwootqoevjqwqmdhjeohrytxjxidpbcfyg'
    const pass = 'pbkdf2-fallback-pass'

    const meta = await saveEncryptedKeystore({
      seedInput: seed55,
      passphrase: pass,
      kdf: 'pbkdf2-sha256',
      pbkdf2Params: { iterations: 10_000 },
    })

    expect(meta.kdf).toBe('pbkdf2-sha256')
    const recovered = await withUnlockedSeed(pass, (s) => s)
    expect(recovered).toBe(seed55)
  })

  it('imports Qubic.NET.Wallet V2 Argon2id AES-256-GCM vault envelope (VaultService.cs)', async () => {
    const seed = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'
    const expectedAccount = await deriveAccountFromSeedInput(seed)
    const password = 'qubic-net-v2-password'
    const salt = crypto.getRandomValues(new Uint8Array(32))
    const nonce = crypto.getRandomValues(new Uint8Array(12))

    const rawKey = await argon2idAsync(utf8ToBytes(password), salt, {
      m: 256,
      t: 2,
      p: 1,
      dkLen: 32,
    })
    const aesKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(rawKey),
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    )

    const payloadJson = JSON.stringify({
      Seeds: [{ Label: 'Main Desktop Seed', Seed: seed, SignedOn: ['test'] }],
      Contacts: [],
    })
    const cipherAndTag = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(nonce), tagLength: 128 },
        aesKey,
        toArrayBuffer(utf8ToBytes(payloadJson)),
      ),
    )
    const data = cipherAndTag.subarray(0, cipherAndTag.byteLength - 16)
    const tag = cipherAndTag.subarray(cipherAndTag.byteLength - 16)

    const envelopeJson = JSON.stringify({
      Version: 2,
      Kdf: 'argon2id',
      KdfParams: { MemoryKiB: 256, TimeCost: 2, Parallelism: 1 },
      Salt: bytesToBase64(salt),
      Nonce: bytesToBase64(nonce),
      Tag: bytesToBase64(tag),
      Data: bytesToBase64(data),
    })

    const imported = await importQubicVaultFile(envelopeJson, password)
    expect(imported).toHaveLength(1)
    expect(imported[0]?.sourceFormat).toBe('qubic-net-v2-argon2id')
    expect(imported[0]?.label).toBe('Main Desktop Seed')
    expect(imported[0]?.seed).toBe(seed)
    expect(imported[0]?.identity).toBe(expectedAccount.identity)

    await expect(importQubicVaultFile(envelopeJson, 'wrong-password')).rejects.toThrow()
  })

  it('imports Qubic.NET.Wallet V1 legacy PBKDF2-SHA256 vault envelope', async () => {
    const seed = 'zyxwvutsrqponmlkjihgfedcbazyxwvutsrqponmlkjihgfedcbazyx'
    const expectedAccount = await deriveAccountFromSeedInput(seed)
    const password = 'legacy-v1-password'
    const salt = crypto.getRandomValues(new Uint8Array(32))
    const nonce = crypto.getRandomValues(new Uint8Array(12))

    const baseKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(utf8ToBytes(password)),
      'PBKDF2',
      false,
      ['deriveKey'],
    )
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations: 10_000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    )

    const legacyArrayPayload = JSON.stringify([{ Label: 'Legacy V1', Seed: seed }])
    const cipherAndTag = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(nonce), tagLength: 128 },
        aesKey,
        toArrayBuffer(utf8ToBytes(legacyArrayPayload)),
      ),
    )

    const envelopeJson = JSON.stringify({
      KdfParams: { Iterations: 10_000 },
      Salt: bytesToBase64(salt),
      Nonce: bytesToBase64(nonce),
      Tag: bytesToBase64(cipherAndTag.subarray(cipherAndTag.byteLength - 16)),
      Data: bytesToBase64(cipherAndTag.subarray(0, cipherAndTag.byteLength - 16)),
    })

    const imported = await importQubicVaultFile(envelopeJson, password)
    expect(imported).toHaveLength(1)
    expect(imported[0]?.sourceFormat).toBe('qubic-net-v1-pbkdf2')
    expect(imported[0]?.identity).toBe(expectedAccount.identity)
    expect(imported[0]?.seed).toBe(seed)
  })

  it('imports Web/Mobile .qubic-vault RSA-OAEP-SHA256 envelope (QubicVaultImporter.cs)', async () => {
    const seed = 'qkeepdevseeddonotuseonmainnetxxxxxxxxxxxxxxxxxxxxxxxxxx'
    const expectedAccount = await deriveAccountFromSeedInput(seed)
    const password = 'web-vault-password'

    // Generate RSA-OAEP keypair (2048-bit in test for fast generation; same OAEP-SHA256 JWK flow as 4096)
    const rsaPair = await crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt'],
    )
    const privJwk = await crypto.subtle.exportKey('jwk', rsaPair.privateKey)
    const encryptedSeedBuf = await crypto.subtle.encrypt(
      { name: 'RSA-OAEP' },
      rsaPair.publicKey,
      toArrayBuffer(utf8ToBytes(seed)),
    )

    const baseKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(utf8ToBytes(password)),
      'PBKDF2',
      false,
      ['deriveKey'],
    )
    const unwrapKey = await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: toArrayBuffer(new Uint8Array(16)),
        iterations: 100_000,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    )
    const wrappedPrivKey = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(new Uint8Array(12)), tagLength: 128 },
        unwrapKey,
        toArrayBuffer(utf8ToBytes(JSON.stringify(privJwk))),
      ),
    )

    const outerSalt = crypto.getRandomValues(new Uint8Array(16))
    const outerIv = crypto.getRandomValues(new Uint8Array(12))
    const outerKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: toArrayBuffer(outerSalt), iterations: 100_000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    )

    const innerJson = JSON.stringify({
      privateKey: bytesToBase64(wrappedPrivKey),
      configuration: {
        seeds: [
          {
            alias: 'Web Wallet Account',
            publicId: expectedAccount.identity,
            encryptedSeed: bytesToBase64(new Uint8Array(encryptedSeedBuf)),
            isOnlyWatch: false,
          },
        ],
      },
    })
    const outerCipher = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(outerIv), tagLength: 128 },
        outerKey,
        toArrayBuffer(utf8ToBytes(innerJson)),
      ),
    )

    const fileJson = JSON.stringify({
      salt: bytesToBase64(outerSalt),
      iv: bytesToBase64(outerIv),
      cipher: bytesToBase64(outerCipher),
    })

    const imported = await importQubicVaultFile(fileJson, password)
    expect(imported).toHaveLength(1)
    expect(imported[0]?.sourceFormat).toBe('qubic-web-vault')
    expect(imported[0]?.identity).toBe(expectedAccount.identity)
    expect(imported[0]?.seed).toBe(seed)
  })
})
