// Post-sweep diagnosis: GOMLQU balance + recent txs, DETBMIW destination balance.
import { MAINNET_OFFCHAIN_PRESET, QKeepRpcClient } from '../src/lib/rpc/client'

const rpc = new QKeepRpcClient(MAINNET_OFFCHAIN_PRESET)
const SRC = 'GOMLQUAXTBIGOGWIBZLOCDSPEEIDVMSEHUJCUGTMFGTJXZLULUYBYDVDCFNH'
const DEST = 'DETBMIWTMZYLUDSDTLGYAVTJJZYAHTJYXJHMMEJTYFKRNYCZIYOJWESFYBKK'

const balSrc = await rpc.getBalance(SRC)
console.log('SRC balance:', balSrc.balanceQu.toString())
try {
  const balDest = await rpc.getBalance(DEST)
  console.log('DEST balance:', balDest.balanceQu.toString())
} catch (e) {
  console.log('DEST balance error:', String(e).slice(0, 200))
}
const txs = await rpc.getTransactionsForIdentity({ identity: SRC, size: 6 })
for (const t of txs.transactions.slice(0, 6)) {
  console.log('tx:', t.txId?.slice(0, 16), '| src:', t.source?.slice(0, 8), '| dst:', t.destination?.slice(0, 8),
    '| amount:', t.amountQu, '| flew:', t.moneyFlew, '| tick:', t.tickNumber, '| type:', t.inputType, '| size:', t.inputSize)
}
const tick = await rpc.getTickSnapshot()
console.log('chain tick:', tick.tick, '| epoch:', tick.epoch)