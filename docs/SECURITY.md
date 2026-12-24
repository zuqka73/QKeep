# QKeep Security Model

Companion to `README.md`. Covers what protects user funds, what is proven vs advisory, and
the known limitations an auditor should focus on.

## Asset model

A QKeep vault is **not** a contract and **not** a custodial account. It is:

- a dedicated Qubic address whose private key is sealed in the browser keystore,
- an on-chain *announcement history* of feeless 0-Qu self-transfers (QKP1 payloads,
  inputType `20811`) that publish deadlines and a beneficiary commitment hash,
- an off-chain sealed recovery kit (`Heir_Recovery_Kit.json`) carrying the vault seed.

Funds sit at the user's address under the user's key the entire time. The worst case a
counterparty can engineer is *early claim after the commitment window opens* — never theft
from a healthy vault.

## Key management

| Layer | Mechanism | Notes |
|---|---|---|
| Seed at rest | Argon2id (32 MiB) → AES-256-GCM in `chrome.storage.local` | Passphrase never leaves the browser; ciphertext-only storage |
| Seed in use | `chrome.storage.session` cache after unlock | Cleared on full browser exit; single session key with an embedded identity-match check |
| Anchor signing | FourQ SchnorrQ in-page (`@qubic-labs/core`) | No remote signing, no key export |
| Heir kit | AES-256-GCM wrap, AAD = on-chain `commitHash32`; bearer or Argon2id passphrase-locked | Kit without chain anchor (or vice versa) is useless alone |
| Kit verification | KangarooTwelve `QKEEP-HEIR-V1-01` 112B preimage, golden-vector tested against `qubic/core` C++ | `src/__tests__/k12-golden.test.ts` |

## Identity isolation

Importing a new seed performs a full wipe of the previous identity's surface: per-identity
cache / pending-tx / kit-seal-adjacent keys, UX metadata, monitor state, React state, and a
sync-generation guard so an in-flight chain sync for the old identity cannot write into the
new one. Sealed heir-kit blobs are preserved across imports (they are per-identity namespaced
and cannot leak), so re-importing the same seed keeps *Re-download heir kit* functional.

## Proven vs advisory

**Proven on mainnet with real funds (Dec 2026):** anchor creation, heartbeat, grace/nudge/
challenge timer math against live chain state, heir funding, claim initiation, sweep, and
fresh-start recovery on a new browser profile.

**Client-enforced (advisory), by design of the off-chain tier:** the heir tooling enforces
`claimOpenEpoch`, `challengeEpochs`, and principal-veto aborts — but anyone holding an
*unwrapped bearer kit* could sign a raw early transfer. Mitigations: passphrase-locked kits,
physical safe/will storage of the kit file, and the background worker's unexpected-drain
alert (`ALRT`). The dormant smart-contract tier makes this consensus-enforced; the off-chain
tier trades that for zero deployment.

**Chain-policy facts the design relies on:** zero-balance transactions are not included
(hence the fund-before-anchor rule), and archive history is retained indefinitely for the
anchor scan.

## Known limitations / audit focus areas

1. Bearer-kit early-claim window (above) — the core trust delta vs contract mode.
2. Keystore ciphertext lives in browser profile storage; a compromised browser profile can
   offline-attack the passphrase (Argon2id 32 MiB slows but does not stop a strong GPU farm).
3. Session unlock survives popup reopen for the browser session — convenience/security trade.
4. RPC trust: vault state is reconciled from `rpc.qubic.org` (primary) + user-configurable
   fallbacks; a malicious RPC endpoint can lie about history (SchnorrQ verification of tx
   signatures limits forgery to *omission/reordering*, not balance theft).
5. `host_permissions` ships broad for custom-node support; narrow to `https://rpc.qubic.org/*`
   for a locked-down store listing (see README packaging notes).

## Test coverage

- Unit suite: K12 golden vector, SchnorrQ signing parity, keystore isolation, QKP1 codec
  round-trips, cold-start reconciliation, background monitor rules, timer-unit conversion,
  stale-config migration.
- Live-chain E2E (env-gated, skipped without a funded identity): full anchor→claim lifecycle
  against mainnet RPC with real Qu.
- Independent cross-check: full-tree audit pass (Gemini neon-high via agy, Dec 24) — findings
  verified against source and fixed where real.