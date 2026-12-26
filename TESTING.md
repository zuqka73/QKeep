
## Follow-ups (tracked, not shipped in v0.1.5)

- **v0.1.6 (P1): max-tick retry for heir-claim paths** — `submitOffchainInitiateClaimTx`
  / `submitOffchainFinalizeClaimTx` (offchain-heir.ts) and `submitHeirFundingTx`
  (transactions.ts) still broadcast without the v0.1.5 `broadcastWithMaxTickRetry`
  helper (C3... err, V015 audit MAJOR-3). The helper is extracted and unit-tested;
  adoption is mechanical. Dormant contract-vault procedures
  (`signAndBroadcastProcedure`, MINOR-4) get it for free with the same adoption.
