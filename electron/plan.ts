import type { PipPosition, PipShape } from '../shared/types'

export type EncoderKind = 'libx264' | 'nvenc' | 'qsv' | 'amf'

export interface VideoSource {
  type: 'ddagrab' | 'gdigrab' | 'gdigrab-window' | 'x11grab' | 'dshow' | 'v4l2' | 'lavfi'
  /** Physical pixels, relative to the chosen output for ddagrab, absolute for gdigrab/x11grab. */
  offsetX?: number
  offsetY?: number
  width?: number
  height?: number
  outputIndex?: number
  drawMouse?: boolean
  title?: string
  display?: string
  device?: string
  spec?: string
}

export interface PipSource {
  type: 'dshow' | 'v4l2' | 'lavfi'
  device?: string
  spec?: string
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
      system: { kind: 'dshow' | 'pulse'; device: string; volume: number } | null
      mic: { kind: 'dshow' | 'pulse'; device: string; volume: number } | null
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
}

export function even(n: number): number {
  const v = Math.max(2, Math.floor(n))
  return v - (v % 2)
}

export function volumeUnit(percent: number): string {
  const v = Math.min(100, Math.max(0, percent)) / 100
  return v.toFixed(2)
}

function overlayExpr(position: PipPosition, margin: number): string {
  const m = String(margin)
  switch (position) {
    case 'tl':
      return `${m}:${m}`
    case 'tr':
      return `main_w-overlay_w-${m}:${m}`
    case 'bl':
      return `${m}:main_h-overlay_h-${m}`
    case 'br':
      return `main_w-overlay_w-${m}:main_h-overlay_h-${m}`
  }
}

function circleFilter(size: number): string {
  const s = even(size)
  // Commas inside geq expressions are escaped so the filtergraph parser keeps them.
  return [
    `scale=${s}:${s}:force_original_aspect_ratio=increase`,
    `crop=${s}:${s}`,
    'format=rgba',
    "geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='if(lte((X-W/2)*(X-W/2)+(Y-H/2)*(Y-H/2)\\,(W/2-1)*(W/2-1))\\,255\\,0)'",
  ].join(',')
}

function squareFilter(size: number): string {
  const s = even(size)
  return `scale=${s}:${s}:force_original_aspect_ratio=increase,crop=${s}:${s},format=yuv420p`
}

function audioChain(inputLabel: string, volume: number, outLabel: string, pan?: string): string {
  const head = pan ? `${inputLabel}${pan},` : `${inputLabel}`
  return `${head}volume=${volumeUnit(volume)},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1[${outLabel}]`
}

function encoderArgs(kind: EncoderKind, fps: number): string[] {
  const color = ['-color_range', 'pc', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']
  const gop = ['-g', String(fps), '-keyint_min', String(fps), '-fps_mode', 'cfr']
  if (kind === 'nvenc') {
    return [
      '-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'ull', '-rc', 'vbr', '-cq', '16', '-b:v', '0',
      '-profile:v', 'high', '-pix_fmt', 'yuv420p', ...color, ...gop,
    ]
  }
  if (kind === 'qsv') {
    return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '16', '-pix_fmt', 'yuv420p', ...color, ...gop]
  }
  if (kind === 'amf') {
    return [
      '-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '16', '-qp_p', '16',
      '-pix_fmt', 'yuv420p', ...color, ...gop,
    ]
  }
  return [
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '14', '-bf', '0',
    '-profile:v', 'high', '-pix_fmt', 'yuv420p', ...color,
    '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=on',
    ...gop,
  ]
}

function x11Url(display: string, x: number, y: number): string {
  const base = display.includes('.') ? display : `${display}.0`
  return `${base}+${x},${y}`
}

export function buildRecordArgs(req: RecordRequest): string[] {
  const args: string[] = ['-hide_banner', '-y', '-loglevel', 'info']
  const chains: string[] = []
  let index = 0

  const addInput = (opts: string[], url: string): number => {
    args.push(...opts, '-i', url)
    const current = index
    index += 1
    return current
  }

  const video = req.video
  if (video.type === 'ddagrab') {
    const w = even(video.width ?? 1920)
    const h = even(video.height ?? 1080)
    chains.push(
      [
        `ddagrab=output_idx=${video.outputIndex ?? 0}`,
        `framerate=${req.fps}`,
        `draw_mouse=${video.drawMouse === false ? 0 : 1}`,
        `offset_x=${video.offsetX ?? 0}`,
        `offset_y=${video.offsetY ?? 0}`,
        `video_size=${w}x${h}`,
        'output_fmt=bgra',
        'hwdownload',
        'format=bgra',
        'scale=in_range=full:out_range=full:flags=fast_bilinear',
        'format=yuv420p[base]',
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
      `[${i}:v]scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=yuv420p[base]`,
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
      `[${i}:v]scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=yuv420p[base]`,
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
      `[${i}:v]scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=yuv420p[base]`,
    )
  } else if (video.type === 'dshow' || video.type === 'v4l2') {
    const i =
      video.type === 'dshow'
        ? addInput(
            ['-thread_queue_size', '1024', '-f', 'dshow', '-framerate', String(req.fps)],
            `video=${video.device ?? ''}`,
          )
        : addInput(
            ['-thread_queue_size', '1024', '-f', 'v4l2', '-framerate', String(req.fps)],
            video.device ?? '/dev/video0',
          )
    chains.push(
      `[${i}:v]scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=yuv420p[base]`,
    )
  } else {
    const i = addInput(['-thread_queue_size', '512', '-f', 'lavfi'], video.spec || `testsrc2=size=1280x720:rate=${req.fps}`)
    chains.push(
      `[${i}:v]scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=full:out_range=full:flags=fast_bilinear,format=yuv420p[base]`,
    )
  }

  let pipIndex: number | null = null
  if (req.pip) {
    const pip = req.pip
    if (pip.type === 'dshow') pipIndex = addInput(['-thread_queue_size', '512', '-f', 'dshow', '-framerate', String(Math.min(req.fps, 30))], `video=${pip.device ?? ''}`)
    else if (pip.type === 'v4l2') pipIndex = addInput(['-thread_queue_size', '512', '-f', 'v4l2', '-framerate', String(Math.min(req.fps, 30))], pip.device ?? '/dev/video0')
    else pipIndex = addInput(['-f', 'lavfi'], pip.spec || 'color=c=black:s=320x240:r=30')
    chains.push(`[${pipIndex}:v]${pip.shape === 'circle' ? circleFilter(pip.sizePx) : squareFilter(pip.sizePx)}[pip]`)
    chains.push(
      `[base][pip]overlay=${overlayExpr(pip.position, pip.marginPx)}:format=auto,format=yuv420p,fps=${req.fps}[vout]`,
    )
  } else {
    chains.push(`[base]fps=${req.fps},format=yuv420p[vout]`)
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
    const addDevice = (kind: 'dshow' | 'pulse' | 'lavfi', spec: string): number => {
      if (kind === 'dshow') return addInput(['-thread_queue_size', '1024', '-f', 'dshow', '-sample_rate', '48000'], `audio=${spec}`)
      if (kind === 'pulse') return addInput(['-thread_queue_size', '1024', '-f', 'pulse'], spec)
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
  args.push(...encoderArgs(req.encoder, req.fps))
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

export function buildExportArgs(options: {
  input: string
  output: string
  preset: 'high' | 'source'
  hasAudio: boolean
}): string[] {
  const high = options.preset === 'high'
  const vf = high
    ? 'scale=in_range=full:out_range=tv:flags=lanczos,format=yuv420p'
    : 'scale=in_range=full:out_range=full:flags=lanczos,format=yuv420p'
  const args = [
    '-hide_banner', '-y', '-loglevel', 'info', '-progress', 'pipe:1', '-nostats',
    '-i', options.input,
    '-map', '0:v:0',
  ]
  if (options.hasAudio) args.push('-map', '0:a')
  args.push(
    '-vf', vf,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', high ? '18' : '6', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-color_range', high ? 'tv' : 'pc',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-x264-params', high
      ? 'colorprim=bt709:transfer=bt709:colormatrix=bt709'
      : 'colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=on',
  )
  if (options.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000')
  args.push('-movflags', '+faststart', options.output)
  return args
}

export function buildConcatArgs(listFile: string, output: string): string[] {
  return ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', output]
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
