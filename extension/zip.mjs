/* Zip dist-extension/ into mcp-inspector-extension-v<version>.zip at
 * the project root, for Chrome Web Store upload / GitHub Releases.
 * Minimal ZIP writer (deflate via node:zlib) — no extra dependency,
 * works on Windows/macOS/Linux. Run via `npm run build:extension`. */
import { deflateRawSync } from 'node:zlib'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(dir, '..')
const srcDir = path.join(root, 'dist-extension')
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const outFile = path.join(root, `mcp-inspector-extension-v${version}.zip`)

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function listFiles(base, prefix = '') {
  const out = []
  for (const name of readdirSync(path.join(base, prefix)).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name
    if (statSync(path.join(base, rel)).isDirectory()) out.push(...listFiles(base, rel))
    else out.push(rel)
  }
  return out
}

const files = listFiles(srcDir)
const chunks = []
const central = []
let offset = 0

for (const rel of files) {
  const data = readFileSync(path.join(srcDir, rel))
  const compressed = deflateRawSync(data, { level: 9 })
  const crc = crc32(data)
  const name = Buffer.from(rel, 'utf8')

  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0) // local file header
  local.writeUInt16LE(20, 4) // version needed
  local.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
  local.writeUInt16LE(8, 8) // deflate
  local.writeUInt16LE(0, 10) // mod time
  local.writeUInt16LE(0x21, 12) // mod date (1980-01-01)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(compressed.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  local.writeUInt16LE(0, 28) // extra length
  chunks.push(local, name, compressed)

  const entry = Buffer.alloc(46)
  entry.writeUInt32LE(0x02014b50, 0) // central directory
  entry.writeUInt16LE(20, 4) // version made by
  entry.writeUInt16LE(20, 6) // version needed
  entry.writeUInt16LE(0x0800, 8)
  entry.writeUInt16LE(8, 10)
  entry.writeUInt16LE(0, 12)
  entry.writeUInt16LE(0x21, 14)
  entry.writeUInt32LE(crc, 16)
  entry.writeUInt32LE(compressed.length, 20)
  entry.writeUInt32LE(data.length, 24)
  entry.writeUInt16LE(name.length, 28)
  entry.writeUInt32LE(offset, 42)
  central.push(entry, name)

  offset += local.length + name.length + compressed.length
}

const centralSize = central.reduce((n, b) => n + b.length, 0)
const end = Buffer.alloc(22)
end.writeUInt32LE(0x06054b50, 0)
end.writeUInt16LE(files.length, 8)
end.writeUInt16LE(files.length, 10)
end.writeUInt32LE(centralSize, 12)
end.writeUInt32LE(offset, 16)

writeFileSync(outFile, Buffer.concat([...chunks, ...central, end]))
console.log(`${path.basename(outFile)} — ${files.length} files, ${statSync(outFile).size} bytes`)
