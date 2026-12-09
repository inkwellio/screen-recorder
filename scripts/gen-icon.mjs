import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function chunk(type, data) {
  const name = Buffer.from(type)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])))
  return Buffer.concat([length, name, data, crc])
}

function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1)
    raw[row] = 0
    rgba.copy(raw, row + 1, y * size * 4, (y + 1) * size * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function draw(size) {
  const data = Buffer.alloc(size * size * 4)
  const radius = size * 0.22
  const cx = size / 2
  const cy = size / 2
  const dot = size * 0.18
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = Math.max(Math.abs(x - cx) - (size / 2 - radius), 0)
      const dy = Math.max(Math.abs(y - cy) - (size / 2 - radius), 0)
      const outside = dx * dx + dy * dy > radius * radius
      const o = (y * size + x) * 4
      if (outside) continue
      const dist = Math.hypot(x - cx, y - cy)
      const red = dist < dot
      data[o] = red ? 255 : 22
      data[o + 1] = red ? 59 : 23
      data[o + 2] = red ? 48 : 28
      data[o + 3] = 255
    }
  }
  return data
}

const size = 256
const image = png(size, draw(size))
const dir = path.join(process.cwd(), 'build')
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, 'icon.png'), image)
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(1, 4)
const entry = Buffer.alloc(16)
entry[0] = 0
entry[1] = 0
entry[2] = 0
entry[3] = 0
entry.writeUInt16LE(1, 4)
entry.writeUInt16LE(32, 6)
entry.writeUInt32LE(image.length, 8)
entry.writeUInt32LE(22, 12)
fs.writeFileSync(path.join(dir, 'icon.ico'), Buffer.concat([header, entry, image]))
console.log('wrote build/icon.png and build/icon.ico')
