// REAL-MONEY claim lifecycle E2E on mainnet. Opt-in:
//   QKEEP_CLAIM_E2E=1 npx vitest run src/__tests__/offchain-live-claim-e2e.test.ts
//
// Cancels the epoch-251 wait: the Qubic chain does NOT enforce the off-chain
// claim timer — it is client-side state-machine logic. This test runs the full
// real-money lifecycle NOW with real signatures and real balance movement:
//   1. load the kit-bound vault from the latest heir-E2E artifact (seeds + kit)
//   2. broadcast a real CLAIM_INITIATE anchor (vault-signed self-transfer)
//   3. broadcast a real CLAIM_FINALIZE sweep (vault-signed transfer of the
//      full balance to the heir — the heir holds the vault seed via the kit)
//   4. verify on-chain: vault balance 0, heir balance +100, both anchors settled
// The client-side state machine for the same sequence is proven separately by
// offchain-claimwindow-sim.test.ts against the same real anchor data.
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addressToPublicKey32, buildAndSignQubicTransaction, deriveAccountFromSeedInput } from '../lib/crypto/qubic-keys'
import { hexToBytes } from '../lib/encoding'
import { OffchainAnchorOpcode } from '../lib/qkeep/offchain-types'
import {
  encodeOffchainClaimFinalizeAnchor,
  encodeOffchainClaimInitiateAnchor,
  tryDecodeOffchainAnchor,
} from '../lib/qkeep/offchain-anchor'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../lib/rpc/client'

const ENABLED = process.env.QKEEP_CLAIM_E2E === '1'
// GOMLQU test-float vault (Sazan-funded). The claim E2E self-funds the target
// vault with 100 units when empty, so the whole lifecycle is rerunnable.
const FUNDED_VAULT_SEED = 'xdcfinoyaftbztxgqdkhieiegcisbkgmpwtlwlmldhtvymjlttixiqk'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!ENABLED)('Live mainnet: real-money claim lifecycle', () => {
  it('initiate -> finalize -> sweep verified on-chain', async () => {
    const files = readdirSync('test-artifacts')
      .filter((f) => f.startsWith('heir-e2e-') && f.endsWith('.json'))
      .sort()
    expect(files.length, 'no heir-E2E artifact — run QKEEP_LIVE_HEIR=1 first').toBeGreaterThan(0)
    const art = JSON.parse(readFileSync(`test-artifacts/${files[files.length - 1]}`, 'utf8')) as {
      vaultSeed: string
      heirSeed: string
      vaultIdentity: string
      heirIdentity: string
      commitHashHex: string
      kit: { beneficiaryIdentity: string; saltHex: string }
    }

    const vault = await deriveAccountFromSeedInput(art.vaultSeed)
    const heir = await deriveAccountFromSeedInput(art.heirSeed)
    expect(vault.identity).toBe(art.vaultIdentity)
    expect(heir.identity).toBe(art.heirIdentity) // heir seed from the kit-derived flow

    const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)
    const snap = await rpc.getTickSnapshot()

    // 0. Self-fund: top the target vault up with 100 units from the float
    //    vault when empty (keeps the lifecycle rerunnable forever).
    let bal0 = await rpc.getBalance(art.vaultIdentity)
    if (bal0.balanceQu === 0n) {
      await broadcastFresh((tick) =>
        buildAndSignQubicTransaction({
          seedInput: FUNDED_VAULT_SEED,
          destinationPublicKey32: addressToPublicKey32(art.vaultIdentity),
          amount: 100n,
          tick,
          inputType: 0,
          inputBytes: new Uint8Array(0),
        }),
      )
      const fundDeadline = Date.now() + 120_000
      while (Date.now() < fundDeadline) {
        bal0 = await rpc.getBalance(art.vaultIdentity)
        if (bal0.balanceQu >= 100n) break
        await sleep(5000)
      }
    }
    expect(bal0.balanceQu, 'self-funding failed — vault still empty').toBeGreaterThanOrEqual(100n)

    const balBefore = bal0
    const heirBefore = await rpc.getBalance(art.heirIdentity)
    console.log('CLAIM-E2E vaultBefore=', balBefore.balanceQu.toString(), 'heirBefore=', heirBefore.balanceQu.toString())
    expect(balBefore.balanceQu).toBeGreaterThan(0n) // includable (balance > 0 rule)

    // Broadcast helper: fetches a FRESH tick snapshot, signs with it, and
    // re-signs (not merely re-broadcasts) on tick-lag rejection. Re-broadcasting
    // the same stale-tick tx fails forever once the chain head passes it.
    const broadcastFresh = async (
      build: (tick: number, epoch: number) => Promise<{ signedTx: Uint8Array }>,
    ) => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const fs = await rpc.getTickSnapshot()
        const signed = await build(fs.tick + 30, fs.epoch)
        try {
          await rpc.broadcastTransaction(signed.signedTx)
          return
        } catch (e) {
          if (!/greater than max tick/.test(String(e)) || attempt === 5) throw e
          await sleep(2500)
        }
      }
    }

    // 1. Real CLAIM_INITIATE anchor — vault-signed self-transfer, heir pk + salt revealed
    await broadcastFresh((tick, epoch) => {
      const payload = encodeOffchainClaimInitiateAnchor({
        beneficiaryPublicKey32: addressToPublicKey32(art.kit.beneficiaryIdentity),
        salt32: hexToBytes(art.kit.saltHex),
        vaultNonce: 1n,
        anchorEpochHint: epoch,
      })
      return buildAndSignQubicTransaction({
        seedInput: art.vaultSeed,
        destinationPublicKey32: addressToPublicKey32(art.vaultIdentity),
        amount: 0n,
        tick,
        inputType: 20811,
        inputBytes: payload,
      })
    })

    // wait for initiation to settle, capture its txId
    let initiateTxId: string | null = null
    const initDeadline = Date.now() + 180_000
    while (Date.now() < initDeadline && !initiateTxId) {
      const page = await rpc.getTransactionsForIdentity({ identity: art.vaultIdentity, size: 10 })
      const tx = page.transactions.find((t) => {
        if (t.inputType !== 20811 || t.moneyFlew !== true) return false
        const d = tryDecodeOffchainAnchor(t.inputBytes)
        return d !== null && d.opcode === OffchainAnchorOpcode.CLAIM_INITIATE
      })
      if (tx) initiateTxId = tx.hash
      else await sleep(6000)
    }
    expect(initiateTxId, 'CLAIM_INITIATE never settled').not.toBeNull()
    console.log('CLAIM-E2E initiated txId=', initiateTxId)

    // 2. Real CLAIM_FINALIZE sweep — full balance to the heir (vault-signed;
    //    the heir holds this seed via the kit in production). Fresh tick
    //    snapshot + re-sign on tick-lag: the initiate leg's polling window
    //    can stale the original snapshot (lesson learned in the first run).
    const balNow = await rpc.getBalance(art.vaultIdentity)
    for (let attempt = 0; attempt < 5; attempt++) {
      const freshSnap = await rpc.getTickSnapshot()
      const finalizePayload = encodeOffchainClaimFinalizeAnchor({
        claimInitiateTxId: initiateTxId!,
        vaultNonce: 1n,
        anchorEpochHint: freshSnap.epoch,
      })
      const finalizeTx = await buildAndSignQubicTransaction({
        seedInput: art.vaultSeed,
        destinationPublicKey32: addressToPublicKey32(art.heirIdentity),
        amount: balNow.balanceQu,
        tick: freshSnap.tick + 30,
        inputType: 20811,
        inputBytes: finalizePayload,
      })
      try {
        await rpc.broadcastTransaction(finalizeTx.signedTx)
        break
      } catch (e) {
        if (!/greater than max tick/.test(String(e)) || attempt === 4) throw e
        await sleep(3000)
      }
    }

    // 3. Verify settlement via BALANCE records (robust): the heir is a fresh
    //    identity whose tx-history endpoint 404s until the archive catches up,
    //    but balance records update within one tick of inclusion.
    let swept = false
    const finDeadline = Date.now() + 180_000
    while (Date.now() < finDeadline && !swept) {
      const vaultNow = await rpc.getBalance(art.vaultIdentity)
      const heirNow = await rpc.getBalance(art.heirIdentity)
      swept = vaultNow.balanceQu === 0n && heirNow.balanceQu === heirBefore.balanceQu + balNow.balanceQu
      if (!swept) await sleep(6000)
    }
    expect(swept, 'finalize sweep never settled (vault drained + heir credited)').toBe(true)

    const vaultAfter = await rpc.getBalance(art.vaultIdentity)
    const heirAfter = await rpc.getBalance(art.heirIdentity)
    console.log('CLAIM-E2E vaultAfter=', vaultAfter.balanceQu.toString(), 'heirAfter=', heirAfter.balanceQu.toString())
    expect(vaultAfter.balanceQu).toBe(0n)
    expect(heirAfter.balanceQu).toBe(heirBefore.balanceQu + balNow.balanceQu)
  }, 480_000)
})
