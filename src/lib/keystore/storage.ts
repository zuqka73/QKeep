export interface KeyValueStorage {
  get<T>(key: string): Promise<T | null>
  set<T>(key: string, value: T): Promise<void>
  remove(key: string): Promise<void>
}

const memoryStore = new Map<string, unknown>()

function hasChromeStorageLocal(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    'chrome' in globalThis &&
    Boolean((globalThis as { chrome?: typeof chrome }).chrome?.storage?.local)
  )
}

/**
 * Unified storage adapter backed by `chrome.storage.local` inside MV3 extension
 * pages/service workers, with a structured-clone in-memory fallback for Vitest/Node.
 */
export const extensionStorage: KeyValueStorage = {
  async get<T>(key: string): Promise<T | null> {
    if (hasChromeStorageLocal()) {
      const result = await chrome.storage.local.get(key)
      return (result[key] as T | undefined) ?? null
    }
    if (!memoryStore.has(key)) return null
    return structuredClone(memoryStore.get(key) as T)
  },

  async set<T>(key: string, value: T): Promise<void> {
    if (hasChromeStorageLocal()) {
      await chrome.storage.local.set({ [key]: value })
      return
    }
    memoryStore.set(key, structuredClone(value))
  },

  async remove(key: string): Promise<void> {
    if (hasChromeStorageLocal()) {
      await chrome.storage.local.remove(key)
      return
    }
    memoryStore.delete(key)
  },
}

export function clearMemoryStorageForTests(): void {
  memoryStore.clear()
}
