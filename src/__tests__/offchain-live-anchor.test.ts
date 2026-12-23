// Live mainnet off-chain anchor E2E. Opt-in: QKEEP_LIVE_ANCHOR=1 npx vitest run
// src/__tests__/offchain-live-anchor.test.ts
//
// Full loop against real Qubic mainnet (rpc.qubic.org):
//   derive test vault -> sign 0-QU self-transfer with 64B QKP1 payload ->
//   broadcast via REST v1 -> poll Query V1 archive -> assert byte-identical
//   payload round-trip + balance untouched (feeless).
//
// Test vault funded by Sazan 2026-12-23 with 1,000,000 base units (throwaway
// key). NOTE: the whole Qubic stack (wire/API/explorer) uses raw base units
// labeled "QUBIC" - no 1e8 QU normalization anywhere.
import { describe, expect, it } from 'vitest'
import { buildAndSignQubicTransaction, deriveAccountFromSeedInput } from '../lib/crypto/qubic-keys'
import { computeKitCheckTag4, encodeOffchainHeartbeatAnchor } from '../lib/qkeep/offchain-anchor'
import { QKEEP_OFFCHAIN_INPUT_TYPE } from '../lib/qkeep/offchain-types'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../lib/rpc/client'

const LIVE_ANCHOR_ENABLED = process.env.QKEEP_LIVE_ANCHOR === '1'
const TEST_VAULT_SEED = 'xdcfinoyaftbztxgqdkhieiegcisbkgmpwtlwlmldhtvymjlttixiqk'
const TEST_VAULT_IDENTITY = 'GOMLQUAXTBIGOGWIBZLOCDSPEEIDVMSEHUJCUGTMFGTJXZLULUYBYDVDCFNH'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!LIVE_ANCHOR_ENABLED)(
  'Live Mainnet Off-Chain Anchor E2E (QKEEP_LIVE_ANCHOR=1)',
  () => {
    it('anchors a real 0-QU QKP1 heartbeat on mainnet and reads it back byte-identical', async () => {
      const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)

      // 1. Derive the funded test vault from the seed (same stack as the extension)
      const account = await deriveAccountFromSeedInput(TEST_VAULT_SEED)
      expect(account.identity).toBe(TEST_VAULT_IDENTITY)

      // 2. Balance before (Sazan's 1M QU funding)
      const balBefore = await rpc.getBalance(TEST_VAULT_IDENTITY)
      expect(balBefore.balanceQu).toBeGreaterThan(0n)

      // 3. Target tick +10 (off-chain preset tickOffset)
      const snap = await rpc.getTickSnapshot()
      const targetTick = snap.tick + MAINNET_OFFCHAIN_PRESET.tickOffset

      // 4. Build the deterministic 64B QKP1 anchor payload
      const commitHash32 = new Uint8Array(32).fill(0xab)
      const salt32 = new Uint8Array(32).fill(0x5c)
      const kitCheckTag4 = computeKitCheckTag4(commitHash32, salt32)
      const inputBytes = encodeOffchainHeartbeatAnchor({
        beneficiaryCommitHash32: commitHash32,
        kitCheckTag4,
        vaultNonce: 1n,
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
        flags: 0,
        anchorEpochHint: snap.epoch,
      })
      expect(inputBytes.length).toBe(64)

      // 5. Sign the feeless 0-QU self-transfer (source = destination = vault)
      const signed = await buildAndSignQubicTransaction({
        seedInput: TEST_VAULT_SEED,
        destinationPublicKey32: account.publicKey32,
        amount: 0n,
        tick: targetTick,
        inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
        inputBytes,
      })

      // 6. Broadcast via the mainnet-offchain preset (REST v1 path)
      const receipt = await rpc.broadcastTransaction(signed.signedTx)
      expect(receipt.txId).toBeTruthy()

      // 7. Poll the Query V1 archive until the anchor is indexed (up to 3 min).
      //    NOTE: client maps records to ArchivedTransactionRecord:
      //    amountQu (bigint), inputBytes (decoded Uint8Array), inputType (number).
      type AnchorTx = {
        amountQu: bigint
        inputBytes: Uint8Array
        inputType: number
        source: string
        destination: string
        moneyFlew: boolean | null
        tickNumber: number
      }
      let found: AnchorTx | null = null
      const deadline = Date.now() + 180_000
      while (Date.now() < deadline && !found) {
        const page = await rpc.getTransactionsForIdentity({
          identity: TEST_VAULT_IDENTITY,
          size: 20,
        })
        found =
          (page.transactions.find(
            (tx) => tx.amountQu === 0n && tx.destination === TEST_VAULT_IDENTITY,
          ) as AnchorTx | undefined) ?? null
        if (!found) await sleep(6000)
      }

      expect(found, 'anchor tx not indexed within 180s').toBeTruthy()
      const tx = found as AnchorTx

      // 8. Assert the full round-trip: payload byte-identical, feeless, self-transfer
      expect(tx.source).toBe(TEST_VAULT_IDENTITY)
      expect(tx.destination).toBe(TEST_VAULT_IDENTITY)
      expect(tx.amountQu).toBe(0n)
      expect(tx.inputType).toBe(QKEEP_OFFCHAIN_INPUT_TYPE)
      expect(Buffer.from(tx.inputBytes).equals(Buffer.from(inputBytes))).toBe(true)
      expect(tx.moneyFlew).toBe(true)

      // 9. Balance untouched (0-QU self-transfer, feeless protocol)
      const balAfter = await rpc.getBalance(TEST_VAULT_IDENTITY)
      expect(balAfter.balanceQu).toBe(balBefore.balanceQu)
    }, 240_000)
  },
)
