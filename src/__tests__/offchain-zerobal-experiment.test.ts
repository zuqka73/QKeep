// Experiment: can a ZERO-BALANCE identity with existing history still get a
// 0-QU anchor included? (GOMLQU has tx history but balance 0 after the sweep.)
// Opt-in: QKEEP_ZEROBAL=1 npx vitest run src/__tests__/offchain-zerobal-experiment.test.ts
import { describe, expect, it } from 'vitest'
import { buildAndSignQubicTransaction } from '../lib/crypto/qubic-keys'
import { encodeOffchainHeartbeatAnchor } from '../lib/qkeep/offchain-anchor'
import { QKEEP_OFFCHAIN_INPUT_TYPE } from '../lib/qkeep/offchain-types'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../lib/rpc/client'

const ENABLED = process.env.QKEEP_ZEROBAL === '1'
const VAULT_SEED = 'xdcfinoyaftbztxgqdkhieiegcisbkgmpwtlwlmldhtvymjlttixiqk'
const VAULT_IDENTITY = 'GOMLQUAXTBIGOGWIBZLOCDSPEEIDVMSEHUJCUGTMFGTJXZLULUYBYDVDCFNH'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!ENABLED)('Zero-balance heartbeat experiment', () => {
  it('includes a 0-QU anchor from a zero-balance identity with history', async () => {
    const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)
    const bal = await rpc.getBalance(VAULT_IDENTITY)
    console.log('ZERO-BAL-PRE', bal.balanceQu.toString())
    expect(bal.balanceQu).toBe(0n)

    let anchored = false
    for (let attempt = 0; attempt < 5 && !anchored; attempt++) {
      const snap = await rpc.getTickSnapshot()
      const inputBytes = encodeOffchainHeartbeatAnchor({
        beneficiaryCommitHash32: new Uint8Array(32).fill(0xcd),
        kitCheckTag4: new Uint8Array(4).fill(0xef),
        vaultNonce: 1n,
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
        flags: 0,
        anchorEpochHint: snap.epoch,
      })
      const signed = await buildAndSignQubicTransaction({
        seedInput: VAULT_SEED,
        destinationPublicKey32: (await import('../lib/crypto/qubic-keys')).addressToPublicKey32(VAULT_IDENTITY),
        amount: 0n,
        tick: snap.tick + 30,
        inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
        inputBytes,
      })
      try {
        await rpc.broadcastTransaction(signed.signedTx)
        anchored = true
      } catch (e) {
        if (!/greater than max tick/.test(String(e)) || attempt === 4) throw e
        await sleep(3000)
      }
    }
    expect(anchored).toBe(true)

    // Poll archive: did the zero-balance anchor get included + settled?
    let settled = false
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline && !settled) {
      const page = await rpc.getTransactionsForIdentity({ identity: VAULT_IDENTITY, size: 10 })
      settled = page.transactions.some(
        (tx) =>
          tx.amountQu === 0n &&
          tx.inputType === QKEEP_OFFCHAIN_INPUT_TYPE &&
          tx.moneyFlew === true &&
          Buffer.from(tx.inputBytes).subarray(0, 4).toString() === 'QKP1' &&
          tx.inputBytes[16] === 0xcd, // this experiment's marker commit byte
      )
      if (!settled) await sleep(6000)
    }
    console.log('ZERO-BAL-RESULT', settled ? 'INCLUDED' : 'NOT-INCLUDED')
    expect(settled, 'zero-balance 0-QU anchor never settled').toBe(true)
  }, 240_000)
})
