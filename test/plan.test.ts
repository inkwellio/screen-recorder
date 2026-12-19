import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildAttempts } from '../electron/attempts'
import { ByteQueue } from '../electron/audio-feed'
import { createXinputParser } from '../electron/cursor-track'
import { parseDshowList, parseWasapiList } from '../electron/devices'
import { pickFrameRate } from '../electron/media-info'
import { buildConcatArgs, buildExportArgs, buildRecordArgs, buildThumbnailArgs, buildTrackExportArgs, clampThumbnailTime, formatThumbnailSeek, thumbnailSuffix, concatList, describeResolution, even } from '../electron/plan'

describe('record plan', () => {
  it('builds a Windows ddagrab capture with two audio tracks and a circular camera', () => {
    const args = buildRecordArgs({
      fps: 60,
      video: { type: 'ddagrab', outputIndex: 1, offsetX: 10, offsetY: 20, width: 1920, height: 1080, drawMouse: true },
      pip: { type: 'dshow', device: 'Logitech StreamCam', shape: 'circle', position: 'br', sizePx: 320, marginPx: 24 },
      audio: {
        type: 'pcm',
        channels: 4,
        pipe: { kind: 'named', path: '\\\\.\\pipe\\lightrec-test' },
        system: { volume: 85 },
        mic: { volume: 78 },
      },
      encoder: 'libx264',
      output: 'C:\\Videos\\seg.mp4',
      fragment: true,
    })
    const joined = args.join('\n')
    assert.match(joined, /ddagrab=output_idx=1:framerate=60:draw_mouse=1:offset_x=10:offset_y=20:video_size=1920x1080:output_fmt=bgra,hwdownload/)
    assert.match(joined, /geq=/)
    assert.match(joined, /loop=-1:size=1:start=0\[pipmask\]/)
    assert.match(joined, /\[pipraw\]\[pipmask\]alphamerge=shortest=1\[pip\]/)
    assert.match(joined, /pan=stereo\|c0=c2\|c1=c3/)
    assert.match(joined, /volume=0\.85/)
    assert.match(joined, /volume=0\.78/)
    assert.match(joined, /title=系统声音/)
    assert.match(joined, /title=麦克风/)
    assert.match(joined, /frag_keyframe\+empty_moov\+default_base_moof/)
    assert.match(joined, /fullrange=on/)
    assert.match(joined, /-crf\n14/)
    assert.equal(args.at(-1), 'C:\\Videos\\seg.mp4')
  })

  it('builds an x11grab command and keeps a single system track', () => {
    const args = buildRecordArgs({
      fps: 30,
      video: { type: 'x11grab', display: ':1', offsetX: 0, offsetY: 40, width: 1280, height: 720, drawMouse: true },
      audio: { type: 'devices', system: { kind: 'pulse', device: 'alsa_output.monitor', volume: 100 }, mic: null },
      encoder: 'libx264',
      output: '/tmp/out.mp4',
      fragment: true,
    })
    const joined = args.join(' ')
    assert.match(joined, /:1\.0\+0,40/)
    assert.match(joined, /alsa_output\.monitor/)
    assert.match(joined, /title=系统声音/)
    assert.equal(joined.includes('title=麦克风'), false)
  })

  it('exports YouTube-safe limited range and near-lossless full range', () => {
    const high = buildExportArgs({ input: 'in.mp4', output: 'out.mp4', preset: 'high', hasAudio: true })
    assert.match(high.join(' '), /crf 18/)
    assert.ok(high.includes('tv'))
    assert.match(high.join(' '), /out_range=tv/)
    assert.ok(high.includes('aac'))
    assert.ok(high.includes('+faststart'))
    const source = buildExportArgs({ input: 'in.mp4', output: 'master.mp4', preset: 'source', hasAudio: false })
    assert.match(source.join(' '), /crf 6/)
    assert.ok(source.includes('pc'))
    assert.match(source.join(' '), /fullrange=on/)
    assert.equal(source.includes('aac'), false)

    const mixed = buildExportArgs({ input: 'in.mp4', output: 'mix.mp4', preset: 'high', hasAudio: true, mixAudio: true })
    assert.equal(mixed.includes('0:a'), false)
    assert.ok(mixed.includes('-filter_complex'))
    assert.match(mixed.join(' '), /\[0:a:0\]\[0:a:1\]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0\.98\[aout\]/)
    assert.ok(mixed.includes('[aout]'))

    const mixedDenoised = buildExportArgs({
      input: 'in.mp4',
      output: 'mix-dn.mp4',
      preset: 'high',
      hasAudio: true,
      mixAudio: true,
      micDenoise: { streamIndex: 1, level: 'standard', noiseFloorDb: -50 },
    })
    assert.equal(mixedDenoised.includes('-filter:a:1'), false)
    assert.match(mixedDenoised.join(' '), /\[0:a:1\][^;]+\[mic\];\[0:a:0\]\[mic\]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0\.98\[aout\]/)

    assert.ok(buildConcatArgs('list.txt', 'out.mp4').includes('-map'))
    assert.equal(buildConcatArgs('list.txt', 'out.mp4')[buildConcatArgs('list.txt', 'out.mp4').indexOf('-map') + 1], '0')

    const nvencHigh = buildExportArgs({ input: 'in.mp4', output: 'nv.mp4', preset: 'high', hasAudio: true, encoder: 'nvenc' }).join(' ')
    assert.match(nvencHigh, /-c:v h264_nvenc .*-cq 19/)
    const nvenc444 = buildExportArgs({ input: 'in.mp4', output: 'nv444.mp4', preset: 'source', hasAudio: false, chroma444: true, encoder: 'nvenc' }).join(' ')
    assert.match(nvenc444, /-c:v h264_nvenc .*-cq 12 .*-profile:v high444p -pix_fmt yuv444p/)
    const qsv444Fallback = buildExportArgs({ input: 'in.mp4', output: 'qsv444.mp4', preset: 'source', hasAudio: false, chroma444: true, encoder: 'qsv' }).join(' ')
    assert.match(qsv444Fallback, /-c:v libx264 .*-profile:v high444/)
  })

  it('exports each audio track to its own WAV, filtering only the one asked for', () => {
    const args = buildTrackExportArgs('in.mp4', [
      { streamIndex: 0, output: 'sys.wav' },
      { streamIndex: 1, output: 'mic.wav', filter: 'highpass=f=80' },
    ]).join(' ')
    assert.match(args, /-i in\.mp4 -map 0:a:0 -c:a pcm_s24le -ar 48000 -f wav -rf64 auto sys\.wav -map 0:a:1 -af highpass=f=80 -c:a pcm_s24le .*mic\.wav$/)
    assert.ok(!args.includes('-map 0:v'))
    assert.throws(() => buildTrackExportArgs('in.mp4', []))
  })

  it('grabs one full-range frame as a 1280×720 PNG, letterboxing only non-16:9 masters', () => {
    const wide = buildThumbnailArgs({ input: 'in.mp4', output: 'c.png', time: 83.4567, width: 2560, height: 1440 }).join(' ')
    assert.match(wide, /-ss 83\.456 -i in\.mp4 -map 0:v:0 -frames:v 1 -vf scale=1280:720:in_range=full:in_color_matrix=bt709:\S+,format=rgb24 .*-c:v png c\.png$/)
    assert.ok(!wide.includes('overlay'))
    const square = buildThumbnailArgs({ input: 'in.mp4', output: 'c.png', time: -1, width: 1440, height: 1080 }).join(' ')
    assert.match(square, /-ss 0\.000 /)
    assert.match(square, /force_original_aspect_ratio=decrease.*overlay=\(W-w\)\/2:\(H-h\)\/2/)
    assert.equal(thumbnailSuffix(83.9), '-封面-01-23')
    assert.equal(thumbnailSuffix(3723), '-封面-1-02-03')
  })

  it('clamps cover seeks to the last frame and floors milliseconds so -ss cannot pass the end', () => {
    const cases: Array<{ duration: number; fps: number; request: number; expect: number }> = [
      { duration: 3, fps: 30, request: 3, expect: 2.966 },
      { duration: 3, fps: 30, request: 2.966666666666667, expect: 2.966 },
      { duration: 3, fps: 60, request: 3, expect: 2.983 },
      { duration: 3.003, fps: 29.97, request: 3.003, expect: 2.969 },
      { duration: 3, fps: 24, request: 3, expect: 2.958 },
      { duration: 0.4, fps: 30, request: 0.4, expect: 0.366 },
      { duration: 0.067, fps: 30, request: 1, expect: 0.033 },
      { duration: 3, fps: 30, request: 0, expect: 0 },
      { duration: 3, fps: 30, request: 1.2349, expect: 1.234 },
    ]
    for (const item of cases) {
      const at = clampThumbnailTime(item.request, item.duration, item.fps)
      assert.equal(at, item.expect, `${item.duration}s @ ${item.fps} fps request ${item.request}`)
      const lastFrame = Math.max(0, item.duration - 1 / item.fps)
      assert.ok(at <= lastFrame + 1e-9, `seek ${at} passed last frame ${lastFrame}`)
      const args = buildThumbnailArgs({ input: 'in.mp4', output: 'c.png', time: at, width: 1280, height: 720 })
      assert.equal(args[args.indexOf('-ss') + 1], item.expect.toFixed(3))
    }
    // Rounding would have produced these past-the-end stamps; flooring must not.
    assert.equal(formatThumbnailSeek(2.966666666666667), '2.966')
    assert.equal(formatThumbnailSeek(2.969667), '2.969')
    assert.equal(formatThumbnailSeek(0.3666666666666667), '0.366')
    assert.equal(formatThumbnailSeek(-1), '0.000')
    assert.equal(clampThumbnailTime(Number.NaN, 3, 30), 0)
  })

  it('orders Windows capture attempts with ddagrab before gdigrab', () => {
    const attempts = buildAttempts({
      platform: 'win32',
      mode: 'region',
      fps: 60,
      absoluteX: 100,
      absoluteY: 200,
      relativeX: 10,
      relativeY: 20,
      width: 1920,
      height: 1080,
      outputIndex: 0,
      display: ':0',
      drawMouse: true,
      pip: null,
      audio: { type: 'none' },
      output: 'out.mp4',
      caps: { nvenc: true, qsv: false, amf: false, ddagrab: true, gdigrab: true, x11grab: false },
    })
    assert.equal(attempts[0].request.video.type, 'ddagrab')
    assert.equal(attempts[0].request.encoder, 'nvenc')
    assert.ok(attempts.some((item) => item.request.video.type === 'gdigrab' && item.request.encoder === 'libx264'))
    const ddagrab = attempts.find((item) => item.request.video.type === 'ddagrab')
    assert.equal(ddagrab?.request.video.offsetX, 10)
    const gdi = attempts.find((item) => item.request.video.type === 'gdigrab')
    assert.equal(gdi?.request.video.offsetX, 100)

    const pipArgs = buildRecordArgs({
      fps: 60,
      video: { type: 'gdigrab', offsetX: 0, offsetY: 0, width: 1920, height: 1080, drawMouse: true },
      pip: { type: 'dshow', device: 'Integrated Camera', shape: 'circle', position: 'br', sizePx: 320, marginPx: 24 },
      audio: { type: 'none' },
      encoder: 'nvenc',
      output: 'out.mp4',
      fragment: true,
    })
    const pipCmd = pipArgs.join(' ')
    assert.ok(pipCmd.indexOf('-f dshow') >= 0 && pipCmd.indexOf('-f gdigrab') >= 0)
    assert.ok(pipCmd.indexOf('-f dshow') < pipCmd.indexOf('-f gdigrab'), 'slow dshow camera should open before gdigrab')

    const ddaAdapter1 = buildRecordArgs({
      fps: 60,
      video: { type: 'ddagrab', outputIndex: 0, adapterIndex: 1, width: 1920, height: 1080, drawMouse: true },
      audio: { type: 'devices', system: null, mic: { kind: 'dshow', device: 'Mic', volume: 100 } },
      encoder: 'nvenc',
      output: 'out.mp4',
      fragment: true,
      chroma444: true,
      pip: { type: 'dshow', device: 'Cam', shape: 'square', position: 'br', sizePx: 300, marginPx: 20 },
    }).join(' ')
    assert.match(ddaAdapter1, /-init_hw_device d3d11va=dda:1 -filter_hw_device dda/)
    assert.match(ddaAdapter1, /format=yuv444p\[pip\]/)
    assert.match(ddaAdapter1, /overlay=[^,]+:format=yuv444/)
    assert.match(ddaAdapter1, /-f dshow -audio_buffer_size 50 -sample_rate 48000/)
  })
})

describe('helpers', () => {
  it('parses device lists and resolution labels', () => {
    const dshow = parseDshowList(`
DirectShow video devices
 "Integrated Camera"
    Alternative name "@device_pnp_camera"
DirectShow audio devices
 "Microphone (Shure MV7 USB)"
 "Stereo Mix (Realtek)"
`)
    assert.deepEqual(dshow.video, ['Integrated Camera'])
    assert.deepEqual(dshow.audio, ['Microphone (Shure MV7 USB)', 'Stereo Mix (Realtek)'])
    const modernNoCam = parseDshowList(`
[dshow @ 000001f006ce02c0] Could not enumerate video devices (or none found).
[dshow @ 000001f006ce02c0] "插孔麦克风 (Realtek(R) Audio)" (audio)
[dshow @ 000001f006ce02c0]   Alternative name "@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{2CF047DB-599B-428E-89E5-6B6EC07FB946}"
`)
    assert.deepEqual(modernNoCam.video, [])
    assert.deepEqual(modernNoCam.audio, ['插孔麦克风 (Realtek(R) Audio)'])

    const modernMixed = parseDshowList(`
[dshow @ 000001f006ce02c0] "Integrated Camera" (video)
[dshow @ 000001f006ce02c0]   Alternative name "@device_pnp_camera"
[dshow @ 000001f006ce02c0] "插孔麦克风 (Realtek(R) Audio)" (audio)
[dshow @ 000001f006ce02c0] "Virtual Device" (none)
`)
    assert.deepEqual(modernMixed.video, ['Integrated Camera'])
    assert.deepEqual(modernMixed.audio, ['插孔麦克风 (Realtek(R) Audio)'])
    const wasapi = parseWasapiList('noise [{"id":"{1}","name":"扬声器","flow":"render","default":false},{"id":"{2}","name":"耳机","flow":"render","default":true},{"id":"{3}","name":"麦克风1","flow":"capture","default":false},{"id":"{4}","name":"麦克风2","flow":"capture","default":true}]')
    assert.deepEqual(wasapi.system.map((d) => d.name), ['耳机', '扬声器'])
    assert.deepEqual(wasapi.mic.map((d) => d.name), ['麦克风2', '麦克风1'])
    assert.equal(wasapi.mic[0].kind, 'mic')
    assert.equal(describeResolution(3840, 2160), '原生 4K')
    assert.equal(even(1921), 1920)
    assert.match(concatList(["D:\\Videos\\LightRec\\a.mp4"]), /file 'D:\/Videos\/LightRec\/a.mp4'/)
  })

  it('reads stereo frames and drops stale audio', () => {
    const queue = new ByteQueue(8)
    const sample = Buffer.alloc(4)
    sample.writeInt16LE(1000, 0)
    sample.writeInt16LE(-1000, 2)
    queue.push(sample)
    queue.push(sample)
    queue.push(sample)
    assert.ok(queue.size <= 8)
    const [left, right] = queue.readStereo()
    assert.equal(left, 1000)
    assert.equal(right, -1000)
    assert.equal(queue.readStereo()[0], 1000)
    assert.deepEqual(queue.readStereo(), [0, 0])
  })
})

describe('frame rate probing', () => {
  it('keeps the nominal rate instead of the drifting average after concat', () => {
    assert.equal(pickFrameRate('30/1', '3530/120'), 30)
    assert.equal(pickFrameRate('30000/1001', '30000/1001'), 29.97)
    assert.equal(pickFrameRate('60/1', '0/0'), 60)
  })

  it('falls back to the average when r_frame_rate is a timebase artifact', () => {
    assert.equal(pickFrameRate('90000/1', '30/1'), 30)
    assert.equal(pickFrameRate('0/0', '25/1'), 25)
    assert.equal(pickFrameRate(undefined, undefined), 0)
  })
})

describe('xinput click parsing', () => {
  it('turns raw left/right presses into helper-style down/up events and skips wheel and middle', () => {
    const clicks: string[] = []
    const feed = createXinputParser((type, button) => clicks.push(`${type}:${button}`))
    const block = (type: number, name: string, detail: number) => [
      `EVENT type ${type} (${name})`, '    device: 2 (4)', '    time:   1616203', `    detail: ${detail}`, '    flags: ', '    valuators:', '',
    ]
    for (const line of [
      ...block(17, 'RawMotion', 0),
      ...block(15, 'RawButtonPress', 1),
      ...block(16, 'RawButtonRelease', 1),
      ...block(15, 'RawButtonPress', 4),
      ...block(15, 'RawButtonPress', 2),
      ...block(15, 'RawButtonPress', 3),
      ...block(16, 'RawButtonRelease', 3),
    ]) feed(line)
    assert.deepEqual(clicks, ['down:1', 'up:1', 'down:2', 'up:2'])
  })
})
