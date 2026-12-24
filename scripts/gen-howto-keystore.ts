// Generates the screenshot keystore for the HOWTO doc: encrypts the BYW identity seed
// (read from gitignored test-artifacts) with the known demo passphrase, plus the
// mainnet-offchain network settings record. Run: npx vite-node scripts/gen-howto-keystore.ts
// Output: /tmp/qkeep-howto-storage.json — seed directly into chrome.storage.local.
import { readFileSync, writeFileSync } from 'node:fs'
import { saveEncryptedKeystore } from '../src/lib/keystore/vault-keystore'
import { MAINNET_OFFCHAIN_PRESET } from '../src/lib/rpc/client'

const artifact = JSON.parse(
  readFileSync(new URL('../test-artifacts/sweep-detbmia-dec24.json', import.meta.url), 'utf8'),
)
const seed: string = artifact.freshSeed

const mem = new Map<string, unknown>()
const memStorage = {
  async get<T>(key: string): Promise<T | null> {
    return (mem.get(key) as T) ?? null
  },
  async set<T>(key: string, value: T): Promise<void> {
    mem.set(key, value)
  },
  async remove(key: string): Promise<void> {
    mem.delete(key)
  },
}

const meta = await saveEncryptedKeystore({
  seedInput: seed,
  passphrase: 'qkeep-demo-2026',
  label: 'BYW Vault',
  storage: memStorage as never,
})

const payload: Record<string, unknown> = {
  'qkeep.keystore.v1': mem.get('qkeep.keystore.v1'),
  'qkeep.network.settings.v1': { ...MAINNET_OFFCHAIN_PRESET },
}
writeFileSync('/tmp/qkeep-howto-storage.json', JSON.stringify(payload, null, 2))
console.log('META', JSON.stringify(meta))
console.log('address:', artifact.freshAddress)
console.log('WROTE /tmp/qkeep-howto-storage.json')