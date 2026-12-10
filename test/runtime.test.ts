import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { preferBackend } from '../electron/attempts'
import { ByteQueue, interleave } from '../electron/audio-feed'
import { progressFromLine } from '../electron/export'
import { dropSegments, purgeStaleSessions } from '../electron/sessions'
import { debouncedSaver, loadPersisted, savePersisted } from '../electron/store'

function frames(...pairs: Array<[number, number]>): Buffer {
  const buf = Buffer.alloc(pairs.length * 4)
  pairs.forEach(([l, r], i) => {
    buf.writeInt16LE(l, i * 4)
    buf.writeInt16LE(r, i * 4 + 2)
  })
  return buf
}

describe('audio pump', () => {
  it('reads whole frames in bulk and leaves the shortfall silent', () => {
    const queue = new ByteQueue()
    queue.push(frames([1, 2], [3, 4]))
    queue.push(Buffer.from([9, 9])) // half a frame stays queued
    const out = Buffer.alloc(16)
    assert.equal(queue.readInto(out, 16), 8)
    assert.deepEqual(out, Buffer.concat([frames([1, 2], [3, 4]), Buffer.alloc(8)]))
    assert.equal(queue.size, 2)
  })

  it('interleaves system and mic into 4 channels', () => {
    const out = interleave(frames([1, 2], [3, 4]), frames([-1, -2], [-3, -4]), 2)
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => out.readInt16LE(i * 2)),
      [1, 2, -1, -2, 3, 4, -3, -4],
    )
  })

  it('passes a single source through unchanged', () => {
    const sys = frames([5, 6])
    assert.equal(interleave(sys, null, 1), sys)
    assert.equal(interleave(null, null, 3).length, 12)
  })
})

describe('backend preference', () => {
  it('moves the remembered backend to the front', () => {
    const list = [{ backend: 'ddagrab+nvenc' }, { backend: 'ddagrab' }, { backend: 'gdigrab' }]
    assert.deepEqual(preferBackend(list, 'gdigrab').map((a) => a.backend), ['gdigrab', 'ddagrab+nvenc', 'ddagrab'])
    assert.equal(preferBackend(list, 'missing'), list)
    assert.equal(preferBackend(list, null), list)
  })
})

describe('export progress', () => {
  it('parses out_time and the end marker', () => {
    assert.equal(progressFromLine('out_time=00:00:05.000000', 10), 0.5)
    assert.equal(progressFromLine('out_time=00:01:00.000000', 10), 0.99)
    assert.equal(progressFromLine('progress=end', 10), 1)
    assert.equal(progressFromLine('frame=12', 10), null)
    assert.equal(progressFromLine('out_time=00:00:05.000000', 0), null)
  })
})

describe('session folders', () => {
  it('purges only stale sessions and keeps the current one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-sessions-'))
    const old = path.join(root, 'old')
    const kept = path.join(root, 'kept')
    const fresh = path.join(root, 'fresh')
    for (const dir of [old, kept, fresh]) fs.mkdirSync(dir)
    const past = new Date(Date.now() - 10 * 24 * 3600 * 1000)
    fs.utimesSync(old, past, past)
    fs.utimesSync(kept, past, past)
    const removed = purgeStaleSessions(root, { keep: kept })
    assert.deepEqual(removed, [old])
    assert.ok(!fs.existsSync(old) && fs.existsSync(kept) && fs.existsSync(fresh))
    assert.deepEqual(purgeStaleSessions(path.join(root, 'missing')), [])
  })

  it('drops merged segments but keeps the preview', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-seg-'))
    const seg = path.join(dir, 'seg-000.mp4')
    const preview = path.join(dir, 'preview.mp4')
    fs.writeFileSync(seg, 'x')
    fs.writeFileSync(preview, 'x')
    fs.writeFileSync(path.join(dir, 'concat.txt'), 'x')
    dropSegments([seg], dir)
    assert.deepEqual(fs.readdirSync(dir), ['preview.mp4'])
  })
})

describe('settings store', () => {
  it('round-trips lastBackend through an atomic write', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-store-')), 'settings.json')
    const base = loadPersisted(file, 'linux', '/videos')
    assert.equal(base.lastBackend, null)
    savePersisted(file, { ...base, lastBackend: 'ddagrab+nvenc' })
    assert.equal(loadPersisted(file, 'linux', '/videos').lastBackend, 'ddagrab+nvenc')
    assert.ok(!fs.existsSync(`${file}.tmp`))
  })

  it('coalesces bursts of saves', async () => {
    let writes = 0
    const saver = debouncedSaver(() => {
      writes += 1
    }, 20)
    for (let i = 0; i < 10; i += 1) saver.schedule()
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(writes, 1)
    saver.schedule()
    saver.flush()
    assert.equal(writes, 2)
    saver.flush()
    assert.equal(writes, 2)
  })
})
