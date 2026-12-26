# QKeep — Chromium MV3 Vault & Inheritance Extension for Qubic

**QKeep** is a non-custodial self-custody recovery and inheritance vault for Qubic (vendor spec `QKeep.h`). This repository contains the standalone **Chromium Manifest V3** extension (internal spec §12): local Argon2id + AES-256-GCM seed vault, `chrome.alarms` background deadline monitor, `chrome.notifications` alerts when the popup is closed, one-click feeless (`0 Qu`) `heartbeat` signing, `Heir_Recovery_Kit.json` commit-reveal generation, and full `QKeep.h` binary procedure/query support.

> **Status (Dec 2026):** Live on **Qubic mainnet, off-chain mode** (default + enforced). Full
> vault lifecycle proven with real funds on mainnet: anchor → heartbeat → heir funding → claim
> window → sweep. Human-readable timer units (days/months/years over on-chain epochs),
> seed re-import with full per-identity cache isolation, and heir-kit re-download after
> re-import are shipped. Version: see `package.json` (the extension card in
> `edge://extensions` / `chrome://extensions` shows the loaded build — verify after updates).

---

## Architecture & Repository Layout

```text
qkeep-extension/
├── manifest.config.ts                # MV3 manifest builder (strict CSP, service_worker, alarms/notifications/storage)
├── vite.config.ts                    # Multi-entry Vite build (popup.html + assets/background.js) & Vitest config
├── popup.html                        # Extension action popup shell (420x600 dark theme)
├── heir.html                         # Standalone single-page heir claim entry (-> dist/QKeep_Heir_Claim_Tool.html)
├── scripts/
│   ├── gen-icons.mjs                 # Brand / fallback PNG icon pipeline (16/32/48/128)
│   ├── build-heir-tool.mjs           # Zero-dependency Vite single-file HTML bundler for QKeep_Heir_Claim_Tool.html
│   └── e2e-onchain.mjs               # Local AIO testnet on-chain E2E harness (QUtil burn + createVault + queries)
├── src/
│   ├── extension/
│   │   └── background.ts             # MV3 service worker: mode-aware 15m poll, badge colors, drain ALRT, notifications
│   ├── heir/
│   │   ├── main.tsx                  # Standalone heir claim portal bootstrap (zero chrome.* dependency)
│   │   ├── HeirClaimStandaloneApp.tsx # RPC endpoint selector, live tick probe, CORS fallback guide, HeirClaimTab host
│   │   └── standalone-settings.ts    # Preset & custom archive URL normalization for standalone tool
│   ├── lib/
│   │   ├── encoding.ts               # Hex, Base64, UTF-8, LE integer helpers, buffer zeroization
│   │   ├── crypto/
│   │   │   ├── k12.ts                # KangarooTwelve & 112B QKEEP-HEIR-V1-01 commit-reveal preimage builder
│   │   │   ├── qubic-keys.ts         # 64-hex & 55-char seed validation, FourQ SchnorrQ derivation & tx signing
│   │   │   └── contact-seal.ts       # Pure-JS libsodium crypto_box_seal (X25519 + XSalsa20-Poly1305 + BLAKE2b)
│   │   ├── keystore/
│   │   │   ├── storage.ts            # chrome.storage.local/session adapters with Node/standalone memory fallback
│   │   │   ├── vault-keystore.ts     # Argon2id (32 MiB) / PBKDF2 -> AES-256-GCM keystore, in-memory-only unlock
│   │   │   └── qubic-net-import.ts   # Qubic.NET.Wallet (V2 Argon2id, V1 PBKDF2-600k) & .qubic-vault (RSA-OAEP) importer
│   │   ├── monitor/
│   │   │   └── deadline.ts           # Date-first deadline eval: consistent date+day-count, green >14d / amber <=14d (desktop notify <=7d) / crimson <=72h / NUDG / VETO, fail-closed edge inputs
│   │   ├── qkeep/
│   │   │   ├── constants.ts          # Procedure/function IDs, QK_OK/QK_ERR_* status map, timer & deposit bounds
│   │   │   ├── codec.ts              # g++-verified binary encoders/decoders for all QKeep.h structs
│   │   │   ├── offchain-types.ts     # VaultView, VaultViewProvider, QKP1 opcodes, observation cache schemas
│   │   │   ├── offchain-anchor.ts    # Binary QKP1 anchor payload encoder/decoder (20..84B, inputType 0x514B)
│   │   │   ├── offchain-state.ts     # Deterministic chain-history reconciler, 3-stage nudge & intra-epoch math
│   │   │   ├── offchain-transactions.ts # Off-chain 0-Qu self-transfer anchor & cancel/sweep transaction builders
│   │   │   ├── offchain-heir.ts      # AES-256-GCM/Argon2id vault key wrapping, SchnorrQ chain audit & veto-checked claim
│   │   │   ├── vault-provider.ts     # Dual ContractVaultViewProvider & OffchainVaultViewProvider behind VaultView
│   │   │   ├── recovery-kit.ts       # Heir_Recovery_Kit.json builder & K12 preimage verifier (cross-mode compatible)
│   │   │   └── transactions.ts       # High-level signed smart-contract procedure & QUtil fee-reserve tx builders
│   │   └── rpc/
│   │       ├── client.ts             # Bob JSON-RPC (/qubic) + Live REST (/live/v1/*) + Archive Query V1 (/query/v1/*)
│   │       └── rpc-helpers.ts        # Tx ID & address helpers
│   ├── popup/
│   │   ├── App.tsx                   # Main popup container, mode pill, guest Heir Mode, tab router, seed re-import (full identity wipe)
│   │   ├── OnboardingView.tsx        # Target tier selector, new/raw seed, Qubic.NET.Wallet import, Heir Mode entry
│   │   ├── VaultDashboardTab.tsx     # Countdown ring, 1-click feeless Heartbeat/Veto, Anchor setup, human-duration timer units, heir funding, Manage & Sweep
│   │   ├── HeirClaimTab.tsx          # Auto-detecting Off-Chain & Contract Recovery Kit verifier + 2-step claim
│   │   └── SettingsTab.tsx           # Mainnet Off-Chain / Local Testnet / Mainnet Contract presets & cold-start rescan
│   └── __tests__/
│       ├── k12-golden.test.ts        # Acceptance gate: canonical K12 vector -> 2E5BC343...D4C26D7E
│       ├── qubic-signing.test.ts     # Checksums, 64-hex vs 55-char parity, QubicCryptTests SchnorrQ verification
│       ├── keystore-and-import.test.ts # Argon2id/AES-GCM storage isolation & Qubic.NET.Wallet vault imports
│       ├── qkeep-codec-and-rpc.test.ts # Exact QKeep.h byte layouts, crypto_box_seal, badge rules, RPC polling/fallback
│       ├── offchain-anchor-codec.test.ts # QKP1 20..84B binary anchor round-trip & malformed-input rejection
│       ├── offchain-state-reconcile.test.ts # Cold-start replay, offline gaps, pending promotion, claim & veto rules
│       ├── offchain-rpc-and-provider.test.ts # Query V1 defensive filtering, HTTP 400 fallback & opt-in mainnet smoke
│       ├── offchain-heir-and-kit.test.ts # Bearer & Argon2id wrapped kits, two-step claim sweep & principal veto abort
│       ├── offchain-background-monitor.test.ts # MV3 off-chain alarm sync & unexpected balance-drain ALRT badge
│       ├── offchain-claimwindow-sim.test.ts # Claim-window simulation across nudge/claim epochs
│       ├── offchain-live-anchor.test.ts # Opt-in live-mainnet anchor smoke (skipped by default)
│       ├── offchain-live-heir.test.ts # Opt-in live-mainnet heir flow smoke (skipped by default)
│       ├── offchain-live-claim-e2e.test.ts # Opt-in live-mainnet claim E2E (skipped by default)
│       ├── offchain-sweep-back.test.ts # Sweep-back flow after claim
│       ├── offchain-zerobal-experiment.test.ts # Zero-balance finalize experiment
│       ├── network-settings-migration.test.ts # Network preset storage migration
│       ├── timer-units.test.ts       # Human timer units (days/months/years ↔ epochs) conversions
│       ├── wizard-and-checklist.test.ts # Setup wizard steps & checklist gating
│       ├── deadline-display.test.ts  # v0.1.4 date-first deadline UX: estimate consistency, year-boundary labels, fail-closed edge inputs
│       └── standalone-heir-settings.test.ts # Standalone HTML RPC preset & custom archive URL normalization
└── DIVERGENCES.md                    # Protocol & implementation divergences vs spec prose
```

---

## Build & Test

```bash
# Run full Vitest suite (includes golden K12 acceptance gate (parity with qubic/core C++))
npm test

# Strict TypeScript check
npm run typecheck

# Production MV3 extension bundle -> dist/
npm run build
```

### Golden K12 Commit-Reveal Acceptance Vector
`src/__tests__/k12-golden.test.ts` asserts exact parity with `qubic/core`'s C++ `KangarooTwelve`:
- Domain tag (`16B`): `QKEEP-HEIR-V1-01`
- Principal (`32B`): LE `uint64[4]` `{1, 2, 3, 4}`
- Beneficiary (`32B`): LE `uint64[4]` `{5, 6, 7, 8}`
- Salt (`32B`): `0x10, 0x11, ..., 0x2f`
- `K12(preimage_112B, 32)` = **`2E5BC343513F85702E67238B66609491CA118852807A8836FAD18180D4C26D7E`**

---

## Loading in Chrome / Brave / Edge (Developer Mode)

1. Build the unpacked bundle:
   ```bash
   cd ~/qkeep-extension
   npm run build
   ```
2. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
3. Toggle **Developer mode** ON (top-right corner).
4. Click **Load unpacked** and select the built `dist/` folder.
5. Pin **QKeep — Qubic Recovery & Inheritance Vault** to your browser toolbar.

### Connecting to Local AIO Testnet (developer, opt-in; `:50420/qubic`, Contract Index `30`)
QKeep boots on the **Mainnet Off-Chain** preset by default (and re-enforces it on every load
while the contract tier is hidden behind `SHOW_SC_CUSTODY_MODE = false` in
`src/lib/qkeep/constants.ts`). For local development against an AIO testnet:
- **Primary RPC:** `http://127.0.0.1:50420/qubic` (Bob JSON-RPC 2.0)
- **Fallback RPCs:** `http://127.0.0.1:41841` (`core-lite` `/live/v1/*` REST), `http://127.0.0.1:40420/qubic`
- **Contract Index:** `30`
- **Quick E2E Verification:**
  1. Ensure your local AIO testnet is running with `QKeep.h` registered at contract index `30` (optionally run `node scripts/e2e-onchain.mjs status` to verify the node is live).
  2. Open the QKeep popup -> **Raw Seed** tab -> import either a 64-hex raw subseed or the funded dev seed (`qkeepdevseeddonotuseonmainnetxxxxxxxxxxxxxxxxxxxxxxxxxx`) and set an 8+ char passphrase.
  3. *(First time after testnet genesis)* Open **Network** tab -> click **Burn for SC #30** (`100,000,000 Qu`) to seed QKeep's execution/OC fee reserve via `QUtil.BurnQubicForContract(30)`.
  4. In **My Vault**, enter a deposit (`>= 100,000,000 Qu`) and a 60-char heir address, click **1. Generate & Download Heir_Recovery_Kit.json**, then click **2. Sign & Create QKeep Vault**.
  5. Once the tick lands (~2–6s), click **Refresh**: the countdown ring turns **ALIVE** and **I'm Alive — Send Heartbeat (Feeless)** broadcasts a 0-Qu `heartbeat` transaction in one click.

> **Fund before you anchor:** the anchor is a 0-Qu self-transfer, and Qubic never includes
> zero-balance transactions — the vault address must hold at least ~1 Qu (plus any deposit)
> *before* the anchor confirms, or the anchor tx simply never lands.

### Connecting to Qubic Mainnet (`https://rpc.qubic.org`)
1. **Live Today — Mainnet Off-Chain Mode (default):** Open the QKeep popup -> **Network** tab (or select **Mainnet Off-Chain** directly on onboarding) -> click **Mainnet Off-Chain** (`https://rpc.qubic.org`, zero smart-contract dependency) and click **Save Network Settings**.
2. **Dormant Enforced Tier — Mainnet Smart Contract (`SC #32+`):** Once `QKeep.h` is voted onto mainnet (note: mainnet index `#30` is occupied by `QTREAT`), select **Mainnet Contract**, enter the deployed QKeep contract index (`32+`), and click **Save Network Settings**.

---

## Off-Chain Mode (Live on Qubic Mainnet Today)

> **KB Summary — QKeep Off-Chain Mainnet Tier (`OFFCHAIN_SPEC.md`)**
> - **Status:** Live on Qubic Mainnet today (`MAINNET_OFFCHAIN_PRESET`) with **zero smart-contract deployment** (no core PR, no computor vote, no IPO). Existing `QKeep.h` contract mode remains byte-for-byte intact as the enforced tier (`SC #30` on local AIO testnet; dormant `SC #32+` on mainnet).
> - **Endpoints:** `https://rpc.qubic.org/live/v1/*` (`tick-info`, `balances/{id}`, `broadcast-transaction`) + `https://rpc.qubic.org/query/v1/*` (`getTransactionsForIdentity`, `getLastProcessedTick`, `getProcessedTickIntervals`, `getTickData`), with no Bob node required.
> - **On-Chain Wire Anchor:** Feeless `0 Qu` self-transfers (`source == destination == vaultIdentity`) carrying `inputType = 20811` (`0x514B`, ASCII `"QK"`) and a binary `"QKP1"` payload (`20..84` bytes; `OP_HEARTBEAT = 64B`, well inside `@qubic-labs/core`'s `880B` `MAX_INPUT_SIZE`).
> - **Commit-Reveal & Privacy:** Heartbeats anchor the 32-byte `K12("QKEEP-HEIR-V1-01" || vaultPk32 || beneficiaryPk32 || salt32)` commitment hash on-chain while keeping `salt32` off-chain until `OP_CLAIM_INITIATE` (preventing 16M-address Spectrum dictionary brute-forcing of the beneficiary).
> - **Heir Custody & Claim Fee:** `Heir_Recovery_Kit.json` wraps the vault signing seed under WebCrypto `AES-256-GCM` (`AAD = commitHash32`) in either bearer (`kit-aes-gcm`) or passphrase-locked (`passphrase-argon2id`, 32 MiB) mode. Claims transfer `100%` of the vault balance (`0 bps` off-chain fee) via the MV3 extension **or** the zero-install single-file `dist/QKeep_Heir_Claim_Tool.html`.

### Preset Configuration

| Preset | `vaultMode` | Primary RPC & Archive Base | Deposit Floor | Tick Offset | Notes |
|---|---|---|---|---:|---|
| **Mainnet Off-Chain** *(Recommended)* | `'offchain'` | `https://rpc.qubic.org` (`/live/v1` + `/query/v1`) | `0 Qu` (any amount) | `+10` ticks | Runs on live mainnet today; direct address self-custody |
| **Local Testnet** | `'contract'` *(toggleable to `'offchain'`)* | `http://127.0.0.1:50420/qubic` + `:41841` | `100,000,000 Qu` (contract) / `0 Qu` (off-chain) | `+5` ticks | `SC #30` (`QKeep.h` on local AIO devnet) |
| **Mainnet Contract** *(Dormant)* | `'contract'` | `https://rpc.qubic.org` | `100,000,000 Qu` | `+10` ticks | Dormant until `QKeep.h` is voted in at mainnet `SC #32+` (`SC #30` is `QTREAT`) |

To run the opt-in read-only mainnet integration smoke test against `https://rpc.qubic.org/query/v1`:

```bash
QKEEP_LIVE_SMOKE=1 npm test
```

### Trust Model Delta (Off-Chain Mode vs. Enforced Smart-Contract Tier)

| Property | Enforced Contract Mode (`QKeep.h`) | Off-Chain Mainnet Mode (`QKP1`) |
|---|---|---|
| **Custody & Funds** | Locked in `QKeep` smart contract (`>= 100M Qu` min deposit) | Direct self-custody on the dedicated vault Qubic address (`0 Qu` floor; top up anytime via standard QU transfer) |
| **Heartbeats & Timers** | Feeless `0 Qu` `heartbeat` procedure; contract enforces `grace` / `nudge` / `challenge` epochs | Feeless `0 Qu` self-transfer with `64B` `QKP1` anchor; deterministic state (`ALIVE → NUDGING → CLAIMABLE → CLAIMED`) reconciled from SchnorrQ-verified chain history |
| **Commitment Proof** | Stored in contract RAM (`salt32` public on `createVault`) | Immutable on-chain publication timeline via tx history (`salt32` stays off-chain until `OP_CLAIM_INITIATE`) |
| **Heir Claim Mechanism** | Contract releases funds upon `K12` preimage reveal (`25 bps` protocol dividend fee) | Kit carries `AES-256-GCM` wrapped vault key (`kit-aes-gcm` bearer or `passphrase-argon2id`); heir client executes 2-step `OP_CLAIM_INITIATE` (`0 Qu`) → `OP_CLAIM_FINALIZE` (`100%` sweep, `0 bps` fee) |
| **Principal Veto & Lock Enforcement** | **Consensus-enforced:** heir cannot move funds early or bypass a principal heartbeat veto | **Client-enforced (advisory):** QKeep heir tools enforce `claimOpenEpoch`, `challengeEpochs`, and abort on principal veto heartbeats, but anyone holding an unwrapped bearer kit key could sign a raw transfer early (mitigated via optional **Kit Unlock Passphrase**, physical safe/will storage, and `background.ts` `ALRT` unexpected balance-drain detection) |
| **Nudges** | On-chain OC relayer `triggerNudge` + extension notifications | Deterministic tick/epoch 3-stage nudge derivation (`Nudge 1/3..3/3`) + MV3 background notifications |
| **Kit Portability** | Native `QKEEP-HEIR-V1-01` `112B` K12 preimage | **100% forward-compatible** `112B` K12 preimage — existing `Heir_Recovery_Kit.json` can be reused unchanged when upgrading to a future mainnet `QKeep` contract |

### Standalone Heir Claim Tool (`QKeep_Heir_Claim_Tool.html`) & Browser CORS Fallback

`npm run build` emits **`dist/QKeep_Heir_Claim_Tool.html`**, a self-contained single-file HTML bundle (all React UI, Tailwind CSS, Argon2id, KangarooTwelve, and FourQ SchnorrQ signing inlined; zero external scripts or `chrome.*` dependencies). Principals can save it onto the heir's recovery USB drive directly from the extension's **Create / Heir Wizard** (`Save Standalone Heir Claim Tool (.html)`).

- **Standard Usage:** Open `QKeep_Heir_Claim_Tool.html` in any modern browser (Safari, Firefox, Brave, Chrome, Edge), verify the RPC bar shows `https://rpc.qubic.org` (`Online • Ep ...`), select `Heir_Recovery_Kit.json`, enter the Kit Unlock Passphrase (if passphrase-locked), and execute **1. Initiate Claim (0 Qu)** followed after `challengeEpochs` by **2. Sweep Vault Balance**.
- **`file://` Browser CORS Fallback (`[VERIFY #6]`):** Some browsers block cross-origin `POST` requests with `Content-Type: application/json` when an HTML document is opened directly from `file://` (`Origin: null`). If `QKeep_Heir_Claim_Tool.html` reports `RPC Offline` when double-clicked from a local folder/USB drive:
  1. Run a one-line local HTTP server in the folder containing `QKeep_Heir_Claim_Tool.html`:
     ```bash
     python3 -m http.server 8080
     # or: npx serve .
     ```
     and open **`http://localhost:8080/QKeep_Heir_Claim_Tool.html`** in your browser; **or**
  2. Install the QKeep Chromium extension and click **Claim an Inheritance (Heir Mode — No Vault Needed)** directly on the welcome screen (`host_permissions` bypass page CORS).

---

## Packaging & Store Publishing Notes (Chrome Web Store / Edge / Brave)

To create a store-ready `.zip` archive from `dist/`:

```bash
npm run build
cd dist && zip -r ../qkeep-extension-v$(node -p "require('../package.json').version").zip . && cd ..
```

- **No Remote Code / Strict MV3 CSP:** All cryptography (`@qubic-labs/core`, `@qubic-labs/schnorrq`, `@noble/hashes/argon2`, `tweetnacl`) is bundled locally into `dist/assets/` under `script-src 'self'; object-src 'self'` (no CDN scripts, no `eval`, no `'wasm-unsafe-eval'`).
- **Minimal Permissions Justification (for Store Review):**
  - `storage`: Stores only the Argon2id + AES-256-GCM encrypted keystore ciphertext, network RPC settings, and cached vault deadline state in `chrome.storage.local`.
  - `alarms`: Schedules the 15-minute MV3 background service worker wakeup (`qkeep-vault-monitor`) to check on-chain vault grace deadlines when the popup is closed.
  - `notifications`: Alerts the vault owner on desktop when remaining grace time drops to `<= 7d`, `<= 72h`, `STATE_NUDGING`, or `STATE_CLAIMABLE` (emergency veto window).
  - `host_permissions`: Required for direct JSON-RPC / REST calls to `https://rpc.qubic.org/*`, localhost devnets (`http://127.0.0.1/*`), and user-configured custom Qubic RPC nodes. The shipped manifest currently includes `https://api.qubic.org/*`, `http://localhost/*`, and wildcard `https://*/*` / `http://*/*` entries (custom-node support); for a locked-down mainnet-only Chrome Web Store listing, narrow `host_permissions` in `manifest.config.ts` to explicit endpoints (`https://rpc.qubic.org/*` plus any official backup RPC domains) to qualify for expedited review.

---

## License

[MIT](LICENSE) © 2026 Eve/zuqka
