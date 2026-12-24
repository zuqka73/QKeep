# QKeep Extension — Cross-Check Verification Pass (release-readiness audit)

You are inside the QKeep extension repo (MV3 Chrome/Edge extension, React + TypeScript + Vite; off-chain vault + heir-inheritance product on the Qubic blockchain). Today was a long iteration day with many commits; your job is to verify nothing was missed. You may read any file; do NOT edit anything — report only.

## Ground truth (verified locally — treat as established fact)
- `npx tsc --noEmit` clean; `npm run build` green; `npx vitest run src/__tests__/` = 50 passed / 7 live-gated skips
- HEAD = b79c32f, working tree clean
- A live mainnet vault was verified on-chain today: anchor epoch 245, timers grace 2 / nudge 1 / challenge 1 epochs, claimOpen epoch 248, balance 2,990 Qu

## Today's change set (review each commit's diff)
- c1a4298 — import-seed entry point (header key button -> confirm -> keystore clear -> onboarding Raw Seed preselected)
- 70ea4ce — off-chain wording stripped from user-facing layer (display only; comments/identifiers untouched)
- 4bb1004 — SC-enforced custody hidden behind SHOW_SC_MODE flag
- c31471a — testnet removed from UI (constants retained)
- 1cecbef + cb91715 — network-settings migration: stale saved configs (preset local-testnet/mainnet, or vaultMode 'contract') must resolve to mainnet off-chain; loadNetworkSettings forces vaultMode off-chain while the SC flag is false
- b506224 + 6256c77 — timer redesign (hours/days/months/years unit selectors with epoch conversion + clamping) and heir-funding widget (submitHeirFundingTx, default 10 Qu)
- 337b382 — unit label pluralization fix
- dd803b5 / 551f64c / b79c32f — brand visuals: gen-icons.mjs now sources brand/B4-qubic-ecg-ice; popup header shows the brand mark

## Tasks — find what we missed (evidence = file:line for every finding)
1. **Stale references**: any remaining user-facing "testnet" / "SC mode" / "contract" strings or code paths RENDERED or REACHABLE in the UI (src/popup/*, onboarding, HeirWizard, SettingsTab, and the standalone heir tool src/heir/*). Constants kept for URL-param compat are fine; flag anything a user can see or click.
2. **Mode-resolution completeness**: enumerate every path that computes the effective vault mode (resolveVaultMode, loadNetworkSettings, any direct chrome.storage reads of network settings elsewhere). Can ANY path still resolve to 'contract' while SHOW_SC_CUSTODY_MODE is false? Check the heir tool and background/service-worker paths too, not just the popup.
3. **Zero-floor invariant**: every place a minimum deposit is enforced or displayed (FundWizard, VaultDashboardTab, setup-checklist, src/lib/qkeep/transactions.ts, offchain-*). Confirm all off-chain paths allow any amount > 0 with no 100M floor; flag contract-mode guards that an off-chain flow could still reach.
4. **Timer conversion math**: epochsToUnitValue / clampEpochs / UNIT_TO_EPOCHS / unitBoundaryLabel in VaultDashboardTab. Check rounding at boundaries, clamping at min/max (grace 2-52 epochs, nudge/challenge 1-12), unit-switching mid-edit, float artifacts, and what the input displays when the stored epoch value sits at a boundary. 1 epoch = 168h = 7d by definition; months/years are approximated (30/365 d).
5. **Heir funding correctness**: submitHeirFundingTx (tick targeting/offset, validation of amount>0 and address format, session-seed unlock path, error surfacing in the widget) and the underlying rationale (a zero-balance identity cannot get a 0-Qu tx included on-chain, so the heir needs dust before claim time). Also check: what happens if the user clicks Send twice quickly, or sends more than the balance?
6. **Import-seed flow**: handleImportSeed in App.tsx — does it clear ALL stale state (keystore record, cached session seed, per-vault observation/caching layers such as loadPendingOffchainTxs / clearOffchainObservationCache) so that importing seed B can never display seed A's vault data, balances, or pending txs?
7. **Brand pipeline**: gen-icons.mjs source dir vs manifest.json icon paths vs the popup header <img src> — any build order or fresh-clone path that could still ship the procedural placeholder icon?

## Report format
Numbered findings, each: [bug | cosmetic | nit] file:line — what is wrong — why it matters — suggested fix.
Then a section "Checked and CLEAN" (so coverage is visible), and finally "Gaps in this brief" (anything you think the audit should have covered but did not).