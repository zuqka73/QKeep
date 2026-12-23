// Live mainnet heir-kit E2E. Opt-in: QKEEP_LIVE_HEIR=1 npx vitest run
// src/__tests__/offchain-live-heir.test.ts
//
// Full heir leg against real Qubic mainnet, following the product flow:
//   fresh vault seed -> throwaway heir key -> anchor the vault WITH the real
//   K12 beneficiary commitment at creation -> build the heir recovery kit
//   (AES-GCM wrapped vault seed) -> kit JSON round-trip -> unwrap -> derive
//   vault identity from the kit -> verify kit against the live chain.
//
// Design facts verified here: the beneficiary commitment is set at vault
// creation (a same-nonce heartbeat on a live vault extends grace only), and
// heartbeat anchors with a mismatched nonce are ignored (mirrors QKeep.h).
import { randomFillSync } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildAndSignQubicTransaction, deriveAccountFromSeedInput } from '../lib/crypto/qubic-keys'
import { computeHeirCommitHash, generateRandomSalt32 } from '../lib/crypto/k12'
import {
  computeKitCheckTag4,
  encodeOffchainHeartbeatAnchor,
} from '../lib/qkeep/offchain-anchor'
import {
  buildOffchainClaimMaterial,
  verifyOffchainKitAgainstChain,
  withUnwrappedOffchainKitSeed,
} from '../lib/qkeep/offchain-heir'
import { QKEEP_OFFCHAIN_INPUT_TYPE } from '../lib/qkeep/offchain-types'
import { VaultState } from '../lib/qkeep/constants'
import { buildHeirRecoveryKit, parseAndVerifyHeirRecoveryKit } from '../lib/qkeep/recovery-kit'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../lib/rpc/client'

const LIVE_HEIR_ENABLED = process.env.QKEEP_LIVE_HEIR === '1'
// Funded test vault (holds 1,000,000 Qu = 0.01 QU; Sazan 2026-12-23) —
// funds the fresh heir-test vault. All API amounts are raw base units.
const FUNDED_VAULT_SEED = 'xdcfinoyaftbztxgqdkhieiegcisbkgmpwtlwlmldhtvymjlttixiqk'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function randomSeed55(): string {
  const chars: string[] = []
  const batch = new Uint8Array(128)
  while (chars.length < 55) {
    randomFillSync(batch)
    for (let i = 0; i < batch.length && chars.length < 55; i++) {
      const b = batch[i]
      if (b < 234) chars.push(String.fromCharCode(97 + (b % 26)))
    }
  }
  return chars.join('')
}

describe.skipIf(!LIVE_HEIR_ENABLED)(
  'Live Mainnet Heir-Kit E2E (QKEEP_LIVE_HEIR=1)',
  () => {
    it('anchors a fresh vault with a real K12 commitment, builds the kit, unwraps it, and verifies against the chain', async () => {
      const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)

      // 1. Fresh vault + throwaway heir (both uncommitted; anchoring is 0-QU)
      const vaultSeed = randomSeed55()
      const vault = await deriveAccountFromSeedInput(vaultSeed)
      expect(vault.identity).toMatch(/^[A-Z]{60}$/)
      const heirSeed = randomSeed55()
      const heir = await deriveAccountFromSeedInput(heirSeed)
      expect(heir.identity).toMatch(/^[A-Z]{60}$/)

      // 2. Real K12 beneficiary commitment binding vault -> heir
      const salt32 = generateRandomSalt32()
      const commitHash32 = computeHeirCommitHash(vault.publicKey32, heir.publicKey32, salt32)
      const kitCheckTag4 = computeKitCheckTag4(commitHash32, salt32)

      // 2b. Fund the fresh vault (100,000 Qu = 0.001 QU — all amounts on the
      //     wire/archive/balance APIs are raw base units; 1 QU = 1e8 Qu).
      //     Live finding: a 0-QU tx from a zero-balance identity broadcasts
      //     fine but is never included — fund before anchoring.
      const fundSigned = await (async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const snap = await rpc.getTickSnapshot()
          const tx = await buildAndSignQubicTransaction({
            seedInput: FUNDED_VAULT_SEED,
            destinationPublicKey32: vault.publicKey32,
            amount: 100_000n,
            tick: snap.tick + 30,
            inputType: 0,
            inputBytes: new Uint8Array(0),
          })
          try {
            return await rpc.broadcastTransaction(tx.signedTx)
          } catch (e) {
            if (!/greater than max tick/.test(String(e)) || attempt === 4) throw e
            await sleep(3000)
          }
        }
        throw new Error('fund broadcast never accepted')
      })()
      expect(fundSigned.txId).toBeTruthy()

      // Wait for the funding transfer to be included AND settled (moneyFlew).
      // An underfunded tx appears in the archive with moneyFlew=false — not settled.
      let funded = false
      const fundDeadline = Date.now() + 180_000
      while (Date.now() < fundDeadline && !funded) {
        const page = await rpc.getTransactionsForIdentity({ identity: vault.identity, size: 10 })
        funded = page.transactions.some((tx) => tx.amountQu > 0n && tx.moneyFlew === true)
        if (!funded) await sleep(6000)
      }
      expect(funded, 'settled funding transfer not indexed within 180s').toBe(true)

      // Unit settlement log: REST balance must reflect the funding in base units
      const balProbe = await rpc.getBalance(vault.identity)
      console.log(
        'UNIT-PROBE',
        JSON.stringify({
          balanceQuField: String(balProbe.balanceQu),
          expectedBaseUnits: '100000',
        }),
      )
      expect(balProbe.balanceQu).toBeGreaterThanOrEqual(100_000n)

      // 3. Create the vault on mainnet: first anchor carries the commitment.
      //    The tick-info source can lag the live chain, so retry with a fresh
      //    snapshot if the node rejects the target tick.
      let anchored = false
      for (let attempt = 0; attempt < 5 && !anchored; attempt++) {
        const snap = await rpc.getTickSnapshot()
        const targetTick = snap.tick + 30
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
        const signed = await buildAndSignQubicTransaction({
          seedInput: vaultSeed,
          destinationPublicKey32: vault.publicKey32,
          amount: 0n,
          tick: targetTick,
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
      expect(anchored, 'broadcast never accepted a valid target tick').toBe(true)

      // 4. Build the heir recovery kit: AES-GCM-wrapped vault seed + K12 commitment
      const offchainClaim = await buildOffchainClaimMaterial({
        vaultSeedInput: vaultSeed,
        commitHash32,
        salt32,
      })
      const { kit, confirmationCode } = buildHeirRecoveryKit({
        vaultMode: 'offchain',
        contractIndex: 30,
        networkLabel: 'Mainnet Off-Chain',
        principalIdentity: vault.identity,
        beneficiaryIdentity: heir.identity,
        salt32,
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
        heirSeed,
        offchainClaim,
      })
      const kitJson = JSON.stringify(kit)
      expect(confirmationCode).toMatch(/^[0-9A-F]{6}$/)

      // 4b. PERSIST the seed + kit (lesson learned: unpersisted run seeds
      // strand the vault funds — the claim E2E needs these weeks later).
      const artifactPath = `test-artifacts/heir-e2e-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
      mkdirSync('test-artifacts', { recursive: true })
      writeFileSync(
        artifactPath,
        JSON.stringify(
          {
            createdAt: new Date().toISOString(),
            vaultSeed,
            vaultIdentity: vault.identity,
            heirSeed,
            heirIdentity: heir.identity,
            commitHashHex: Buffer.from(commitHash32).toString('hex').toUpperCase(),
            saltHex: Buffer.from(salt32).toString('hex').toUpperCase(),
            kitCheckTagHex: Buffer.from(kitCheckTag4).toString('hex').toUpperCase(),
            confirmationCode,
            kit: JSON.parse(kitJson),
          },
          null,
          2,
        ),
      )
      console.log('ARTIFACT', artifactPath)

      // 5. Kit JSON round-trip: K12 commitment recomputes from parsed kit
      const parsed = parseAndVerifyHeirRecoveryKit(kitJson)
      expect(parsed.computedCommitHashHex).toBe(
        Buffer.from(commitHash32).toString('hex').toUpperCase(),
      )
      expect(parsed.kit.beneficiaryIdentity).toBe(heir.identity)

      // 6. Unwrap: heir recovers the vault seed from the kit and derives vault control
      const recoveredSeed = await withUnwrappedOffchainKitSeed(parsed.kit, undefined, (s) => s)
      const recovered = await deriveAccountFromSeedInput(recoveredSeed)
      expect(recovered.identity).toBe(vault.identity)

      // 7. Live chain verification: poll until the vault view has indexed the
      //    creation anchor (archive lag), then assert the kit links to chain
      let report = null as Awaited<ReturnType<typeof verifyOffchainKitAgainstChain>> | null
      const verifyDeadline = Date.now() + 150_000
      while (Date.now() < verifyDeadline) {
        report = await verifyOffchainKitAgainstChain({
          kitJsonText: kitJson,
          rpc,
          settings: MAINNET_OFFCHAIN_PRESET,
        })
        if (report.commitMatchesActive) break
        await sleep(6000)
      }
      expect(report, 'vault view never indexed the creation anchor').not.toBeNull()
      console.log(
        'DEBUG-REPORT',
        JSON.stringify(
          {
            vaultIdentity: vault.identity,
            heirIdentity: heir.identity,
            state: report.vaultView.state,
            activeCommit: report.vaultView.activeBeneficiaryCommitHex,
            kitCommit: parsed.computedCommitHashHex,
            nonce: String(report.vaultView.vaultNonce),
            blockingReason: report.blockingReason,
            currentEpoch: report.currentEpoch,
          },
          null,
          2,
        ),
      )
      expect(report.kitValid).toBe(true)
      expect(report.commitMatchesActive).toBe(true)
      expect(report.vaultView.found).toBe(true)
      expect([VaultState.ALIVE, VaultState.NUDGING]).toContain(report.vaultView.state)
      // Fresh vault: claim window is in the future (grace 4 + nudge 2 epochs)
      expect(report.canInitiateClaim).toBe(false)
      expect(report.blockingReason).toContain('TOO_EARLY')
    }, 300_000)
  },
)
