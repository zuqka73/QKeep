export function bytesToHex(bytes: Uint8Array, upper = false): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return upper ? out.toUpperCase() : out
}

export function hexToBytes(hexInput: string): Uint8Array {
  const clean = hexInput.trim().replace(/^0x/i, '')
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex string')
  }
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64')
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.trim()
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'))
  }
  const binary = atob(clean)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function base64UrlToBytes(b64url: string): Uint8Array {
  const std = b64url.replace(/-/g, '+').replace(/_/g, '/')
  const padded = std.padEnd(std.length + ((4 - (std.length % 4)) % 4), '=')
  return base64ToBytes(padded)
}

export function utf8ToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}

/**
 * Overwrites sensitive byte buffers in place with zeros.
 */
export function zeroize(...buffers: Array<Uint8Array | null | undefined>): void {
  for (const buf of buffers) {
    if (buf) {
      buf.fill(0)
    }
  }
}

export function writeU16LE(buf: Uint8Array, offset: number, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`uint16 out of range: ${value}`)
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  dv.setUint16(offset, value, true)
}

export function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`uint32 out of range: ${value}`)
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  dv.setUint32(offset, value >>> 0, true)
}

export function writeU64LE(buf: Uint8Array, offset: number, value: bigint): void {
  if (value < 0n || value > 0xffffffffffffffffn) {
    throw new RangeError(`uint64 out of range: ${value}`)
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  dv.setBigUint64(offset, value, true)
}

export function writeI64LE(buf: Uint8Array, offset: number, value: bigint): void {
  if (value < -0x8000000000000000n || value > 0x7fffffffffffffffn) {
    throw new RangeError(`sint64 out of range: ${value}`)
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  dv.setBigInt64(offset, value, true)
}

export function readU16LE(buf: Uint8Array, offset: number): number {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  return dv.getUint16(offset, true)
}

export function readU32LE(buf: Uint8Array, offset: number): number {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  return dv.getUint32(offset, true)
}

export function readU64LE(buf: Uint8Array, offset: number): bigint {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  return dv.getBigUint64(offset, true)
}

export function readI64LE(buf: Uint8Array, offset: number): bigint {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  return dv.getBigInt64(offset, true)
}
