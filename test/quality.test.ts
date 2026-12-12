import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { backendLabel, buildAttempts, encoderPlans, type AttemptInput } from '../electron/attempts'
import { parseDshowOptions, pickCameraMode } from '../electron/devices'
import { buildExportArgs, buildRecordArgs, cameraRate, type CameraMode } from '../electron/plan'
import { resolveFps } from '../shared/types'

const DSHOW_OPTIONS = `
[dshow @ 0000020c] DirectShow video device options (from video devices)
[dshow @ 0000020c]  Pin "捕获" (alternative pin name "0")
[dshow @ 0000020c]   vcodec=mjpeg  min s=1280x720 fps=5 max s=1280x720 fps=30
[dshow @ 0000020c]   vcodec=mjpeg  min s=1920x1080 fps=5 max s=1920x1080 fps=30
[dshow @ 0000020c]   vcodec=mjpeg  min s=3840x2160 fps=5 max s=3840x2160 fps=30
[dshow @ 0000020c]   pixel_format=yuyv422  color_range=tv color_space=bt709 color_primaries=bt709 color_trc=bt709 min s=1920x1080 fps=5 max s=1920x1080 fps=5
[dshow @ 0000020c]   pixel_format=yuyv422  min s=640x480 fps=5 max s=640x480 fps=30.0003
[dshow @ 0000020c]   pixel_format=yuyv422  min s=640x480 fps=5 max s=640x480 fps=30.0003
`

const base = (over: Partial<AttemptInput> = {}): AttemptInput => ({
  platform: 'win32',
  mode: 'screen',
  fps: 60,
  absoluteX: 0,
  absoluteY: 0,
  relativeX: 0,
  relativeY: 0,
  width: 1920,
  height: 1080,
  outputIndex: 0,
  display: ':0',
  drawMouse: true,
  pip: null,
  audio: { type: 'none' },
  output: 'out.mp4',
  caps: { nvenc: true, qsv: true, amf: false, ddagrab: true, gdigrab: true, x11grab: false, hevc_nvenc: true, hevc_qsv: true, hevc_amf: true },
  ...over,
})

describe('camera modes', () => {
  const modes = parseDshowOptions(DSHOW_OPTIONS)

  it('parses every advertised format once, keeping the exact frame rate text', () => {
    assert.equal(modes.length, 5)
    assert.deepEqual(modes[1], { width: 1920, height: 1080, fps: '30', vcodec: 'mjpeg' })
    assert.deepEqual(modes[4], { width: 640, height: 480, fps: '30.0003', pixelFormat: 'yuyv422' })
  })

  it('picks 1080p MJPEG for picture-in-picture, not the 5 fps raw 1080p or the oversized 4K', () => {
    assert.deepEqual(pickCameraMode(modes, { wantFps: 30, maxPixels: 1920 * 1080 }), { width: 1920, height: 1080, fps: '30', vcodec: 'mjpeg' })
  })

  it('picks the full 4K mode for camera-only recording', () => {
    assert.equal(pickCameraMode(modes, { wantFps: 30 })?.width, 3840)
  })

  it('falls back to the fastest mode when none reaches the wanted rate', () => {
    const slow: CameraMode[] = [
      { width: 1920, height: 1080, fps: '15', vcodec: 'mjpeg' },
      { width: 1280, height: 720, fps: '30', vcodec: 'mjpeg' },
    ]
    assert.equal(pickCameraMode(slow, { wantFps: 60 })?.width, 1280)
    assert.equal(pickCameraMode([], { wantFps: 30 }), null)
  })

  it('asks the camera for its own rate, or less when the recording wants less', () => {
    assert.equal(cameraRate({ width: 640, height: 480, fps: '30.0003' }, 30), '30.0003')
    assert.equal(cameraRate({ width: 640, height: 480, fps: '60' }, 30), '30')
  })

  it('passes the chosen mode to dshow with a larger real-time buffer', () => {
    const args = buildRecordArgs({
      fps: 60,
      video: { type: 'lavfi', spec: 'testsrc2' },
      pip: { type: 'dshow', device: 'Cam', mode: { width: 1920, height: 1080, fps: '30', vcodec: 'mjpeg' }, shape: 'square', position: 'br', sizePx: 300, marginPx: 20 },
      audio: { type: 'none' },
      encoder: 'libx264',
      output: 'o.mp4',
      fragment: true,
    }).join(' ')
    assert.match(args, /-rtbufsize 256M -f dshow -video_size 1920x1080 -framerate 30 -vcodec mjpeg -i video=Cam/)
  })
})

describe('encoder choice', () => {
  it('switches every hardware encoder to HEVC above 4096 px', () => {
    const plans = encoderPlans(base({ width: 5120, height: 1440 }))
    assert.deepEqual(plans.map((plan) => plan.encoder), ['hevc_nvenc', 'hevc_qsv', 'libx264'])
  })

  it('keeps H.264 hardware encoders at 4K and below', () => {
    assert.deepEqual(encoderPlans(base({ width: 3840, height: 2160 })).map((plan) => plan.encoder), ['nvenc', 'qsv', 'libx264'])
  })

  it('tries NVENC and x264 at 4:4:4 first, then 4:2:0 with a note', () => {
    const plans = encoderPlans(base({ width: 2560, height: 1440, chroma444: true }))
    assert.deepEqual(plans.map((plan) => `${plan.encoder}/${plan.chroma444 ? 444 : 420}`), ['nvenc/444', 'libx264/444', 'nvenc/420', 'qsv/420', 'libx264/420'])
    assert.match(plans[2].notes[0], /4:2:0/)
    assert.deepEqual(plans[0].notes, [])
  })

  it('skips software 4:4:4 when it cannot keep up (4K60)', () => {
    const plans = encoderPlans(base({ width: 3840, height: 2160, chroma444: true }))
    assert.ok(!plans.some((plan) => plan.encoder === 'libx264' && plan.chroma444))
  })

  it('caps software encoding at 60 fps and says so', () => {
    const plans = encoderPlans(base({ fps: 120, caps: { nvenc: false, qsv: false, amf: false, ddagrab: true, gdigrab: true, x11grab: false } }))
    assert.deepEqual(plans.map((plan) => [plan.encoder, plan.fps]), [['libx264', 60]])
    assert.match(plans[0].notes.join(), /120 fps.*60 fps/)
  })

  it('keeps hardware encoding at the full display rate', () => {
    assert.equal(encoderPlans(base({ fps: 120 }))[0].fps, 120)
  })

  it('gives camera fallbacks the same backend key so resumed segments still concat', () => {
    const attempts = buildAttempts(base({
      pip: { type: 'dshow', device: 'Cam', mode: { width: 1920, height: 1080, fps: '30', vcodec: 'mjpeg' }, shape: 'circle', position: 'br', sizePx: 200, marginPx: 20 },
    }))
    const first = attempts[0]
    const fallback = attempts.find((attempt) => attempt.request.pip?.mode === null && attempt.request.video.type === first.request.video.type && attempt.request.encoder === first.request.encoder)
    assert.ok(fallback)
    assert.equal(fallback.backend, first.backend)
    assert.equal(attempts.findIndex((attempt) => attempt.request.pip?.mode === null), attempts.length / 2)
  })

  it('labels backends for the recording bar', () => {
    assert.equal(backendLabel('ddagrab+hevc_nvenc+444+120fps'), 'ddagrab · HEVC NVENC · 4:4:4')
    assert.equal(backendLabel('ddagrab:1+nvenc+60fps'), 'ddagrab · NVENC')
    assert.equal(backendLabel('gdigrab+60fps'), 'gdigrab')
  })

  it('emits HEVC with the hvc1 tag and 4:4:4 with the matching profile', () => {
    const hevc = buildRecordArgs({ fps: 60, video: { type: 'lavfi' }, audio: { type: 'none' }, encoder: 'hevc_nvenc', output: 'o.mp4', fragment: true, chroma444: true }).join(' ')
    assert.match(hevc, /-c:v hevc_nvenc .*-profile:v rext -pix_fmt yuv444p -tag:v hvc1/)
    assert.match(hevc, /format=yuv444p\[vout\]/)
    const x264 = buildRecordArgs({ fps: 30, video: { type: 'lavfi' }, audio: { type: 'none' }, encoder: 'libx264', output: 'o.mp4', fragment: true, chroma444: true }).join(' ')
    assert.match(x264, /-profile:v high444 -pix_fmt yuv444p/)
  })
})

describe('frame rate', () => {
  it('follows the display up to 120 fps', () => {
    assert.equal(resolveFps('auto', 144), 120)
    assert.equal(resolveFps('auto', 75), 75)
    assert.equal(resolveFps('auto', 59.94), 60)
    assert.equal(resolveFps('auto', 0), 60)
    assert.equal(resolveFps('auto', undefined), 60)
    assert.equal(resolveFps('auto', 24), 30)
    assert.equal(resolveFps(30, 144), 30)
  })

  it('resamples high-rate masters to 60 fps only for the YouTube preset', () => {
    const high = buildExportArgs({ input: 'i.mp4', output: 'o.mp4', preset: 'high', hasAudio: false, fps: 120 }).join(' ')
    assert.match(high, /format=yuv420p,fps=60/)
    const source = buildExportArgs({ input: 'i.mp4', output: 'o.mp4', preset: 'source', hasAudio: false, fps: 120 }).join(' ')
    assert.doesNotMatch(source, /fps=60/)
    const at60 = buildExportArgs({ input: 'i.mp4', output: 'o.mp4', preset: 'high', hasAudio: false, fps: 60 }).join(' ')
    assert.doesNotMatch(at60, /fps=60/)
  })

  it('keeps 4:4:4 in the near-lossless export and drops it for YouTube', () => {
    const source = buildExportArgs({ input: 'i.mp4', output: 'o.mp4', preset: 'source', hasAudio: false, chroma444: true }).join(' ')
    assert.match(source, /-profile:v high444 -pix_fmt yuv444p/)
    const high = buildExportArgs({ input: 'i.mp4', output: 'o.mp4', preset: 'high', hasAudio: false, chroma444: true }).join(' ')
    assert.match(high, /-profile:v high -pix_fmt yuv420p/)
  })
})

describe('microphone denoise', () => {
  it('maps levels to filters tuned to the measured noise floor', async () => {
    const { denoiseFilter } = await import('../electron/plan')
    assert.equal(denoiseFilter('off', -50), null)
    assert.match(denoiseFilter('light', -57.6) ?? '', /^highpass=f=80,afftdn=nr=12:nf=-55:tn=1$/)
    assert.match(denoiseFilter('standard', -33.5) ?? '', /afftdn=nr=24:nf=-30:tn=1$/)
    assert.match(denoiseFilter('strong', -40) ?? '', /anlmdn=s=0\.01000$/)
    // Out-of-range floors are clamped to what afftdn accepts.
    assert.match(denoiseFilter('light', -120) ?? '', /nf=-80/)
    assert.match(denoiseFilter('light', -5) ?? '', /nf=-20/)
    assert.match(denoiseFilter('light', Number.NaN) ?? '', /nf=-47/)
  })

  it('reads the noise floor from astats output', async () => {
    const { parseNoiseFloor } = await import('../electron/plan')
    assert.equal(parseNoiseFloor('[Parsed_astats_0 @ 0x1] Noise floor dB: -57.639365\n'), -57.639365)
    assert.equal(parseNoiseFloor('Noise floor dB: -inf'), -90)
    assert.equal(parseNoiseFloor('no stats here'), null)
  })

  it('finds the mic track after the system track', async () => {
    const { micStreamIndex } = await import('../electron/plan')
    assert.equal(micStreamIndex(true, true), 1)
    assert.equal(micStreamIndex(false, true), 0)
    assert.equal(micStreamIndex(true, false), null)
  })

  it('filters only the mic stream on export', () => {
    const args = buildExportArgs({ input: 'i.mp4', output: 'o.mp4', preset: 'high', hasAudio: true, micDenoise: { streamIndex: 1, level: 'standard' } })
    const at = args.indexOf('-filter:a:1')
    assert.ok(at > 0)
    assert.match(args[at + 1], /afftdn/)
    assert.ok(!args.includes('-af'), 'no filter on every audio stream')
    assert.ok(!buildExportArgs({ input: 'i', output: 'o', preset: 'high', hasAudio: true, micDenoise: { streamIndex: 1, level: 'off' } }).some((arg) => arg.startsWith('-filter:a')))
  })
})

describe('shorts export', () => {
  it('cuts the 9:16 slice from 16:9 and other shapes, with even offsets', async () => {
    const { shortsCrop } = await import('../shared/types')
    assert.deepEqual(shortsCrop(1920, 1080, 0.5), { x: 656, y: 0, width: 608, height: 1080, upscale: 1920 / 1080 })
    assert.equal(shortsCrop(1920, 1080, 0).x, 0)
    assert.equal(shortsCrop(1920, 1080, 1).x + shortsCrop(1920, 1080, 1).width <= 1920, true)
    assert.equal(shortsCrop(2560, 1440, 1).x, 2560 - 810)
    // An already-portrait source is cropped vertically instead.
    const tall = shortsCrop(800, 1600, 0.5)
    assert.ok(tall.width <= 800 && tall.height <= 1600 && Math.abs(tall.width / tall.height - 9 / 16) < 0.01)
    assert.equal(tall.y % 2, 0)
  })

  it('builds crop and fit filters at 1080×1920 in limited range', async () => {
    const { shortsFilter } = await import('../electron/plan')
    const crop = shortsFilter({ width: 2560, height: 1440, mode: 'crop', position: 0 })
    assert.match(crop, /^crop=810:1440:0:0,scale=1080:1920:in_range=full:out_range=tv/)
    const fit = shortsFilter({ width: 1920, height: 1080, mode: 'fit', position: 0.5 })
    assert.match(fit, /split\[bgsrc\]\[fgsrc\]/)
    assert.match(fit, /boxblur/)
    assert.match(fit, /overlay=\(W-w\)\/2:\(H-h\)\/2/)
  })

  it('exports Shorts as a YouTube upload: limited range, 4:2:0, capped at 60 fps', () => {
    const args = buildExportArgs({ input: 'i.mp4', output: 'o.mp4', preset: 'shorts', hasAudio: true, fps: 120, chroma444: true, shorts: { width: 1920, height: 1080, mode: 'crop', position: 0.5 } }).join(' ')
    assert.match(args, /,fps=60 /)
    assert.match(args, /-crf 18 -profile:v high -pix_fmt yuv420p -color_range tv/)
    assert.throws(() => buildExportArgs({ input: 'i', output: 'o', preset: 'shorts', hasAudio: false }))
  })
})
