# DIVERGENCES.md — QKeep v0.1 MV3 Extension

Where `QKEEP_SPEC.md` §12 or the R8 prompt prose differed from the shipped, working Qubic reference implementations (`github.com/qubic/wallet-extension`, `github.com/qubic/Qubic.NET.Wallet`, `github.com/qubic/Qubic.Net`, and `qubic/core` / `~/qkeep/QKeep.h`), the shipped protocol code won. Every divergence is logged below.

---

## 1. Transaction Signing: FourQ Schnorr (`SchnorrQ`) + `K12`, Not Ed25519
- **Prompt / Spec Prose:** R8 item 3 referred to *"K12-based address derivation, Ed25519 signing, tx serialization"*.
- **Shipped Reference Reality (`qubic/wallet-extension` & `Qubic.Net`):** Qubic does **not** use Ed25519 for account keys or transaction signatures. Shipped Qubic wallets use `@qubic-labs/core` + `@qubic-labs/schnorrq` (**FourQ elliptic curve + SchnorrQ** signatures over 32-byte `KangarooTwelve` transaction digests).
- **Resolution:** `src/lib/crypto/qubic-keys.ts` uses `@qubic-labs/core` (`buildUnsignedTransaction`, `buildSignedTransaction`, `transactionId`, `privateKeyFromSeed`, `identityFromPublicKey`, `publicKeyFromIdentity`) and `@qubic-labs/schnorrq` (`generatePublicKey`, `sign`, `verify`, `k12`), verified against real Qubic network signed packet vectors from `QubicCryptTests.cs`. Curve25519 (`tweetnacl` X25519 + XSalsa20-Poly1305 + BLAKE2b-192) is used solely for `libsodium`-compatible `crypto_box_seal` encryption of OC relayer contact blobs (`QKEEP_SPEC.md` §6).

## 2. Seed Input Formats: Both Raw 64-Hex Subseeds and Canonical 55-Char `[a-z]{55}` Qubic Seeds
- **Prompt / Spec Prose:** R8 item 2(a) specified *"raw Qubic seed (64 hex chars) with validation"*, while `QKEEP_SPEC.md` §12 and all Qubic wallets (`wallet-extension`, `Qubic.NET.Wallet`, AIO dev seeds) represent user seeds as 55 lowercase ASCII letters (`[a-z]{55}` -> mapped `0..25` -> `subSeed32 = K12(bytes55, 32)`).
- **Resolution:** `parseAndValidateSeedInput` and `withDerivedSubSeed` (`src/lib/crypto/qubic-keys.ts`) validate and support **both**:
  - `hex64`: 64 hexadecimal characters (optional `0x` prefix), decoded directly as the 32-byte SchnorrQ `subSeed32`.
  - `qubic55`: 55 lowercase letters `[a-z]{55}`, derived via `privateKeyFromSeed(seed, 0)` (`K12` -> `subSeed32`).
  Unit tests prove both paths derive the exact same 32-byte FourQ public key and 60-character Qubic identity.

## 3. `Qubic.NET.Wallet` Vault File Formats: Three Shipped Envelopes Supported
- **Prompt / Spec Prose:** R8 item 2(b) specified *"Qubic.NET.Wallet vault file (AES-256-GCM — port the format handling from github.com/qubic/Qubic.NET.Wallet)"*.
- **Shipped Reference Reality:** Inspecting `Qubic.NET.Wallet` and its underlying `Qubic.Net` library revealed two distinct vault file schemas (with three KDF/cipher paths):
  1. **Native `Qubic.NET.Wallet` V2 (`Qubic.Services.VaultService`):** JSON `{ Version: 2, Kdf: "argon2id", KdfParams: { MemoryKiB: 65536, TimeCost: 3, Parallelism: 1 }, Salt, Nonce, Tag, Data }` (AES-256-GCM with detached 16B `Tag`).
  2. **Native `Qubic.NET.Wallet` V1 Legacy (`VaultService`):** JSON `{ Salt, Nonce, Tag, Data }` without `Kdf` -> implicit `PBKDF2-HMAC-SHA256` (`600,000` iterations) + AES-256-GCM.
  3. **External Web / Mobile `.qubic-vault` (`Services/QubicVaultImporter.cs`):** JSON `{ salt, iv, cipher }` -> `PBKDF2-SHA256` (`100,000` iterations) + AES-256-GCM -> inner `{ privateKey, configuration }` where `privateKey` is an AES-GCM-wrapped `RSA-OAEP-4096` JWK (`16` zero-byte salt, `12` zero-byte IV) and each `encryptedSeed` is `RSA-OAEP-SHA256` encrypted.
- **Resolution:** `src/lib/keystore/qubic-net-import.ts` auto-detects and decrypts all three formats, verified by unit tests.

## 4. Pure-JS Argon2id (`@noble/hashes/argon2`) for Strict MV3 CSP
- **Constraint:** Chrome Manifest V3 forbids `unsafe-eval`, and WASM-based Argon2 packages require `'wasm-unsafe-eval'` in `content_security_policy.extension_pages`.
- **Resolution:** `src/lib/keystore/vault-keystore.ts` uses audited pure-JS `argon2idAsync` from `@noble/hashes/argon2` (`m = 32768` KiB [32 MiB, exceeding OWASP's 19 MiB interactive minimum], `t = 3`, `p = 1`, `dkLen = 32`) paired with WebCrypto `AES-256-GCM` (`128`-bit tag, AAD `"QKEEP-KEYSTORE-V1"`). This preserves a locked-down `script-src 'self'` MV3 CSP with zero WASM while keeping popup signing latency ~400 ms. A `pbkdf2-sha256` (`600,000` iterations) fallback KDF is also supported and selectable.

## 5. Exact C++ Struct Padding & `INITIALIZE()` Lifecycle Hook vs `QUtil.BurnQubicForContract`
- **C++ Alignment Padding:** Compiler `sizeof`/`offsetof` verification via `g++` against `~/qkeep/QKeep.h` confirmed natural x86_64 alignment padding inside:
  - `createVault_input` (`464` B): 1-byte pad at offset `41` before `uint16 relayerKeyEpoch`, plus 4-byte tail pad at `460..463` (`alignof(id) == 8`).
  - `updateBeneficiary_input` (`456` B): 2-byte tail pad at `454..455`.
  - `getVault_output` (`160` B): alignment pads at `2..7`, `43`, `46..47`, `52..55`, and `122..127`.
  - `getProtocolStats_output` (`56` B): 4-byte alignment pad at `4..7`.
  - `getHeirCommitment_output` (`112` B): 6-byte alignment pads at `2..7` and `74..79`.
  - Empty `*_input` structs (`deposit`, `heartbeat`, `cancelAndWithdraw`, `getProtocolStats`): C++ `sizeof(struct {}) == 1`, and `qubic/core` (`contract_exec.h:1138`) explicitly zero-fills any `inputSize < fullInputSize`, so `0`-byte transaction/query payloads (`inputSize = 0`) execute cleanly on-chain.
- **`INITIALIZE` vs Execution Fee Reserve:** In QPI (`QKeep.h:1405`), `INITIALIZE()` is a contract system hook executed automatically by `qubic/core` at `constructionEpoch` (not a user-callable `REGISTER_USER_PROCEDURE` `inputType`). Post-genesis seeding of QKeep's execution & OC burn fee reserve is performed via `QUtil.BurnQubicForContract(contractIndex)` (`contractIndex = 4`, `inputType = 8`, 4-byte `u32` LE target index), which is exposed in `codec.ts` (`describeInitializeHook` + `encodeQUtilBurnForContractInput`), `transactions.ts`, and the Network Settings tab.

## 6. Dual-Protocol RPC Transport (Bob JSON-RPC `/qubic` + Live HTTP REST `/live/v1/*`)
- **Reality Across Local Testnet & Mainnet:**
  - Local AIO Dev Kit runs **Bob JSON-RPC** on `http://127.0.0.1:50420/qubic` (where `qubic_querySmartContract` is asynchronous and requires re-polling with the same `nonce` while `pending: true`, and `qubic_broadcastTransaction` expects `0x`-prefixed hex) alongside **core-lite REST** on `http://127.0.0.1:41841/live/v1/*`.
  - Public mainnet endpoints (`https://rpc.qubic.org`) expose `/live/v1/*` REST and may return HTTP 404/405 on `/qubic` depending on gateway routing.
- **Resolution:** `QKeepRpcClient` (`src/lib/rpc/client.ts`) speaks Bob JSON-RPC 2.0 on `/qubic` endpoints (including automatic `nonce` polling) and seamlessly falls back to `/live/v1/*` REST on the same origin and across the user's configured fallback list. On localhost testnets, transaction broadcast delivers across all configured local endpoints (`:50420/qubic` + `:41841`) so transactions land reliably even if Bob's BM peer link is idle.

## 7. Off-Chain Mainnet Mode (`QKP1` Self-Transfer Anchors, Wrapped Kit Custody & Archive Reconciliation)
- **Mainnet Index `#30` Collision (`QTREAT`) & Dual `VaultViewProvider`:** On local AIO devnet, `QKeep.h` is registered at contract index `30`, whereas on live Qubic mainnet index `30` is occupied by `QTREAT` (`QKeep.h` will occupy `32+` once voted in). `src/lib/qkeep/vault-provider.ts` abstracts reads behind `VaultViewProvider` (`ContractVaultViewProvider` vs. `OffchainVaultViewProvider`) so `MAINNET_OFFCHAIN_PRESET` runs today against `https://rpc.qubic.org` (`/live/v1/*` + `/query/v1/*`) while leaving contract mode and `evaluateVaultDeadline` untouched.
- **Off-Chain `salt32` Privacy vs. Contract `createVault`:** `QKeep.h` `createVault_input` accepts `salt32` on-chain at creation time (`DIVERGENCES.md` / v0.2 kit redownload). On public mainnet tx history, publishing both `commitHash32` and `salt32` in `OP_HEARTBEAT` would allow an attacker to test all ~16M funded Qubic Spectrum identities against `K12("QKEEP-HEIR-V1-01" || vaultPk32 || candidatePk32 || salt32)` in seconds. Off-chain `OP_HEARTBEAT` (`64B`, `inputType = 20811` / `0x514B`) therefore publishes `commitHash32` + a 4-byte `kitCheckTag4` (`K12("QKEEP-KIT-TAG-V1" || commitHash32 || salt32)[0..3]`) and withholds `salt32` inside `Heir_Recovery_Kit.json` until `OP_CLAIM_INITIATE`.
- **Wrapped Vault Signing Key (`HeirRecoveryKitV1.offchainClaim`):** Without a smart contract holding custody of vault QU, sweeping a Qubic address requires a valid FourQ `SchnorrQ` signature from that address's private key—which cannot be derived from a one-way `K12` commitment hash alone. `HeirRecoveryKitV1` preserves the exact `112B` `QKEEP-HEIR-V1-01` K12 preimage (so an off-chain kit remains forward-compatible with a future `QKeep.h` contract migration) and adds an additive `offchainClaim` envelope encrypting the vault seed under WebCrypto `AES-256-GCM` (`AAD = commitHash32`) in either bearer (`kit-aes-gcm`) or Argon2id passphrase-locked (`passphrase-argon2id`, 32 MiB) mode.
- **Two-Step Off-Chain Claim (`OP_CLAIM_INITIATE` → `OP_CLAIM_FINALIZE`) & Advisory Veto:** Rather than sweeping in a single unannounced transfer, off-chain heir clients broadcast `OP_CLAIM_INITIATE` (`0 Qu` self-transfer revealing `beneficiaryPk32 + salt32`) to enter `STATE_CLAIMABLE` (activating the principal's crimson `VETO` badge and desktop alert across `challengeEpochs`) and perform an uncached chain rescan + archive-lag check (`<= 60` ticks) before `OP_CLAIM_FINALIZE` sweeps `100%` of the balance (`0 bps` off-chain fee).
- **`@qubic-labs/core` `880B` Payload Cap vs. `qubic/core` `1024B` `MaxInputSize`:** While C++ `qubic/core` allows `MaxInputSize = 1024` bytes of payload (`1168B` total tx), `@qubic-labs/core@1.0.3` enforces `MAX_TRANSACTION_SIZE = 1024` (`MAX_INPUT_SIZE = 880 = 1024 - 80 - 64`). All `QKP1` binary anchor payloads fit in `20..84` bytes (`<= 9.5%` of the JS SDK cap).
