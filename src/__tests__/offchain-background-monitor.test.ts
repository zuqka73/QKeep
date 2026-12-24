import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pollVaultAndSyncBadge } from '../extension/background'
import { computeHeirCommitHash } from '../lib/crypto/k12'
import {
  buildAndSignQubicTransaction,
  deriveAccountFromSeedInput,
} from '../lib/crypto/qubic-keys'
import { bytesToBase64 } from '../lib/encoding'
import { clearMemoryStorageForTests } from '../lib/keystore/storage'
import { saveEncryptedKeystore } from '../lib/keystore/vault-keystore'
import {
  computeKitCheckTag4,
  encodeOffchainHeartbeatAnchor,
} from '../lib/qkeep/offchain-anchor'
import { QKEEP_OFFCHAIN_INPUT_TYPE } from '../lib/qkeep/offchain-types'
import { MAINNET_OFFCHAIN_PRESET, saveNetworkSettings } from '../lib/rpc/client'

const PRINCIPAL_SEED = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'
const HEIR_SEED = 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcd'

describe('MV3 Background Worker Off-Chain Mode Polling & Balance Drain Alert', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    clearMemoryStorageForTests()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('polls off-chain vault state and raises ALRT if protected Qu balance drains while ALIVE', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_SEED)
    const salt = new Uint8Array(32).fill(0x19)
    const commit = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt)
    const tag4 = computeKitCheckTag4(commit, salt)

    await saveEncryptedKeystore({
      seedInput: PRINCIPAL_SEED,
      passphrase: 'background-test-passphrase',
      kdf: 'argon2id',
      argon2Params: { memoryKiB: 256, timeCost: 2, parallelism: 1 },
    })
    await saveNetworkSettings({ ...MAINNET_OFFCHAIN_PRESET, fallbackRpcUrls: [] })

    const payload = encodeOffchainHeartbeatAnchor({
      beneficiaryCommitHash32: commit,
      kitCheckTag4: tag4,
      vaultNonce: 1n,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      anchorEpochHint: 235,
    })
    const signed = await buildAndSignQubicTransaction({
      seedInput: PRINCIPAL_SEED,
      destinationPublicKey32: principal.publicKey32,
      amount: 0n,
      tick: 33_000_100,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytes: payload,
    })
    const sig64 = signed.signedTx.slice(signed.signedTx.byteLength - 64)

    let reportedBalance = '500000000'
    let currentTick = 33_600_100

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/live/v1/tick-info')) {
        return new Response(
          JSON.stringify({ tickInfo: { tick: currentTick, epoch: 236, initialTick: 33_600_000 } }),
          { status: 200 },
        )
      }
      if (url.includes('/live/v1/balances/')) {
        return new Response(
          JSON.stringify({
            balance: { id: principal.identity, balance: reportedBalance, validForTick: currentTick },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getLastProcessedTick')) {
        return new Response(
          JSON.stringify({ tickNumber: currentTick, epoch: 236, intervalInitialTick: 33_600_000 }),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getProcessedTickIntervals')) {
        return new Response(
          JSON.stringify([
            { epoch: 235, firstTick: 33_000_000, lastTick: 33_599_999 },
            { epoch: 236, firstTick: 33_600_000, lastTick: 34_199_999 },
          ]),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getTransactionsForIdentity')) {
        return new Response(
          JSON.stringify({
            validForTick: currentTick,
            hits: { total: 1, from: 0, size: 100 },
            transactions: [
              {
                hash: signed.txId,
                source: principal.identity,
                destination: principal.identity,
                amount: '0',
                tickNumber: 33_000_100,
                timestamp: '1719842400000',
                inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
                inputSize: 64,
                inputData: bytesToBase64(payload),
                signature: bytesToBase64(sig64),
                moneyFlew: false,
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response('Not Found', { status: 404 })
    }) as unknown as typeof fetch

    // 1. Healthy off-chain poll (3 epochs = ~21d remaining)
    const snap1 = await pollVaultAndSyncBadge()
    expect(snap1.error).toBeNull()
    expect(snap1.vaultMode).toBe('offchain')
    expect(snap1.urgency).toBe('healthy')
    expect(snap1.badgeText).toBe('21d')

    // 2. Simulated unexpected balance drain to 0 while still ALIVE -> critical ALRT
    reportedBalance = '0'
    currentTick = 33_600_250
    const snap2 = await pollVaultAndSyncBadge()
    expect(snap2.urgency).toBe('critical')
    expect(snap2.badgeText).toBe('ALRT')
    expect(snap2.headline).toBe('VAULT BALANCE DROPPED')
  })
})
