import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { ByteQueue, readSmooth } from '../electron/audio-feed'
import { createLogger, parseFfmpegStats } from '../electron/logger'

describe('structured diagnostic logger', () => {
  it('writes formatted lines to lightrec.log and JSON records to events.jsonl', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-log-'))
    const logger = createLogger(dir, { mirrorConsole: false, runId: 'test-run' })

    logger.log('hello diagnostics')
    logger.event('record', 'recording_done', { durationSec: 12.5, fps: 60 })
    logger.event('export', 'export_fallback', { from: 'nvenc', to: 'libx264' }, 'warn')
    await logger.flush()

    const text = fs.readFileSync(logger.textFile, 'utf8')
    assert.match(text, /\[INFO\] hello diagnostics/)
    assert.match(text, /\[INFO\] \[record:recording_done\] \{"durationSec":12\.5,"fps":60\}/)
    assert.match(text, /\[WARN\] \[export:export_fallback\]/)

    const lines = fs.readFileSync(logger.eventsFile, 'utf8').trim().split(/\r?\n/)
    assert.equal(lines.length, 2)
    const first = JSON.parse(lines[0]) as { runId: string; level: string; category: string; event: string; data: { durationSec: number } }
    assert.equal(first.runId, 'test-run')
    assert.equal(first.level, 'info')
    assert.equal(first.category, 'record')
    assert.equal(first.event, 'recording_done')
    assert.equal(first.data.durationSec, 12.5)
  })

  it('rotates log files cleanly when size exceeds maxBytes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-rot-'))
    const logger = createLogger(dir, { maxBytes: 220, maxArchives: 2, mirrorConsole: false, runId: 'rot' })

    for (let i = 0; i < 8; i += 1) {
      logger.event('app', 'tick', { index: i, payload: 'xxxxxxxxxxxxxxxxxxxx' })
      await logger.flush()
    }

    assert.equal(fs.existsSync(logger.textFile), true)
    assert.equal(fs.existsSync(path.join(dir, 'lightrec.1.log')), true)
    assert.equal(fs.existsSync(path.join(dir, 'lightrec.2.log')), true)
    assert.equal(fs.existsSync(path.join(dir, 'lightrec.3.log')), false)

    assert.equal(fs.existsSync(logger.eventsFile), true)
    assert.equal(fs.existsSync(path.join(dir, 'events.1.jsonl')), true)
    assert.equal(fs.existsSync(path.join(dir, 'events.2.jsonl')), true)
    assert.equal(fs.existsSync(path.join(dir, 'events.3.jsonl')), false)
  })

  it('parses FFmpeg encoding metrics from stderr progress lines', () => {
    assert.deepEqual(parseFfmpegStats(''), {})
    const stderr = [
      'frame=  120 fps= 60.0 q=18.0 size=    2048kB time=00:00:02.00 bitrate=8388.6kbits/s dup=1 drop=0 speed=1.00x',
      'frame=  600 fps= 59.8 q=19.0 Lsize=   10240kB time=00:00:10.00 bitrate=8390.4kbits/s dup=3 drop=2 speed=0.99x',
    ].join('\n')
    assert.deepEqual(parseFfmpegStats(stderr), {
      frames: 600,
      fps: 59.8,
      bitrateKbps: 8390.4,
      dupFrames: 3,
      dropFrames: 2,
      speed: 0.99,
    })
  })

  it('counts ByteQueue overflows and readSmooth trims', () => {
    const q = new ByteQueue(40)
    q.push(Buffer.alloc(32))
    assert.equal(q.overflows, 0)
    q.push(Buffer.alloc(32))
    assert.equal(q.overflows, 1)

    let trims = 0
    const out = Buffer.alloc(16)
    readSmooth(q, out, 16, () => { trims += 1 })
    assert.equal(trims, 1)
  })
})
