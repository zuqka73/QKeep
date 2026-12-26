// One-shot mainnet probe: QAirgap [VERIFY #1] — max safe FUTURE targetTick lead.
// Broadcasts 4 feeless 0-Qu self-transfers (inputType 0x5150, payload 'QAPROBE<lead>')
// from the BYW test vault at liveTick+120/+240/+360/+480, then polls archive inclusion
// until archiverProcessedTick passes the max target (+120 grace) or 30 min elapse.
// Run: npx vite-node scripts/probe-tick-lead-dec25.ts   (log: /tmp/probe-tick-lead-dec25.log)
// Ground truth so far: +30 SILENTLY DROPPED, +60 INCLUDED (Dec 24 sweep). This finds the ceiling.
import { readFileSync, writeFileSync } from 'node:fs'
import { addressToPublicKey32, buildAndSignQubicTransaction } from '../src/lib/crypto/qubic-keys'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../src/lib/rpc/client'

const LEADS = [120, 240, 360, 480] as const
const PROBE_INPUT_TYPE = 0x5150 // custom EOA range 0x5000-0x5FFF; unused by QKP1(0x514B)/QSH1(0x5153)
const REPORT = '/tmp/probe-tick-lead-dec25.json'

const artifact = JSON.parse(
  readFileSync(new URL('../test-artifacts/sweep-detbmia-dec24.json', import.meta.url), 'utf8'),
)
const SEED: string = artifact.freshSeed
const IDENTITY: string = artifact.freshAddress
const destPk = addressToPublicKey32(IDENTITY)
const enc = new TextEncoder()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)

type Row = {
  lead: number; snapTick: number; targetTick: number; txId: string | null
  broadcastOk: boolean; broadcastError: string | null
  included: boolean; includedAtTick: number | null; moneyFlew: boolean | null; verdict: string
}
const rows: Row[] = []

// ---- Phase 1: broadcast all four leads ----
for (const lead of LEADS) {
  const snap = await rpc.getTickSnapshot()
  const targetTick = snap.tick + lead
  const payload = enc.encode(`QAPROBE${lead}`)
  let txId: string | null = null
  let ok = false
  let err: string | null = null
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const signed = await buildAndSignQubicTransaction({
        seedInput: SEED,
        destinationPublicKey32: destPk,
        amount: 0n,
        tick: targetTick,
        inputType: PROBE_INPUT_TYPE,
        inputBytes: payload,
      })
      const receipt: any = await rpc.broadcastTransaction(signed.signedTx)
      txId = receipt?.txId ?? receipt?.transactionId ?? null
      ok = true
      break
    } catch (e) {
      err = String(e).slice(0, 220)
      if (/greater than max tick/i.test(err)) { await sleep(3000); continue }
      break
    }
  }
  rows.push({ lead, snapTick: snap.tick, targetTick, txId, broadcastOk: ok, broadcastError: err, included: false, includedAtTick: null, moneyFlew: null, verdict: 'PENDING' })
  console.log(`[FIRE] +${lead} target=${targetTick} tx=${txId ?? 'NONE'} ok=${ok} err=${err ?? '-'}`)
  await sleep(1500)
}
writeFileSync(REPORT, JSON.stringify({ startedAt: new Date().toISOString(), identity: IDENTITY.slice(0, 12) + '...', rows }, null, 2))

// ---- Phase 2: poll archive inclusion ----
const maxTarget = Math.max(...rows.map((r) => r.targetTick))
const deadline = Date.now() + 30 * 60_000
let lastArch = -1
while (Date.now() < deadline) {
  try { lastArch = (await rpc.getLastProcessedTick()).tickNumber } catch { /* keep last */ }
  let page: any
  try { page = await rpc.getTransactionsForIdentity({ identity: IDENTITY, size: 40 }) } catch { page = { transactions: [] } }
  for (const row of rows) {
    if (row.included) continue
    const rec = (page.transactions || []).find((t: any) =>
      row.txId ? t.txId === row.txId
               : (t.inputType === PROBE_INPUT_TYPE && t.tickNumber >= row.targetTick - 5 && t.tickNumber <= row.targetTick + 5 && t.source === IDENTITY && t.destination === IDENTITY),
    )
    if (rec) {
      row.included = true
      row.includedAtTick = rec.tickNumber ?? null
      row.moneyFlew = rec.moneyFlew ?? null
      row.verdict = 'INCLUDED'
      console.log(`[HIT] +${row.lead} target=${row.targetTick} included@${rec.tickNumber} moneyFlew=${row.moneyFlew}`)
    } else if (lastArch > row.targetTick + 120) {
      row.verdict = 'DROPPED' // archiver is far past the target; it will never appear
      console.log(`[MISS] +${row.lead} target=${row.targetTick} DROPPED (archiver at ${lastArch})`)
    }
  }
  const done = rows.filter((r) => r.verdict !== 'PENDING').length
  console.log(`[POLL] archiver=${lastArch} maxTarget=${maxTarget} resolved=${done}/4`)
  if (done === rows.length) break
  await sleep(20_000)
}

// ---- Report ----
for (const r of rows) {
  if (r.verdict === 'PENDING') r.verdict = 'TIMEOUT_UNKNOWN'
}
const summary = {
  finishedAt: new Date().toISOString(),
  archiverTickAtEnd: lastArch,
  results: rows.map((r) => ({ lead: `+${r.lead}`, target: r.targetTick, broadcastOk: r.broadcastOk, err: r.broadcastError, verdict: r.verdict, includedAtTick: r.includedAtTick })),
  conclusion: (() => {
    const included = rows.filter((r) => r.verdict === 'INCLUDED').map((r) => r.lead)
    const dropped = rows.filter((r) => r.verdict === 'DROPPED').map((r) => r.lead)
    return `INCLUDED: ${included.join(',') || 'none'} | DROPPED: ${dropped.join(',') || 'none'}`
  })(),
}
writeFileSync(REPORT, JSON.stringify(summary, null, 2))
console.log('=== SUMMARY ===')
console.log(JSON.stringify(summary, null, 2))