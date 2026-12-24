import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, crcInput, crcBuf])
}

function makeShieldIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4))
  const cx = (size - 1) / 2
  const cy = (size - 1) / 2
  const rOuter = size * 0.44
  const rInner = size * 0.28

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4)
    raw[rowStart] = 0 // filter: None
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4
      const dx = x - cx
      const dy = y - cy
      const dist = Math.hypot(dx, dy)
      if (dist <= rOuter) {
        const ring = dist >= rInner
        raw[px + 0] = ring ? 16 : 15
        raw[px + 1] = ring ? 185 : 23
        raw[px + 2] = ring ? 129 : 42
        raw[px + 3] = 255
      } else {
        raw[px + 0] = 0
        raw[px + 1] = 0
        raw[px + 2] = 0
        raw[px + 3] = 0
      }
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8  // bit depth
  ihdr[9] = 6  // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

// Brand set (B4-qubic-ecg-ice, chosen by Sazan): copy the committed master
// icons; paths resolve from this file's location so the script works from any
// CWD. A partial brand set fails loudly instead of silently mixing in
// procedural placeholders. Placeholder fallback only when NO brand sizes exist.
import { copyFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const BRAND_DIR = join(repoRoot, 'brand', 'B4-qubic-ecg-small')
const OUT_DIR = join(repoRoot, 'public', 'icons')
mkdirSync(OUT_DIR, { recursive: true })

const brandSizes = [16, 32, 48, 128].filter((size) =>
  existsSync(join(BRAND_DIR, `icon-${size}.png`)),
)
let mode = 'placeholder'
for (const size of [16, 32, 48, 128]) {
  const src = join(BRAND_DIR, `icon-${size}.png`)
  if (existsSync(src)) {
    copyFileSync(src, join(OUT_DIR, `icon-${size}.png`))
    mode = 'brand'
  } else if (mode === 'brand' || brandSizes.length > 0) {
    console.error(`gen-icons: brand icon set incomplete, missing ${src}`)
    process.exit(1)
  } else {
    writeFileSync(join(OUT_DIR, `icon-${size}.png`), makeShieldIconPng(size))
  }
}
console.log(`gen-icons: ${mode} icon set -> public/icons/`)
