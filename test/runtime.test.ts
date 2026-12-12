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

  it('caps pre-recording queue to 100 ms and keepLatest retains only newest frames', () => {
    const queue = new ByteQueue()
    // Push 200 ms of 48 kHz stereo PCM (9600 frames = 38400 bytes), capped at 100 ms (19200 bytes).
    const big = Buffer.alloc(9600 * 4)
    for (let i = 0; i < 9600; i += 1) {
      big.writeInt16LE(i % 30000, i * 4)
      big.writeInt16LE(-(i % 30000), i * 4 + 2)
    }
    queue.push(big)
    assert.ok(queue.size <= 4800 * 4)

    const small = new ByteQueue(1000)
    small.push(frames([1, 1], [2, 2], [3, 3], [4, 4], [5, 5]))
    small.keepLatest(8)
    assert.equal(small.size, 8)
    assert.deepEqual(small.readStereo(), [4, 4])
    assert.deepEqual(small.readStereo(), [5, 5])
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
  it('round-trips lastBackend and mixAudio through an atomic write and resets pre-v3 audio devices', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-store-')), 'settings.json')
    const base = loadPersisted(file, 'linux', '/videos')
    assert.equal(base.lastBackend, null)
    assert.equal(base.settings.mixAudio, true)
    savePersisted(file, { ...base, lastBackend: 'ddagrab+nvenc', settings: { ...base.settings, mixAudio: false, systemDeviceId: 'sys-1', micDeviceId: 'mic-1' } })
    const loaded = loadPersisted(file, 'linux', '/videos')
    assert.equal(loaded.lastBackend, 'ddagrab+nvenc')
    assert.equal(loaded.settings.mixAudio, false)
    assert.equal(loaded.settings.systemDeviceId, 'sys-1')
    assert.equal(loaded.settings.micDeviceId, 'mic-1')
    assert.ok(!fs.existsSync(`${file}.tmp`))

    // Simulate a v2 settings file with stale auto-picked audio device IDs.
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 2, settings: { systemDeviceId: 'old-sys', micDeviceId: 'old-mic' }, draft: {} }),
    )
    const migrated = loadPersisted(file, 'win32', 'C:\\Videos')
    assert.equal(migrated.settings.systemDeviceId, '')
    assert.equal(migrated.settings.micDeviceId, '')
    assert.equal(migrated.settings.mixAudio, true)

    // Simulate a v3 settings file with stale gdigrab lastBackend while keeping v3 audio choices.
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 3,
        lastBackend: 'gdigrab+nvenc+64fps',
        settings: { systemDeviceId: 'v3-sys', micDeviceId: 'v3-mic', mixAudio: false },
        draft: {},
      }),
    )
    const migratedV4 = loadPersisted(file, 'win32', 'C:\\Videos')
    assert.equal(migratedV4.lastBackend, null)
    assert.equal(migratedV4.settings.systemDeviceId, 'v3-sys')
    assert.equal(migratedV4.settings.micDeviceId, 'v3-mic')
    assert.equal(migratedV4.settings.mixAudio, false)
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
