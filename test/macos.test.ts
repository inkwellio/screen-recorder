import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { backendLabel, buildAttempts, encoderPlans, type AttemptInput } from '../electron/attempts'
import { resolveFfmpeg, resolveFfprobe } from '../electron/binaries'
import {
  avfoundationScreenId,
  catalogFromAvfoundation,
  explainMacCaptureFailure,
  isMacLoopbackName,
  parseAvfoundationList,
} from '../electron/devices'
import { buildRecordArgs } from '../electron/plan'

const AVFOUNDATION_LIST = `
[AVFoundation indev @ 0x7f8] AVFoundation video devices:
[AVFoundation indev @ 0x7f8] [0] FaceTime HD Camera
[AVFoundation indev @ 0x7f8] [1] Capture screen 0
[AVFoundation indev @ 0x7f8] [2] Capture screen 1
[AVFoundation indev @ 0x7f8] AVFoundation audio devices:
[AVFoundation indev @ 0x7f8] [0] MacBook Pro Microphone
[AVFoundation indev @ 0x7f8] [1] BlackHole 2ch
`

const macAttempt = (over: Partial<AttemptInput> = {}): AttemptInput => ({
  platform: 'darwin',
  mode: 'region',
  fps: 60,
  absoluteX: 200,
  absoluteY: 120,
  relativeX: 40,
  relativeY: 80,
  width: 1280,
  height: 720,
  outputIndex: 1,
  display: ':0',
  drawMouse: true,
  pip: null,
  audio: { type: 'none' },
  output: 'out.mp4',
  caps: { nvenc: false, qsv: false, amf: false, ddagrab: false, gdigrab: false, x11grab: false, avfoundation: true, videotoolbox: true },
  ...over,
})

describe('macOS avfoundation listing', () => {
  it('parses cameras, screens, microphones and virtual loopback devices', () => {
    const parsed = parseAvfoundationList(AVFOUNDATION_LIST)
    assert.deepEqual(parsed.video.map((item) => item.name), ['FaceTime HD Camera', 'Capture screen 0', 'Capture screen 1'])
    assert.deepEqual(parsed.audio.map((item) => item.name), ['MacBook Pro Microphone', 'BlackHole 2ch'])
    const catalog = catalogFromAvfoundation(parsed)
    assert.deepEqual(catalog.camera, [{ id: '0', name: 'FaceTime HD Camera', kind: 'camera' }])
    assert.deepEqual(catalog.screens.map((item) => [item.id, item.screenIndex]), [['1', 0], ['2', 1]])
    assert.equal(catalog.mic[0].name, 'MacBook Pro Microphone')
    assert.equal(catalog.system[0].name, 'BlackHole 2ch')
    assert.equal(isMacLoopbackName('BlackHole 2ch'), true)
    assert.equal(isMacLoopbackName('MacBook Pro Microphone'), false)
    assert.equal(avfoundationScreenId(catalog.screens, 1), '2')
    assert.equal(avfoundationScreenId(catalog.screens, 0), '1')
  })

  it('explains missing macOS capture permission without crashing', () => {
    assert.match(explainMacCaptureFailure('Failed to create AVCaptureDeviceInput') ?? '', /屏幕录制/)
    assert.equal(explainMacCaptureFailure('encoder failed'), null)
  })
})

describe('macOS capture plan', () => {
  it('builds avfoundation attempts and prefers VideoToolbox before libx264', () => {
    const attempts = buildAttempts(macAttempt())
    assert.equal(attempts[0].request.video.type, 'avfoundation')
    assert.equal(attempts[0].request.video.device, '1')
    assert.equal(attempts[0].request.video.screen, true)
    assert.equal(attempts[0].request.video.offsetX, 40)
    assert.equal(attempts[0].request.video.offsetY, 80)
    assert.equal(attempts[0].request.encoder, 'videotoolbox')
    assert.ok(attempts.some((item) => item.request.encoder === 'libx264'))
    assert.equal(backendLabel(attempts[0].backend), 'avfoundation · VideoToolbox')
  })

  it('falls back to libx264 when VideoToolbox is unavailable, and skips it for 4:4:4', () => {
    const soft = encoderPlans(macAttempt({ caps: { nvenc: false, qsv: false, amf: false, ddagrab: false, gdigrab: false, x11grab: false, videotoolbox: false } }))
    assert.deepEqual(soft.map((plan) => plan.encoder), ['libx264'])
    const chroma = encoderPlans(macAttempt({ chroma444: true, width: 1280, height: 720 }))
    assert.equal(chroma[0].encoder, 'videotoolbox')
    assert.ok(chroma.some((plan) => plan.encoder === 'libx264' && plan.chroma444))
  })

  it('records a camera-only avfoundation source without treating it as a screen', () => {
    const attempts = buildAttempts(macAttempt({
      mode: 'camera',
      pip: { type: 'avfoundation', device: '0', shape: 'square', position: 'br', sizePx: 320, marginPx: 24 },
    }))
    assert.equal(attempts[0].request.video.type, 'avfoundation')
    assert.equal(attempts[0].request.video.screen, false)
    assert.equal(attempts[0].request.video.device, '0')
  })
})

describe('macOS ffmpeg arguments', () => {
  it('captures a Retina region with cursor drawing, crop offsets and a camera pip', () => {
    const args = buildRecordArgs({
      fps: 30,
      video: { type: 'avfoundation', device: '1', screen: true, offsetX: 100, offsetY: 50, width: 1440, height: 900, drawMouse: true },
      pip: { type: 'avfoundation', device: '0', shape: 'circle', position: 'br', sizePx: 240, marginPx: 16 },
      audio: {
        type: 'devices',
        system: { kind: 'avfoundation', device: '1', volume: 80 },
        mic: { kind: 'avfoundation', device: '0', volume: 70 },
      },
      encoder: 'videotoolbox',
      output: '/tmp/seg.mp4',
      fragment: true,
    })
    const joined = args.join(' ')
    assert.match(joined, /-f avfoundation -framerate 30 -i 0:/)
    assert.match(joined, /-capture_cursor 1/)
    assert.match(joined, /-i 1:/)
    assert.match(joined, /crop=1440:900:100:50/)
    assert.match(joined, /-i :1/)
    assert.match(joined, /-i :0/)
    assert.match(joined, /-c:v h264_videotoolbox/)
    assert.match(joined, /title=系统声音/)
    assert.match(joined, /title=麦克风/)
    assert.ok(joined.indexOf('-i 0:') < joined.indexOf('-capture_cursor 1'), 'camera should open before the slower screen capture')
  })

  it('omits the cursor when drawMouse is false and uses libx264 as the software fallback', () => {
    const args = buildRecordArgs({
      fps: 60,
      video: { type: 'avfoundation', device: '2', screen: true, offsetX: 0, offsetY: 0, width: 1920, height: 1080, drawMouse: false },
      audio: { type: 'none' },
      encoder: 'libx264',
      output: '/tmp/full.mp4',
      fragment: true,
    }).join(' ')
    assert.match(args, /-capture_cursor 0/)
    assert.match(args, /-c:v libx264/)
    assert.doesNotMatch(args, /h264_videotoolbox/)
  })
})

describe('cross-platform binary lookup', () => {
  it('finds packaged ffmpeg and ffprobe on macOS and Linux without Windows paths', () => {
    const macResources = path.join('/Applications', 'LightRec.app', 'Contents', 'Resources')
    const macFfmpeg = path.join(macResources, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg')
    const macFfprobe = path.join(macResources, 'app.asar.unpacked', 'node_modules', 'ffprobe-static', 'bin', 'darwin', 'arm64', 'ffprobe')
    assert.equal(
      resolveFfmpeg({
        platform: 'darwin',
        resourcesPath: macResources,
        ffmpegStaticPath: path.join(macResources, 'app.asar', 'node_modules', 'ffmpeg-static', 'ffmpeg'),
        exists: (file) => file === macFfmpeg,
      }),
      macFfmpeg,
    )
    assert.equal(
      resolveFfprobe({
        platform: 'darwin',
        arch: 'arm64',
        resourcesPath: macResources,
        ffprobeStaticPath: path.join(macResources, 'app.asar', 'node_modules', 'ffprobe-static', 'bin', 'darwin', 'arm64', 'ffprobe'),
        exists: (file) => file === macFfprobe,
      }),
      macFfprobe,
    )

    const linuxResources = path.join('/opt', 'LightRec', 'resources')
    const linuxFfmpeg = path.join(linuxResources, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg')
    assert.equal(
      resolveFfmpeg({
        platform: 'linux',
        resourcesPath: linuxResources,
        ffmpegStaticPath: null,
        exists: (file) => file === linuxFfmpeg,
      }),
      linuxFfmpeg,
    )
  })
})
