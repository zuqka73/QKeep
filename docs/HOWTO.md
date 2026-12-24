# QKeep How-To — Complete Walkthrough

> **Living document.** Steps, screenshots, and pointers get updated as the product evolves.
> Version this doc describes: **v0.1.2** (works the same on any later 0.1.x / 1.x unless noted).
> All screenshots were captured from the real extension on Qubic mainnet. Seed-like strings in
> screenshots are masked; vault addresses appear truncated.

**QKeep in one paragraph:** it turns any Qubic address into a vault that proves you're alive.
One click signs a feeless heartbeat. If you ever stop — illness, accident, whatever — your
heir gets a sealed recovery kit and a claim window that opens automatically. Your Qu never
leaves your address while you're alive; there is no smart contract and nothing to trust but
your own keys.

---

## Contents

1. [Install](#1-install)
2. [Create your vault](#2-create-your-vault)
3. [Daily life: heartbeats](#3-daily-life-heartbeats)
4. [What happens if you miss heartbeats](#4-what-happens-if-you-miss-heartbeats)
5. [Your heir's side](#5-your-heirs-side)
6. [New device / recovery](#6-new-device--recovery)
7. [Network settings](#7-network-settings)
8. [Troubleshooting](#8-troubleshooting)
9. [FAQ](#9-faq)

---

## 1. Install

1. Download **`qkeep-extension-v0.1.2.zip`** from the
   [Releases page](https://github.com/zuqka73/QKeep/releases/tag/v0.1.2) and unzip it to a
   folder you keep permanently (the extension loads from that path — moving/deleting the
   folder breaks it).
2. Open `edge://extensions` (or `chrome://extensions`).
3. Turn on **Developer mode** (top-right).
4. Click **Load unpacked** → select the unzipped folder (the one containing `manifest.json`).
5. **Check the card says version `0.1.2`.** If it says something older, you loaded a stale
   folder — that's the first thing to check when anything looks wrong.
6. Pin QKeep to the toolbar.

> **Updating later:** replace the folder contents with the new build, then hit the refresh
> (↻) icon on the extension card. Edge caches toolbar icons aggressively — if the icon looks
> stale after an update, toggle the extension off/on or restart the browser.

The zip also contains **`QKeep_Heir_Claim_Tool.html`** — a zero-install single-file tool for
your heir (see [§5](#5-your-heirs-side)). Hand them a copy of that too.

---

## 2. Create your vault

### 2.1 First launch

![First launch — onboarding](img/howto/01-onboarding.png)

*Pointers: the teal card explains where your seed lives (encrypted locally, Argon2id +
AES-256-GCM, decrypted in memory only while signing). The network tier shows **Mainnet** —
that's the default and the only mode shipped.*

Three seed sources (segmented control):

- **New Seed** — QKeep generates a fresh 55-char Qubic seed. Simplest path.
- **Raw Seed** — paste an existing 55-char seed (64-hex also accepted). This is how you
  recover an existing vault or use a seed from another wallet.
- **Vault File** — import a Qubic.NET.Wallet or `.qubic-vault` file.

### 2.2 Generate, write down, password

![Onboarding filled — seed + passphrase](img/howto/09-onboarding-filled.png)

1. **Write the seed down offline** (paper, safe — never a screenshot, never a cloud note).
   Check the confirmation box only when you've actually done it. The seed *is* your vault:
   whoever holds it controls the Qu.
2. Copy the **identity** (your vault's Qubic address) — you'll send Qu to it.
3. Set an **extension passphrase** (min 8 chars). This encrypts the seed in browser storage.
   Forgot it = re-import the seed and start over (the passphrase is not recoverable).

Then click **Encrypt & Activate QKeep Vault**.

### 2.3 The setup checklist

![Vault activated — setup checklist](img/howto/10-vault-activated.png)

You land on a 5-step checklist: **1. Password set → 2. Fund your vault → 3. Anchor on-chain
→ 4. Heir kit saved → 5. Done (reminders on)**. Steps light up as you complete them.

### 2.4 Fund the vault FIRST

![Fund panel](img/howto/07-fund-dialog.png)

> **The one rule that bites people:** the anchor is a 0-Qu transaction, and Qubic never
> includes transactions from a zero-balance address. **Send at least ~1 Qu to the vault
> address before anchoring**, or the anchor silently never lands. Any amount works — there
> is no minimum (0 Qu floor); 2,990 Qu, 10 Qu, even 1 Qu are all fine.

Send from any exchange or wallet. The panel has a **Check** button to poll the balance and a
QR/deposit address. Funds sit directly in your vault address — QKeep never moves them.

### 2.5 Set timers & choose your heir

![Anchor setup — timers and heir choice](img/howto/11-anchor-setup.png)

**Timers** — three dials, each with a human unit selector (hours / days / months / years);
the on-chain value stays in epochs (1 epoch = 7 days) and the UI shows the conversion live:

- **Grace** (default 28 days, range 14–364): how long you can be silent before anything
  happens. This is your holiday buffer.
- **Nudge** (default 14 days, range 7–84): the reminder window after grace expires.
- **Challenge** (default 14 days, range 7–84): the window your heir must wait after
  initiating a claim before sweeping.

The summary line under the dials shows the total: with defaults, **~2 months of total
silence before heir payout**. Tune to your life — longer grace = fewer false alarms, but a
slower heir response.

**Heir** — "Who inherits this vault? (Hidden on-chain via K12 commit)":

- **Create for me (Recommended)** — QKeep generates a fresh heir identity. Zero effort.
- **Paste heir's seed / Paste address** — use an heir you already control or a family
  member's address.

The heir's identity is committed on-chain as a hash (K12 commitment) — the chain never
shows *who* the heir is, only a commitment.

### 2.6 Download the heir kit & verify the code

![Kit downloaded](img/howto/12-heir-kit.png)

1. Click **1. Download Heir_Recovery_Kit.json**. The kit is the heir's recovery credential:
   an AES-256-GCM sealed blob containing the vault seed, bound to the on-chain commitment.
   The panel shows its fingerprint: **Kit Code** (last 6 hex chars — the code you verify with
   your heir) and the on-chain tag.
2. **Verify the 6-char kit code** with your heir out-of-band (in person, phone call). If
   the codes match, nobody tampered with the kit in transit.
3. Store the kit like a will: the file contains the seed in **plaintext** (sealed with the
   on-chain commitment for integrity, not secrecy). Safe, lawyer, printed — your choice.
   Optionally protect it with a separate **kit unlock passphrase** at generation time
   (then the heir needs both file *and* passphrase; lose the passphrase and the kit is
   dead weight — the seed inside is still recoverable via your own seed backup).
4. **Fund the heir address (optional, 10 Qu default)** — see [§2.7](#27-fund-the-heir-address-optional).
   The green **Send to heir** button in the kit panel does this. It is *not* the kit
   hand-off — the kit is the downloaded JSON file.
5. **Hand the kit file to your heir** — transfer the JSON however you both trust
   (encrypted email, USB, print the seed + code). This is the real hand-off.
6. Then click **2. Sign & Anchor Vault (0 Qu, Feeless)** — this broadcasts the anchor that
   starts the whole machine. Feeless; the checklist flips to Done and background reminders
   switch on automatically.

### 2.7 Fund the heir address (optional)

![Fund heir address panel](img/howto/13-fund-heir-crop.png)

After the kit is built, a **"Fund heir address (optional)"** panel appears: an amount field
(**defaults to 10 Qu**, editable) and the **Send to heir** button. This sends a small amount
from your vault **to the heir's address** — activation dust, nothing more:

- **Why bother:** a Qubic address with zero balance can't get its own transactions included.
  A funded heir address can later broadcast its own 0-Qu actions (and look like a normal
  active address instead of a dormant one).
- **Why it's optional:** the claim-initiate is signed by **your vault key**, so the heir
  needs no balance of their own to claim. Skipping this step changes nothing about the
  inheritance path.
- **Guardrails (enforced in code):** the amount can't exceed the vault balance, the vault
  always keeps ≥1 Qu (its own anchors need a non-zero balance), and a second send is
  blocked until the first one settles on-chain (~10 ticks) — no double-funding through the
  inclusion lag.

You can also top the heir up later from the dashboard, and the amount is whatever you
choose — 10 Qu is a sane default, 100 Qu is fine too.

> **Losing the kit later?** The dashboard keeps a sealed recovery seal on this device —
> **Re-download heir kit** works as long as you're on the same browser profile. Otherwise:
> re-import your seed (recovers everything) or **Rotate Beneficiary** (mints a fresh kit
> and re-registers the commitment on-chain).

---

## 3. Daily life: heartbeats

![Dashboard — locked state](img/howto/02-dashboard-locked.png)

The dashboard is your at-a-glance health report:

- **The ring** — countdown to your grace deadline. Colors: green = healthy (>14 days),
  amber = ≤7 days, crimson = ≤72 hours / due / nudging. Inside: days left + the deadline
  epoch.
- **Vault address balance / protected vault balance** — what's in the vault, right now.
- **Chain clock** — live epoch + tick from the network.
- **Claim Open** — the epoch your heir could start claiming if you went silent (moves
  every time you heartbeat).
- **Nudges 0/3 & Nonce** — reminder stage counter and heartbeat sequence number.
- **Anchored • Tick • Tag • Explorer** — your last on-chain anchor; Explorer opens it on a
  Qubic block explorer so you can verify with your own eyes.

**To heartbeat:** unlock (below), then click the big green **I'm Alive — Send Heartbeat
(Feeless)**. One click, one signed 0-Qu self-transfer, done. Do it whenever convenient —
weekly, monthly, quarterly; the ring tells you when you're running out.

### The passphrase bar (this is by design)

![Dashboard — unlocked](img/howto/08-dashboard-unlocked.png)

After you enter your vault passphrase and click **Unlock**, the seed is cached **for the
browser session only** (RAM-level cache in `chrome.storage.session`). Close the popup:
still cached. **Fully quit the browser: cache cleared** — the next signing action asks for
your passphrase once, then caches again for the session. If you ever wonder "why does it
want my password again?" — that's the security model working, not a bug.

---

## 4. What happens if you miss heartbeats

Nothing breaks. The vault walks a deterministic path, all derived from on-chain history:

1. **Grace deadline passes** → state becomes *nudging*. The ring goes amber/crimson,
   desktop notifications fire (≤7 days, ≤72 hours, then each nudge stage).
2. **Nudges 1/3 → 2/3 → 3/3** — spaced reminders derivable by anyone watching the chain.
   Your heirs see the vault approaching claimable.
3. **Claim window opens** (`Claim Open: Ep NNN` on the dashboard) — your heir can now
   initiate a claim.
4. **Challenge window** (your configured Challenge timer) runs after initiate — then the
   heir sweeps the balance to their address.

**You can always revive it:** any heartbeat before the claim window completes pushes the
whole schedule back (deadlines derive from your last heartbeat). Missed a few months? Open
the extension, unlock, heartbeat — vault is ALIVE again, heirs get no power.

> **Heads-up for tinkerers:** a heartbeat *pushes the claim window back*. If you're testing
> a "what happens when I die" scenario, don't heartbeat after starting the clock.

---

## 5. Your heir's side

Two ways to claim — the heir needs **either** the kit file **or** the extension:

### Option A: the standalone tool (zero install)

![Standalone heir claim tool](img/howto/05-heir-standalone-tool.png)

Open `QKeep_Heir_Claim_Tool.html` in any browser (double-click works; if the RPC bar shows
offline from a `file://` page, see [§8](#8-troubleshooting)). It's fully client-side —
same crypto as the extension, no install, works on any machine (library computer, phone
tethered, whatever).

### Option B: the extension (Heir Claim tab)

![Heir Claim tab](img/howto/03-heir-tab.png)

Same flow inside the extension: **Heir Claim** tab → load the kit JSON.

### The claim flow (both options identical)

1. **Load `Heir_Recovery_Kit.json`** — the tool verifies the K12 commitment against the
   on-chain anchor history and shows the vault's live state (balance, deadlines).
2. **1. Initiate Claim (0 Qu)** — signed with the *vault* key from the kit. Free.
3. **Wait out the Challenge window** (the countdown is shown).
4. **2. Sweep vault balance** — 100% of the vault to the heir's address, 0% fee.

If the principal (you) heartbeats during the challenge window, the claim aborts — the
heir is shown a veto and the clock resets. That's the design: a live principal always wins.

---

## 6. New device / recovery

- **New computer, same seed:** install the extension → **Raw Seed** import → your vault
  rediscovers itself from on-chain history automatically (the chain is the database —
  there is no sync server). Kit seal + re-download keep working if you re-import the same
  seed on the same profile.
- **Forgot the extension passphrase:** re-import the seed with a new passphrase. Same vault,
  new encryption.
- **Lost the heir kit:** on the old profile use **Re-download heir kit**; anywhere else,
  **Rotate Beneficiary** (fresh kit + fresh on-chain commitment) or import your seed and
  re-export.
- **Importing a different seed:** QKeep wipes the previous identity's caches completely
  (balances, pending transactions, monitor state) so two vaults can never bleed into each
  other. Sealed kit blobs are kept per-identity and can't leak across seeds.

---

## 7. Network settings

![Network tab](img/howto/04-network-tab.png)

- **Primary RPC / Query API / Fallbacks** — defaults point at `rpc.qubic.org` (live +
  archive REST). Custom Qubic nodes can be added; the extension verifies transaction
  signatures against the chain, so a lying endpoint can delay or reorder history but can't
  forge balances.
- **Target tick offset** — how far ahead transactions are scheduled for inclusion
  (default +10 ticks ≈ 10–20 seconds).
- **Force Cold-Start Chain Rescan** — rebuilds vault state from scratch from on-chain
  history. Use it when something looks stale (it's also what happens automatically on a
  fresh install).
- The identity chip at the top shows which seed is active (truncated address + copy button).

---

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| Anchor "sent" but vault never appears | You anchored at 0 Qu balance — Qubic dropped it. Fund ≥1 Qu first, re-anchor. (§2.4) |
| Popup shows an error page after you edited the folder | Reload the extension at `edge://extensions` (files swapped under a loaded MV3 extension break it until reload). |
| Extension card shows old version | Stale load — remove, re-load unpacked from the current folder. (§1) |
| Toolbar icon looks wrong/old | Edge icon cache — toggle extension off/on or restart browser. |
| Asked for password again | Normal after a full browser quit — session cache clears on browser exit by design. (§3) |
| Heir tool says "RPC Offline" from a double-clicked file | Some browsers block JSON POSTs from `file://`. Serve the folder: `python3 -m http.server 8080` next to the HTML, open `http://localhost:8080/QKeep_Heir_Claim_Tool.html` — or use the extension's Heir Claim tab instead (no CORS limits). |
| Balance looks stale | Hit the refresh icon, or Network tab → Force Cold-Start Chain Rescan. |
| "This vault has already been claimed" but funds are there | Rare reconcile edge — run a cold-start rescan before trusting it. |

---

## 9. FAQ

**What does it cost?** Anchors and heartbeats: 0 Qu, feeless. Only the heir's final sweep
is a normal transfer paying normal network fees. No subscription, no contract rent.

**Can anyone steal from the vault?** While you're alive: no — funds sit at your address
under your key; the chain only stores deadlines and a commitment hash. After the claim
window opens: the heir (or anyone holding an *unwrapped* kit file) can claim — that's the
point of the kit. Keep the kit file safe; optionally passphrase-lock it.

**What's the minimum deposit?** None. 1 Qu technically suffices to make the anchor
include-able; any amount above that works. (The dormant contract tier would require
100,000,000 Qu — irrelevant to you.)

**Edge or Chrome?** Both — pure MV3, no browser-specific APIs. The heir tool runs in any
browser, installed or not.

**How long until my heir can claim if I die tomorrow?** With default timers: grace
(~4 weeks) + nudge window (~2 weeks) + challenge (~2 weeks) ≈ **2 months** of total
silence, then the sweep. Shorten the dials in §2.5 if that's too slow for your family.

**Is the heir visible on-chain?** No — only a K12 commitment hash. The chain proves *a*
designated heir exists without revealing who.

**What if I choose the wrong heir?** Rotate Beneficiary — new kit, new commitment, one
feeless anchor. Old kit stops working.

---

## Appendix: regenerating these screenshots (maintainers)

```bash
cd ~/qkeep-extension
npx vite-node scripts/gen-howto-keystore.ts   # BYW identity keystore -> /tmp/qkeep-howto-storage.json
# stage dist to /mnt/c/qkeep-shot/dist, launch headless Edge on :9224 with
#   --load-extension, seed chrome.storage.local, capture at 420px width @2x
# every capture runs the seed-masking guard (DOM bbox scan for [a-z]{45,} / [A-Z0-9]{50,})
```

Screenshots live in `docs/img/howto/`. Keep them masked: no real seed, no full identity,
never a passphrase.