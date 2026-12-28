import { SHORTS_SIZE, shortsCrop, type DenoiseLevel, type PipPosition, type PipShape, type ShortsOptions } from '../shared/types'

/** H.264 hardware encoders top out at 4096 px per side; the hevc_* kinds cover wider screens. */
export type EncoderKind = 'libx264' | 'nvenc' | 'qsv' | 'amf' | 'hevc_nvenc' | 'hevc_qsv' | 'hevc_amf' | 'videotoolbox'

/** One capture mode a DirectShow camera advertises (from `-list_options true`). */
export interface CameraMode {
  width: number
  height: number
  /** Highest frame rate of this mode, exactly as the driver reports it (e.g. "30" or "29.97"). */
  fps: string
  vcodec?: string
  pixelFormat?: string
}

export interface VideoSource {
  type: 'ddagrab' | 'gdigrab' | 'gdigrab-window' | 'x11grab' | 'avfoundation' | 'dshow' | 'v4l2' | 'lavfi'
  /** Physical pixels, relative to the chosen output for ddagrab, absolute for gdigrab/x11grab. */
  offsetX?: number
  offsetY?: number
  width?: number
  height?: number
  outputIndex?: number
  /** Explicit DXGI / D3D11VA adapter index for dual-GPU laptops using ddagrab. */
  adapterIndex?: number
  drawMouse?: boolean
  title?: string
  display?: string
  device?: string
  spec?: string
  /** Camera capture mode for dshow sources; null lets the driver pick its default. */
  mode?: CameraMode | null
  /** avfoundation desktop capture (true) versus a camera device (false / omitted for other backends). */
  screen?: boolean
}

export interface PipSource {
  /** 'cutout' reads RGBA frames of the person alone (no background) from `pipe`. */
  type: 'dshow' | 'v4l2' | 'avfoundation' | 'lavfi' | 'cutout'
  pipe?: { path: string; size: number; fps: number }
  device?: string
  spec?: string
  mode?: CameraMode | null
  shape: PipShape
  position: PipPosition
  sizePx: number
  marginPx: number
}

export type AudioRequest =
  | { type: 'none' }
  | {
      type: 'pcm'
      channels: 2 | 4
      pipe: { kind: 'fd'; fd: number } | { kind: 'named'; path: string }
      system: { volume: number } | null
      mic: { volume: number } | null
    }
  | {
      type: 'devices'
      system: { kind: 'dshow' | 'pulse' | 'avfoundation'; device: string; volume: number } | null
      mic: { kind: 'dshow' | 'pulse' | 'avfoundation'; device: string; volume: number } | null
    }
  | {
      type: 'lavfi-pair'
      system: { spec: string; volume: number } | null
      mic: { spec: string; volume: number } | null
    }

export interface RecordRequest {
  fps: number
  video: VideoSource
  pip?: PipSource | null
  audio: AudioRequest
  encoder: EncoderKind
  output: string
  fragment: boolean
  /** Keep full chroma (yuv444p) so small coloured text stays sharp. */
  chroma444?: boolean
}

/** Frame rate requested from a camera: its own maximum, or less if the recording wants less. */
export function cameraRate(mode: CameraMode, want: number): string {
  return Number(mode.fps) <= want + 0.5 ? mode.fps : String(want)
}

function dshowCameraOptions(fps: number, mode: CameraMode | null | undefined, queue: string): string[] {
  // A larger real-time buffer stops dshow from dropping frames at 1080p and above.
  const opts = ['-thread_queue_size', queue, '-rtbufsize', '256M', '-f', 'dshow']
  if (!mode) return [...opts, '-framerate', String(fps)]
  opts.push('-video_size', `${mode.width}x${mode.height}`, '-framerate', cameraRate(mode, fps))
  if (mode.vcodec) opts.push('-vcodec', mode.vcodec)
  else if (mode.pixelFormat) opts.push('-pixel_format', mode.pixelFormat)
  return opts
}

/** Rounds a size down to an even number of at least 2 (4:2:0 needs even dimensions). Not for coordinates. */
export function even(n: number): number {
  const v = Math.max(2, Math.floor(n))
  return v - (v % 2)
}

type Rect = { x: number; y: number; width: number; height: number }

/**
 * The capture rectangle in physical pixels, clamped to its display. Offsets stay exact
 * (gdigrab and ddagrab take any coordinate, and a display usually starts at 0); only the
 * size is rounded down to even, so the area can never extend past the screen edge.
 */
export function captureRect(display: Rect, area: Rect): {
  absoluteX: number
  absoluteY: number
  relativeX: number
  relativeY: number
  width: number
  height: number
} {
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
  const displayRight = display.x + display.width
  const displayBottom = display.y + display.height
  const left = clamp(Math.round(area.x), display.x, displayRight - 2)
  const top = clamp(Math.round(area.y), display.y, displayBottom - 2)
  const right = clamp(Math.round(area.x + area.width), left + 2, displayRight)
  const bottom = clamp(Math.round(area.y + area.height), top + 2, displayBottom)
  return {
    absoluteX: left,
    absoluteY: top,
    relativeX: left - display.x,
    relativeY: top - display.y,
    width: even(right - left),
    height: even(bottom - top),
  }
}

export function volumeUnit(percent: number): string {
  const v = Math.min(100, Math.max(0, percent)) / 100
  return v.toFixed(2)
}

function overlayExpr(pip: PipSource): string {
  const m = String(pip.marginPx)
  // Without a background the body would end in mid-air, so a cutout stands on the bottom edge.
  const bottom = pip.type === 'cutout' ? 0 : pip.marginPx
  switch (pip.position) {
    case 'tl':
      return `${m}:${m}`
    case 'tr':
      return `main_w-overlay_w-${m}:${m}`
    case 'bl':
      return `${m}:main_h-overlay_h-${bottom}`
    case 'br':
      return `main_w-overlay_w-${m}:main_h-overlay_h-${bottom}`
  }
}

function pipChains(pipIndex: number, pip: PipSource, pix: 'yuv420p' | 'yuv444p'): string[] {
  const s = even(pip.sizePx)
  if (pip.type === 'cutout') {
    return [`[${pipIndex}:v]setpts=PTS-STARTPTS,scale=${s}:${s}:in_range=full:out_range=full,format=${pix === 'yuv444p' ? 'yuva444p' : 'yuva420p'}[pip]`]
  }
  if (pip.shape === 'circle') {
    // Generate the circular alpha mask once and loop it instead of running geq per frame.
    return [
      `[${pipIndex}:v]setpts=PTS-STARTPTS,scale=${s}:${s}:force_original_aspect_ratio=increase,crop=${s}:${s},format=rgba[pipraw]`,
      `color=c=black:s=${s}x${s}:r=1,trim=end_frame=1,format=gray,geq=lum='if(lte((X-W/2)*(X-W/2)+(Y-H/2)*(Y-H/2)\\,(W/2-1)*(W/2-1))\\,255\\,0)',loop=-1:size=1:start=0[pipmask]`,
      '[pipraw][pipmask]alphamerge=shortest=1[pip]',
    ]
  }
  return [`[${pipIndex}:v]setpts=PTS-STARTPTS,scale=${s}:${s}:force_original_aspect_ratio=increase,crop=${s}:${s},format=${pix}[pip]`]
}

function audioChain(inputLabel: string, volume: number, outLabel: string, pan?: string): string {
  const head = pan ? `${inputLabel}${pan},` : `${inputLabel}`
  return `${head}volume=${volumeUnit(volume)},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1[${outLabel}]`
}

export function isHevc(kind: EncoderKind): boolean {
  return kind.startsWith('hevc_')
}

function encoderArgs(kind: EncoderKind, fps: number, chroma444: boolean): string[] {
  const pix = chroma444 ? 'yuv444p' : 'yuv420p'
  const color = ['-color_range', 'pc', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']
  const gop = ['-g', String(fps), '-keyint_min', String(fps), '-fps_mode', 'cfr']
  // hvc1 is the HEVC sample entry players (QuickTime, browsers) expect in MP4.
  const hvc1 = ['-tag:v', 'hvc1']
  const nvencCommon = ['-preset', 'p1', '-tune', 'ull', '-rc', 'vbr', '-cq', '16', '-b:v', '0']
  switch (kind) {
    case 'nvenc':
      return ['-c:v', 'h264_nvenc', ...nvencCommon, '-profile:v', chroma444 ? 'high444p' : 'high', '-pix_fmt', pix, ...color, ...gop]
    case 'hevc_nvenc':
      return ['-c:v', 'hevc_nvenc', ...nvencCommon, '-profile:v', chroma444 ? 'rext' : 'main', '-pix_fmt', pix, ...hvc1, ...color, ...gop]
    case 'qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '16', '-pix_fmt', 'yuv420p', ...color, ...gop]
    case 'hevc_qsv':
      return ['-c:v', 'hevc_qsv', '-preset', 'veryfast', '-global_quality', '16', '-pix_fmt', 'yuv420p', ...hvc1, ...color, ...gop]
    case 'amf':
    case 'hevc_amf':
      return [
        '-c:v', kind === 'amf' ? 'h264_amf' : 'hevc_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '16', '-qp_p', '16',
        '-pix_fmt', 'yuv420p', ...(kind === 'hevc_amf' ? hvc1 : []), ...color, ...gop,
      ]
    case 'videotoolbox':
      // Constant-quality VideoToolbox; yuv420p is the format every Mac encoder accepts.
      return [
        '-c:v', 'h264_videotoolbox', '-realtime', '1', '-q:v', '60', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
        ...color, ...gop,
      ]
    default:
      return [
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '14', '-bf', '0',
        '-profile:v', chroma444 ? 'high444' : 'high', '-pix_fmt', pix, ...color,
        '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=on',
        ...gop,
      ]
  }
}

function x11Url(display: string, x: number, y: number): string {
  const base = display.includes('.') ? display : `${display}.0`
  return `${base}+${x},${y}`
}

export function buildRecordArgs(req: RecordRequest): string[] {
  const args: string[] = ['-hide_banner', '-y', '-loglevel', 'info']
  if (req.video.type === 'ddagrab' && req.video.adapterIndex !== undefined) {
    args.push('-init_hw_device', `d3d11va=dda:${req.video.adapterIndex}`, '-filter_hw_device', 'dda')
  }
  const chains: string[] = []
  let index = 0
  const pix = req.chroma444 ? 'yuv444p' : 'yuv420p'

  const addInput = (opts: string[], url: string): number => {
    args.push(...opts, '-i', url)
    const current = index
    index += 1
    return current
  }

  // Open slow camera inputs before fast desktop/pipe inputs so every source starts together.
  let pipIndex: number | null = null
  if (req.pip) {
    const pip = req.pip
    if (pip.type === 'dshow') pipIndex = addInput(dshowCameraOptions(Math.min(req.fps, 30), pip.mode, '512'), `video=${pip.device ?? ''}`)
    else if (pip.type === 'v4l2') pipIndex = addInput(['-thread_queue_size', '512', '-f', 'v4l2', '-framerate', String(Math.min(req.fps, 30))], pip.device ?? '/dev/video0')
    else if (pip.type === 'avfoundation') pipIndex = addInput(['-thread_queue_size', '512', '-f', 'avfoundation', '-framerate', String(Math.min(req.fps, 30))], `${pip.device ?? '0'}:`)
    else if (pip.type === 'cutout') {
      if (!pip.pipe) throw new Error('cutout pip needs a pipe')
      const { path, size, fps } = pip.pipe
      pipIndex = addInput(
        [
          '-probesize', '32', '-analyzeduration', '0', '-thread_queue_size', '8', '-use_wallclock_as_timestamps', '1',
          '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${size}x${size}`, '-framerate', String(fps),
        ],
        path,
      )
    } else pipIndex = addInput(['-f', 'lavfi'], pip.spec || 'color=c=black:s=320x240:r=30')
  }

  const video = req.video
  if (video.type === 'ddagrab') {
    const w = even(video.width ?? 1920)
    const h = even(video.height ?? 1080)
    const dda = [
      `output_idx=${video.outputIndex ?? 0}`,
      `framerate=${req.fps}`,
      `draw_mouse=${video.drawMouse === false ? 0 : 1}`,
      `offset_x=${video.offsetX ?? 0}`,
      `offset_y=${video.offsetY ?? 0}`,
      `video_size=${w}x${h}`,
      'output_fmt=bgra',
    ].join(':')
    chains.push(
      [
        `ddagrab=${dda}`,
        'hwdownload',
        'format=bgra',
        'setpts=PTS-STARTPTS',
        'scale=in_range=full:out_range=full:flags=fast_bilinear',
        `format=${pix}[base]`,
      ].join(','),
    )
  } else if (video.type === 'gdigrab') {
    const w = even(video.width ?? 1920)
    const h = even(video.height ?? 1080)
    const i = addInput(
      [
        '-thread_queue_size', '1024',
        '-f', 'gdigrab',
        '-framerate', String(req.fps),
        '-draw_mouse', video.drawMouse === false ? '0' : '1',
        '-offset_x', String(video.offsetX ?? 0),
        '-offset_y', String(video.offsetY ?? 0),
        '-video_size', `${w}x${h}`,
      ],
      'desktop',
    )
    chains.push(
      `[${i}:v]setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=${pix}[base]`,
    )
  } else if (video.type === 'gdigrab-window') {
    const i = addInput(
      [
        '-thread_queue_size', '1024',
        '-f', 'gdigrab',
        '-framerate', String(req.fps),
        '-draw_mouse', video.drawMouse === false ? '0' : '1',
      ],
      `title=${video.title ?? ''}`,
    )
    chains.push(
      `[${i}:v]setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=${pix}[base]`,
    )
  } else if (video.type === 'x11grab') {
    const w = even(video.width ?? 1920)
    const h = even(video.height ?? 1080)
    const i = addInput(
      [
        '-thread_queue_size', '1024',
        '-f', 'x11grab',
        '-framerate', String(req.fps),
        '-draw_mouse', video.drawMouse === false ? '0' : '1',
        '-video_size', `${w}x${h}`,
      ],
      x11Url(video.display || ':0', video.offsetX ?? 0, video.offsetY ?? 0),
    )
    chains.push(
      `[${i}:v]setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=${pix}[base]`,
    )
  } else if (video.type === 'avfoundation') {
    const w = even(video.width ?? 1920)
    const h = even(video.height ?? 1080)
    const screen = video.screen !== false
    const i = addInput(
      [
        '-thread_queue_size', '1024',
        '-f', 'avfoundation',
        '-framerate', String(req.fps),
        ...(screen ? ['-capture_cursor', video.drawMouse === false ? '0' : '1'] : []),
      ],
      `${video.device ?? (screen ? '1' : '0')}:`,
    )
    // avfoundation always grabs the whole display; region / HiDPI crops happen in the filter graph
    // using physical pixels (Electron DIP × scaleFactor).
    const crop = screen
      ? `,crop=${w}:${h}:${Math.max(0, video.offsetX ?? 0)}:${Math.max(0, video.offsetY ?? 0)}`
      : ''
    chains.push(
      `[${i}:v]setpts=PTS-STARTPTS${crop},scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=${pix}[base]`,
    )
  } else if (video.type === 'dshow' || video.type === 'v4l2') {
    const i =
      video.type === 'dshow'
        ? addInput(
            dshowCameraOptions(req.fps, video.mode, '1024'),
            `video=${video.device ?? ''}`,
          )
        : addInput(
            ['-thread_queue_size', '1024', '-f', 'v4l2', '-framerate', String(req.fps)],
            video.device ?? '/dev/video0',
          )
    chains.push(
      `[${i}:v]setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=${pix}[base]`,
    )
  } else {
    const i = addInput(['-thread_queue_size', '512', '-f', 'lavfi'], video.spec || `testsrc2=size=1280x720:rate=${req.fps}`)
    chains.push(
      `[${i}:v]setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=${pix}[base]`,
    )
  }

  if (req.pip && pipIndex !== null) {
    chains.push(...pipChains(pipIndex, req.pip, pix))
    chains.push(
      `[base][pip]overlay=${overlayExpr(req.pip)}:format=${req.chroma444 ? 'yuv444' : 'yuv420'},format=${pix},fps=${req.fps}[vout]`,
    )
  } else {
    chains.push(`[base]fps=${req.fps},format=${pix}[vout]`)
  }

  const audioMaps: { label: string; title: string }[] = []
  const audio = req.audio
  if (audio.type === 'pcm') {
    const url = audio.pipe.kind === 'fd' ? `pipe:${audio.pipe.fd}` : audio.pipe.path
    const i = addInput(
      ['-probesize', '32', '-analyzeduration', '0', '-thread_queue_size', '1024', '-f', 's16le', '-ar', '48000', '-ac', String(audio.channels)],
      url,
    )
    if (audio.channels === 4 && audio.system && audio.mic) {
      chains.push(audioChain(`[${i}:a]`, audio.system.volume, 'a0', 'pan=stereo|c0=c0|c1=c1'))
      chains.push(audioChain(`[${i}:a]`, audio.mic.volume, 'a1', 'pan=stereo|c0=c2|c1=c3'))
      audioMaps.push({ label: '[a0]', title: '系统声音' }, { label: '[a1]', title: '麦克风' })
    } else if (audio.system) {
      chains.push(audioChain(`[${i}:a]`, audio.system.volume, 'a0'))
      audioMaps.push({ label: '[a0]', title: '系统声音' })
    } else if (audio.mic) {
      chains.push(audioChain(`[${i}:a]`, audio.mic.volume, 'a0'))
      audioMaps.push({ label: '[a0]', title: '麦克风' })
    }
  } else if (audio.type === 'devices' || audio.type === 'lavfi-pair') {
    const addDevice = (kind: 'dshow' | 'pulse' | 'avfoundation' | 'lavfi', spec: string): number => {
      if (kind === 'dshow') return addInput(['-thread_queue_size', '1024', '-f', 'dshow', '-audio_buffer_size', '50', '-sample_rate', '48000'], `audio=${spec}`)
      if (kind === 'pulse') return addInput(['-thread_queue_size', '1024', '-f', 'pulse'], spec)
      if (kind === 'avfoundation') return addInput(['-thread_queue_size', '1024', '-f', 'avfoundation'], `:${spec}`)
      return addInput(['-f', 'lavfi'], spec)
    }
    if (audio.type === 'devices') {
      if (audio.system) {
        const i = addDevice(audio.system.kind, audio.system.device)
        chains.push(audioChain(`[${i}:a]`, audio.system.volume, 'a0'))
        audioMaps.push({ label: '[a0]', title: '系统声音' })
      }
      if (audio.mic) {
        const i = addDevice(audio.mic.kind, audio.mic.device)
        const label = audio.system ? 'a1' : 'a0'
        chains.push(audioChain(`[${i}:a]`, audio.mic.volume, label))
        audioMaps.push({ label: `[${label}]`, title: '麦克风' })
      }
    } else {
      if (audio.system) {
        const i = addDevice('lavfi', audio.system.spec)
        chains.push(audioChain(`[${i}:a]`, audio.system.volume, 'a0'))
        audioMaps.push({ label: '[a0]', title: '系统声音' })
      }
      if (audio.mic) {
        const i = addDevice('lavfi', audio.mic.spec)
        const label = audio.system ? 'a1' : 'a0'
        chains.push(audioChain(`[${i}:a]`, audio.mic.volume, label))
        audioMaps.push({ label: `[${label}]`, title: '麦克风' })
      }
    }
  }

  args.push('-filter_complex', chains.join(';'))
  args.push('-map', '[vout]')
  for (const track of audioMaps) args.push('-map', track.label)
  args.push(...encoderArgs(req.encoder, req.fps, Boolean(req.chroma444)))
  if (audioMaps.length) {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000')
    audioMaps.forEach((track, i) => {
      args.push(`-metadata:s:a:${i}`, `title=${track.title}`)
    })
  }
  args.push('-fflags', '+genpts', '-max_muxing_queue_size', '1024')
  if (req.fragment) {
    args.push('-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000')
  } else {
    args.push('-movflags', '+faststart')
  }
  args.push(req.output)
  return args
}

/** Used when the noise floor could not be measured; typical of a quiet room. */
export const DEFAULT_NOISE_FLOOR_DB = -50

/**
 * Microphone noise reduction, tuned to the recording's own noise floor (measured with
 * `buildNoiseFloorArgs`): a high-pass for fan and desk rumble, FFT denoising (afftdn) whose
 * noise-floor setting follows the measurement, and for "strong" a non-local-means pass (anlmdn)
 * sized to the noise amplitude. A fixed noise-floor setting only works at one noise level; with the
 * measured one, on speech-band tone + pink noise the noise drops by about
 *   quiet room (-60 dB): 8 / 8.5 / 26 dB     loud fan (-40 dB): 13 / 19 / 28 dB
 * for light / standard / strong, while speech level moves well under 1 dB.
 */
export function denoiseFilter(level: DenoiseLevel, noiseFloorDb: number = DEFAULT_NOISE_FLOOR_DB): string | null {
  if (level === 'off') return null
  const floor = Number.isFinite(noiseFloorDb) ? noiseFloorDb : DEFAULT_NOISE_FLOOR_DB
  // afftdn's noise floor sits 3 dB above the measured minimum (within its accepted -80…-20 dB). Larger margins
  // remove more noise in loud rooms but measurably attenuate speech that is only slightly louder than the noise.
  const nf = Math.round(Math.min(-20, Math.max(-80, floor + 3)))
  switch (level) {
    case 'light':
      return `highpass=f=80,afftdn=nr=12:nf=${nf}:tn=1`
    case 'standard':
      return `highpass=f=80,afftdn=nr=24:nf=${nf}:tn=1`
    case 'strong': {
      // anlmdn's strength is the noise amplitude (linear), derived from the measured floor.
      const strength = Math.min(0.1, Math.max(0.00001, 10 ** (floor / 20)))
      return `highpass=f=90,afftdn=nr=24:nf=${nf}:tn=1,anlmdn=s=${strength.toFixed(5)}`
    }
  }
}

/** Measures the mic track's noise floor (quietest stretch) over its first minutes. */
export function buildNoiseFloorArgs(input: string, micIndex: number, maxSeconds = 600): string[] {
  return [
    '-hide_banner', '-nostdin', '-t', String(maxSeconds), '-i', input, '-map', `0:a:${micIndex}`,
    '-af', 'astats=measure_perchannel=none:measure_overall=Noise_floor', '-f', 'null', '-',
  ]
}

export function parseNoiseFloor(stderr: string): number | null {
  const match = /Noise floor dB:\s*(-?[\d.]+|-?inf)/i.exec(stderr)
  if (!match) return null
  const value = Number(match[1])
  // Digital silence reports -inf; treat it as "no measurable noise".
  return Number.isFinite(value) ? value : -90
}

/**
 * Index of the microphone among the master's audio streams: the mic follows the system track
 * when both were recorded. Null when there is no mic track.
 */
export function micStreamIndex(hasSystemAudio: boolean, hasMicAudio: boolean): number | null {
  if (!hasMicAudio) return null
  return hasSystemAudio ? 1 : 0
}

/** A short WAV of the mic track starting at `start`, optionally denoised, for A/B listening. */
export function buildDenoisePreviewArgs(options: {
  input: string
  output: string
  micIndex: number
  start: number
  seconds: number
  level: DenoiseLevel
  noiseFloorDb?: number
}): string[] {
  const args = [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-ss', Math.max(0, options.start).toFixed(2), '-i', options.input,
    '-map', `0:a:${options.micIndex}`, '-t', String(options.seconds),
  ]
  const filter = denoiseFilter(options.level, options.noiseFloorDb)
  if (filter) args.push('-af', filter)
  args.push('-c:a', 'pcm_s16le', '-ar', '48000', options.output)
  return args
}

/** One WAV per master audio stream; `filter` (e.g. mic denoising) applies to that file only. */
export interface TrackOutput {
  streamIndex: number
  output: string
  filter?: string | null
}

/**
 * Writes each of the master's audio tracks to its own WAV in a single ffmpeg pass, for editing
 * system audio and microphone separately. 24-bit / 48 kHz keeps headroom for a filtered mic track;
 * `-rf64 auto` switches to RF64 for files past the 4 GB WAV limit (about 4 hours of stereo).
 */
export function buildTrackExportArgs(input: string, tracks: TrackOutput[]): string[] {
  if (!tracks.length) throw new Error('No audio tracks to export')
  const args = ['-hide_banner', '-y', '-loglevel', 'info', '-progress', 'pipe:1', '-nostats', '-i', input]
  for (const track of tracks) {
    args.push('-map', `0:a:${track.streamIndex}`)
    if (track.filter) args.push('-af', track.filter)
    args.push('-c:a', 'pcm_s24le', '-ar', '48000', '-f', 'wav', '-rf64', 'auto', track.output)
  }
  return args
}

/** YouTube's recommended thumbnail size. */
export const THUMBNAIL_SIZE = { width: 1280, height: 720 }

/**
 * Video filter for a 1280×720 RGB thumbnail. The master is full-range BT.709; that is stated
 * explicitly so the RGB conversion does not wash out or crush the colours. A 16:9 master is scaled
 * straight to size; any other shape is kept whole and centred over a blurred, darkened fill,
 * so nothing is cropped or stretched.
 */
export function thumbnailFilter(width: number, height: number): string {
  const { width: W, height: H } = THUMBNAIL_SIZE
  const toRgb = 'in_range=full:in_color_matrix=bt709'
  if (width > 0 && height > 0 && Math.abs(width / height - W / H) < 0.01) {
    return `scale=${W}:${H}:${toRgb}:flags=lanczos,format=rgb24`
  }
  return [
    `scale=${toRgb}:flags=bilinear,format=gbrp,split[bgsrc][fgsrc]`,
    // Blurred at quarter size and scaled back up, as for the Shorts fill.
    `[bgsrc]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase:flags=bilinear,crop=${W / 4}:${H / 4},boxblur=luma_radius=10:luma_power=2,scale=${W}:${H}:flags=bilinear,lutrgb=r=val*0.88:g=val*0.88:b=val*0.88[bg]`,
    `[fgsrc]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos[fg]`,
    '[bg][fg]overlay=(W-w)/2:(H-h)/2,format=rgb24',
  ].join(';')
}

/**
 * Seek timestamps are written with millisecond precision. Floor instead of rounding so a
 * time like 2.9666… (the last frame of a 3 s / 30 fps clip) cannot become 2.967 and land
 * past the last frame. FFmpeg then exits 0 without writing a PNG.
 */
export function formatThumbnailSeek(time: number): string {
  const seconds = Number.isFinite(time) ? Math.max(0, time) : 0
  // The epsilon absorbs binary rounding such as 1.001 * 1000 === 1000.999999.
  return (Math.floor(seconds * 1000 + 1e-6) / 1000).toFixed(3)
}

/**
 * Clamp a cover-image request onto a real frame. The container duration is usually one
 * frame past the last timestamp, so requests at or beyond the end stay one frame inside.
 * The result is floored to milliseconds to match `formatThumbnailSeek`.
 */
export function clampThumbnailTime(time: number, durationSec: number, fps: number): number {
  const duration = Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30
  const requested = Number.isFinite(time) ? Math.max(0, time) : 0
  const lastFrame = Math.max(0, duration - 1 / Math.max(1, rate))
  return Number(formatThumbnailSeek(Math.min(requested, lastFrame)))
}

/** One frame of the master at `time` (seconds) as a 1280×720 PNG. */
export function buildThumbnailArgs(options: { input: string; output: string; time: number; width: number; height: number }): string[] {
  return [
    '-hide_banner', '-y', '-loglevel', 'error',
    // Input seeking is frame-accurate when transcoding: it decodes from the previous keyframe.
    '-ss', formatThumbnailSeek(options.time), '-i', options.input,
    '-map', '0:v:0', '-frames:v', '1', '-vf', thumbnailFilter(options.width, options.height),
    '-update', '1', '-c:v', 'png', options.output,
  ]
}

/** "01-23" for 83 s, "1-02-03" past an hour; no ":" since Windows forbids it in file names. */
export function fileTimeLabel(time: number): string {
  const total = Math.max(0, Math.floor(time))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${h ? `${h}-` : ''}${pad(m)}-${pad(s)}`
}

/** "-封面-01-23" for a cover taken at 83 s. */
export function thumbnailSuffix(time: number): string {
  return `-封面-${fileTimeLabel(time)}`
}

/**
 * Frames of a GIF before colour reduction: the optional auto zoom (at the master's size), the GIF
 * frame rate, then the GIF size. The master is full-range BT.709, stated explicitly so the RGB
 * conversion keeps blacks black and whites white.
 */
function gifFrames(options: { width: number; fps: number; zoom?: { commandsFile: string; width: number; height: number } | null }): string {
  const parts = options.zoom ? [zoomFilter(options.zoom)] : []
  parts.push(`fps=${options.fps}`, `scale=${options.width}:-2:in_range=full:in_color_matrix=bt709:flags=lanczos`, 'format=rgb24')
  return parts.join(',')
}

/**
 * A GIF in two passes: the first builds a 256-colour palette from the clip, the second maps the
 * frames onto it. One pass (split + palettegen + paletteuse) would hold every frame in memory until
 * the palette is ready, over a gigabyte for a long clip. Ordered (bayer) dithering keeps flat screen
 * colours clean and compresses well; diff_mode=rectangle redraws only the part that changed.
 */
export function buildGifArgs(options: {
  input: string
  output: string
  palette: string
  start: number
  end: number
  width: number
  fps: number
  /** Zoom commands timed from the clip's start (see sliceZoomTrack). */
  zoom?: { commandsFile: string; width: number; height: number } | null
}): { palette: string[]; gif: string[] } {
  const clip = ['-ss', Math.max(0, options.start).toFixed(3), '-t', Math.max(0.05, options.end - options.start).toFixed(3), '-i', options.input]
  const head = ['-hide_banner', '-y', '-loglevel', 'info', '-progress', 'pipe:1', '-nostats']
  const frames = gifFrames(options)
  return {
    palette: [...head, ...clip, '-map', '0:v:0', '-vf', `${frames},palettegen=stats_mode=full`, '-update', '1', '-frames:v', '1', options.palette],
    gif: [
      ...head, ...clip, '-i', options.palette,
      '-filter_complex', `[0:v:0]${frames}[frames];[frames][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
      '-an', '-loop', '0', options.output,
    ],
  }
}

/** YouTube plays back at most 60 fps, so higher-rate masters are resampled for that preset. */
export const YOUTUBE_MAX_FPS = 60

function exportEncoderArgs(encoder: EncoderKind, high: boolean, keep444: boolean): string[] {
  const pix = keep444 ? 'yuv444p' : 'yuv420p'
  const color = ['-color_range', high ? 'tv' : 'pc', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']
  if (encoder === 'nvenc') {
    return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', high ? '19' : '12', '-b:v', '0', '-profile:v', keep444 ? 'high444p' : 'high', '-pix_fmt', pix, ...color]
  }
  if (encoder === 'qsv' && !keep444) {
    return ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', high ? '19' : '12', '-pix_fmt', 'yuv420p', ...color]
  }
  if (encoder === 'amf' && !keep444) {
    const qp = high ? '19' : '12'
    return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', qp, '-qp_p', qp, '-pix_fmt', 'yuv420p', ...color]
  }
  return [
    '-c:v', 'libx264', '-preset', 'medium', '-crf', high ? '18' : '6', '-profile:v', keep444 ? 'high444' : 'high', '-pix_fmt', pix,
    ...color,
    '-x264-params', high
      ? 'colorprim=bt709:transfer=bt709:colormatrix=bt709'
      : 'colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=on',
  ]
}

export function buildExportArgs(options: {
  input: string
  output: string
  preset: 'high' | 'source' | 'shorts'
  hasAudio: boolean
  /** Required for 'shorts': the master's size and how to frame it. */
  shorts?: { width: number; height: number } & ShortsOptions & { follow?: { commandsFile: string; startX: number } }
  /** Frame rate of the master; the YouTube presets cap it at 60. */
  fps?: number
  /** The master is 4:4:4; the near-lossless preset keeps it, the YouTube preset converts to 4:2:0. */
  chroma444?: boolean
  /** Denoise only the microphone stream, at this output audio index. */
  micDenoise?: { streamIndex: number; level: DenoiseLevel; noiseFloorDb?: number } | null
  /** Mix system audio and microphone into a single audio track instead of keeping two streams. */
  mixAudio?: boolean
  /** Video encoder to use (defaults to software libx264). */
  encoder?: EncoderKind
  /** Auto zoom (landscape presets): a sendcmd script, relative to ffmpeg's cwd, and the master size. */
  zoom?: { commandsFile: string; width: number; height: number } | null
}): string[] {
  // Shorts is a YouTube upload too: limited range, 4:2:0, at most 60 fps.
  const high = options.preset === 'high' || options.preset === 'shorts'
  const keep444 = !high && Boolean(options.chroma444)
  const pix = keep444 ? 'yuv444p' : 'yuv420p'
  const capFps = high && (options.fps ?? 0) > YOUTUBE_MAX_FPS ? `,fps=${YOUTUBE_MAX_FPS}` : ''
  let vf: string
  if (options.preset === 'shorts') {
    if (!options.shorts) throw new Error('Shorts export needs the master size')
    vf = shortsFilter(options.shorts) + capFps
  } else {
    vf = [`scale=in_range=full:out_range=${high ? 'tv' : 'full'}:flags=fast_bilinear`, `format=${pix}`].join(',') + capFps
    if (options.zoom) vf = `${zoomFilter(options.zoom)},${vf}`
  }
  const args = [
    '-hide_banner', '-y', '-loglevel', 'info', '-progress', 'pipe:1', '-nostats',
    '-i', options.input,
    '-map', '0:v:0',
  ]
  const micFilter = options.micDenoise ? denoiseFilter(options.micDenoise.level, options.micDenoise.noiseFloorDb) : null
  if (options.hasAudio && options.mixAudio) {
    const micIdx = options.micDenoise?.streamIndex ?? 1
    const sysIdx = micIdx === 0 ? 1 : 0
    const mixChain = micFilter
      ? `[0:a:${micIdx}]${micFilter}[mic];[0:a:${sysIdx}][mic]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.98[aout]`
      : '[0:a:0][0:a:1]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.98[aout]'
    args.push('-filter_complex', mixChain, '-map', '[aout]')
  } else if (options.hasAudio) {
    args.push('-map', '0:a')
  }
  args.push('-vf', vf, ...exportEncoderArgs(options.encoder ?? 'libx264', high, keep444))
  // Per-stream filter: only the microphone is touched, the system-audio track stays as recorded.
  if (options.hasAudio && !options.mixAudio && micFilter) args.push(`-filter:a:${options.micDenoise!.streamIndex}`, micFilter)
  if (options.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000')
  args.push('-movflags', '+faststart', options.output)
  return args
}

/**
 * Auto zoom: sendcmd scales the whole frame up by the zoom factor and moves a fixed-size crop
 * window over it (see shared/zoomPath.ts). The output keeps the master's size and range; ffmpeg's
 * crop cannot change size mid-stream (it crashes), so the zoom is done by the scale in front of it.
 * Bicubic: lanczos is about 3× slower here (the scaler is rebuilt on every zoom step) for no visible gain.
 */
export function zoomFilter(zoom: { commandsFile: string; width: number; height: number }): string {
  return [
    `sendcmd=f=${zoom.commandsFile}`,
    `scale=w=${zoom.width}:h=${zoom.height}:in_range=full:out_range=full:flags=bicubic`,
    `crop=w=${zoom.width}:h=${zoom.height}:x=0:y=0`,
  ].join(',')
}

/**
 * 9:16 video filter for a Short at 1080×1920 (limited range, 4:2:0).
 * crop: a vertical slice at the chosen horizontal position, scaled up.
 * fit:  the whole frame centred, over a blurred, slightly darkened copy that fills the rest.
 */
export function shortsFilter(options: { width: number; height: number } & ShortsOptions & { follow?: { commandsFile: string; startX: number } }): string {
  const { width: W, height: H } = SHORTS_SIZE
  const range = 'in_range=full:out_range=tv'
  if (options.mode === 'follow' && options.follow) {
    // sendcmd moves the crop window along the precomputed track (file relative to ffmpeg's cwd).
    const crop = shortsCrop(options.width, options.height, 0.5)
    return `sendcmd=f=${options.follow.commandsFile},crop=${crop.width}:${crop.height}:${options.follow.startX}:${crop.y},scale=${W}:${H}:${range}:flags=lanczos,setsar=1,format=yuv420p`
  }
  if (options.mode === 'crop' || options.mode === 'follow') {
    const crop = shortsCrop(options.width, options.height, options.position)
    return `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=${W}:${H}:${range}:flags=lanczos,setsar=1,format=yuv420p`
  }
  return [
    `scale=${range}:flags=bilinear,split[bgsrc][fgsrc]`,
    // The fill is blurred at quarter size and scaled back up: it looks the same and costs a fraction.
    `[bgsrc]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase:flags=bilinear,crop=${W / 4}:${H / 4},boxblur=luma_radius=10:luma_power=2:chroma_radius=5:chroma_power=2,scale=${W}:${H}:flags=bilinear,eq=brightness=-0.06[bg]`,
    `[fgsrc]scale=${W}:-2:flags=lanczos[fg]`,
    '[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p',
  ].join(';')
}

export function buildConcatArgs(listFile: string, output: string): string[] {
  return ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-map', '0', '-c', 'copy', '-movflags', '+faststart', output]
}

export function concatList(files: string[]): string {
  return files
    .map((file) => {
      const normalized = file.replace(/\\/g, '/')
      const escaped = normalized.replace(/'/g, "'\\''")
      return `file '${escaped}'`
    })
    .join('\n')
}

export function describeResolution(width: number, height: number): string {
  if (width >= 3800 && height >= 2100) return '原生 4K'
  if (width >= 2500 && height >= 1400) return '原生 2K'
  if (width >= 1900 && height >= 1000) return '原生 1080p'
  if (width <= 0 || height <= 0) return '原生'
  return `原生 ${width}×${height}`
}

export function resolutionLine(width: number, height: number): string {
  let tag = ''
  if (width >= 3800 && height >= 2100) tag = ' (4K)'
  else if (width >= 2500 && height >= 1400) tag = ' (2K)'
  else if (width >= 1900 && height >= 1000) tag = ' (1080p)'
  return `${width} × ${height}${tag}`
}
