import { argon2idAsync } from '@noble/hashes/argon2'
import {
  deriveAccountFromSeedInput,
  parseAndValidateSeedInput,
  type SeedKind,
} from '../crypto/qubic-keys'
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  utf8ToBytes,
  zeroize,
} from '../encoding'
import { extensionStorage, sessionStorageAdapter, type KeyValueStorage } from './storage'

export const KEYSTORE_STORAGE_KEY = 'qkeep.keystore.v1'
export const KEYSTORE_AAD_TEXT = 'QKEEP-KEYSTORE-V1'
export const SESSION_UNLOCK_STORAGE_KEY = 'qkeep.session.unlockedSeed.v1'

interface CachedSessionSeedRecord {
  identity: string
  seed: string
  unlockedAt: string
}

export type KeystoreKdfType = 'argon2id' | 'pbkdf2-sha256'

export interface Argon2idKdfParams {
  memoryKiB: number
  timeCost: number
  parallelism: number
}

export interface Pbkdf2KdfParams {
  iterations: number
}

export interface EncryptedKeystoreRecord {
  version: 1
  label: string
  identity: string
  seedKind: SeedKind
  kdf: KeystoreKdfType
  argon2Params?: Argon2idKdfParams
  pbkdf2Params?: Pbkdf2KdfParams
  saltB64: string
  ivB64: string
  cipherB64: string
  createdAt: string
}

export interface KeystorePublicMetadata {
  label: string
  identity: string
  seedKind: SeedKind
  kdf: KeystoreKdfType
  createdAt: string
}

export interface CreateKeystoreOptions {
  seedInput: string
  passphrase: string
  label?: string
  kdf?: KeystoreKdfType
  argon2Params?: Argon2idKdfParams
  pbkdf2Params?: Pbkdf2KdfParams
  storage?: KeyValueStorage
}

interface SecretPayloadV1 {
  seed: string
  seedKind: SeedKind
}

/**
 * Default MV3-compatible pure-JS Argon2id parameters (OWASP >19 MiB interactive tier:
 * 32 MiB memory, t=3 iterations, p=1 lane — executes in ~400ms in Chromium V8 without WASM).
 */
export const DEFAULT_ARGON2ID_PARAMS: Argon2idKdfParams = {
  memoryKiB: 32 * 1024,
  timeCost: 3,
  parallelism: 1,
}

export const DEFAULT_PBKDF2_PARAMS: Pbkdf2KdfParams = {
  iterations: 600_000,
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

async function deriveAesGcmKey(
  passphrase: string,
  salt: Uint8Array,
  kdf: KeystoreKdfType,
  argon2Params?: Argon2idKdfParams,
  pbkdf2Params?: Pbkdf2KdfParams,
): Promise<CryptoKey> {
  const passBytes = utf8ToBytes(passphrase)
  try {
    if (kdf === 'argon2id') {
      const params = argon2Params ?? DEFAULT_ARGON2ID_PARAMS
      const rawKey = await argon2idAsync(passBytes, salt, {
        m: params.memoryKiB,
        t: params.timeCost,
        p: params.parallelism,
        dkLen: 32,
      })
      try {
        return await crypto.subtle.importKey(
          'raw',
          toArrayBuffer(rawKey),
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        )
      } finally {
        zeroize(rawKey)
      }
    }

    const iterations = pbkdf2Params?.iterations ?? DEFAULT_PBKDF2_PARAMS.iterations
    const baseKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(passBytes),
      'PBKDF2',
      false,
      ['deriveKey'],
    )
    return await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: toArrayBuffer(salt),
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  } finally {
    zeroize(passBytes)
  }
}

/**
 * Encrypts a Qubic seed (55-char lowercase OR 64-hex raw subseed) with Argon2id -> AES-256-GCM
 * and stores ONLY ciphertext + public identity metadata in `chrome.storage.local`.
 */
export async function saveEncryptedKeystore(
  options: CreateKeystoreOptions,
): Promise<KeystorePublicMetadata> {
  const passphrase = options.passphrase
  if (!passphrase || passphrase.length < 8) {
    throw new Error('Passphrase must be at least 8 characters')
  }

  const validated = parseAndValidateSeedInput(options.seedInput)
  const account = await deriveAccountFromSeedInput(validated.normalized)
  const kdf: KeystoreKdfType = options.kdf ?? 'argon2id'
  const argon2Params = kdf === 'argon2id' ? (options.argon2Params ?? DEFAULT_ARGON2ID_PARAMS) : undefined
  const pbkdf2Params =
    kdf === 'pbkdf2-sha256' ? (options.pbkdf2Params ?? DEFAULT_PBKDF2_PARAMS) : undefined

  const salt = crypto.getRandomValues(new Uint8Array(32))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const aad = utf8ToBytes(KEYSTORE_AAD_TEXT)

  const payloadJson = JSON.stringify({
    seed: validated.normalized,
    seedKind: validated.kind,
  } satisfies SecretPayloadV1)
  const plaintextBytes = utf8ToBytes(payloadJson)

  try {
    const aesKey = await deriveAesGcmKey(passphrase, salt, kdf, argon2Params, pbkdf2Params)
    const cipherBuf = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      aesKey,
      toArrayBuffer(plaintextBytes),
    )

    const record: EncryptedKeystoreRecord = {
      version: 1,
      label: options.label?.trim() || 'QKeep Dedicated Identity',
      identity: account.identity,
      seedKind: account.seedKind,
      kdf,
      argon2Params,
      pbkdf2Params,
      saltB64: bytesToBase64(salt),
      ivB64: bytesToBase64(iv),
      cipherB64: bytesToBase64(new Uint8Array(cipherBuf)),
      createdAt: new Date().toISOString(),
    }

    const store = options.storage ?? extensionStorage
    await store.set(KEYSTORE_STORAGE_KEY, record)

    return {
      label: record.label,
      identity: record.identity,
      seedKind: record.seedKind,
      kdf: record.kdf,
      createdAt: record.createdAt,
    }
  } finally {
    zeroize(plaintextBytes)
  }
}

export async function loadKeystoreRecord(
  storage: KeyValueStorage = extensionStorage,
): Promise<EncryptedKeystoreRecord | null> {
  return storage.get<EncryptedKeystoreRecord>(KEYSTORE_STORAGE_KEY)
}

export async function loadKeystoreMetadata(
  storage: KeyValueStorage = extensionStorage,
): Promise<KeystorePublicMetadata | null> {
  const record = await loadKeystoreRecord(storage)
  if (!record) return null
  return {
    label: record.label,
    identity: record.identity,
    seedKind: record.seedKind,
    kdf: record.kdf,
    createdAt: record.createdAt,
  }
}

export async function clearEncryptedKeystore(
  storage: KeyValueStorage = extensionStorage,
  sessionStore: KeyValueStorage = sessionStorageAdapter,
): Promise<void> {
  await storage.remove(KEYSTORE_STORAGE_KEY)
  await clearCachedSessionSeed(sessionStore)
}

/**
 * Session unlock cache (chrome.storage.session):
 *
 * Security / UX tradeoff:
 *  - `chrome.storage.session` lives strictly in browser RAM and is never written to disk;
 *    it is automatically wiped when the browser closes or when the user clicks Lock / removes
 *    their keystore.
 *  - Caching the decrypted seed after a successful Argon2id unlock avoids re-prompting and
 *    re-running ~400ms Argon2id derivation every time the MV3 popup reopens during an active
 *    session (e.g. funding -> creating vault -> heartbeats).
 *  - Tradeoff: while unlocked, any page/worker within this extension's own origin can read
 *    the cached seed from `chrome.storage.session` until explicit lock or browser exit.
 */
export async function cacheSessionSeed(
  seedInput: string,
  identity: string,
  sessionStore: KeyValueStorage = sessionStorageAdapter,
): Promise<void> {
  const validated = parseAndValidateSeedInput(seedInput)
  const record: CachedSessionSeedRecord = {
    identity,
    seed: validated.normalized,
    unlockedAt: new Date().toISOString(),
  }
  await sessionStore.set(SESSION_UNLOCK_STORAGE_KEY, record)
}

export async function getCachedSessionSeed(
  expectedIdentity?: string,
  sessionStore: KeyValueStorage = sessionStorageAdapter,
): Promise<string | null> {
  const record = await sessionStore.get<CachedSessionSeedRecord>(SESSION_UNLOCK_STORAGE_KEY)
  if (!record?.seed) return null
  if (expectedIdentity && record.identity !== expectedIdentity) {
    return null
  }
  return record.seed
}

export async function hasCachedSessionUnlock(
  expectedIdentity?: string,
  sessionStore: KeyValueStorage = sessionStorageAdapter,
): Promise<boolean> {
  const seed = await getCachedSessionSeed(expectedIdentity, sessionStore)
  return seed !== null
}

export async function clearCachedSessionSeed(
  sessionStore: KeyValueStorage = sessionStorageAdapter,
): Promise<void> {
  await sessionStore.remove(SESSION_UNLOCK_STORAGE_KEY)
}

export async function unlockAndCacheSessionSeed(
  passphrase: string,
  storage: KeyValueStorage = extensionStorage,
  sessionStore: KeyValueStorage = sessionStorageAdapter,
): Promise<KeystorePublicMetadata> {
  return withUnlockedSeed(
    passphrase,
    async (seedInput, metadata) => {
      await cacheSessionSeed(seedInput, metadata.identity, sessionStore)
      return metadata
    },
    storage,
  )
}

/**
 * Checks the memory-only `chrome.storage.session` cache first; if absent, falls back to the
 * Argon2id/PBKDF2 passphrase decryption flow (`withUnlockedSeed`) and re-caches on success.
 */
export async function withUnlockedSeedOrSession<T>(
  passphrase: string | undefined,
  fn: (seedInput: string, metadata: KeystorePublicMetadata) => Promise<T> | T,
  storage: KeyValueStorage = extensionStorage,
  sessionStore: KeyValueStorage = sessionStorageAdapter,
): Promise<T> {
  const metadata = await loadKeystoreMetadata(storage)
  if (!metadata) {
    throw new Error('No QKeep identity vault is configured')
  }

  const cachedSeed = await getCachedSessionSeed(metadata.identity, sessionStore)
  if (cachedSeed) {
    return fn(cachedSeed, metadata)
  }

  if (!passphrase) {
    throw new Error('Passphrase is required to unlock vault signing key')
  }

  return withUnlockedSeed(
    passphrase,
    async (seedInput, unlockedMeta) => {
      await cacheSessionSeed(seedInput, unlockedMeta.identity, sessionStore)
      return fn(seedInput, unlockedMeta)
    },
    storage,
  )
}

/**
 * Decrypts the seed strictly in memory for the duration of `fn`, zeroizing decrypted
 * plaintext byte buffers immediately in `finally`. Never persists unlocked keys.
 */
export async function withUnlockedSeed<T>(
  passphrase: string,
  fn: (seedInput: string, metadata: KeystorePublicMetadata) => Promise<T> | T,
  storage: KeyValueStorage = extensionStorage,
): Promise<T> {
  const record = await loadKeystoreRecord(storage)
  if (!record) {
    throw new Error('No QKeep identity vault is configured')
  }
  if (!passphrase) {
    throw new Error('Passphrase is required to unlock vault signing key')
  }

  const salt = base64ToBytes(record.saltB64)
  const iv = base64ToBytes(record.ivB64)
  const cipher = base64ToBytes(record.cipherB64)
  const aad = utf8ToBytes(KEYSTORE_AAD_TEXT)

  const aesKey = await deriveAesGcmKey(
    passphrase,
    salt,
    record.kdf,
    record.argon2Params,
    record.pbkdf2Params,
  )

  let plainBuf: ArrayBuffer
  try {
    plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      aesKey,
      toArrayBuffer(cipher),
    )
  } catch {
    throw new Error('Incorrect vault passphrase or corrupted keystore')
  }

  const plainBytes = new Uint8Array(plainBuf)
  try {
    const parsed = JSON.parse(bytesToUtf8(plainBytes)) as SecretPayloadV1
    const validated = parseAndValidateSeedInput(parsed.seed)
    return await fn(validated.normalized, {
      label: record.label,
      identity: record.identity,
      seedKind: record.seedKind,
      kdf: record.kdf,
      createdAt: record.createdAt,
    })
  } finally {
    zeroize(plainBytes)
  }
}

export async function verifyKeystorePassphrase(
  passphrase: string,
  storage: KeyValueStorage = extensionStorage,
): Promise<boolean> {
  try {
    await withUnlockedSeed(
      passphrase,
      async (seed, meta) => {
        const derived = await deriveAccountFromSeedInput(seed)
        if (derived.identity !== meta.identity) {
          throw new Error('Identity mismatch')
        }
      },
      storage,
    )
    return true
  } catch {
    return false
  }
}
