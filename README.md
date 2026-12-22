# QKeep v0.1 — Chromium MV3 Browser Extension

**QKeep** is a non-custodial self-custody recovery and inheritance vault for Qubic (`~/qkeep/QKeep.h`). This repository contains the standalone **Chromium Manifest V3** extension (`QKEEP_SPEC.md` §12): local Argon2id + AES-256-GCM seed vault, `chrome.alarms` background deadline monitor, `chrome.notifications` alerts when the popup is closed, one-click feeless (`0 Qu`) `heartbeat` signing, `Heir_Recovery_Kit.json` commit-reveal generation, and full `QKeep.h` binary procedure/query support.

---

## Architecture & Repository Layout

```text
qkeep-extension/
├── manifest.config.ts                # MV3 manifest builder (strict CSP, service_worker, alarms/notifications/storage)
├── vite.config.ts                    # Multi-entry Vite build (popup.html + assets/background.js) & Vitest config
├── popup.html                        # Extension action popup shell (420x600 dark theme)
├── scripts/
│   ├── gen-icons.mjs                 # Deterministic PNG icon generator (16/32/48/128)
│   └── e2e-onchain.mjs               # Local AIO testnet on-chain E2E harness (QUtil burn + createVault + queries)
├── src/
│   ├── extension/
│   │   └── background.ts             # MV3 service worker: 15m chrome.alarms poll, badge colors, desktop notifications
│   ├── lib/
│   │   ├── encoding.ts               # Hex, Base64, UTF-8, LE integer helpers, buffer zeroization
│   │   ├── crypto/
│   │   │   ├── k12.ts                # KangarooTwelve & 112B QKEEP-HEIR-V1-01 commit-reveal preimage builder
│   │   │   ├── qubic-keys.ts         # 64-hex & 55-char seed validation, FourQ SchnorrQ derivation & tx signing
│   │   │   └── contact-seal.ts       # Pure-JS libsodium crypto_box_seal (X25519 + XSalsa20-Poly1305 + BLAKE2b)
│   │   ├── keystore/
│   │   │   ├── storage.ts            # chrome.storage.local adapter with Node/Vitest memory fallback
│   │   │   ├── vault-keystore.ts     # Argon2id (32 MiB) / PBKDF2 -> AES-256-GCM keystore, in-memory-only unlock
│   │   │   └── qubic-net-import.ts   # Qubic.NET.Wallet (V2 Argon2id, V1 PBKDF2-600k) & .qubic-vault (RSA-OAEP) importer
│   │   ├── monitor/
│   │   │   └── deadline.ts           # Badge color/text calculator (green >14d / amber <=7d / crimson <=72h)
│   │   ├── qkeep/
│   │   │   ├── constants.ts          # Procedure/function IDs, QK_OK/QK_ERR_* status map, timer & deposit bounds
│   │   │   ├── codec.ts              # g++-verified binary encoders/decoders for all QKeep.h structs
│   │   │   ├── recovery-kit.ts       # Heir_Recovery_Kit.json builder & K12 preimage verifier
│   │   │   └── transactions.ts       # High-level signed procedure & QUtil fee-reserve tx builders
│   │   └── rpc/
│   │       ├── client.ts             # Dual Bob JSON-RPC (POST .../qubic) + Live REST (/live/v1/*) client w/ fallbacks
│   │       └── rpc-helpers.ts        # Tx ID & address helpers
│   ├── popup/
│   │   ├── App.tsx                   # Main popup container, header status pill, tab router
│   │   ├── OnboardingView.tsx        # New 55-char seed, raw 64-hex/55-char seed import, Qubic.NET.Wallet file import
│   │   ├── VaultDashboardTab.tsx     # Countdown ring, 1-click feeless Heartbeat, Create Vault + Kit gate, Manage actions
│   │   ├── HeirClaimTab.tsx          # Beneficiary Recovery Kit verifier, initiateClaim & finalizeClaim
│   │   └── SettingsTab.tsx           # Testnet/Mainnet RPC presets, contract index (default 30), QUtil reserve burn
│   └── __tests__/
│       ├── k12-golden.test.ts        # Acceptance gate: canonical K12 vector -> 2E5BC343...D4C26D7E
│       ├── qubic-signing.test.ts     # Checksums, 64-hex vs 55-char parity, QubicCryptTests SchnorrQ verification
│       ├── keystore-and-import.test.ts # Argon2id/AES-GCM storage isolation & Qubic.NET.Wallet vault imports
│       └── qkeep-codec-and-rpc.test.ts # Exact QKeep.h byte layouts, crypto_box_seal, badge rules, RPC polling/fallback
└── DIVERGENCES.md                    # Protocol & implementation divergences vs spec prose
```

---

## Build & Test

```bash
# Run full Vitest suite (includes mandatory TESTING.md §2 golden K12 acceptance gate)
npm test

# Strict TypeScript check
npm run typecheck

# Production MV3 extension bundle -> dist/
npm run build
```

### Golden K12 Commit-Reveal Acceptance Vector (`TESTING.md` §2)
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
4. Click **Load unpacked** and select `/home/zuqka/qkeep-extension/dist`.
5. Pin **QKeep — Qubic Recovery & Inheritance Vault** to your browser toolbar.

### Connecting to Local AIO Testnet (`:50420/qubic`, Contract Index `30`)
By default, QKeep boots on the **Local Testnet** preset:
- **Primary RPC:** `http://127.0.0.1:50420/qubic` (Bob JSON-RPC 2.0)
- **Fallback RPCs:** `http://127.0.0.1:41841` (`core-lite` `/live/v1/*` REST), `http://127.0.0.1:40420/qubic`
- **Contract Index:** `30`
- **Quick E2E Verification:**
  1. Ensure your local AIO testnet is running with `QKeep.h` registered at contract index `30` (optionally run `node scripts/e2e-onchain.mjs status` to verify the node is live).
  2. Open the QKeep popup -> **Raw Seed** tab -> import either a 64-hex raw subseed or the funded dev seed (`qkeepdevseeddonotuseonmainnetxxxxxxxxxxxxxxxxxxxxxxxxxx`) and set an 8+ char passphrase.
  3. *(First time after testnet genesis)* Open **Network** tab -> click **Burn for SC #30** (`100,000,000 Qu`) to seed QKeep's execution/OC fee reserve via `QUtil.BurnQubicForContract(30)`.
  4. In **My Vault**, enter a deposit (`>= 100,000,000 Qu`) and a 60-char heir address, click **1. Generate & Download Heir_Recovery_Kit.json**, then click **2. Sign & Create QKeep Vault**.
  5. Once the tick lands (~2–6s), click **Refresh**: the countdown ring turns **ALIVE** and **I'm Alive — Send Heartbeat (Feeless)** broadcasts a 0-Qu `heartbeat` transaction in one click.

### Connecting to Qubic Mainnet (`https://rpc.qubic.org/qubic`)
1. Open the QKeep popup -> **Network** tab.
2. Click **Mainnet (rpc.qubic.org)** (sets Primary RPC to `https://rpc.qubic.org/qubic` with automatic fallback to `https://rpc.qubic.org` REST).
3. Enter the deployed mainnet **QKeep Contract Index** (or set `VITE_QKEEP_CONTRACT_INDEX=<index>` at build time) and click **Save Network Settings**.

---

## Packaging & Store Publishing Notes (Chrome Web Store / Edge / Brave)

To create a store-ready `.zip` archive from `dist/`:

```bash
npm run build
cd dist && zip -r ../qkeep-extension-v0.1.0.zip . && cd ..
```

- **No Remote Code / Strict MV3 CSP:** All cryptography (`@qubic-labs/core`, `@qubic-labs/schnorrq`, `@noble/hashes/argon2`, `tweetnacl`) is bundled locally into `dist/assets/` under `script-src 'self'; object-src 'self'` (no CDN scripts, no `eval`, no `'wasm-unsafe-eval'`).
- **Minimal Permissions Justification (for Store Review):**
  - `storage`: Stores only the Argon2id + AES-256-GCM encrypted keystore ciphertext, network RPC settings, and cached vault deadline state in `chrome.storage.local`.
  - `alarms`: Schedules the 15-minute MV3 background service worker wakeup (`qkeep-vault-monitor`) to check on-chain vault grace deadlines when the popup is closed.
  - `notifications`: Alerts the vault owner on desktop when remaining grace time drops to `<= 7d`, `<= 72h`, `STATE_NUDGING`, or `STATE_CLAIMABLE` (emergency veto window).
  - `host_permissions`: Required for direct JSON-RPC / REST calls to `https://rpc.qubic.org/*`, localhost devnets (`http://127.0.0.1/*`), and user-configured custom Qubic RPC nodes. For a locked-down mainnet-only Chrome Web Store listing, narrow `host_permissions` in `manifest.config.ts` to `["https://rpc.qubic.org/*"]` (plus any official backup RPC domains) to qualify for expedited review.
