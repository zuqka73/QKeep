# QKeep Off-Chain Mode — Design Brief (for implementation-spec authoring)

## Goal

Produce a complete implementation hand-off spec (`OFFCHAIN_SPEC.md`, written to this
directory) for **QKeep off-chain mode**: the full inheritance-vault UX running on Qubic
**mainnet today**, with zero smart-contract deployment (no PR, no computor vote, no IPO).
The existing contract mode stays intact as a dormant "enforced tier" for whenever the
QKeep contract is eventually voted in (index 32+ on mainnet; mainnet #30 is QTREAT).

## Ground truth you must read first (cwd = repo root)

- `src/lib/rpc/client.ts` — network presets (`local-testnet` | `mainnet` | `custom`),
  `QKeepRpcClient` with `querySmartContract` (contract reads), `getBalance`,
  `getTickSnapshot`, `broadcastTransaction` (base-layer, network-agnostic)
- `src/lib/qkeep/constants.ts` — protocol params mirrored from the contract
  (vault states, grace/nudge/challenge epoch bounds, procedure IDs, K12 commitment codes)
- `src/lib/qkeep/transactions.ts` — `signAndBroadcastProcedure`: generic signing path
  (`buildAndSignQubicTransaction` with arbitrary `inputType`/`inputBytes`/`amountQu`),
  all 9 contract procedures + QUtil burn
- `src/lib/qkeep/codec.ts` — binary codecs (createVault input, getVault output, etc.)
- `src/lib/qkeep/recovery-kit.ts` + `heir-wizard.ts` — K12 commit-reveal heir kit generation
- `src/lib/monitor/deadline.ts` — badge/notification state machine driven by `DecodedVaultView`
- `src/extension/background.ts` — chrome.alarms polling loop
- `src/lib/crypto/qubic-keys.ts` — FourQ SchnorrQ key derivation + tx signing
- `src/lib/crypto/k12.ts` — KangarooTwelve commit-reveal preimage builder
- `vendor/QKeep.h` — the contract source (protocol semantics reference: state machine,
  nudge/challenge/vacation windows, claim flow, commitment verification)

## Established design draft (Eve's analysis — critique, refine, complete it)

**Core insight:** on Qubic an address IS a keypair. A "vault" is just an address whose key
the extension protects. The contract's only unique value is the ON-CHAIN ENFORCED state
machine (deadman timers, heir commit-reveal, auto-executed claims). Off-chain mode
reproduces the UX from three primitives:

1. **Vault identity** — dedicated Qubic address (keypair in the Argon2id keystore, same
   protection as the seed keystore). Funds = its QU balance. No contract index involved.

2. **Heartbeat = liveness tx with anchored commitment** — 0-QU self-transfer signed by the
   vault key (Qubic fees are zero). KEY TRICK: Qubic transactions carry user-defined
   `inputType`/`inputBytes` payload; embed the 32-byte K12 beneficiary commitment hash
   (+ salt or derived check value) in the heartbeat tx payload. This publishes the
   commitment ON-CHAIN before any claim — anyone can verify from tx history WHEN it was
   published, preserving the commit-reveal security property (heir cannot invent a
   commitment after the fact; the chain timeline is the proof of publication date).

3. **Local state machine + chain reconciliation** — mirror the contract states
   (ALIVE → NUDGING → CLAIMABLE → CLAIMED) with the same timer semantics
   (grace/nudge/challenge epochs; contract defaults: grace 4, nudge 2, challenge 2;
   max 3 nudges, NUDGE_MIN_TICK_SPACING 175,000). State is DERIVED, never stored as
   truth: on every poll (and on cold start after months offline) the client reconciles
   local params against the chain-observed last-liveness epoch (last tx of the vault
   address). The chain tx history IS the ledger; the extension is a client of it.
   `evaluateVaultDeadline` (badge/notification logic) is reused as-is behind a
   `VaultView` interface with two providers: contract (existing SC queries) and
   off-chain (local params + liveness observations).

**Heir flow without a contract:**
- Setup unchanged: K12 kit (commitment hash + reveal data) generated locally, handed to
  heir out-of-band (printed/PDF/USB — existing kit format).
- Anchor: first heartbeat embeds the commitment hash → on-chain publication record.
- Claim (heir side): after grace+nudge windows elapse with no anchored liveness, the
  heir's QKeep client (extension in "heir mode", or standalone heir tool) imports the
  kit, VERIFIES the commitment against the chain record, derives the vault key from the
  kit reveal, signs a transfer of the vault balance to the heir address.
- Veto: principal's heartbeat during the claim window = new liveness tx; heir client
  checks liveness before executing → aborts. Weaker than contract veto (advisory,
  requires heir client to check) but the check is a single chain query.
- The contract's 25bps claim-only fee has no contract to pay: design decision —
  skip / configurable / burn-address. Recommend: skip (off-chain = free), flag as open.

**Profile/infra changes:**
- New preset `mainnet-offchain` (or a mode flag on the mainnet profile): same RPC
  (rpc.qubic.org), contractIndex unused; ADD address-activity reads (last tx tick per
  address) — THE key infra dependency, see Q1.
- `transactions.ts`: off-chain builders — heartbeat self-transfer with anchored payload;
  heir claim transfer. Signing stack (`buildAndSignQubicTransaction`) is already generic —
  reuse, do not fork.
- `background.ts`: mode-aware polling (address activity vs contract state).
- Popup UI: mode selector, heir-mode kit-import flow.

**Trust model delta (must appear in the spec):**
- Kept: self-custody, feeless heartbeats, public verifiable liveness + commitment
  publication timeline, full badge/notification UX, kit format.
- Lost: auto-executed claims (heir client must act), enforced veto (advisory only),
  on-chain vault registry/stats, OC nudges (contract's outsourced-computation nudges →
  off-chain: extension notifications only), tamper-proof state (chain history is
  tamper-proof, but the DERIVED state machine lives client-side).

## Your task (agy, agentic — write files)

Write `OFFCHAIN_SPEC.md` in this directory (cwd). A zero-context implementer must be able
to build from it alone. Required sections:

1. **Exact API/type signatures** — new `VaultView` interface, both providers, off-chain
   state-machine functions, anchor encode/decode, heir-client functions. TypeScript,
   matching existing code style (see the files above).
2. **State machine + transition matrix** — states, triggers, timer arithmetic (epoch/tick
   math with HOURS_PER_EPOCH=168), reconciliation algorithm after offline gaps (cold
   start: how to derive state from chain history alone), edge cases (epoch boundary,
   tick offset, RPC fallback endpoints).
3. **Tx encoding details** — heartbeat anchor payload layout (inputType choice within the
   valid user-defined range, byte layout, versioning), self-transfer construction, heir
   claim transfer; size limits and where they come from.
4. **Liveness observation layer** — which public endpoint answers "last tx of address X"
   on mainnet without running a bob (Q1 below); polling cadence; cache/reconcile rules.
5. **Heir flow step-by-step** — kit import, commitment verification against chain
   record, key derivation, claim tx, veto check; failure modes at each step.
6. **Security analysis** — trust assumptions, attack surface vs contract mode (fabricated
   liveness? replayed commitment? stale RPC? kit loss?), mitigations.
7. **Storage layout** — keystore additions (vault-address entries, local vault params,
   observation cache), chrome.storage keys, versioning.
8. **Test plan** — unit (state machine reconciliation with fixture chain histories,
   anchor codec round-trip, timer arithmetic), integration (against local testnet with
   the contract mode still available), fixture format.
9. **Migration/compat** — contract mode untouched; kit-format compatibility matrix
   (off-chain kit usable later by contract mode? mode-tag or version byte?); settings
   schema changes.
10. **UI spec** — mode selector, heir-mode flow screens, badge differences.
11. **Open questions** — numbered, each tagged `[VERIFY: ...]` inline AND consolidated
    here. Every platform fact you are not 100% sure of gets tagged, do not state
    uncertain Qubic protocol facts as settled.

### Specific questions to resolve (with evidence where possible)

- **Q1 (gating):** What public mainnet endpoint(s) provide per-address transaction
  history / last-activity WITHOUT running a bob node? Candidates to evaluate:
  rpc.qubic.org JSON-RPC methods beyond qubic_getBalance, qubic.org explorer APIs,
  public bob instances, the Qubic API (api.qubic.org?). If none is reliable, specify the
  fallback (run-a-bob / self-hosted indexer) and its cost. This decision gates the whole
  liveness design — spend the most effort here.
- **Q2:** Valid user-defined `inputType` range and max input size for a Qubic mainnet
  transaction (for the anchor payload). Check the core tx format / QKeep.h usage /
  e2e-onchain.mjs for evidence; tag `[VERIFY]` if unconfirmed.
- **Q3:** Should off-chain vaults keep a nominal minimum deposit (UX parity with the
  contract's 100M-Qu minimum) or go zero? Recommendation requested.
- **Q4:** Heir-mode UX: same extension with a kit-import flow vs standalone single-page
  heir tool. Recommendation requested (consider: heir may not run Chrome/extensions).
- **Q5:** Kit format: same K12 preimage across modes, or mode-tagged? Compatibility
  matrix required.
- **Q6:** Claim-fee equivalent (contract: 25bps claim-only fee): skip / configurable /
  burn. Recommendation requested.

### Constraints

- TypeScript, existing code style; no new runtime dependencies unless justified.
- Contract mode must keep working byte-for-byte (existing tests stay green).
- Do NOT modify vendor/QKeep.h (reference only).
- Every Qubic-protocol fact you cite: cite the file/line you verified it against, or tag
  `[VERIFY: <what to check, where>]`.

### Acceptance criteria

- OFFCHAIN_SPEC.md exists in cwd, all 11 sections present, open questions consolidated.
- API signatures compile-shaped (match existing types: DecodedVaultView, QKeepNetworkSettings,
  SubmittedQKeepTx, etc.).
- Q1 answered with a concrete endpoint decision + evidence or explicit [VERIFY] tag.
- Spec stands alone for a zero-context implementer.
