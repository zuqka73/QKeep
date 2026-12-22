import { argon2idAsync } from '@noble/hashes/argon2'
import { deriveAccountFromSeedInput, parseAndValidateSeedInput } from '../crypto/qubic-keys'
import {
  base64ToBytes,
  bytesToUtf8,
  concatBytes,
  utf8ToBytes,
  zeroize,
} from '../encoding'
import { toArrayBuffer } from './vault-keystore'

export type DetectedQubicVaultFormat =
  | 'qubic-net-v2-argon2id'
  | 'qubic-net-v1-pbkdf2'
  | 'qubic-web-vault'

export interface ImportedQubicVaultAccount {
  label: string
  identity: string
  seed: string | null
  watchOnly: boolean
  sourceFormat: DetectedQubicVaultFormat
}

type JsonObject = Record<string, unknown>

function getPropCaseInsensitive<T = unknown>(obj: JsonObject, name: string): T | undefined {
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === lower) {
      return v as T
    }
  }
  return undefined
}

function getStringProp(obj: JsonObject, name: string): string | undefined {
  const val = getPropCaseInsensitive(obj, name)
  return typeof val === 'string' ? val : undefined
}

function getNumberProp(obj: JsonObject, name: string): number | undefined {
  const val = getPropCaseInsensitive(obj, name)
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined
}

async function derivePbkdf2AesKey(
  passwordBytes: Uint8Array,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(passwordBytes),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  )
}

async function aesGcmDecrypt(
  key: CryptoKey,
  iv: Uint8Array,
  cipherAndTag: Uint8Array,
): Promise<Uint8Array> {
  if (cipherAndTag.byteLength < 16) {
    throw new Error('Vault ciphertext is truncated')
  }
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        tagLength: 128,
      },
      key,
      toArrayBuffer(cipherAndTag),
    )
    return new Uint8Array(plain)
  } catch {
    throw new Error('Incorrect vault password or corrupted vault file')
  }
}

/**
 * Decrypts native `Qubic.NET.Wallet` vault envelopes (`Qubic.Services.VaultService`):
 *  - V2: `{ Version: 2, Kdf: "argon2id", KdfParams: { MemoryKiB, TimeCost, Parallelism }, Salt, Nonce, Tag, Data }`
 *  - V1: `{ Salt, Nonce, Tag, Data }` (implicit `pbkdf2-sha256`, 600,000 iterations)
 */
async function importQubicNetNativeVault(
  envelope: JsonObject,
  password: string,
): Promise<ImportedQubicVaultAccount[]> {
  const saltB64 = getStringProp(envelope, 'Salt')
  const nonceB64 = getStringProp(envelope, 'Nonce')
  const tagB64 = getStringProp(envelope, 'Tag')
  const dataB64 = getStringProp(envelope, 'Data')

  if (!saltB64 || !nonceB64 || !tagB64 || !dataB64) {
    throw new Error('Malformed Qubic.NET.Wallet vault envelope')
  }

  const salt = base64ToBytes(saltB64)
  const nonce = base64ToBytes(nonceB64)
  const tag = base64ToBytes(tagB64)
  const ciphertext = base64ToBytes(dataB64)
  const cipherAndTag = concatBytes(ciphertext, tag)

  const rawKdf = (getStringProp(envelope, 'Kdf') ?? '').trim().toLowerCase()
  const kdf = rawKdf || 'pbkdf2-sha256'
  const kdfParamsObj = (getPropCaseInsensitive<JsonObject>(envelope, 'KdfParams') ?? {}) as JsonObject
  const passwordBytes = utf8ToBytes(password)

  let aesKey: CryptoKey
  let sourceFormat: DetectedQubicVaultFormat

  try {
    if (kdf === 'argon2id') {
      sourceFormat = 'qubic-net-v2-argon2id'
      const memoryKiB = getNumberProp(kdfParamsObj, 'MemoryKiB') ?? 64 * 1024
      const timeCost = getNumberProp(kdfParamsObj, 'TimeCost') ?? 3
      const parallelism = getNumberProp(kdfParamsObj, 'Parallelism') ?? 1
      const rawKey = await argon2idAsync(passwordBytes, salt, {
        m: memoryKiB,
        t: timeCost,
        p: parallelism,
        dkLen: 32,
      })
      try {
        aesKey = await crypto.subtle.importKey(
          'raw',
          toArrayBuffer(rawKey),
          { name: 'AES-GCM', length: 256 },
          false,
          ['decrypt'],
        )
      } finally {
        zeroize(rawKey)
      }
    } else if (kdf === 'pbkdf2-sha256') {
      sourceFormat = 'qubic-net-v1-pbkdf2'
      const iterations = getNumberProp(kdfParamsObj, 'Iterations') ?? 600_000
      aesKey = await derivePbkdf2AesKey(passwordBytes, salt, iterations)
    } else {
      throw new Error(`Unsupported Qubic.NET.Wallet KDF: ${kdf}`)
    }
  } finally {
    zeroize(passwordBytes)
  }

  const plainBytes = await aesGcmDecrypt(aesKey, nonce, cipherAndTag)
  try {
    const parsed = JSON.parse(bytesToUtf8(plainBytes)) as unknown
    const rawEntries: JsonObject[] = Array.isArray(parsed)
      ? (parsed as JsonObject[])
      : Array.isArray(getPropCaseInsensitive<unknown[]>(parsed as JsonObject, 'Seeds'))
        ? (getPropCaseInsensitive<JsonObject[]>(parsed as JsonObject, 'Seeds') ?? [])
        : []

    const accounts: ImportedQubicVaultAccount[] = []
    for (const item of rawEntries) {
      const label = getStringProp(item, 'Label') ?? 'Imported Seed'
      const rawSeed = getStringProp(item, 'Seed')?.trim() ?? ''
      if (!rawSeed) continue
      const validated = parseAndValidateSeedInput(rawSeed)
      const derived = await deriveAccountFromSeedInput(validated.normalized)
      accounts.push({
        label,
        identity: derived.identity,
        seed: validated.normalized,
        watchOnly: false,
        sourceFormat,
      })
    }

    if (accounts.length === 0) {
      throw new Error('Vault decrypted successfully, but contains no importable seeds')
    }
    return accounts
  } finally {
    zeroize(plainBytes)
  }
}

/**
 * Decrypts official Web / Mobile `.qubic-vault` files (`QubicVaultImporter.cs`):
 * `{ salt, iv, cipher }` -> PBKDF2-SHA256 (100k) + AES-256-GCM -> `{ privateKey, configuration }`
 * -> unwrap RSA-OAEP-4096 JWK (PBKDF2 100k w/ 16 zero-byte salt, 12 zero-byte IV) -> RSA-OAEP-SHA256 per seed.
 */
async function importQubicWebVault(
  envelope: JsonObject,
  password: string,
): Promise<ImportedQubicVaultAccount[]> {
  const saltB64 = getStringProp(envelope, 'salt')
  const ivB64 = getStringProp(envelope, 'iv')
  const cipherB64 = getStringProp(envelope, 'cipher')

  if (!saltB64 || !ivB64 || !cipherB64) {
    throw new Error('Malformed .qubic-vault envelope')
  }

  const passwordBytes = utf8ToBytes(password)
  let outerKey: CryptoKey
  let unwrapKey: CryptoKey
  try {
    outerKey = await derivePbkdf2AesKey(passwordBytes, base64ToBytes(saltB64), 100_000)
    unwrapKey = await derivePbkdf2AesKey(passwordBytes, new Uint8Array(16), 100_000)
  } finally {
    zeroize(passwordBytes)
  }

  const innerBytes = await aesGcmDecrypt(outerKey, base64ToBytes(ivB64), base64ToBytes(cipherB64))
  try {
    const inner = JSON.parse(bytesToUtf8(innerBytes)) as JsonObject
    const wrappedPkB64 = getStringProp(inner, 'privateKey')
    if (!wrappedPkB64) {
      throw new Error('Missing wrapped RSA privateKey in .qubic-vault')
    }

    const jwkBytes = await aesGcmDecrypt(unwrapKey, new Uint8Array(12), base64ToBytes(wrappedPkB64))
    let rsaPrivateKey: CryptoKey
    try {
      const jwk = JSON.parse(bytesToUtf8(jwkBytes)) as JsonWebKey
      rsaPrivateKey = await crypto.subtle.importKey(
        'jwk',
        { ...jwk, alg: 'RSA-OAEP-256', ext: false, key_ops: ['decrypt'] },
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        false,
        ['decrypt'],
      )
    } finally {
      zeroize(jwkBytes)
    }

    const cfg = (getPropCaseInsensitive<JsonObject>(inner, 'configuration') ?? {}) as JsonObject
    const seeds = getPropCaseInsensitive<JsonObject[]>(cfg, 'seeds') ?? []
    const accounts: ImportedQubicVaultAccount[] = []

    for (const s of seeds) {
      const alias = getStringProp(s, 'alias') || 'Imported Account'
      const publicId = getStringProp(s, 'publicId') || ''
      const isOnlyWatch = Boolean(getPropCaseInsensitive(s, 'isOnlyWatch'))
      const encryptedSeedB64 = getStringProp(s, 'encryptedSeed')

      if (isOnlyWatch || !encryptedSeedB64) {
        accounts.push({
          label: alias,
          identity: publicId,
          seed: null,
          watchOnly: true,
          sourceFormat: 'qubic-web-vault',
        })
        continue
      }

      try {
        const seedBuf = await crypto.subtle.decrypt(
          { name: 'RSA-OAEP' },
          rsaPrivateKey,
          toArrayBuffer(base64ToBytes(encryptedSeedB64)),
        )
        const seedBytes = new Uint8Array(seedBuf)
        try {
          const seedStr = bytesToUtf8(seedBytes).trim()
          const validated = parseAndValidateSeedInput(seedStr)
          const derived = await deriveAccountFromSeedInput(validated.normalized)
          accounts.push({
            label: alias,
            identity: derived.identity,
            seed: validated.normalized,
            watchOnly: false,
            sourceFormat: 'qubic-web-vault',
          })
        } finally {
          zeroize(seedBytes)
        }
      } catch {
        accounts.push({
          label: alias,
          identity: publicId,
          seed: null,
          watchOnly: true,
          sourceFormat: 'qubic-web-vault',
        })
      }
    }

    if (accounts.length === 0) {
      throw new Error('Vault file contains no accounts')
    }
    return accounts
  } finally {
    zeroize(innerBytes)
  }
}

/**
 * Auto-detects and decrypts a Qubic vault file from either:
 *  1. `Qubic.NET.Wallet` native AES-256-GCM vault (V2 Argon2id or V1 PBKDF2-SHA256 600k), or
 *  2. Official Web/Mobile `.qubic-vault` (PBKDF2-SHA256 100k + RSA-OAEP-4096).
 */
export async function importQubicVaultFile(
  fileContent: string | Uint8Array,
  password: string,
): Promise<ImportedQubicVaultAccount[]> {
  if (!password) {
    throw new Error('Vault file password is required')
  }

  let parsed: unknown
  try {
    const text = typeof fileContent === 'string' ? fileContent : bytesToUtf8(fileContent)
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Selected file is not a valid JSON Qubic vault file')
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid Qubic vault envelope structure')
  }

  const obj = parsed as JsonObject
  if (
    getStringProp(obj, 'Salt') !== undefined &&
    getStringProp(obj, 'Nonce') !== undefined &&
    getStringProp(obj, 'Tag') !== undefined &&
    getStringProp(obj, 'Data') !== undefined
  ) {
    return importQubicNetNativeVault(obj, password)
  }

  if (
    getStringProp(obj, 'salt') !== undefined &&
    getStringProp(obj, 'iv') !== undefined &&
    getStringProp(obj, 'cipher') !== undefined
  ) {
    return importQubicWebVault(obj, password)
  }

  throw new Error(
    'Unrecognized vault format: expected Qubic.NET.Wallet (Salt/Nonce/Tag/Data) or .qubic-vault (salt/iv/cipher)',
  )
}
