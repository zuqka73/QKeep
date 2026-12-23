// Claim-window simulation against REAL chain data. Opt-in:
//   QKEEP_CLAIMSIM=1 npx vitest run src/__tests__/offchain-claimwindow-sim.test.ts
//
// Takes the real anchored vault from the latest heir-E2E artifact (test-artifacts/),
// pulls its actual anchor tx from the Query V1 archive, decodes the on-chain QKP1
// payload, and drives reconcileOffchainVaultState through the FULL claim-window
// progression with a simulated clock:
//   ep(anchor) ALIVE -> ep(graceEnd) NUDGING -> ep(claimOpen)+initiate CLAIMABLE
//   -> ep(finalize) finalize-eligible.
// Proves the claim-window logic tonight instead of waiting ~6 weeks for the
// real epoch to mature.
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addressToPublicKey32, deriveAccountFromSeedInput } from '../lib/crypto/qubic-keys'
import { hexToBytes } from '../lib/encoding'
import { VaultState } from '../lib/qkeep/constants'
import {
  encodeOffchainClaimInitiateAnchor,
  tryDecodeOffchainAnchor,
} from '../lib/qkeep/offchain-anchor'
import { OffchainAnchorOpcode } from '../lib/qkeep/offchain-types'
import { reconcileOffchainVaultState } from '../lib/qkeep/offchain-state'
import {
  type ProcessedTickInterval,
  type VerifiedOffchainEvent,
} from '../lib/qkeep/offchain-types'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../lib/rpc/client'

const ENABLED = process.env.QKEEP_CLAIMSIM === '1'
const TICKS_PER_EPOCH = 400_000 // synthetic interval width for the simulation

function latestArtifact(): {
  vaultSeed: string
  vaultIdentity: string
  commitHashHex: string
  kit: Record<string, unknown>
} | null {
  try {
    const files = readdirSync('test-artifacts')
      .filter((f) => f.startsWith('heir-e2e-') && f.endsWith('.json'))
      .sort()
    if (!files.length) return null
    return JSON.parse(readFileSync(`test-artifacts/${files[files.length - 1]}`, 'utf8'))
  } catch {
    return null
  }
}

describe.skipIf(!ENABLED)('Claim-window simulation on real chain anchor', () => {
  it('drives ALIVE -> NUDGING -> CLAIMABLE -> finalize-eligible with a simulated clock', async () => {
    const art = latestArtifact()
    if (!art) throw new Error('no heir-E2E artifact found — run QKEEP_LIVE_HEIR=1 first')
    const vault = await deriveAccountFromSeedInput(art.vaultSeed)
    expect(vault.identity).toBe(art.vaultIdentity)

    // Pull the real anchor tx from the archive
    const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)
    const page = await rpc.getTransactionsForIdentity({ identity: art.vaultIdentity, size: 20 })
    const anchorTx = page.transactions.find(
      (tx) =>
        tx.amountQu === 0n &&
        tx.moneyFlew === true &&
        Buffer.from(tx.inputBytes.subarray(0, 4)).toString() === 'QKP1',
    )
    if (!anchorTx) throw new Error('no QKP1 anchor found on chain for the artifact vault')

    const decoded = tryDecodeOffchainAnchor(anchorTx.inputBytes)
    if (!decoded || decoded.opcode !== OffchainAnchorOpcode.HEARTBEAT) {
      throw new Error('chain anchor is not a HEARTBEAT opcode')
    }
    const anchor = decoded
    // The real on-chain anchor must carry the artifact's commitment + timers
    expect(Buffer.from(anchor.beneficiaryCommitHash32).toString('hex').toUpperCase()).toBe(
      art.commitHashHex,
    )
    expect(anchor.graceEpochs).toBe(4)
    expect(anchor.nudgeEpochs).toBe(2)
    expect(anchor.challengeEpochs).toBe(2)
    const anchorEpoch = 245 // epoch the chain reported at anchor time (artifact createdAt)
    const anchorTick = anchorTx.tickNumber

    // Synthetic intervals placing the real anchor tick in epoch 245
    const base = anchorTick - Math.floor(TICKS_PER_EPOCH / 2)
    const intervals: ProcessedTickInterval[] = []
    for (let e = anchorEpoch - 1; e <= anchorEpoch + 9; e++) {
      const first = base + (e - anchorEpoch) * TICKS_PER_EPOCH
      intervals.push({ epoch: e, firstTick: first, lastTick: first + TICKS_PER_EPOCH - 1 })
    }

    const hbEvent: VerifiedOffchainEvent = {
      txId: anchorTx.hash,
      sourceIdentity: vault.identity,
      destinationIdentity: vault.identity,
      amountQu: 0n,
      tickNumber: anchorTick,
      epoch: anchorEpoch,
      moneyFlew: true,
      signatureVerified: true,
      isOptimisticPending: false,
      anchor,
    }

    const common = {
      principalIdentity: vault.identity,
      principalPublicKey32: vault.publicKey32,
      liveBalanceQu: 100n,
      archiverProcessedTick: anchorTick + TICKS_PER_EPOCH,
      intervals,
    }

    // t0: anchor epoch -> ALIVE (graceEnd 249, claimOpen 251)
    const v0 = reconcileOffchainVaultState({ ...common, events: [hbEvent], currentEpoch: anchorEpoch, currentTick: anchorTick })
    expect(v0.state).toBe(VaultState.ALIVE)
    expect(v0.claimOpenEpoch).toBe(anchorEpoch + 6) // grace 4 + nudge 2

    // t1: grace deadline -> NUDGING
    const v1 = reconcileOffchainVaultState({ ...common, events: [hbEvent], currentEpoch: anchorEpoch + 4, currentTick: anchorTick + 4 * TICKS_PER_EPOCH })
    expect(v1.state).toBe(VaultState.NUDGING)

    // t2: claim window open + heir initiates -> CLAIMABLE
    const heirPk = addressToPublicKey32((art.kit as { beneficiaryIdentity: string }).beneficiaryIdentity)
    const salt = hexToBytes((art.kit as { saltHex: string }).saltHex)
    const initiatePayload = encodeOffchainClaimInitiateAnchor({
      beneficiaryPublicKey32: heirPk,
      salt32: salt,
      vaultNonce: anchor.vaultNonce,
      anchorEpochHint: anchorEpoch + 6,
    })
    const initiateAnchor = tryDecodeOffchainAnchor(initiatePayload)
    expect(initiateAnchor).not.toBeNull()
    const initiateEvent: VerifiedOffchainEvent = {
      txId: 'SIMULATED-INITIATE',
      sourceIdentity: vault.identity,
      destinationIdentity: vault.identity,
      amountQu: 0n,
      tickNumber: anchorTick + 6 * TICKS_PER_EPOCH,
      epoch: anchorEpoch + 6,
      moneyFlew: true,
      signatureVerified: true,
      isOptimisticPending: false,
      anchor: initiateAnchor!,
    }
    const v2 = reconcileOffchainVaultState({ ...common, events: [hbEvent, initiateEvent], currentEpoch: anchorEpoch + 6, currentTick: anchorTick + 6 * TICKS_PER_EPOCH })
    expect(v2.state).toBe(VaultState.CLAIMABLE)
    if (v2.provenance.mode === 'offchain') {
      expect(v2.provenance.claimInitiateTxId).toBe('SIMULATED-INITIATE')
    }

    // t3: challenge window matured -> finalize-eligible
    const v3 = reconcileOffchainVaultState({ ...common, events: [hbEvent, initiateEvent], currentEpoch: anchorEpoch + 8, currentTick: anchorTick + 8 * TICKS_PER_EPOCH })
    expect(v3.claimFinalizeEpoch).toBeLessThanOrEqual(anchorEpoch + 8)
    expect(v3.state).toBe(VaultState.CLAIMABLE)
  }, 120_000)
})
