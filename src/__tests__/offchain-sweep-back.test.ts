// One-shot mainnet sweep-back tool. Opt-in: QKEEP_SWEEP=1 npx vitest run
// src/__tests__/offchain-sweep-back.test.ts
//
// Sends the ENTIRE balance of the test vault (GOMLQU...) to the destination
// in one feeless 0-input-type transfer, with tick-lag retry and archive
// settlement confirmation. Destination: QKEEP_SWEEP_DEST env (default = the
// originating wallet that funded the vault on 2026-12-23).
import { describe, expect, it } from 'vitest'
import {
  addressToPublicKey32,
  buildAndSignQubicTransaction,
} from '../lib/crypto/qubic-keys'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../lib/rpc/client'

const SWEEP_ENABLED = process.env.QKEEP_SWEEP === '1'
const VAULT_SEED = (process.env.QKEEP_TEST_VAULT_SEED ?? '')
const VAULT_IDENTITY = 'GOMLQUAXTBIGOGWIBZLOCDSPEEIDVMSEHUJCUGTMFGTJXZLULUYBYDVDCFNH'
// Destination identity (default: originating wallet = source of the 2026-12-23 funding)
const RETURN_IDENTITY =
  process.env.QKEEP_SWEEP_DEST ?? 'MCPZMIXIQSTIXFHMPLKLICAYMSLCIGUUBZGKNSXASFCXLKQSILOEJENGGUIJ'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!SWEEP_ENABLED)('Mainnet sweep-back (QKEEP_SWEEP=1)', () => {
  it('returns the full test-vault balance to the originating wallet', async () => {
    const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)
    const destPk = addressToPublicKey32(RETURN_IDENTITY)

    const bal = await rpc.getBalance(VAULT_IDENTITY)
    expect(bal.balanceQu).toBeGreaterThan(0n)
    console.log('SWEEP-AMOUNT', bal.balanceQu.toString())

    // Broadcast with tick-lag retry (tick-info source can lag the live chain)
    let sentAmount = bal.balanceQu
    for (let attempt = 0; attempt < 6; attempt++) {
      const snap = await rpc.getTickSnapshot()
      const signed = await buildAndSignQubicTransaction({
        seedInput: VAULT_SEED,
        destinationPublicKey32: destPk,
        amount: sentAmount,
        tick: snap.tick + 60, // +60 margin: RPC tick snapshots lag the live chain (+30 landed too old and was silently dropped)
        inputType: 0,
        inputBytes: new Uint8Array(0),
      })
      try {
        await rpc.broadcastTransaction(signed.signedTx)
        break
      } catch (e) {
        if (!/greater than max tick/.test(String(e)) || attempt === 5) throw e
        await sleep(3000)
      }
    }

    // Wait for settlement in the archive
    let settled = false
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline && !settled) {
      const page = await rpc.getTransactionsForIdentity({ identity: VAULT_IDENTITY, size: 10 })
      settled = page.transactions.some(
        (tx) => tx.source === VAULT_IDENTITY && tx.amountQu === sentAmount && tx.moneyFlew === true,
      )
      if (!settled) await sleep(6000)
    }
    expect(settled, 'sweep transfer not settled within 180s').toBe(true)

    // Vault drained
    const after = await rpc.getBalance(VAULT_IDENTITY)
    console.log('VAULT-BALANCE-AFTER', after.balanceQu.toString())
    expect(after.balanceQu).toBe(0n)
  }, 240_000)
})
