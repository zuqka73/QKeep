# QKeep How-To — Complete Walkthrough

> **Living document.** Steps, screenshots, and pointers get updated as the product evolves.
> Version this doc describes: **v0.1.4** (works the same on any later 0.1.x / 1.x unless noted).
> All screenshots were captured from the real extension on Qubic mainnet. Seed-like strings in
> screenshots are masked; vault addresses appear truncated.

**QKeep in one paragraph:** it turns any Qubic address into a vault that proves you're alive.
One click signs a feeless heartbeat. You hand your heir a sealed recovery kit ahead of
time; if you ever stop — illness, accident, whatever — their claim window opens
automatically. Your Qu never leaves your address while you're alive; there is no smart
contract and nothing to trust but your own keys.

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

1. Download **`qkeep-extension-v0.1.4.zip`** from the
   [Releases page](https://github.com/zuqka73/QKeep/releases/tag/v0.1.4) and unzip it to a
   folder you keep permanently (the extension loads from that path — moving/deleting the
   folder breaks it).
2. Open `edge://extensions` (or `chrome://extensions`).
3. Turn on **Developer mode** (top-right).
4. Click **Load unpacked** → select the unzipped folder (the one containing `manifest.json`).
5. **Check the card says version `0.1.4`.** If it says something older, you loaded a stale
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

*Pointers: the teal card explains where your seed lives (encrypted locally with Argon2id +
AES-256-GCM on disk; held in browser RAM for the unlocked session — see §3). Onboarding also
offers an optional **Account label** and a KDF choice (Argon2id 32 MiB recommended, or
PBKDF2-SHA256 600k fallback). The network tier shows **Mainnet** — the default and the only
mode shipped.*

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
2. Write down the **identity** (your vault's Qubic address) — you'll send Qu to it.
   Careful: the **Copy** button beside the seed copies the *seed*; the identity line has no
   copy button — select it manually.
3. Set an **extension passphrase** (min 8 chars). This encrypts the seed in browser storage.
   Forgot it = re-import the seed and start over (the passphrase is not recoverable).

Then click **Encrypt & Activate QKeep Vault**.

### 2.3 The setup checklist

![Vault activated — setup checklist](img/howto/10-vault-activated.png)

You land on a 5-step checklist: **1. Password set → 2. Fund your vault (any Qu) →
3. Anchor vault on-chain → 4. Heir kit saved → 5. Done — reminders on**. Steps light up as
you complete them (note: Step 4 lights up right before Step 3, because QKeep requires
downloading your heir kit before signing the on-chain anchor).

### 2.4 Fund the vault FIRST

![Fund panel](img/howto/07-fund-dialog.png)

> **The one rule that bites people — ignore the "Anchor First (0 Qu)" button until
> funded:** the anchor is a 0-Qu transaction, and Qubic consensus drops 0-Qu transactions
> from a zero-balance address. **Send at least 1 Qu to the vault address before anchoring**,
> or the anchor silently drops after ~15 seconds (it may briefly show "Pending Archive
> Confirmation…" first). QKeep enforces no protocol deposit minimum (0-Qu floor — so 2,990
> Qu, 10 Qu, or even 1 Qu all work).

Send from any exchange or wallet. The panel auto-polls every 8 seconds (or click **Check**);
once your Qu lands, the button switches to **Next: Anchor Your Vault →** — click it to
proceed (you can always jump back via **Show Deposit QR**). Funds sit directly in your vault
address — QKeep never moves them.

### 2.5 Set timers & choose your heir

![Anchor setup — timers and heir choice](img/howto/11-anchor-setup.png)

**Timers** — three dials, each with a human unit selector (hours / days / months / years);
the on-chain value stays in epochs (1 epoch = 7 days) and the epoch conversion updates when
you leave the field (if you tweak a timer *after* downloading a kit, re-download the kit so
its embedded timers match):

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
  **Back up the heir seed it shows you** — the kit file carries it, but a second copy is
  cheap insurance (see §2.6).
- **Paste heir's seed** (55-char a–z only) **/ Paste address** (60-char A–Z, checksum-
  validated; self-inheritance is rejected) — use an heir you already control.

The heir's identity is committed on-chain as a hash (K12 commitment) — the chain never
shows *who* the heir is, only a commitment.

### 2.6 Download the heir kit & verify the code

![Kit downloaded](img/howto/12-heir-kit.png)

1. *(Optional)* To passphrase-lock the kit, check **Protect kit with separate Unlock
   Passphrase (Argon2id)** (min 8 chars) *before* downloading — then deliver that passphrase
   to your heir over a separate channel.
2. Click **1. Download Heir_Recovery_Kit.json** (the file saves as
   `QKeep_Heir_Recovery_Kit_<ADDR>_<CODE>.json`). The panel displays the **Kit Code** (last 6
   hex chars of the K12 commitment) and the 8-hex on-chain tag.
3. **Verify the 6-char kit code** with your heir out-of-band (in person, phone call) and
   **store the kit like a signed will**:
   - Without a kit passphrase (**Bearer kit**), the AES-256-GCM wrap key for your *vault
     seed* is bundled inside the JSON — integrity-bound to the commitment, but anyone holding
     the file can unwrap it. With a **Kit Unlock Passphrase**, your vault seed is
     Argon2id-encrypted inside the file (lose that passphrase and that kit can't claim —
     your own seed backup still controls your funds).
   - If you chose *Create for me* or *Paste heir's seed*, the JSON also contains the
     destination *heir seed* in **plaintext** (even on passphrase-locked kits; *Paste
     address* kits omit it — the Qu lands in the heir's existing wallet).
4. **Fund the heir address (optional, 10 Qu default)** — see [§2.7](#27-fund-the-heir-address-optional).
   The green **Send to heir** button in the kit panel does this. It is *not* the kit
   hand-off — the kit is the downloaded JSON file.
5. **Hand the kit file to your heir** — transfer the JSON however you both trust
   (encrypted email, USB, print the seed + code). This is the real hand-off. The
   **Save Standalone Heir Claim Tool** button below the kit download saves the `.html`
   claim tool too — put both files on the heir's USB stick in one go.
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
  always keeps ≥1 Qu (its own anchors need a non-zero balance), and a second send that would
  exceed the settled balance is blocked until the first one includes on-chain (~10 ticks) —
  no double-funding through the inclusion lag.

The **Send to heir** control lives in the setup wizard's kit panel. After anchoring, the
Heir drawer covers kit re-export and beneficiary rotation; topping the heir address up
later is a plain send from any wallet. The amount is whatever you choose — 10 Qu is a sane
default, 100 Qu is fine too.

> **Losing the kit later?** The dashboard keeps a sealed recovery seal on this device —
> **Re-download heir kit** works as long as you're on the same browser profile. Otherwise:
> re-import your seed (recovers everything) or **Rotate Beneficiary** (mints a fresh kit
> and re-registers the commitment on-chain).

---

## 3. Daily life: heartbeats

![Dashboard — locked state](img/howto/02-dashboard-locked.png)

The dashboard is your at-a-glance health report:

- **The ring** — countdown to your grace deadline. Colors: green = healthy (>14 days),
  amber = ≤14 days left (a desktop reminder notification also fires once you're ≤7 days
  out), crimson = ≤72 hours / due / nudging. Inside: days left + the estimated deadline
  **date** (e.g. "~Jan 6") — the date and the day-count always agree. The epoch math
  behind the estimate lives in the expandable **Epoch details** line under the headline.
- **Vault address balance / protected vault balance** — what's in the vault, right now.
- **Chain clock** — live epoch + tick from the network.
- **Claim Open** — the date your heir could start claiming if you went silent (moves
  every time you heartbeat; shown as an estimated date consistent with the ring).
- **Nudges 0/3 & Nonce** — reminder stage counter and the vault instance number (the nonce
  increments on re-anchor / beneficiary rotation — not per heartbeat).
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

### Dashboard extras worth knowing

**Action row (drawers):**

- **Fund** — deposit address, QR code, live balance polling (also your way back from the
  anchor panel via **Show Deposit QR**).
- **Pause** — vacation mode: suspends deadline monitoring for a chosen number of epochs.
  The next heartbeat resets it.
- **Heir** — kit re-export, beneficiary rotation, (pre-anchor) heir funding.
- **Audit** — independent view that re-verifies your vault's chain history.
- **Sweep** — closes/deactivates the vault (`VETOED / RESET`). Leave the destination blank
  to deactivate in-place (0 Qu), or paste a fresh address to move 100% of your Qu
  atomically — also your **Emergency Sweep** if a bearer kit is ever exposed.

*(Header tips: the amber **padlock** icon locks your RAM session immediately without quitting
the browser; the **key** icon lets you replace/re-import a seed after a confirmation prompt.)*

### Toolbar badges & desktop alerts

The background monitor wakes every 15 minutes (`chrome.alarms`) and updates the pinned
toolbar icon:

- **`28d` (green)** — more than 14 days of grace left.
- **`13d` (amber)** — ≤14 days left (a desktop notification fires once you hit ≤7 days).
- **`48h` / `DUE!` / `NUDG` (crimson)** — ≤72 hours left, grace reached, or in the 1/3–3/3
  nudge window.
- **`VETO` (crimson)** — an heir initiated a claim! Open QKeep and click the red
  **I'M ALIVE — VETO CLAIM NOW (0 Qu)** button before the challenge epoch ends.
- **`ALRT` (crimson)** — your active vault's Qu balance dropped without a QKeep `Sweep`
  cancellation. It latches across polls until you top back up, rotate the vault nonce, or
  close the vault. (Funding your heir or sweeping explains a drop — check first.)
- **`ERR` (gray)** — RPC unreachable.

> **Make sure OS notifications are allowed:** MV3 extensions don't get an in-popup
> permission prompt — check Windows *Notifications / Focus Assist* or macOS *System
> Settings → Notifications → Edge / Chrome* so alerts aren't muted by the OS.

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

**You can always revive it:** any heartbeat before the heir completes the final sweep —
even during the Challenge window — aborts the claim and pushes the whole schedule back
(deadlines derive from your last heartbeat). Missed a few months? Open the extension,
unlock, heartbeat — vault is ALIVE again, heirs get no power.

> **Heads-up for tinkerers:** a heartbeat *pushes the claim window back*. If you're testing
> a "what happens when I die" scenario, don't heartbeat after starting the clock.

### If your PC was just off for days

Nothing breaks, and there's nothing to manually "update" when you fire it back up:

- **The chain doesn't care about your PC.** Grace, nudge, and claim timers advance
  on-chain whether the extension is open or not. Being offline just means no heartbeats
  during that time — the countdown (§4 above) kept running without you.
- **Boot up → open the popup → it re-syncs on its own.** The extension re-reads the
  current tick and chain state, re-verifies your on-chain anchor history, and recomputes
  every deadline — the dashboard you see is the chain's present truth. There is no local
  database to migrate and no sync server to catch up with.
- **You'll be asked for your passphrase again** — the session cache clears whenever the
  browser fully quits (§3). Normal, one entry, then cached for the session.
- **Gone longer than grace + nudge?** You'll come back to a `NUDGING`/`DUE!` badge — and
  if your heir initiated a claim while you were away, a `VETO` badge. One click of
  **I'm Alive** pushes the schedule back and vetoes a claim in progress (§4).
- **Anything looks stale?** Network tab → **Force Cold-Start Chain Rescan** (§7) rebuilds
  the full vault state from on-chain history.
- The toolbar badge and desktop reminders (~15 min cycle) only run while the browser is
  open — they're a convenience, never the source of truth.

---

## 5. Your heir's side

Two ways to claim — the heir always needs the **`Heir_Recovery_Kit.json` file**, opened in
**either** the standalone tool **or** the extension:

### Option A: the standalone tool (zero install)

![Standalone heir claim tool](img/howto/05-heir-standalone-tool.png)

Open `QKeep_Heir_Claim_Tool.html` in any browser (double-click works; if the RPC bar shows
offline from a `file://` page, see [§8](#8-troubleshooting)). It's fully client-side —
same crypto as the extension, no install, works on any machine (library computer, phone
tethered, whatever).

### Option B: the extension (Heir Claim tab)

![Heir Claim tab](img/howto/03-heir-tab.png)

Same flow inside the extension: if you already run QKeep, open the **Heir Claim** tab; on a
fresh install with no vault of your own, click **Claim an Inheritance (Heir Mode — No Vault
Needed)** at the bottom of the welcome screen → load the kit JSON.

### The claim flow (both options identical)

1. **Load `Heir_Recovery_Kit.json`** — the tool verifies the K12 commitment against the
   on-chain anchor history and shows the vault's live state (balance, deadlines). If the kit
   is passphrase-locked, enter the **Kit Unlock Passphrase** your principal sent you in the
   field above the buttons.
2. **1. Initiate Claim (0 Qu)** — signed with the *vault* key from the kit. Free. This is
   also the moment the heir's address becomes publicly visible on-chain (the commitment
   salt is revealed to open the public challenge/veto window).
3. **Wait out the Challenge window** (the countdown is shown). When it ends, click
   **Verify Kit & Query Vault Status** to refresh eligibility.
4. **2. Sweep vault balance** — 100% of the vault to the heir's address, 0% fee.
5. **Accessing the swept Qu:** if the kit created a fresh heir wallet (*Create for me* or
   *Paste heir's seed*), click **Copy Seed** on the amber banner in the claim portal and
   import that 55-char heir seed into QKeep or any Qubic wallet to spend the inherited Qu.
   (If the principal used *Paste address*, the Qu arrives directly in the heir's existing
   wallet.)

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
  archive REST; fallback default `api.qubic.org`). Custom Qubic nodes can be added.
  Archived QKP1 anchors are SchnorrQ-verified against the chain, so a lying endpoint can
  delay or reorder history but can't forge your vault's anchor record. (The balance display
  itself is unsigned JSON — a hostile endpoint could misquote a balance, but it cannot
  fabricate verified anchors or move funds.)
- **Target tick offset** — how far ahead transactions are scheduled for inclusion
  (default +10 ticks ≈ 10–20 seconds).
- **Force Cold-Start Chain Rescan** — rebuilds vault state from scratch from on-chain
  history. Use it when something looks stale (it's also what happens automatically on a
  fresh install).
- The identity chip at the top shows which seed is active (truncated address + copy button).
- **Remove Local Keystore & Switch Seed** (bottom of the Network tab) wipes the encrypted
  seed from this browser **immediately — no confirmation prompt**. Make sure your 55-char
  seed is backed up offline before clicking it. (Your on-chain vault is untouched; it just
  stops being loaded here.)

---

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| Anchor "sent" (or briefly showed *Pending Confirmation*) then disappeared | Most often you anchored at 0 Qu balance — Qubic dropped it; fund ≥1 Qu first and re-anchor (§2.4). If the balance is already ≥1 Qu, bump **Target Tick Offset** to 20–30 in the **Network** tab and retry. |
| Popup shows an error page after you edited the folder | Reload the extension at `edge://extensions` (files swapped under a loaded MV3 extension break it until reload). |
| Extension card shows old version | Stale load — remove, re-load unpacked from the current folder. (§1) |
| Toolbar icon looks wrong/old | Edge icon cache — toggle extension off/on or restart browser. |
| Asked for password again | Normal after a full browser quit — session cache clears on browser exit by design. (§3) |
| Heir tool says "RPC Offline" — or fails on *Verify Kit* — from a double-clicked file | Some browsers block cross-origin `GET`/`POST` from `file://` (the status dot can look green while *Verify Kit* still fails, since it POSTs). Serve the folder: `python3 -m http.server 8080` next to the HTML, open `http://localhost:8080/QKeep_Heir_Claim_Tool.html` — or use the extension (**Claim an Inheritance — Heir Mode**, which has no CORS limits). |
| Balance looks stale | Hit the refresh icon, or Network tab → Force Cold-Start Chain Rescan. |
| "This vault has already been claimed" while Qu is still on the address | Either you're on v0.1.2 (update to v0.1.3+, which ignores 0-Qu finalize events) or fresh Qu was sent to the address *after* a prior sweep. Check the address on explorer.qubic.org — the vault seed backup still controls any post-claim balance. |

---

## 9. FAQ

**What does it cost?** Everything — anchors, heartbeats, and the heir's final sweep — is
feeless on Qubic mainnet (0-Qu L1 transfers; even the sweep moves the exact balance with no
fee deduction). No subscription, no contract rent.

**Can anyone steal from the vault?** Funds sit at your address under your key, and the
chain only stores deadlines and a commitment hash — but the kit file *is* your seed in
sealed form: anyone holding an **unwrapped bearer kit** can open it offline and move funds
at any time, inside or outside QKeep's UI. That's the trade for zero contract trust. Keep
the kit file safe (safe/lawyer/print); a **Kit Unlock Passphrase** makes the stolen-file
case useless without the passphrase.

**What's the minimum deposit?** None. 1 Qu technically suffices to make the anchor
include-able; any amount above that works. (The dormant contract tier would require
100,000,000 Qu — irrelevant to you.)

**Edge or Chrome?** Both — pure MV3, no browser-specific APIs. The heir tool runs in any
browser, installed or not.

**How long until my heir can claim if I die tomorrow?** With default timers: grace (28d)
+ nudge (14d) = **42 days (6 weeks)** of silence until your heir can click **Initiate
Claim**, plus the **14-day** challenge window that starts *when they click it* — so the
final sweep lands at **56 days (~2 months)** at the earliest. Shorten the dials in §2.5 if
that's too slow for your family.

**Is the heir visible on-chain?** Not while your vault is active — only a salted K12
commitment hash is published (the 32-byte salt stays inside the kit, so nobody can
brute-force Qubic addresses against it). The heir's address is revealed on-chain only when
they actually broadcast **1. Initiate Claim**.

**What if I choose the wrong heir?** Rotate Beneficiary — fresh kit, fresh on-chain
commitment, one feeless anchor; activation is delayed by max(1, grace/2) epochs (shown in
the UI). Note: rotation fixes the *claim path*, but a previously delivered **bearer kit**
still contains your seed — to truly revoke an exposed kit, **Sweep** the funds to a new
address (the Heir drawer's security note walks you through it).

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