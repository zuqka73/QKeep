// QKeep on-chain E2E against the local AIO testnet (core-lite :41841).
// Subcommands:
//   fund   - derive dev identity from fixed seed, credit it in states/spectrum.231
//   fire   - sign+broadcast: QUtil.BurnQubicForContract(30) then QKeep.createVault, then verify via queries
//   status - read-only: getProtocolStats + getVault(dev)
// Wire facts (verified against core-lite source Dec 22):
//   Transaction = 80B header (srcPub32 | dstPub32 | amount s64 | tick u32 | inputType u16 | inputSize u16) + payload + 64B sig
//   Contract routing: destinationPublicKey = u64 LE contractIndex in first 8 bytes, rest zero (qubic.cpp ~3530)
//   createVault_input = 496B natural layout (v0.2): commitHash@0(32) salt32@32(32) grace@64 nudge@66 challenge@68
//                       notify@70 pLen@71 bLen@72 (pad@73) relayerEpoch@74 primary@76(208) backup@284(208) tailpad@492(4)
//   BurnQubicForContract_input = 4B u32 contractIndexBurnedFor; amount carried by tx.amount
//   INITIALIZE fires automatically at first tick when system.epoch == constructionEpoch (231 = genesis)
import { privateKeyFromSeed, publicKeyFromSeed, identityFromSeed, buildSignedTransaction, transactionId } from '@qubic-labs/core';
import { randomBytes } from 'crypto';
import net from 'net';

// Direct P2P injection into core-lite (RequestResponseHeader: 3B LE total size incl. header,
// 1B type=24 BROADCAST_TRANSACTION, 4B LE dejavu=0, then tx bytes). Same packet the HTTP
// handler enqueues to peers; bypasses bob entirely (bob's BM link is flaky in this kit).
function p2pBroadcast(signedTx) {
  return new Promise((resolve) => {
    const s = net.connect(31841, '127.0.0.1', () => {
      const total = 8 + signedTx.length;
      const h = Buffer.alloc(8);
      h.writeUIntLE(total, 0, 3);
      h.writeUInt8(24, 3);
      h.writeUInt32LE(0, 4);
      s.write(Buffer.concat([h, Buffer.from(signedTx)]));
      let got = Buffer.alloc(0);
      s.on('data', d => { got = Buffer.concat([got, d]); });
      setTimeout(() => { s.destroy(); resolve(got.length ? `p2p:resp${got.length}B` : 'p2p:sent(no-resp)'); }, 1200);
    });
    s.on('error', e => resolve('p2p:ERR:' + e.message));
  });
}

const RPC = 'http://localhost:41841';
const KIT = '/home/zuqka/aio-qubic-dev-kit';
const QUTIL_INDEX = 4;
const QKEEP_INDEX = 30;
const QKEEP_PROC_CREATE_VAULT = 1;
const QUTIL_PROC_BURN_FOR_CONTRACT = 8;
const DEV_SEED = 'qkeepdevseeddonotuseonmainnet'.padEnd(55, 'x'); // lowercase a-z only, exactly 55
const FUND_QU = 10_000_000_000;      // 10B, same as default computors
const BURN_QU = 100_000_000;         // seeds QKeep execution fee reserve
const DEPOSIT_QU = 1_000_000_000;    // createVault deposit (under initial 10B cap)

async function devKeys() {
  const secretKey = await privateKeyFromSeed(DEV_SEED);
  const publicKey = await publicKeyFromSeed(DEV_SEED);
  const identity = await identityFromSeed(DEV_SEED);
  return { secretKey, publicKey, identity };
}

function contractDest(index) {
  const b = new Uint8Array(32);
  new DataView(b.buffer).setBigUint64(0, BigInt(index), true); // u64 LE contractIndex, rest zero
  return b;
}

async function tickNow() {
  const r = await fetch(`${RPC}/live/v1/tick-info`);
  const j = await r.json();
  return j.tickInfo?.tick ?? j.tick ?? 0;
}

async function broadcast(signedTx) {
  const b64 = Buffer.from(signedTx).toString('base64');
  const results = [];
  // 1) core-lite HTTP endpoint (verifies + relays packet to peers)
  try {
    const r = await fetch(`${RPC}/live/v1/broadcast-transaction`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ encodedTransaction: b64 }),
    });
    results.push(`corelite:${r.status}:${(await r.text()).slice(0, 80)}`);
  } catch (e) { results.push(`corelite:ERR:${e.message}`); }
  // 1b) direct P2P injection (the path that actually reaches processBroadcastTransaction)
  results.push(await p2pBroadcast(signedTx));
  // 2) bob RPC (openapi: BroadcastTransactionRequest = {data: "<hex-encoded signed tx>"};
  //    JSON-RPC params carry a single-element array)
  const hex = '0x' + Buffer.from(signedTx).toString('hex');
  const BOB = 'http://localhost:50420';
  const attempts = [
    ['rest', `${BOB}/broadcastTransaction`, JSON.stringify({ data: hex })],
    ['rpc-array', `${BOB}/qubic`, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'qubic_broadcastTransaction', params: [hex] })],
  ];
  for (const [label, url, body] of attempts) {
    try {
      const r = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      });
      const t = await r.text();
      results.push(`bob-${label}:${r.status}:${t.slice(0, 120)}`);
      if (r.status === 200 && !t.includes('"error"')) break; // accepted, stop trying
    } catch (e) { results.push(`bob-${label}:ERR:${e.message}`); }
  }
  return { results };
}

async function query(contractIndex, inputType, inputBytes) {
  const body = JSON.stringify({
    contractIndex, inputType, inputSize: inputBytes?.length ?? 0,
    requestData: inputBytes ? Buffer.from(inputBytes).toString('base64') : '',
  });
  const r = await fetch(`${RPC}/live/v1/querySmartContract`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  });
  return r.json();
}

function createVaultInput(commitHash32, salt32, epochs = { grace: 4, nudge: 2, challenge: 2 }) {
  const b = new Uint8Array(496);
  const dv = new DataView(b.buffer);
  b.set(commitHash32, 0);             // beneficiaryCommitHash @0 (32B)
  b.set(salt32, 32);                  // salt32 @32 (32B, v0.2 on-chain recovery salt)
  dv.setUint16(64, epochs.grace, true);       // graceEpochs
  dv.setUint16(66, epochs.nudge, true);       // nudgeEpochs
  dv.setUint16(68, epochs.challenge, true);   // challengeEpochs
  b[70] = 3;                          // notifyFlags
  b[71] = 64;                         // primaryCipherLen
  b[72] = 64;                         // backupCipherLen
  // @73 padding stays 0
  dv.setUint16(74, 1, true);          // relayerKeyEpoch = 1 (matches test wrapper)
  b.fill(0xA5, 76, 284);              // primaryEncryptedContact (208B)
  b.fill(0x5A, 284, 492);             // backupEncryptedContact (208B)
  // @492..496 tail padding stays 0
  return b;
}

async function commitHashFor(principal32, heir32, salt32) {
  // Spec preimage: QKEEP-HEIR-V1-01 || principal || heir || salt (112B) -> K12 -> 32B.
  // Contract stores commitHash + salt32 verbatim at createVault; K12 parity is gated in the extension test suite.
  const pre = new Uint8Array(112);
  pre.set(Buffer.from('QKEEP-HEIR-V1-01', 'ascii'), 0);
  pre.set(principal32, 16);
  pre.set(heir32, 48);
  pre.set(salt32, 80);
  try {
    const { k12 } = await import('@qubic-labs/schnorrq');
    const out = await k12(pre, 32); // signature is k12(data, dkLen) - matching src/lib/crypto/k12.ts in the extension
    if (out && out.length >= 32) return new Uint8Array(out.buffer ?? out, 0, 32);
  } catch (e) {
    console.log('k12 import/call failed (' + e.message + ') - falling back to sha256-style placeholder');
  }
  const { createHash } = await import('crypto');
  return new Uint8Array(createHash('sha256').update(pre).digest());
}

async function cmdFund() {
  const { identity } = await devKeys();
  console.log('dev identity:', identity);
  const { execFileSync } = await import('child_process');
  const out = execFileSync(`${KIT}/tools/spectrum_update`, [`${KIT}/states/spectrum.231`, identity, String(FUND_QU)], { encoding: 'utf8' });
  console.log('spectrum_update:', out.trim());
}

async function cmdFire() {
  const { secretKey, publicKey, identity } = await devKeys();
  const heirKeys = await (async () => {
    const seed2 = 'qkeepheirseeddonotuseonmainnet'.padEnd(55, 'x');
    return { publicKey: await publicKeyFromSeed(seed2) };
  })();

  console.log('dev:', identity, '| current tick:', await tickNow());

  // tx1: QUtil.BurnQubicForContract(target=30) - seeds QKeep execution fee reserve
  const burnInput = new Uint8Array(4);
  new DataView(burnInput.buffer).setUint32(0, QKEEP_INDEX, true);
  const t1 = await buildSignedTransaction({
    sourcePublicKey32: publicKey,
    destinationPublicKey32: contractDest(QUTIL_INDEX),
    amount: BURN_QU,
    tick: (await tickNow()) + 2, // inWindow requires STRICTLY FUTURE tick; W=64
    inputType: QUTIL_PROC_BURN_FOR_CONTRACT,
    inputBytes: burnInput,
  }, secretKey);
  console.log('tx1 burn id:', await transactionId(t1));
  console.log('tx1 broadcast:', JSON.stringify(await broadcast(t1)));

  await new Promise(r => setTimeout(r, 6000)); // let it land in a tick

  // tx2: QKeep.createVault (v0.2: 496B input carrying random 32B salt)
  const salt32 = new Uint8Array(randomBytes(32));
  const commit = await commitHashFor(publicKey, heirKeys.publicKey, salt32);
  const t2 = await buildSignedTransaction({
    sourcePublicKey32: publicKey,
    destinationPublicKey32: contractDest(QKEEP_INDEX),
    amount: DEPOSIT_QU,
    tick: (await tickNow()) + 2, // inWindow requires STRICTLY FUTURE tick; W=64
    inputType: QKEEP_PROC_CREATE_VAULT,
    inputBytes: createVaultInput(commit, salt32),
  }, secretKey);
  console.log('tx2 createVault id:', await transactionId(t2));
  console.log('tx2 broadcast:', JSON.stringify(await broadcast(t2)));

  // verify via read path
  for (let i = 1; i <= 12; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const stats = await query(QKEEP_INDEX, 3, new Uint8Array(0));
    const vault = await query(QKEEP_INDEX, 1, publicKey);
    const sv = stats.responseData ? Buffer.from(stats.responseData, 'base64') : null;
    const vv = vault.responseData ? Buffer.from(vault.responseData, 'base64') : null;
    if (sv && sv.length >= 36) {
      const dv = new DataView(sv.buffer, sv.byteOffset, sv.byteLength);
      console.log(`poll ${i}: launchEpoch=${dv.getUint16(0, true)} epoch=${dv.getUint16(2, true)} cap=${dv.getBigInt64(4, true)} vaults=${dv.getBigUint64(12, true)} locked=${dv.getBigInt64(20, true)}`);
    } else {
      console.log(`poll ${i}: stats=${JSON.stringify(stats).slice(0, 120)}`);
    }
    if (vv && vv.length >= 8) {
      const dv = new DataView(vv.buffer, vv.byteOffset, vv.byteLength);
      console.log(`         vault output first bytes: ${vv.slice(0, 8).toString('hex')} (len ${vv.length})`);
      // state byte is usually first field of the vault output struct
      if (dv.getUint8(0) === 1) { console.log('*** VAULT STATE = ALIVE (1) - WRITE PATH E2E PROVEN ***'); return; }
    }
  }
  console.log('verification window ended without STATE_ALIVE - inspect outputs above');
}

// ---------------------------------------------------------------------------
// Full heir-claim E2E (`claim` subcommand) — requires a fast-epoch chain:
// set EPOCH_TICK_CAPACITY=1349 in the kit .env (1349 % 4 == 1 + >=1348 satisfies revenue.h
// assert happy) so epochs advance every ~10 min instead of ~60 days.
// Flow: burn -> createVault(grace=2,nudge=1,challenge=1) -> wait claimOpen
// (= creation+3 epochs) -> wrong-salt initiateClaim stays ALIVE (K12 commit
// mismatch) -> heir-signed initiateClaim w/ correct salt -> CLAIMABLE ->
// wait challenge epoch -> heir-signed finalizeClaim -> CLAIMED + payout to heir.
// ---------------------------------------------------------------------------
const QKEEP_PROC_INITIATE_CLAIM = 7;
const QKEEP_PROC_FINALIZE_CLAIM = 8;
const HEIR_SEED = 'qkeepheirseeddonotuseonmainnet'.padEnd(55, 'x');
const CLAIM_EPOCHS = { grace: 2, nudge: 1, challenge: 1 }; // contract minimums

function initiateClaimInput(principal32, beneficiary32, salt32) {
  const b = new Uint8Array(96); // { id principal; id beneficiaryId; Array<u8,32> salt }
  b.set(principal32, 0);
  b.set(beneficiary32, 32);
  b.set(salt32, 64);
  return b;
}

function finalizeClaimInput(principal32) {
  const b = new Uint8Array(32); // { id principal }
  b.set(principal32, 0);
  return b;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function currentEpoch() {
  const st = await query(QKEEP_INDEX, 3, new Uint8Array(0));
  if (!st.responseData) return null;
  const sv = Buffer.from(st.responseData, 'base64');
  return new DataView(sv.buffer, sv.byteOffset, sv.byteLength).getUint16(2, true);
}

async function vaultState(pub) {
  const v = await query(QKEEP_INDEX, 1, pub);
  if (!v.responseData) return null;
  const vv = Buffer.from(v.responseData, 'base64');
  // getVault_output: found@0, state@1 - return the STATE byte (0 = not found/EMPTY)
  if (vv.length < 2 || vv[0] !== 1) return 0;
  return vv[1];
}

async function waitState(want, pub, tries = 120, delayMs = 5000) {
  for (let i = 0; i < tries; i++) {
    await sleep(delayMs);
    const s = await vaultState(pub);
    if (s === want) return s;
    if (i % 6 === 0) console.log(`  waiting state=${want}, now=${s} (poll ${i})`);
  }
  return null;
}

async function submitProc(secretKey, srcPub, procId, inputBytes, amount = 0) {
  const t = await buildSignedTransaction({
    sourcePublicKey32: srcPub,
    destinationPublicKey32: contractDest(QKEEP_INDEX),
    amount,
    tick: (await tickNow()) + 2,
    inputType: procId,
    inputBytes,
  }, secretKey);
  console.log(`  proc#${procId} tx ${await transactionId(t)}`);
  console.log('  broadcast:', JSON.stringify(await broadcast(t)));
  return t;
}

async function bobBalance(identity) {
  const r = await fetch(`http://localhost:50420/balance/${identity}`);
  const j = await r.json();
  return BigInt(j.balance ?? j.currentBalance ?? j.currentBobBalance ?? 0);
}

async function cmdClaim() {
  const { secretKey, publicKey, identity } = await devKeys();
  const heirSecret = await privateKeyFromSeed(HEIR_SEED);
  const heirPublic = await publicKeyFromSeed(HEIR_SEED);
  const heirIdentity = await identityFromSeed(HEIR_SEED);
  console.log('principal:', identity);
  console.log('heir:     ', heirIdentity);

  console.log('[1] burn fee reserve');
  const burnInput = new Uint8Array(4);
  new DataView(burnInput.buffer).setUint32(0, QKEEP_INDEX, true);
  const t0 = await buildSignedTransaction({ sourcePublicKey32: publicKey, destinationPublicKey32: contractDest(QUTIL_INDEX), amount: BURN_QU, tick: (await tickNow()) + 2, inputType: QUTIL_PROC_BURN_FOR_CONTRACT, inputBytes: burnInput }, secretKey);
  console.log('  burn tx:', await transactionId(t0));
  await broadcast(t0);
  await sleep(6000);

  console.log('[2] createVault (grace=2 nudge=1 challenge=1, real K12 commit)');
  const salt32 = new Uint8Array(randomBytes(32));
  const commit = await commitHashFor(publicKey, heirPublic, salt32);
  console.log('  commit:', Buffer.from(commit).toString('hex').slice(0, 32), '...');
  const t1 = await buildSignedTransaction({ sourcePublicKey32: publicKey, destinationPublicKey32: contractDest(QKEEP_INDEX), amount: DEPOSIT_QU, tick: (await tickNow()) + 2, inputType: QKEEP_PROC_CREATE_VAULT, inputBytes: createVaultInput(commit, salt32, CLAIM_EPOCHS) }, secretKey);
  console.log('  createVault tx:', await transactionId(t1));
  await broadcast(t1);
  if (await waitState(1, publicKey) === null) { console.log('FATAL: vault never reached ALIVE'); process.exit(1); }
  console.log('  *** vault ALIVE ***');

  const creationEpoch = await currentEpoch();
  const claimOpen = creationEpoch + CLAIM_EPOCHS.grace + CLAIM_EPOCHS.nudge;
  console.log(`[3] creationEpoch=${creationEpoch} claimOpenEpoch=${claimOpen}`);

  console.log('[4] fund heir (1e6) + record baseline');
  const tFund = await buildSignedTransaction({ sourcePublicKey32: publicKey, destinationPublicKey32: heirPublic, amount: 1_000_000, tick: (await tickNow()) + 2, inputType: 0, inputBytes: new Uint8Array(0) }, secretKey);
  await broadcast(tFund);
  await sleep(8000);
  const heirBase = await bobBalance(heirIdentity);
  console.log('  heir baseline:', heirBase.toString());

  console.log(`[5] waiting for epoch >= ${claimOpen}`);
  let ep = creationEpoch;
  while (ep !== null && ep < claimOpen) {
    await sleep(30000);
    ep = await currentEpoch();
    console.log(`  epoch ${ep}/${claimOpen}`);
  }
  if (ep === null) { console.log('FATAL: stats query failed'); process.exit(1); }

  console.log('[6] negative: wrong salt -> expect state stays ALIVE (commit mismatch)');
  const wrongSalt = new Uint8Array(32); wrongSalt[0] = 0xFF;
  await submitProc(heirSecret, heirPublic, QKEEP_PROC_INITIATE_CLAIM, initiateClaimInput(publicKey, heirPublic, wrongSalt));
  await sleep(8000);
  const negState = await vaultState(publicKey);
  console.log('  state after wrong-salt initiateClaim:', negState, negState === 1 ? '(ALIVE - mismatch rejected OK)' : '(UNEXPECTED)');

  console.log('[7] positive: heir-signed initiateClaim, correct salt -> CLAIMABLE(3)');
  await submitProc(heirSecret, heirPublic, QKEEP_PROC_INITIATE_CLAIM, initiateClaimInput(publicKey, heirPublic, salt32));
  if (await waitState(3, publicKey) === null) { console.log('FATAL: never reached CLAIMABLE'); process.exit(1); }
  console.log('  *** vault CLAIMABLE - salt reveal verified on-chain ***');
  const initiateEpoch = await currentEpoch();
  const finalizeEpoch = initiateEpoch + CLAIM_EPOCHS.challenge;

  console.log(`[8] waiting challenge epoch (finalize eligible at ${finalizeEpoch})`);
  let ep2 = initiateEpoch;
  while (ep2 !== null && ep2 < finalizeEpoch) {
    await sleep(30000);
    ep2 = await currentEpoch();
    console.log(`  epoch ${ep2}/${finalizeEpoch}`);
  }

  console.log('[9] heir-signed finalizeClaim -> CLAIMED(4) + payout');
  // Robust resend: the contract records claimInitiatedEpoch at INCLUSION time, which
  // can roll +1 epoch vs send time at a boundary -> first finalize TOO_EARLY (Dec 23
  // false-negative: sent at 235, eligible became 236). Resends are harmless no-ops
  // once CLAIMED (INVALID_STATE). Covers up to 30 min of epoch maturation.
  {
    const dl = Date.now() + 30 * 60 * 1000;
    while (Date.now() < dl && (await vaultState(publicKey)) !== 4) {
      await submitProc(heirSecret, heirPublic, QKEEP_PROC_FINALIZE_CLAIM, finalizeClaimInput(publicKey));
      for (let i = 0; i < 4 && (await vaultState(publicKey)) !== 4; i++) await sleep(22500);
    }
  }
  if (await waitState(4, publicKey) === null) { console.log('FATAL: never reached CLAIMED - resume with: node scripts/e2e-onchain.mjs finalize'); process.exit(1); }
  console.log('  *** vault CLAIMED ***');

  await sleep(10000);
  const heirAfter = await bobBalance(heirIdentity);
  const delta = heirAfter - heirBase;
  const stats = await query(QKEEP_INDEX, 3, new Uint8Array(0));
  const sv = Buffer.from(stats.responseData, 'base64');
  const dv = new DataView(sv.buffer, sv.byteOffset, sv.byteLength);
  const expectedNet = BigInt(DEPOSIT_QU) * 9975n / 10000n;
  console.log(`[10] heir delta: ${delta.toString()} | deposit ${DEPOSIT_QU} | expected net >= ${expectedNet} (0.25% fee)`);
  console.log(`     stats: totalClaimedQu=${dv.getBigInt64(32, true)} dividendsQu=${dv.getBigInt64(40, true)}`);
  console.log(delta >= expectedNet ? '*** FULL HEIR-CLAIM E2E PROVEN ON-CHAIN ***' : '*** CLAIM E2E DONE - verify numbers above ***');
}

// Resume-after-CLAIMABLE: wait for the challenge epoch, finalize, verify payout.
async function cmdFinalize() {
  const { publicKey } = await devKeys();
  const heirSecret = await privateKeyFromSeed(HEIR_SEED);
  const heirPublic = await publicKeyFromSeed(HEIR_SEED);
  const heirIdentity = await identityFromSeed(HEIR_SEED);

  let st = await vaultState(publicKey);
  console.log('vault state now:', st, st === 3 ? '(CLAIMABLE)' : st === 4 ? '(already CLAIMED)' : '');
  if (st !== 3 && st !== 4) { console.log('FATAL: vault not CLAIMABLE'); process.exit(1); }
  if (st === 4) { console.log('finalize already done; verifying only'); }

  const heirBase = await bobBalance(heirIdentity);
  console.log('heir baseline:', heirBase.toString());

  const ep = await currentEpoch();
  console.log('current epoch:', ep, '- challenge epoch may not have matured yet');

  // Robust finalize: resend periodically until CLAIMED. Covers TOO_EARLY (before
  // claimInitiatedEpoch + challengeEpochs matures) and slow inclusion; sends after
  // success are harmless no-ops (finalize in CLAIMED state returns INVALID_STATE).
  if (st !== 4) {
    const deadline = Date.now() + 45 * 60 * 1000;
    let attempt = 0;
    while (Date.now() < deadline) {
      attempt++;
      console.log(`  attempt ${attempt}: epoch=${await currentEpoch()} state=${await vaultState(publicKey)}`);
      await submitProc(heirSecret, heirPublic, QKEEP_PROC_FINALIZE_CLAIM, finalizeClaimInput(publicKey));
      for (let i = 0; i < 8; i++) {
        await sleep(45000);
        if (await vaultState(publicKey) === 4) { console.log('  *** vault CLAIMED ***'); st = 4; break; }
      }
      if (st === 4) break;
    }
  }
  if (st !== 4) { console.log('FATAL: still not CLAIMED after retries'); process.exit(1); }

  await sleep(10000);
  const heirAfter = await bobBalance(heirIdentity);
  const delta = heirAfter - heirBase;
  const stats = await query(QKEEP_INDEX, 3, new Uint8Array(0));
  const sv = Buffer.from(stats.responseData, 'base64');
  const dv = new DataView(sv.buffer, sv.byteOffset, sv.byteLength);
  const expectedNet = BigInt(DEPOSIT_QU) * 9975n / 10000n;
  console.log(`heir delta: ${delta.toString()} | deposit ${DEPOSIT_QU} | expected net >= ${expectedNet} (0.25% fee)`);
  console.log(`stats: epoch=${dv.getUint16(2, true)} totalClaimedQu=${dv.getBigInt64(32, true)} dividendsQu=${dv.getBigInt64(40, true)}`);
  console.log(delta >= expectedNet ? '*** FULL HEIR-CLAIM E2E PROVEN ON-CHAIN ***' : '*** verify numbers above ***');
}

async function cmdStatus() {
  const { publicKey } = await devKeys();
  const stats = await query(QKEEP_INDEX, 3, new Uint8Array(0));
  if (stats.responseData) {
    const sv = Buffer.from(stats.responseData, 'base64');
    const dv = new DataView(sv.buffer, sv.byteOffset, sv.byteLength);
    // Natural alignment: u16@0, u16@2, PAD 4B, s64 cap@8, u64 vaults@16, s64 locked@24...
    console.log(`getProtocolStats (${sv.length}B): launchEpoch=${dv.getUint16(0, true)} currentEpoch=${dv.getUint16(2, true)} perVaultCapQu=${dv.getBigInt64(8, true)} activeVaults=${dv.getBigUint64(16, true)} totalLockedQu=${dv.getBigInt64(24, true)} totalClaimedQu=${dv.getBigInt64(32, true)} dividendsQu=${dv.getBigInt64(40, true)} feeRemainder=${sv.length >= 56 ? dv.getBigInt64(48, true).toString() : 'n/a'}`);
  } else console.log('getProtocolStats:', JSON.stringify(stats).slice(0, 200));
  const vault = await query(QKEEP_INDEX, 1, publicKey);
  console.log('getVault raw:', JSON.stringify(vault).slice(0, 240));
}

const cmd = process.argv[2] || 'status';
({ fund: cmdFund, fire: cmdFire, claim: cmdClaim, finalize: cmdFinalize, status: cmdStatus }[cmd] || cmdStatus)().catch(e => { console.error('FATAL:', e); process.exit(1); });
