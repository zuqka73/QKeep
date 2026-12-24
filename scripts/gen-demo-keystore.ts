// Generates a demo keystore record (GOMLQU test vault, passphrase qkeep-demo-2026)
// for screenshot injection. Run: npx vite-node scripts/gen-demo-keystore.ts
import { writeFileSync } from 'node:fs'
import { saveEncryptedKeystore } from '../src/lib/keystore/vault-keystore'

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
  seedInput: 'xdcfinoyaftbztxgqdkhieiegcisbkgmpwtlwlmldhtvymjlttixiqk', // GOMLQU test vault
  passphrase: 'qkeep-demo-2026',
  label: 'Demo Vault',
  storage: memStorage as never,
})
const record = mem.get('qkeep.keystore.v1')
writeFileSync('/tmp/qkeep-demo-keystore.json', JSON.stringify(record, null, 2))
console.log('META', JSON.stringify(meta))
console.log('WROTE /tmp/qkeep-demo-keystore.json')
