import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { resolveFfmpeg, resolveFfprobe } from '../electron/binaries'
import { startExport } from '../electron/export'
import { probeMedia } from '../electron/media-info'
import { buildExportArgs, buildRecordArgs, type RecordRequest } from '../electron/plan'

const ffmpeg = resolveFfmpeg()
const ffprobe = resolveFfprobe()
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-'))

function withDuration(args: string[], seconds: number): string[] {
  return [...args.slice(0, -1), '-t', String(seconds), args[args.length - 1]]
}

function run(args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (buf: Buffer) => {
      stderr += buf.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stderr }))
  })
}

const base = (output: string, fragment: boolean): RecordRequest => ({
  fps: 30,
  video: { type: 'lavfi', spec: 'testsrc2=size=640x360:rate=30' },
  pip: {
    type: 'lavfi',
    spec: 'testsrc=size=160x120:rate=30',
    shape: 'circle',
    position: 'br',
    sizePx: 96,
    marginPx: 12,
  },
  audio: {
    type: 'lavfi-pair',
    system: { spec: 'sine=frequency=440:sample_rate=48000', volume: 80 },
    mic: { spec: 'sine=frequency=660:sample_rate=48000', volume: 50 },
  },
  encoder: 'libx264',
  output,
  fragment,
})

describe('ffmpeg pipeline', () => {
  it('keeps a fragmented recording readable after a hard kill', async () => {
    const file = path.join(outDir, 'frag.mp4')
    const child = spawn(ffmpeg, buildRecordArgs(base(file, true)), { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (buf: Buffer) => {
      stderr += buf.toString()
    })
    await new Promise((resolve) => setTimeout(resolve, 1500))
    child.kill('SIGKILL')
    await new Promise((resolve) => child.once('exit', resolve))
    assert.ok(fs.existsSync(file) && fs.statSync(file).size > 1000, stderr.slice(-1500))
    const info = await probeMedia(ffprobe, file)
    assert.equal(info.width, 640)
    assert.equal(info.height, 360)
    assert.equal(info.audioStreams, 2)
    assert.ok(info.durationSec > 0.2, `duration ${info.durationSec}`)
  })

  it('tags the YouTube export as limited range and the near-lossless export as full range', async () => {
    const master = path.join(outDir, 'master.mp4')
    const recorded = await run(withDuration(buildRecordArgs(base(master, false)), 0.6))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    const masterInfo = await probeMedia(ffprobe, master)
    assert.equal(masterInfo.audioStreams, 2)
    assert.equal(masterInfo.colorRange, 'pc')

    const high = path.join(outDir, 'high.mp4')
    const highRun = await run(buildExportArgs({ input: master, output: high, preset: 'high', hasAudio: true }))
    assert.equal(highRun.code, 0, highRun.stderr.slice(-1500))
    const highInfo = await probeMedia(ffprobe, high)
    assert.equal(highInfo.colorRange, 'tv')
    assert.equal(highInfo.colorSpace, 'bt709')
    assert.equal(highInfo.colorPrimaries, 'bt709')
    assert.equal(highInfo.colorTransfer, 'bt709')
    assert.equal(highInfo.audioStreams, 2)

    const source = path.join(outDir, 'source.mp4')
    const sourceRun = await run(buildExportArgs({ input: master, output: source, preset: 'source', hasAudio: true }))
    assert.equal(sourceRun.code, 0, sourceRun.stderr.slice(-1500))
    const sourceInfo = await probeMedia(ffprobe, source)
    assert.equal(sourceInfo.colorRange, 'pc')
    assert.equal(sourceInfo.colorSpace, 'bt709')
  })

  it('reports a cancelled export as cancelled and removes the partial file', async () => {
    const master = path.join(outDir, 'long.mp4')
    const long = { ...base(master, false), video: { type: 'lavfi' as const, spec: 'testsrc2=size=1280x720:rate=30' }, pip: null }
    const recorded = await run(withDuration(buildRecordArgs(long), 20))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    const output = path.join(outDir, 'cancelled.mp4')
    const job = startExport({
      ffmpeg, input: master, output, preset: 'source', hasAudio: true, durationSec: 20,
      onProgress: () => undefined, log: () => undefined,
    })
    await new Promise((resolve) => setTimeout(resolve, 400))
    await job.cancel()
    assert.deepEqual(await job.done, { status: 'cancelled' })
    assert.ok(!fs.existsSync(output))
  })
})
