import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { resolveFfmpeg, resolveFfprobe } from '../electron/binaries'
import { LiveEncode, remuxPreview } from '../electron/engine'
import { startExport, startGifExport, startTrackExport } from '../electron/export'
import { followCommands, followTrack, followXAt } from '../shared/cursorPath'
import { shortsCrop } from '../shared/types'
import { sliceZoomTrack, zoomCommands, zoomTrack } from '../shared/zoomPath'
import { probeMedia } from '../electron/media-info'
import { buildDenoisePreviewArgs, buildExportArgs, buildThumbnailArgs, clampThumbnailTime, denoiseFilter, buildNoiseFloorArgs, buildRecordArgs, parseNoiseFloor, type EncoderKind, type RecordRequest } from '../electron/plan'

const ffmpeg = resolveFfmpeg()
const ffprobe = resolveFfprobe()
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-'))

function withDuration(args: string[], seconds: number): string[] {
  return [...args.slice(0, -1), '-t', String(seconds), args[args.length - 1]]
}

function run(args: string[], cwd?: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], cwd })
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
  it('exports system audio and mic as two WAVs, denoising only the mic', async () => {
    const master = path.join(outDir, 'tracks-master.mp4')
    const req: RecordRequest = {
      ...base(master, false),
      pip: null,
      audio: {
        type: 'lavfi-pair',
        system: { spec: 'sine=frequency=440:sample_rate=48000', volume: 100 },
        mic: { spec: 'sine=frequency=660:sample_rate=48000', volume: 100 },
      },
    }
    const recorded = await run(withDuration(buildRecordArgs(req), 2))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    const sys = path.join(outDir, 'tracks-系统声音.wav')
    const mic = path.join(outDir, 'tracks-麦克风.wav')
    let last = 0
    const job = startTrackExport({
      ffmpeg, input: master, durationSec: 2,
      tracks: [{ streamIndex: 0, output: sys }, { streamIndex: 1, output: mic, filter: denoiseFilter('light', -60) }],
      onProgress: (p) => { last = p }, log: () => undefined,
    })
    assert.deepEqual(await job.done, { status: 'done' })
    assert.equal(last, 1)
    // Each WAV holds its own tone: 440 Hz for system audio, 660 Hz for the mic.
    const peakHz = async (file: string) => {
      const text = await new Promise<string>((resolve) => {
        const child = spawn(ffmpeg, ['-hide_banner', '-i', file, '-af', 'atrim=0.5:1.5,aresample=48000,pan=mono|c0=c0,astats=measure_perchannel=Zero_crossings_rate:measure_overall=none', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] })
        let out = ''
        child.stderr.on('data', (buf: Buffer) => { out += buf.toString() })
        child.on('close', () => resolve(out))
      })
      // Zero-crossing rate is crossings per sample; a sine crosses twice per period.
      return (Number(/Zero crossings rate:\s*([\d.]+)/.exec(text)?.[1]) * 48000) / 2
    }
    for (const [file, hz] of [[sys, 440], [mic, 660]] as const) {
      const info = await probeMedia(ffprobe, file)
      assert.ok(info.durationSec > 1.8 && info.durationSec < 2.3, `${file} lasts ${info.durationSec}s`)
      assert.equal(info.width, 0)
      assert.equal(info.audioStreams, 1)
      const measured = await peakHz(file)
      assert.ok(Math.abs(measured - hz) < 20, `${file}: expected ~${hz} Hz, got ${measured}`)
    }
  })

  it('saves a cover frame as a 1280×720 PNG with full-range colour, for 16:9 and other shapes', async () => {
    // RGB bytes of one pixel of a PNG, read back through ffmpeg.
    const pixel = (file: string, x: number, y: number) => new Promise<number[]>((resolve, reject) => {
      const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', `crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { stdio: ['ignore', 'pipe', 'ignore'] })
      const chunks: Buffer[] = []
      child.stdout.on('data', (buf: Buffer) => chunks.push(buf))
      child.on('error', reject)
      child.on('close', () => resolve([...Buffer.concat(chunks)]))
    })
    // Left half white, right half black: a range mistake would show up as 235 / 16. RGB like a real
    // screen capture (lavfi's own YUV colours are limited range, so white would already be 235).
    const spec = (w: number, h: number) => `color=c=white:size=${w / 2}x${h}:rate=30[l];color=c=black:size=${w / 2}x${h}:rate=30[r];[l][r]hstack,format=rgb24`
    for (const [w, h] of [[640, 360], [480, 360]]) {
      const master = path.join(outDir, `cover-${w}x${h}.mp4`)
      const req: RecordRequest = { ...base(master, false), video: { type: 'lavfi', spec: spec(w, h) }, pip: null, audio: { type: 'none' } }
      const recorded = await run(withDuration(buildRecordArgs(req), 2))
      assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
      const cover = path.join(outDir, `cover-${w}x${h}.png`)
      const made = await run(buildThumbnailArgs({ input: master, output: cover, time: 1, width: w, height: h }))
      assert.equal(made.code, 0, made.stderr.slice(-800))
      const info = await probeMedia(ffprobe, cover)
      assert.equal(`${info.width}x${info.height}`, '1280x720')
      // Sample inside the picture: for 4:3 the frame spans x 160…1120.
      const white = await pixel(cover, w === 640 ? 300 : 400, 360)
      const black = await pixel(cover, w === 640 ? 980 : 880, 360)
      assert.ok(white.every((v) => v >= 250), `${w}x${h} white came out ${white}`)
      assert.ok(black.every((v) => v <= 5), `${w}x${h} black came out ${black}`)
    }
  })

  it('saves a cover from the last frame of a 30 fps integer-second clip', async () => {
    const master = path.join(outDir, 'cover-end-30fps.mp4')
    const recorded = await run(withDuration(buildRecordArgs({
      ...base(master, false),
      video: { type: 'lavfi', spec: 'testsrc2=size=640x360:rate=30' },
      pip: null,
      audio: { type: 'none' },
    }), 3))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    const info = await probeMedia(ffprobe, master)
    assert.equal(info.fps, 30)
    assert.ok(info.durationSec >= 2.99 && info.durationSec <= 3.05, `duration ${info.durationSec}`)
    // Same path as the export page: dragging to the end asks for durationSec.
    const at = clampThumbnailTime(info.durationSec, info.durationSec, info.fps)
    assert.ok(at < info.durationSec, `clamped seek ${at} should stay inside ${info.durationSec}`)
    assert.equal(at, Number(at.toFixed(3)))
    const naive = Math.max(0, info.durationSec - 1 / info.fps)
    assert.equal(naive.toFixed(3), '2.967', 'the old rounded stamp is the one that missed the last frame')
    const cover = path.join(outDir, 'cover-end-30fps.png')
    const made = await run(buildThumbnailArgs({ input: master, output: cover, time: at, width: info.width, height: info.height }))
    assert.equal(made.code, 0, made.stderr.slice(-800))
    assert.ok(fs.existsSync(cover) && fs.statSync(cover).size > 100, 'end-of-clip cover PNG is missing or empty')
    const coverInfo = await probeMedia(ffprobe, cover)
    assert.equal(`${coverInfo.width}x${coverInfo.height}`, '1280x720')
  })

  it('auto zoom: zooms into the clicked area and back out, keeping the output size', async () => {
    const master = path.join(outDir, 'zoom-master.mp4')
    // Left half white, right half black (RGB, like a screen capture).
    const spec = 'color=c=white:size=320x360:rate=30[l];color=c=black:size=320x360:rate=30[r];[l][r]hstack,format=rgb24'
    const recorded = await run(withDuration(buildRecordArgs({ ...base(master, false), video: { type: 'lavfi', spec }, pip: null, audio: { type: 'none' } }), 4))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    // One click at the top right, in the black half, at 1 s.
    const cursor = { width: 640, height: 360, samples: [0, 600, 50, 4, 600, 50], clicks: [1, 600, 50] }
    const track = zoomTrack(cursor, { durationSec: 4 })
    fs.writeFileSync(path.join(outDir, 'auto-zoom.cmd'), zoomCommands(track, 640, 360))
    const output = path.join(outDir, 'zoomed.mp4')
    const job = startExport({
      ffmpeg, input: master, output, preset: 'high', hasAudio: false, durationSec: 4, cwd: outDir,
      zoom: { commandsFile: 'auto-zoom.cmd', width: 640, height: 360 },
      onProgress: () => undefined, log: () => undefined,
    })
    assert.deepEqual(await job.done, { status: 'done' })
    const info = await probeMedia(ffprobe, output)
    assert.equal(`${info.width}x${info.height}`, '640x360')
    assert.ok(info.durationSec > 3.8, `duration ${info.durationSec}`)
    // Average luma of the frame at t (limited range: black 16, white 235, half and half ≈ 125).
    const luma = (t: number) => new Promise<number>((resolve) => {
      const child = spawn(ffmpeg, ['-hide_banner', '-ss', String(t), '-i', output, '-frames:v', '1', '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let text = ''
      child.stderr.on('data', (buf: Buffer) => { text += buf.toString() })
      child.on('close', () => resolve(Number(/YAVG=([\d.]+)/.exec(text)?.[1])))
    })
    const start = await luma(0.1)
    const zoomed = await luma(1.5)
    const end = await luma(3.95)
    assert.ok(Math.abs(start - 125) < 10, `start ${start}`)
    assert.ok(zoomed < 60, `zoomed into the black half, got ${zoomed}`)
    assert.ok(Math.abs(end - 125) < 10, `end ${end}`)
  })

  it('exports a GIF of a chosen stretch: right size, frame count and true colours, zoom in step', async () => {
    const master = path.join(outDir, 'gif-master.mp4')
    const spec = 'color=c=white:size=320x360:rate=30[l];color=c=black:size=320x360:rate=30[r];[l][r]hstack,format=rgb24'
    const recorded = await run(withDuration(buildRecordArgs({ ...base(master, false), video: { type: 'lavfi', spec }, pip: null, audio: { type: 'none' } }), 4))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    const decode = (file: string, vf: string) => new Promise<{ bytes: number[]; stderr: string }>((resolve, reject) => {
      const child = spawn(ffmpeg, ['-hide_banner', '-i', file, '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { stdio: ['ignore', 'pipe', 'pipe'] })
      const chunks: Buffer[] = []
      let stderr = ''
      child.stdout.on('data', (buf: Buffer) => chunks.push(buf))
      child.stderr.on('data', (buf: Buffer) => { stderr += buf.toString() })
      child.on('error', reject)
      child.on('close', () => resolve({ bytes: [...Buffer.concat(chunks)], stderr }))
    })

    // Plain GIF of 1.0–2.0 s at 10 fps, 320 wide.
    const plain = path.join(outDir, 'clip.gif')
    const palette = path.join(outDir, 'gif-palette.png')
    let last = 0
    const job = startGifExport({ ffmpeg, input: master, output: plain, palette, start: 1, end: 2, width: 320, fps: 10, onProgress: (p) => { last = p }, log: () => undefined })
    assert.deepEqual(await job.done, { status: 'done' })
    assert.equal(last, 1)
    assert.ok(!fs.existsSync(palette), 'the palette is temporary')
    const info = await probeMedia(ffprobe, plain)
    assert.equal(`${info.width}x${info.height}`, '320x180')
    const frames = (await decode(plain, 'null')).bytes.length / (320 * 180 * 3)
    assert.ok(frames >= 9 && frames <= 11, `expected ~10 frames, got ${frames}`)
    // White stays white and black stays black (a colour-range mistake gives 235 / 16; the palette may be off by one).
    const white = (await decode(plain, 'select=eq(n\\,0),crop=1:1:80:90')).bytes
    const black = (await decode(plain, 'select=eq(n\\,0),crop=1:1:240:90')).bytes
    assert.ok(white.length === 3 && white.every((v) => v >= 250), `white came out ${white}`)
    assert.ok(black.length === 3 && black.every((v) => v <= 5), `black came out ${black}`)

    // With auto zoom: a click in the black half at 2 s; the clip 1.5–3.5 s is zoomed in there by its middle.
    const cursor = { width: 640, height: 360, samples: [0, 600, 50, 4, 600, 50], clicks: [2, 600, 50] }
    const track = zoomTrack(cursor, { durationSec: 4 })
    fs.writeFileSync(path.join(outDir, 'gif-zoom.cmd'), zoomCommands(sliceZoomTrack(track, 1.5, 3.5), 640, 360))
    const zoomed = path.join(outDir, 'clip-zoom.gif')
    const zjob = startGifExport({
      ffmpeg, input: master, output: zoomed, palette, start: 1.5, end: 3.5, width: 320, fps: 10, cwd: outDir,
      zoom: { commandsFile: 'gif-zoom.cmd', width: 640, height: 360 }, onProgress: () => undefined, log: () => undefined,
    })
    assert.deepEqual(await zjob.done, { status: 'done' })
    // Share of white pixels in frame n: half and half unzoomed, mostly black once zoomed into the right.
    const whiteShare = async (n: number) => {
      const px = (await decode(zoomed, `select=eq(n\\,${n})`)).bytes
      let white = 0
      for (let i = 0; i < px.length; i += 3) if (px[i] > 128) white += 1
      return white / (px.length / 3)
    }
    // Frame 6 is 2.1 s on the recording: just after the click, fully zoomed.
    const share = await whiteShare(6)
    assert.ok(share < 0.2, `expected the zoomed GIF frame to be mostly black, white share ${share}`)
  })

  it('cancels a GIF export and leaves neither the GIF nor its palette behind', async () => {
    const master = path.join(outDir, 'long.mp4')
    if (!fs.existsSync(master)) {
      const recorded = await run(withDuration(buildRecordArgs({ ...base(master, false), video: { type: 'lavfi', spec: 'testsrc2=size=1280x720:rate=30' }, pip: null }), 20))
      assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    }
    const output = path.join(outDir, 'cancelled.gif')
    const palette = path.join(outDir, 'cancelled-palette.png')
    const job = startGifExport({ ffmpeg, input: master, output, palette, start: 0, end: 20, width: 960, fps: 20, onProgress: () => undefined, log: () => undefined })
    await new Promise((resolve) => setTimeout(resolve, 300))
    await job.cancel()
    assert.deepEqual(await job.done, { status: 'cancelled' })
    assert.ok(!fs.existsSync(output) && !fs.existsSync(palette))
  })

  it('records 4:4:4 and keeps it only in the near-lossless export', async () => {
    const master = path.join(outDir, 'master444.mp4')
    const req = { ...base(master, false), pip: null, chroma444: true }
    const recorded = await run(withDuration(buildRecordArgs(req), 0.5))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    assert.match((await probeMedia(ffprobe, master)).pixFmt ?? '', /444/)

    const source = path.join(outDir, 'source444.mp4')
    const sourceRun = await run(buildExportArgs({ input: master, output: source, preset: 'source', hasAudio: true, chroma444: true }))
    assert.equal(sourceRun.code, 0, sourceRun.stderr.slice(-1500))
    assert.match((await probeMedia(ffprobe, source)).pixFmt ?? '', /444/)

    const high = path.join(outDir, 'high444.mp4')
    const highRun = await run(buildExportArgs({ input: master, output: high, preset: 'high', hasAudio: true, chroma444: true }))
    assert.equal(highRun.code, 0, highRun.stderr.slice(-1500))
    assert.match((await probeMedia(ffprobe, high)).pixFmt ?? '', /420/)
  })

  it('records at 120 fps and resamples to 60 fps for the YouTube export', async () => {
    const master = path.join(outDir, 'master120.mp4')
    const req = { ...base(master, false), fps: 120, video: { type: 'lavfi' as const, spec: 'testsrc2=size=640x360:rate=120' }, pip: null }
    const recorded = await run(withDuration(buildRecordArgs(req), 0.5))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    assert.equal((await probeMedia(ffprobe, master)).fps, 120)

    const high = path.join(outDir, 'high60.mp4')
    const highRun = await run(buildExportArgs({ input: master, output: high, preset: 'high', hasAudio: true, fps: 120 }))
    assert.equal(highRun.code, 0, highRun.stderr.slice(-1500))
    assert.equal((await probeMedia(ffprobe, high)).fps, 60)
  })

  it('records fragmented HEVC segments that concat and export (skipped without an HEVC hardware encoder)', async (t) => {
    let encoder: EncoderKind | null = null
    for (const candidate of ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'] as EncoderKind[]) {
      const probe = path.join(outDir, `probe-${candidate}.mp4`)
      const tried = await run(withDuration(buildRecordArgs({ ...base(probe, true), pip: null, encoder: candidate }), 0.3))
      if (tried.code === 0 && fs.existsSync(probe) && fs.statSync(probe).size > 1000) {
        encoder = candidate
        break
      }
    }
    if (!encoder) {
      t.skip('no HEVC hardware encoder on this machine')
      return
    }
    const segments: string[] = []
    for (const index of [0, 1]) {
      const seg = path.join(outDir, `hevc-seg-${index}.mp4`)
      const recorded = await run(withDuration(buildRecordArgs({ ...base(seg, true), pip: null, encoder }), 0.6))
      assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
      segments.push(seg)
    }
    const preview = path.join(outDir, 'hevc-preview.mp4')
    await remuxPreview(ffmpeg, segments, preview)
    const info = await probeMedia(ffprobe, preview)
    assert.equal(info.videoCodec, 'hevc')
    assert.ok(info.durationSec > 0.9, `duration ${info.durationSec}`)

    const high = path.join(outDir, 'hevc-high.mp4')
    const highRun = await run(buildExportArgs({ input: preview, output: high, preset: 'high', hasAudio: true }))
    assert.equal(highRun.code, 0, highRun.stderr.slice(-1500))
    assert.equal((await probeMedia(ffprobe, high)).videoCodec, 'h264')
  })
  it('denoises only the mic track on export and renders A/B clips', async () => {
    const master = path.join(outDir, 'master-noisy.mp4')
    const req: RecordRequest = {
      ...base(master, false),
      pip: null,
      audio: {
        type: 'lavfi-pair',
        system: { spec: 'sine=frequency=440:sample_rate=48000', volume: 50 },
        // Room-level background noise (about -60 dB) with a fixed seed, so every run measures the same thing.
        mic: { spec: 'anoisesrc=color=pink:amplitude=0.005:seed=1234:sample_rate=48000', volume: 100 },
      },
    }
    const recorded = await run(withDuration(buildRecordArgs(req), 3))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))

    const levels = async (file: string) => {
      const out: number[] = []
      for (const stream of [0, 1]) {
        const probe = await new Promise<string>((resolve) => {
          const child = spawn(ffmpeg, ['-hide_banner', '-i', file, '-map', `0:a:${stream}`, '-af', 'atrim=1:3,astats=metadata=1:reset=0', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] })
          let text = ''
          child.stderr.on('data', (buf: Buffer) => { text += buf.toString() })
          child.on('close', () => resolve(text))
        })
        out.push(Number(/RMS level dB:\s*(-?[\d.]+)/.exec(probe)?.[1]))
      }
      return out
    }

    const output = path.join(outDir, 'denoised.mp4')
    // Same flow as the app: measure the mic noise floor, then denoise against it.
    const measured = await new Promise<string>((resolve) => {
      const child = spawn(ffmpeg, buildNoiseFloorArgs(master, 1), { stdio: ['ignore', 'ignore', 'pipe'] })
      let text = ''
      child.stderr.on('data', (buf: Buffer) => { text += buf.toString() })
      child.on('close', () => resolve(text))
    })
    const noiseFloorDb = parseNoiseFloor(measured)
    assert.ok(noiseFloorDb !== null && noiseFloorDb < -45 && noiseFloorDb > -75, `noise floor ${noiseFloorDb}`)
    const exported = await run(buildExportArgs({ input: master, output, preset: 'high', hasAudio: true, micDenoise: { streamIndex: 1, level: 'standard', noiseFloorDb } }))
    assert.equal(exported.code, 0, exported.stderr.slice(-1500))
    assert.equal((await probeMedia(ffprobe, output)).audioStreams, 2)
    const [systemBefore, micBefore] = await levels(master)
    const [systemAfter, micAfter] = await levels(output)
    assert.ok(Math.abs(systemAfter - systemBefore) < 0.5, `system audio changed: ${systemBefore} -> ${systemAfter}`)
    assert.ok(micBefore - micAfter > 5, `mic noise only dropped ${micBefore - micAfter} dB`)

    for (const level of ['off', 'standard'] as const) {
      const clip = path.join(outDir, `clip-${level}.wav`)
      const made = await run(buildDenoisePreviewArgs({ input: master, output: clip, micIndex: 1, start: 0.5, seconds: 2, level }))
      assert.equal(made.code, 0, made.stderr.slice(-800))
      const info = await probeMedia(ffprobe, clip)
      assert.ok(info.durationSec > 1.8 && info.durationSec < 2.2, `clip ${info.durationSec}s`)
    }
  })
  it('exports a 1080×1920 Short in both framings', async () => {
    const master = path.join(outDir, 'master-wide.mp4')
    const recorded = await run(withDuration(buildRecordArgs({ ...base(master, false), pip: null, video: { type: 'lavfi', spec: 'testsrc2=size=1280x720:rate=30' } }), 1))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    for (const mode of ['crop', 'fit'] as const) {
      const output = path.join(outDir, `short-${mode}.mp4`)
      const exported = await run(buildExportArgs({ input: master, output, preset: 'shorts', hasAudio: true, fps: 30, shorts: { width: 1280, height: 720, mode, position: 0.3 } }))
      assert.equal(exported.code, 0, exported.stderr.slice(-1500))
      const info = await probeMedia(ffprobe, output)
      assert.deepEqual([info.width, info.height], [1080, 1920])
      assert.equal(info.colorRange, 'tv')
      assert.equal(info.audioStreams, 2)
    }
  })
  it('exports a follow-the-mouse Short whose crop ends where the track says', async () => {
    const master = path.join(outDir, 'master-follow.mp4')
    const recorded = await run(withDuration(buildRecordArgs({ ...base(master, false), pip: null, audio: { type: 'none' }, video: { type: 'lavfi', spec: 'testsrc2=size=1280x720:rate=30' } }), 3))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    // Cursor glides from the left edge to the right edge.
    const cursor = { width: 1280, height: 720, samples: [0, 100, 360, 1, 100, 360, 2, 1200, 360, 3, 1200, 360] }
    const crop = shortsCrop(1280, 720, 0.5)
    const track = followTrack(cursor, { cropWidth: crop.width, durationSec: 3 })
    fs.writeFileSync(path.join(outDir, 'follow.cmd'), followCommands(track))
    assert.ok(track[0] < track[track.length - 1], 'track moves right')

    const output = path.join(outDir, 'short-follow.mp4')
    const exported = await run(buildExportArgs({
      input: master, output, preset: 'shorts', hasAudio: false, fps: 30,
      shorts: { width: 1280, height: 720, mode: 'follow', position: 0.5, follow: { commandsFile: 'follow.cmd', startX: track[0] } },
    }), outDir)
    assert.equal(exported.code, 0, exported.stderr.slice(-1500))
    const info = await probeMedia(ffprobe, output)
    assert.deepEqual([info.width, info.height], [1080, 1920])

    // Compare the output frame at 2.9 s with crops of the master: it must match where the track puts
    // the window at that moment (±1 frame of timestamp rounding), and clearly not where it started.
    const t = 2.9
    const psnrAt = (x: number) => new Promise<number>((resolve) => {
      const graph = `[1:v]crop=${crop.width}:${crop.height}:${x}:0,scale=1080:1920:in_range=full:out_range=tv:flags=lanczos,setsar=1,format=yuv420p[ref];[0:v][ref]psnr`
      const child = spawn(ffmpeg, ['-hide_banner', '-ss', String(t), '-i', output, '-ss', String(t), '-i', master, '-frames:v', '1', '-filter_complex', graph, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let text = ''
      child.stderr.on('data', (buf: Buffer) => { text += buf.toString() })
      child.on('close', () => {
        const value = /average:(inf|[\d.]+)/.exec(text)?.[1]
        resolve(value === 'inf' ? 99 : Number(value))
      })
    })
    const expected = followXAt(track, t)
    const nearTrack = Math.max(...(await Promise.all([followXAt(track, t - 1 / 30), expected, followXAt(track, t + 1 / 30)].map(psnrAt))))
    const atStart = await psnrAt(track[0])
    assert.ok(nearTrack > 30, `frame at ${t}s does not match the track position ${expected} (PSNR ${nearTrack})`)
    assert.ok(nearTrack - atStart > 10, `frame still looks like the start position (track ${nearTrack} vs start ${atStart})`)
  })

  it('LiveEncode waits for encoded frames, ignores intentional stop, and reports unexpected exits', async () => {
    const cleanFile = path.join(outDir, 'live-clean.mp4')
    const liveClean = new LiveEncode()
    let unexpected = 0
    await liveClean.start(
      ffmpeg,
      { ...base(cleanFile, true), pip: null, audio: { type: 'none' } },
      null,
      () => undefined,
      { onUnexpectedExit: () => { unexpected += 1 } },
    )
    await liveClean.stop()
    assert.equal(unexpected, 0)
    assert.ok(fs.existsSync(cleanFile) && fs.statSync(cleanFile).size > 1000)

    const killedFile = path.join(outDir, 'live-killed.mp4')
    const liveKilled = new LiveEncode()
    let exitInfo: { code: number | null; stderr: string } | null = null
    const exited = new Promise<void>((resolve) => {
      liveKilled
        .start(
          ffmpeg,
          { ...base(killedFile, true), pip: null, audio: { type: 'none' } },
          null,
          () => undefined,
          {
            onUnexpectedExit: (code, stderr) => {
              exitInfo = { code, stderr }
              resolve()
            },
          },
        )
        .then(() => {
          liveKilled.proc?.kill('SIGKILL')
        })
        .catch(resolve)
    })
    await exited
    assert.ok(exitInfo !== null)
  })

  it('LiveEncode rejects early failures and startup timeouts without firing onUnexpectedExit', async () => {
    const badFile = path.join(outDir, 'live-bad.mp4')
    const liveBad = new LiveEncode()
    let unexpected = 0
    await assert.rejects(
      () =>
        liveBad.start(
          ffmpeg,
          { ...base(badFile, true), video: { type: 'lavfi', spec: 'nonexistent_filter_xyz' }, pip: null, audio: { type: 'none' } },
          null,
          () => undefined,
          { onUnexpectedExit: () => { unexpected += 1 } },
        ),
    )
    assert.equal(unexpected, 0)

    const slowFile = path.join(outDir, 'live-timeout.mp4')
    const liveTimeout = new LiveEncode()
    await assert.rejects(
      () =>
        liveTimeout.start(
          ffmpeg,
          { ...base(slowFile, true), pip: null, audio: { type: 'none' } },
          null,
          () => undefined,
          { startupTimeoutMs: 1, onUnexpectedExit: () => { unexpected += 1 } },
        ),
      /录制启动超时|Nothing was written|Conversion failed|ffmpeg 退出/,
    )
    assert.equal(unexpected, 0)
  })

  it('remuxPreview rejects empty and corrupt segments instead of copying them', async () => {
    const emptySeg = path.join(outDir, 'empty-seg.mp4')
    const emptyPreview = path.join(outDir, 'empty-preview.mp4')
    fs.writeFileSync(emptySeg, Buffer.alloc(0))
    await assert.rejects(() => remuxPreview(ffmpeg, [emptySeg], emptyPreview), /录制片段为空，未能写入视频数据/)
    assert.equal(fs.existsSync(emptyPreview), false)

    const corruptSeg = path.join(outDir, 'corrupt-seg.mp4')
    const corruptPreview = path.join(outDir, 'corrupt-preview.mp4')
    fs.writeFileSync(corruptSeg, Buffer.from('not-an-mp4-file'))
    await assert.rejects(() => remuxPreview(ffmpeg, [corruptSeg], corruptPreview))
    assert.equal(fs.existsSync(corruptPreview), false)
  })

  it('remuxPreview keeps both audio tracks for single and multi-segment recordings', async () => {
    const seg0 = path.join(outDir, 'dual-seg-0.mp4')
    const seg1 = path.join(outDir, 'dual-seg-1.mp4')
    const r0 = await run(withDuration(buildRecordArgs({ ...base(seg0, true), pip: null }), 0.5))
    assert.equal(r0.code, 0, r0.stderr.slice(-1500))
    const r1 = await run(withDuration(buildRecordArgs({ ...base(seg1, true), pip: null }), 0.5))
    assert.equal(r1.code, 0, r1.stderr.slice(-1500))

    const singlePreview = path.join(outDir, 'dual-single-preview.mp4')
    const singleResult = await remuxPreview(ffmpeg, [seg0], singlePreview, { freeBytes: 10 * 1024 * 1024 * 1024 })
    assert.equal(singleResult.mode, 'faststart')
    assert.equal((await probeMedia(ffprobe, singlePreview)).audioStreams, 2)

    const mergedPreview = path.join(outDir, 'dual-merged-preview.mp4')
    const mergedResult = await remuxPreview(ffmpeg, [seg0, seg1], mergedPreview)
    assert.equal(mergedResult.mode, 'concat')
    assert.equal((await probeMedia(ffprobe, mergedPreview)).audioStreams, 2)
  })

  it('remuxPreview falls back to zero-copy rename when free disk space is tight', async () => {
    const seg = path.join(outDir, 'seg-low-disk.mp4')
    const preview = path.join(outDir, 'low-disk-preview.mp4')
    const recorded = await run(withDuration(buildRecordArgs({ ...base(seg, true), pip: null }), 0.6))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))

    const res = await remuxPreview(ffmpeg, [seg], preview, { freeBytes: 1024 })
    assert.deepEqual(res, { mode: 'rename', renamedFrom: seg })
    assert.equal(fs.existsSync(seg), false)
    assert.equal(fs.existsSync(preview), true)

    const info = await probeMedia(ffprobe, preview)
    assert.equal(info.width, 640)
    assert.equal(info.height, 360)
    assert.equal(info.audioStreams, 2)
    assert.ok(info.durationSec > 0.2, `duration ${info.durationSec}`)
  })

  it('exports a 2-track master as 1 mixed audible track when mixAudio is enabled', async () => {
    const master = path.join(outDir, 'mix-master.mp4')
    const req: RecordRequest = {
      ...base(master, false),
      pip: null,
      audio: {
        type: 'lavfi-pair',
        system: { spec: 'anullsrc=channel_layout=stereo:sample_rate=48000', volume: 100 },
        mic: { spec: 'sine=frequency=520:sample_rate=48000', volume: 100 },
      },
    }
    const recorded = await run(withDuration(buildRecordArgs(req), 0.8))
    assert.equal(recorded.code, 0, recorded.stderr.slice(-1500))
    assert.equal((await probeMedia(ffprobe, master)).audioStreams, 2)

    const mixed = path.join(outDir, 'mix-out.mp4')
    const exported = await run(
      buildExportArgs({
        input: master,
        output: mixed,
        preset: 'high',
        hasAudio: true,
        mixAudio: true,
        micDenoise: { streamIndex: 1, level: 'light', noiseFloorDb: -60 },
      }),
    )
    assert.equal(exported.code, 0, exported.stderr.slice(-1500))
    const info = await probeMedia(ffprobe, mixed)
    assert.equal(info.audioStreams, 1)

    const levelOut = await new Promise<string>((resolve) => {
      const child = spawn(ffmpeg, ['-hide_banner', '-i', mixed, '-map', '0:a:0', '-af', 'astats=metadata=1:reset=0', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let text = ''
      child.stderr.on('data', (buf: Buffer) => { text += buf.toString() })
      child.on('close', () => resolve(text))
    })
    const rms = Number(/RMS level dB:\s*(-?[\d.]+)/.exec(levelOut)?.[1])
    assert.ok(Number.isFinite(rms) && rms > -30, `expected audible mixed track, got RMS ${rms}`)
  })

  it('exports with h264_nvenc hardware acceleration when available (skipped without NVENC)', async (t) => {
    const probe = path.join(outDir, 'probe-h264-nvenc.mp4')
    const canNvenc = await run(withDuration(buildRecordArgs({ ...base(probe, false), pip: null, audio: { type: 'none' }, encoder: 'nvenc' }), 0.3))
    if (canNvenc.code !== 0) {
      t.skip('h264_nvenc unavailable on this machine')
      return
    }
    const master = path.join(outDir, 'hw-master.mp4')
    const rec = await run(withDuration(buildRecordArgs({ ...base(master, false), pip: null }), 0.6))
    assert.equal(rec.code, 0, rec.stderr.slice(-1500))

    const out = path.join(outDir, 'hw-export.mp4')
    const exp = await run(buildExportArgs({ input: master, output: out, preset: 'high', hasAudio: true, mixAudio: true, encoder: 'nvenc' }))
    assert.equal(exp.code, 0, exp.stderr.slice(-1500))
    const info = await probeMedia(ffprobe, out)
    assert.equal(info.videoCodec, 'h264')
    assert.equal(info.colorRange, 'tv')
    assert.equal(info.audioStreams, 1)
  })
})
