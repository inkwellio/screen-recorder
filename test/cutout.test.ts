import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { buildAttempts, type AttemptInput } from '../electron/attempts'
import { resolveFfmpeg } from '../electron/binaries'
import { startCutoutPump } from '../electron/cutout-feed'
import { LiveEncode } from '../electron/engine'
import { buildRecordArgs, type PipSource, type RecordRequest } from '../electron/plan'

const windowsOnly = { skip: process.platform !== 'win32' && 'named pipes are Windows only' }
const SIZE = 96

const request = (output: string, pipe: string, position: PipSource['position'] = 'br'): RecordRequest => ({
  fps: 30,
  video: { type: 'lavfi', spec: 'color=c=blue:size=640x360:rate=30,realtime' },
  pip: { type: 'cutout', shape: 'circle', position, sizePx: SIZE, marginPx: 20, pipe: { path: pipe, size: SIZE, fps: 30 } },
  audio: { type: 'none' },
  encoder: 'libx264',
  output,
  fragment: true,
})

/** Left half opaque white (the "person"), right half transparent red (the hidden background). */
function halfFrame(): Buffer {
  const frame = Buffer.alloc(SIZE * SIZE * 4)
  for (let i = 0; i < SIZE * SIZE; i += 1) {
    const person = i % SIZE < SIZE / 2
    frame.set(person ? [255, 255, 255, 255] : [255, 0, 0, 0], i * 4)
  }
  return frame
}

function pixel(file: string, x: number, y: number, at: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveFfmpeg(), ['-loglevel', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-'])
    const out: Buffer[] = []
    child.stdout.on('data', (buf: Buffer) => out.push(buf))
    child.on('error', reject)
    child.on('close', () => resolve([...Buffer.concat(out)]))
  })
}

describe('camera cutout', () => {
  it('drops the shape mask and stands the person on the bottom edge', () => {
    const bottom = buildRecordArgs(request('out.mp4', 'pipe')).join(' ')
    assert.match(bottom, /-f rawvideo -pixel_format rgba -video_size 96x96/)
    assert.doesNotMatch(bottom, /pipmask/)
    assert.match(bottom, /overlay=main_w-overlay_w-20:main_h-overlay_h-0:/)
    assert.match(buildRecordArgs(request('out.mp4', 'pipe', 'tl')).join(' '), /overlay=20:20:/)
  })

  it('never falls back to an attempt that shows the background', () => {
    const input: AttemptInput = {
      platform: 'win32', mode: 'screen', fps: 60, absoluteX: 0, absoluteY: 0, relativeX: 0, relativeY: 0,
      width: 1920, height: 1080, outputIndex: 0, display: '', drawMouse: true,
      pip: request('', 'pipe').pip!, audio: { type: 'none' }, output: 'out.mp4',
      caps: { nvenc: true, qsv: false, amf: false, ddagrab: true, gdigrab: true, x11grab: false },
    }
    const attempts = buildAttempts(input)
    assert.ok(attempts.length > 1)
    assert.ok(attempts.every((attempt) => attempt.request.pip?.type === 'cutout'))
  })

  it('records the person over the screen, and hides them when the camera stalls', windowsOnly, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-cutout-'))
    const file = path.join(dir, 'out.mp4')
    const pump = await startCutoutPump(SIZE, () => undefined)
    const live = new LiveEncode()
    try {
      const frame = halfFrame()
      pump.push(frame)
      await pump.waitFirstFrame(1000)
      const feed = setInterval(() => pump.push(frame), 33)
      await live.start(resolveFfmpeg(), request(file, pump.path), null, () => undefined)
      await new Promise((resolve) => setTimeout(resolve, 1500))
      clearInterval(feed)
      await new Promise((resolve) => setTimeout(resolve, 3500))
      await live.stop()
      const isBlue = ([r, g, b]: number[]) => r < 40 && g < 40 && b > 200
      const person = await pixel(file, 640 - 20 - SIZE + 20, 350, 1)
      assert.ok(person.every((value) => value > 235), `person ${person}`)
      const background = await pixel(file, 640 - 20 - 20, 350, 1)
      assert.ok(isBlue(background), `background ${background}`)
      const stalled = await pixel(file, 640 - 20 - SIZE + 20, 350, 4.5)
      assert.ok(isBlue(stalled), `stalled ${stalled}`)
    } finally {
      await live.stop()
      pump.stop()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports a failed start', windowsOnly, async () => {
    const pump = await startCutoutPump(SIZE, () => undefined)
    pump.fail(new Error('no camera'))
    await assert.rejects(pump.waitFirstFrame(1000), /no camera/)
    pump.stop()
    const silent = await startCutoutPump(SIZE, () => undefined)
    await assert.rejects(silent.waitFirstFrame(50), /超时/)
    silent.stop()
  })
})
