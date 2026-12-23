import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computeHeirCommitHash } from '../lib/crypto/k12'
import {
  buildAndSignQubicTransaction,
  deriveAccountFromSeedInput,
} from '../lib/crypto/qubic-keys'
import { bytesToBase64, bytesToHex, writeU16LE } from '../lib/encoding'
import { clearMemoryStorageForTests, extensionStorage } from '../lib/keystore/storage'
import { evaluateVaultDeadline } from '../lib/monitor/deadline'
import { SIZEOF_GET_PROTOCOL_STATS_OUTPUT, SIZEOF_GET_VAULT_OUTPUT } from '../lib/qkeep/codec'
import { VaultState } from '../lib/qkeep/constants'
import {
  computeKitCheckTag4,
  encodeOffchainHeartbeatAnchor,
} from '../lib/qkeep/offchain-anchor'
import { QKEEP_OFFCHAIN_INPUT_TYPE } from '../lib/qkeep/offchain-types'
import {
  createVaultViewProvider,
  recordPendingOffchainTx,
} from '../lib/qkeep/vault-provider'
import {
  LOCAL_TESTNET_PRESET,
  MAINNET_OFFCHAIN_PRESET,
  MAINNET_PRESET,
  QKeepRpcClient,
  resolveVaultMode,
} from '../lib/rpc/client'

const PRINCIPAL_SEED = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'
const HEIR_SEED = 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcd'
const STRANGER_SEED = 'cdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcde'

describe('Off-Chain RPC Archive Client, Defensive Filtering & VaultViewProvider', () => {
  beforeEach(() => {
    clearMemoryStorageForTests()
  })

  it('resolves vaultMode accurately across presets and explicit overrides', () => {
    expect(resolveVaultMode(MAINNET_OFFCHAIN_PRESET)).toBe('offchain')
    expect(resolveVaultMode(LOCAL_TESTNET_PRESET)).toBe('contract')
    expect(resolveVaultMode(MAINNET_PRESET)).toBe('contract')
    expect(resolveVaultMode({ ...LOCAL_TESTNET_PRESET, vaultMode: 'offchain' })).toBe('offchain')
  })

  it('enforces client-side filter rule and retries once without filters on HTTP 400', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_SEED)
    const stranger = await deriveAccountFromSeedInput(STRANGER_SEED)

    const salt = new Uint8Array(32).fill(0x31)
    const commit = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt)
    const tag4 = computeKitCheckTag4(commit, salt)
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
      tick: 34_150_220,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytes: payload,
    })
    const sig64 = signed.signedTx.slice(signed.signedTx.byteLength - 64)

    const requestBodies: Array<Record<string, unknown>> = []
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/query/v1/getTransactionsForIdentity')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        requestBodies.push(body)
        // First request with `filters` simulates an archive mirror returning HTTP 400
        if ('filters' in body) {
          return new Response(JSON.stringify({ error: 'filters unsupported' }), { status: 400 })
        }
        // Second request (no filters) returns mixed txs including incoming dust spam & wrong inputType
        return new Response(
          JSON.stringify({
            validForTick: 34_150_230,
            hits: { total: 3, from: 0, size: 100 },
            transactions: [
              {
                hash: signed.txId,
                source: principal.identity,
                destination: principal.identity,
                amount: '0',
                tickNumber: 34_150_220,
                timestamp: '1719842400000',
                inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
                inputSize: payload.byteLength,
                inputData: bytesToBase64(payload),
                signature: bytesToBase64(sig64),
                moneyFlew: false,
              },
              {
                hash: 'a'.repeat(60),
                source: stranger.identity,
                destination: principal.identity,
                amount: '1',
                tickNumber: 34_150_222,
                timestamp: '1719842402000',
                inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
                inputSize: 0,
                inputData: '',
                signature: '',
                moneyFlew: true,
              },
              {
                hash: 'b'.repeat(60),
                source: principal.identity,
                destination: heir.identity,
                amount: '500',
                tickNumber: 34_150_225,
                timestamp: '1719842405000',
                inputType: 0,
                inputSize: 0,
                inputData: '',
                signature: '',
                moneyFlew: true,
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response('Not Found', { status: 404 })
    })

    const rpc = new QKeepRpcClient(
      { ...MAINNET_OFFCHAIN_PRESET, fallbackRpcUrls: [] },
      mockFetch as unknown as typeof fetch,
    )
    const page = await rpc.getTransactionsForIdentity({
      identity: principal.identity,
      sourceFilter: principal.identity,
      inputTypeFilter: QKEEP_OFFCHAIN_INPUT_TYPE,
    })

    expect(requestBodies).toHaveLength(2)
    expect(requestBodies[0]?.filters).toEqual({
      source: principal.identity,
      inputType: String(QKEEP_OFFCHAIN_INPUT_TYPE),
    })
    expect(requestBodies[1]?.filters).toBeUndefined()

    // Defensive client-side filter kept ONLY the principal's 0x514B tx
    expect(page.rawReturnedCount).toBe(3)
    expect(page.transactions).toHaveLength(1)
    expect(page.transactions[0]?.hash).toBe(signed.txId)
  })

  it('reconciles OffchainVaultViewProvider across cold-start, incremental cache, optimistic pending, and drop rollback', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_SEED)
    const salt = new Uint8Array(32).fill(0x44)
    const commit = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt)
    const tag4 = computeKitCheckTag4(commit, salt)

    const hbEp231Payload = encodeOffchainHeartbeatAnchor({
      beneficiaryCommitHash32: commit,
      kitCheckTag4: tag4,
      vaultNonce: 1n,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      anchorEpochHint: 231,
    })
    const hbEp231Signed = await buildAndSignQubicTransaction({
      seedInput: PRINCIPAL_SEED,
      destinationPublicKey32: principal.publicKey32,
      amount: 0n,
      tick: 30_600_100,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytes: hbEp231Payload,
    })
    const hbEp231Sig = hbEp231Signed.signedTx.slice(hbEp231Signed.signedTx.byteLength - 64)

    let liveTick = 32_400_100
    let archiverTick = 32_400_095
    let liveEpoch = 234
    let archiveCallCount = 0
    let lastMinTickSeen: string | undefined

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/live/v1/tick-info')) {
        return new Response(
          JSON.stringify({
            tickInfo: { tick: liveTick, epoch: liveEpoch, initialTick: 32_400_000 },
          }),
          { status: 200 },
        )
      }
      if (url.includes('/live/v1/balances/')) {
        return new Response(
          JSON.stringify({
            balance: {
              id: principal.identity,
              balance: '750000000',
              incomingAmount: '750000000',
              outgoingAmount: '0',
              validForTick: liveTick,
            },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getLastProcessedTick')) {
        return new Response(
          JSON.stringify({
            tickNumber: archiverTick,
            epoch: liveEpoch,
            intervalInitialTick: 32_400_000,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getProcessedTickIntervals')) {
        return new Response(
          JSON.stringify([
            { epoch: 231, firstTick: 30_600_000, lastTick: 31_199_999 },
            { epoch: 232, firstTick: 31_200_000, lastTick: 31_799_999 },
            { epoch: 233, firstTick: 31_800_000, lastTick: 32_399_999 },
            { epoch: 234, firstTick: 32_400_000, lastTick: 32_999_999 },
          ]),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getTransactionsForIdentity')) {
        archiveCallCount++
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          ranges?: { tickNumber?: { gte?: string } }
        }
        lastMinTickSeen = body.ranges?.tickNumber?.gte
        const includeEp231 = !lastMinTickSeen || Number(lastMinTickSeen) <= 30_600_100
        return new Response(
          JSON.stringify({
            validForTick: archiverTick,
            hits: { total: includeEp231 ? 1 : 0, from: 0, size: 100 },
            transactions: includeEp231
              ? [
                  {
                    hash: hbEp231Signed.txId,
                    source: principal.identity,
                    destination: principal.identity,
                    amount: '0',
                    tickNumber: 30_600_100,
                    timestamp: '1719842400000',
                    inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
                    inputSize: 64,
                    inputData: bytesToBase64(hbEp231Payload),
                    signature: bytesToBase64(hbEp231Sig),
                    moneyFlew: false,
                  },
                ]
              : [],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/query/v1/getTransactionByHash')) {
        return new Response(JSON.stringify({ message: 'not found' }), { status: 404 })
      }
      return new Response('Not Found', { status: 404 })
    })

    const settings = { ...MAINNET_OFFCHAIN_PRESET, fallbackRpcUrls: [] }
    const rpc = new QKeepRpcClient(settings, mockFetch as unknown as typeof fetch)
    const provider = createVaultViewProvider(rpc, settings, extensionStorage)
    expect(provider.mode).toBe('offchain')

    // 1. Cold start: full scan (no gte range), derives ALIVE at Ep 234 (deadline Ep 235)
    const snap1 = await provider.getVaultView(principal.identity)
    expect(archiveCallCount).toBe(1)
    expect(lastMinTickSeen).toBeUndefined()
    expect(snap1.vault.found).toBe(true)
    expect(snap1.vault.state).toBe(VaultState.ALIVE)
    expect(snap1.vault.effectiveGraceDeadlineEpoch).toBe(235)
    expect(snap1.vault.balanceQu).toBe(750_000_000n)

    // 2. Second poll + optimistic pending heartbeat at Ep 234 (targetTick = 32,400_120 > archiverTick)
    const pendingPayload = encodeOffchainHeartbeatAnchor({
      beneficiaryCommitHash32: commit,
      kitCheckTag4: tag4,
      vaultNonce: 1n,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      anchorEpochHint: 234,
    })
    const pendingSigned = await buildAndSignQubicTransaction({
      seedInput: PRINCIPAL_SEED,
      destinationPublicKey32: principal.publicKey32,
      amount: 0n,
      tick: 32_400_120,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytes: pendingPayload,
    })
    await recordPendingOffchainTx(
      {
        txId: pendingSigned.txId,
        sourceIdentity: principal.identity,
        destinationIdentity: principal.identity,
        amountQuString: '0',
        targetTick: 32_400_120,
        signedAtEpoch: 234,
        inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
        inputBytesHex: bytesToHex(pendingPayload),
        createdAt: new Date().toISOString(),
      },
      extensionStorage,
    )

    const snap2 = await provider.getVaultView(principal.identity)
    expect(archiveCallCount).toBe(2)
    expect(Number(lastMinTickSeen)).toBe(32_400_090) // incremental watermark - 5
    expect(snap2.vault.effectiveGraceDeadlineEpoch).toBe(238) // optimistically advanced!
    if (snap2.vault.provenance.mode === 'offchain') {
      expect(snap2.vault.provenance.anchorStatus).toBe('pending-confirmation')
    }

    // 3. Archiver advances past 32_400_120 WITHOUT the tx landing -> automatic rollback!
    liveTick = 32_400_150
    archiverTick = 32_400_145
    const snap3 = await provider.getVaultView(principal.identity)
    expect(snap3.vault.effectiveGraceDeadlineEpoch).toBe(235) // rolled back to chain truth!
    if (snap3.vault.provenance.mode === 'offchain') {
      expect(snap3.vault.provenance.anchorStatus).toBe('anchored')
      expect(snap3.vault.provenance.droppedPendingTxIds).toContain(pendingSigned.txId)
    }
  })

  it('routes ContractVaultViewProvider cleanly when settings are in contract mode', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const rawVault = new Uint8Array(SIZEOF_GET_VAULT_OUTPUT)
    rawVault[0] = 1
    rawVault[1] = VaultState.ALIVE
    writeU16LE(rawVault, 36, 240)
    const rawStats = new Uint8Array(SIZEOF_GET_PROTOCOL_STATS_OUTPUT)
    writeU16LE(rawStats, 0, 231)
    writeU16LE(rawStats, 2, 236)

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/live/v1/tick-info')) {
        return new Response(JSON.stringify({ tickInfo: { tick: 50_000, epoch: 236 } }), {
          status: 200,
        })
      }
      if (url.includes('/live/v1/balances/')) {
        return new Response(JSON.stringify({ balance: { balance: '1000000000' } }), {
          status: 200,
        })
      }
      if (url.endsWith('/live/v1/querySmartContract')) {
        return new Response(JSON.stringify({ responseData: bytesToBase64(rawVault) }), {
          status: 200,
        })
      }
      return new Response(JSON.stringify({ responseData: bytesToBase64(rawStats) }), {
        status: 200,
      })
    })

    const settings = {
      ...LOCAL_TESTNET_PRESET,
      primaryRpcUrl: 'http://127.0.0.1:41841',
      fallbackRpcUrls: [],
    }
    const rpc = new QKeepRpcClient(settings, mockFetch as unknown as typeof fetch)
    const provider = createVaultViewProvider(rpc, settings, extensionStorage)
    expect(provider.mode).toBe('contract')

    const snap = await provider.getVaultView(principal.identity)
    expect(snap.vault.mode).toBe('contract')
    expect(snap.vault.effectiveGraceDeadlineEpoch).toBe(240)
    expect(evaluateVaultDeadline({ vault: snap.vault, currentEpoch: snap.currentEpoch }).badgeText).toBe(
      '28d',
    )
  })
})

const LIVE_SMOKE_ENABLED =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.QKEEP_LIVE_SMOKE === '1'

describe.skipIf(!LIVE_SMOKE_ENABLED)(
  'Live Qubic Mainnet Read-Only Archive Smoke (QKEEP_LIVE_SMOKE=1)',
  () => {
    it('queries live rpc.qubic.org tick-info, getLastProcessedTick, intervals, and identity history', async () => {
      const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)
      const [tickSnap, lastProc, intervals, page] = await Promise.all([
        rpc.getTickSnapshot(),
        rpc.getLastProcessedTick(),
        rpc.getProcessedTickIntervals(),
        rpc.getTransactionsForIdentity({
          identity: 'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARMID',
          size: 5,
        }),
      ])
      expect(tickSnap.tick).toBeGreaterThan(0)
      expect(lastProc.tickNumber).toBeGreaterThan(0)
      expect(intervals.length).toBeGreaterThan(0)
      expect(Array.isArray(page.transactions)).toBe(true)
    }, 20_000)
  },
)
