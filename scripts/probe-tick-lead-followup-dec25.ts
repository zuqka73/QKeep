// Follow-up inclusion checker for probe-tick-lead-dec25 (no re-broadcast).
// Polls getTransactionsForIdentity for the 4 logged probe txIds until the archiver
// passes each target (+120 grace) or 75 min elapse. Report: /tmp/probe-tick-lead-dec25-followup.json
import { writeFileSync } from 'node:fs'
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../src/lib/rpc/client'

const TXS = [
  { lead: 120, target: 94568821, txId: 'lkfiulljspstgaoxsotmidqkwdpcuwuhbrimhzfrhejqqccxbtqbzlgdzvel' },
  { lead: 240, target: 94568941, txId: 'ejbzqybaxjqsqgvjgwilwwpyvyzcimtctdtpjgkiogksletpmowsslqacyji' },
  { lead: 360, target: 94569061, txId: 'ivzerqffqojpdbtjenirnxoxloecrgddqwvhittotcagkdjpumavpenfkzvb' },
  { lead: 480, target: 94569182, txId: 'oiviwxqldlsxafznizogqjfxkyucoqzohhucstrfpgvotitwjnyhoywbuojh' },
]
const IDENTITY = 'BYWHYWRRGPVYTAPSQPJUGZOSKOVCAJOMFVCARFZKAFSMAPJAIBQLYZJGUIYJ'
const REPORT = '/tmp/probe-tick-lead-dec25-followup.json'
const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const deadline = Date.now() + (Number(process.env.QPROBE_WINDOW_MIN ?? 75)) * 60_000
const pollSec = Number(process.env.QPROBE_POLL_SEC ?? 30)
let lastArch = -1
const state = TXS.map((t) => ({ ...t, verdict: 'PENDING', includedAtTick: null as number | null, moneyFlew: null as boolean | null }))

while (Date.now() < deadline) {
  try { lastArch = (await rpc.getLastProcessedTick()).tickNumber } catch { /* keep last */ }
  let page: any
  try { page = await rpc.getTransactionsForIdentity({ identity: IDENTITY, size: 50 }) } catch { page = { transactions: [] } }
  let done = 0
  for (const row of state) {
    if (row.verdict !== 'PENDING') { done++; continue }
    const rec = (page.transactions || []).find((t: any) => t.txId === row.txId)
    if (rec) {
      row.verdict = 'INCLUDED'; row.includedAtTick = rec.tickNumber ?? null; row.moneyFlew = rec.moneyFlew ?? null
      console.log(`[HIT] +${row.lead} included@${rec.tickNumber} moneyFlew=${row.moneyFlew}`)
    } else if (lastArch > row.target + 120) {
      row.verdict = 'DROPPED'
      console.log(`[MISS] +${row.lead} DROPPED (archiver ${lastArch} > target ${row.target} + 120 grace)`)
    }
    if (row.verdict !== 'PENDING') done++
  }
  console.log(`[POLL2] archiver=${lastArch} resolved=${done}/4`)
  if (done === 4) break
  await sleep(pollSec * 1000)
}

for (const row of state) if (row.verdict === 'PENDING') row.verdict = 'TIMEOUT_UNKNOWN'
const summary = { finishedAt: new Date().toISOString(), archiverTickAtEnd: lastArch, results: state }
writeFileSync(REPORT, JSON.stringify(summary, null, 2))
console.log('=== SUMMARY2 ===')
console.log(JSON.stringify(summary, null, 2))