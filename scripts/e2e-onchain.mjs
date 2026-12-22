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

function createVaultInput(commitHash32, salt32) {
  const b = new Uint8Array(496);
  const dv = new DataView(b.buffer);
  b.set(commitHash32, 0);             // beneficiaryCommitHash @0 (32B)
  b.set(salt32, 32);                  // salt32 @32 (32B, v0.2 on-chain recovery salt)
  dv.setUint16(64, 4, true);          // graceEpochs
  dv.setUint16(66, 2, true);          // nudgeEpochs
  dv.setUint16(68, 2, true);          // challengeEpochs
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
    const out = await k12(pre);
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
({ fund: cmdFund, fire: cmdFire, status: cmdStatus }[cmd] || cmdStatus)().catch(e => { console.error('FATAL:', e); process.exit(1); });
