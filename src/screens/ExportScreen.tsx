import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DENOISE_LEVELS, GIF_DEFAULTS, SHORTS_SIZE, shortsCrop, type AppState, type ExportPreset, type GifOptions, type ShortsOptions, type ThumbnailResult } from '../../shared/types'
import { H264_HW_MAX } from '../../electron/attempts'
import { fileTimeLabel } from '../../electron/plan'
import { Banner, Segmented } from '../components/chrome'
import { DenoiseControl } from '../components/DenoiseControl'
import { ShortsCropOverlay, ShortsPanel } from '../components/ShortsFraming'
import { followTrack, type CursorPath } from '../../shared/cursorPath'
import { zoomSpans, zoomTrack } from '../../shared/zoomPath'
import { AutoZoomControl, useZoomPreview } from '../components/AutoZoom'
import { formatClipTime, GifPanel, gifProblem } from '../components/GifPanel'
import { IconCheck, IconExport, IconFolder, IconImage, IconPause, IconPlay } from '../components/icons'
import { formatBytes, formatPlayer, resolutionDetail } from '../lib/format'
import { computeMicSync } from '../lib/audioSync'

type VideoFrameMetadata = { mediaTime?: number }
type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, metadata: VideoFrameMetadata) => void) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

const presets: Array<{ id: ExportPreset; title: string; tag: string; desc: string }> = [
  { id: 'high', title: '高画质', tag: 'H.264 · 推荐', desc: '直接上传 YouTube，兼顾清晰度与文件体积' },
  { id: 'source', title: '原画质', tag: 'near-lossless', desc: '近乎无损保留细节，适合导入剪辑软件二次调色' },
  { id: 'shorts', title: 'Shorts 竖屏', tag: '9:16 · 1080×1920', desc: '从横屏画面裁出竖屏版，直接上传 YouTube Shorts' },
  { id: 'tracks', title: '单独音轨', tag: 'WAV · 24-bit', desc: '系统声音和麦克风各存一个 WAV，方便在剪辑软件里分别处理' },
  { id: 'gif', title: 'GIF 动图', tag: '选取片段', desc: '把其中一段存成循环播放的 GIF，适合放进推文、文档和 README' },
]

/** A fresh GIF stretch: the first few seconds of the recording. */
function defaultGif(durationSec: number): GifOptions {
  return { start: 0, end: Math.min(durationSec, GIF_DEFAULTS.length), width: GIF_DEFAULTS.width, fps: GIF_DEFAULTS.fps }
}

export function ExportScreen({ state }: { state: AppState }) {
  const result = state.result
  const videoRef = useRef<HTMLVideoElement>(null)
  const micAudioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [preset, setPreset] = useState<ExportPreset>(state.exportJob.preset ?? 'high')
  const [progress, setProgress] = useState(state.exportJob.progress)
  const [unplayable, setUnplayable] = useState(false)
  const [shorts, setShorts] = useState<ShortsOptions>({ mode: 'crop', position: 0.5 })
  const [cursorPath, setCursorPath] = useState<CursorPath | null>(null)
  const [thumbnail, setThumbnail] = useState<ThumbnailResult | null>(null)
  const [capturing, setCapturing] = useState(false)
  const [gif, setGif] = useState<GifOptions>(() => defaultGif(state.result?.durationSec ?? 0))
  // Stable, so the follow preview loop is not restarted on every render.
  const getVideo = useCallback(() => videoRef.current, [])
  const syncStatsRef = useRef({ samples: 0, sumAbsMs: 0, maxAbsMs: 0, nudgeCount: 0, seekCount: 0 })
  const result0 = state.result

  useEffect(() => {
    const mic = micAudioRef.current
    return () => {
      if (mic) {
        mic.pause()
        mic.playbackRate = 1
      }
    }
  }, [result0?.previewMicUrl])

  useEffect(() => {
    if (!playing || !result0?.previewMicUrl) return
    const video = videoRef.current as VideoWithFrameCallback | null
    const mic = micAudioRef.current
    if (!video || !mic) return

    let cancelled = false
    let rvfcId: number | null = null
    let rafId: number | null = null

    const syncAt = (videoTime: number) => {
      if (cancelled || video.paused || video.ended || video.seeking) return
      const micAtEnd = mic.ended || (Number.isFinite(mic.duration) && mic.duration > 0 && videoTime >= mic.duration - 0.03)
      if (mic.paused) {
        if (!micAtEnd && video.readyState >= 2) {
          mic.playbackRate = 1
          mic.currentTime = Math.max(0, videoTime)
          void mic.play().catch(() => undefined)
        }
        return
      }
      if (micAtEnd) return
      const absMs = Math.abs(mic.currentTime - videoTime) * 1000
      const stats = syncStatsRef.current
      stats.samples += 1
      stats.sumAbsMs += absMs
      if (absMs > stats.maxAbsMs) stats.maxAbsMs = absMs
      const action = computeMicSync(videoTime, mic.currentTime)
      if (action.kind === 'seek') {
        if (!mic.seeking) {
          stats.seekCount += 1
          if (mic.playbackRate !== 1) mic.playbackRate = 1
          mic.currentTime = action.targetTime
        }
      } else {
        if (action.kind === 'nudge') stats.nudgeCount += 1
        if (Math.abs(mic.playbackRate - action.rate) >= 0.001) {
          mic.playbackRate = action.rate
        }
      }
    }

    if (typeof video.requestVideoFrameCallback === 'function') {
      const onFrame = (_now: number, metadata: VideoFrameMetadata) => {
        if (cancelled) return
        const mediaTime = typeof metadata?.mediaTime === 'number' && Number.isFinite(metadata.mediaTime)
          ? metadata.mediaTime
          : video.currentTime
        syncAt(mediaTime)
        rvfcId = video.requestVideoFrameCallback!(onFrame)
      }
      rvfcId = video.requestVideoFrameCallback(onFrame)
    } else {
      const onRaf = () => {
        if (cancelled) return
        syncAt(video.currentTime)
        rafId = requestAnimationFrame(onRaf)
      }
      rafId = requestAnimationFrame(onRaf)
    }

    return () => {
      cancelled = true
      if (rvfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(rvfcId)
      }
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (mic.playbackRate !== 1) mic.playbackRate = 1
      const stats = syncStatsRef.current
      if (stats.samples >= 15) {
        window.lightrec?.logEvent('preview', 'preview_sync_summary', {
          samples: stats.samples,
          avgAbsDriftMs: Math.round(stats.sumAbsMs / stats.samples),
          maxAbsDriftMs: Math.round(stats.maxAbsMs),
          nudgeCount: stats.nudgeCount,
          seekCount: stats.seekCount,
        })
      }
      syncStatsRef.current = { samples: 0, sumAbsMs: 0, maxAbsMs: 0, nudgeCount: 0, seekCount: 0 }
    }
  }, [playing, result0?.previewMicUrl])

  // A new recording starts without a cover image.
  useEffect(() => setThumbnail(null), [result0?.previewPath])

  useEffect(() => {
    setCursorPath(null)
    if (!result0?.hasCursorPath) return
    void window.lightrec.cursorPath().then(setCursorPath)
  }, [result0?.previewPath, result0?.hasCursorPath])

  // The same track the export will use, so the preview frame moves exactly like the Short.
  const track = useMemo(() => {
    if (!cursorPath || !result0) return null
    return followTrack(cursorPath, { cropWidth: shortsCrop(result0.width, result0.height, 0.5).width, durationSec: result0.durationSec })
  }, [cursorPath, result0])

  // A new recording starts with a fresh GIF stretch.
  useEffect(() => setGif((prev) => ({ ...defaultGif(result0?.durationSec ?? 0), width: prev.width, fps: prev.fps })), [result0?.previewPath, result0?.durationSec])

  // With the GIF preset chosen, the preview loops over the chosen stretch, so what plays is what the GIF holds.
  const gifChosen = preset === 'gif'
  useEffect(() => {
    const video = videoRef.current
    if (!gifChosen || !playing || !video || gif.end - gif.start <= 0) return undefined
    let frame = 0
    const loop = () => {
      if (video.currentTime >= gif.end || video.currentTime < gif.start - 0.25) video.currentTime = gif.start
      frame = requestAnimationFrame(loop)
    }
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [gifChosen, playing, gif.start, gif.end])

  // Auto zoom applies to the landscape presets and the GIF; the preview shows the same track the export uses.
  const autoZoomOn = Boolean(state.settings.autoZoom)
  const landscape = preset === 'high' || preset === 'source' || preset === 'gif'
  const zoomCount = useMemo(
    () => (cursorPath?.clicks?.length && result0 ? zoomSpans(cursorPath.clicks, { durationSec: result0.durationSec }).length : 0),
    [cursorPath, result0],
  )
  const zoom = useMemo(() => {
    if (!autoZoomOn || !landscape || !zoomCount || !cursorPath || !result0) return null
    return zoomTrack(cursorPath, { durationSec: result0.durationSec })
  }, [autoZoomOn, landscape, zoomCount, cursorPath, result0])
  useZoomPreview(getVideo, zoom, result0?.width ?? 0, result0?.height ?? 0)

  useEffect(() => window.lightrec.onExportProgress(setProgress), [])
  useEffect(() => setProgress(state.exportJob.progress), [state.exportJob.progress])

  if (!result) {
    return (
      <main className="export empty">
        <p>还没有可导出的录像</p>
        <button type="button" className="btn-ghost" onClick={() => void window.lightrec.backToSetup()}>返回录制</button>
      </main>
    )
  }

  const running = state.exportJob.status === 'running'
  const done = state.exportJob.status === 'done' && state.exportJob.outputPath
  const duration = result.durationSec || videoRef.current?.duration || 0
  const pct = Math.round(progress * 100)
  const toggle = () => {
    const node = videoRef.current
    if (!node) return
    if (node.paused) void node.play()
    else node.pause()
  }
  // Pauses on the frame being captured; an unplayable preview still follows the slider's time.
  const captureThumbnail = async () => {
    const node = videoRef.current
    node?.pause()
    const at = !unplayable && node ? node.currentTime : time
    setCapturing(true)
    try {
      setThumbnail(await window.lightrec.captureThumbnail(at))
    } catch (error) {
      setThumbnail({ error: error instanceof Error ? error.message : '截取封面失败' })
    } finally {
      setCapturing(false)
    }
  }
  const tracks = [result.hasSystemAudio && '系统声音', result.hasMicAudio && '麦克风'].filter(Boolean) as string[]
  const bothTracks = result.hasSystemAudio && result.hasMicAudio
  const mixAudio = state.settings.mixAudio ?? true
  // Mirrors the naming in the main process (a -2, -3 … suffix is added if the file exists).
  const baseName = result.filename.replace(/\.mp4$/i, '')
  const wavOnly = preset === 'tracks'
  const gifIssue = gifChosen ? gifProblem(gif) : null
  const gifWidth = Math.min(gif.width, result.width - (result.width % 2))
  const gifHeight = Math.max(2, Math.round((gifWidth * result.height) / result.width / 2) * 2)
  const outNames = wavOnly
    ? tracks.map((title) => `${baseName}-${title}.wav`)
    : gifChosen
      ? [`${baseName}-GIF-${fileTimeLabel(gif.start)}.gif`]
      : [`${baseName}${preset === 'source' ? '-原画质' : preset === 'shorts' ? '-Shorts' : ''}.mp4`]
  const previewGif = () => {
    const video = videoRef.current
    if (!video) return
    video.currentTime = gif.start
    void video.play()
  }
  const denoiseName = result.hasMicAudio && (state.settings.micDenoise ?? 'off') !== 'off'
    ? DENOISE_LEVELS.find((item) => item.id === state.settings.micDenoise)?.name
    : null
  const donePaths = state.exportJob.outputPaths ?? (state.exportJob.outputPath ? [state.exportJob.outputPath] : [])
  const youtube = preset !== 'source'
  const hwCapable = Boolean(state.machine?.h264.length)
    && (preset === 'shorts' || (result.width <= H264_HW_MAX && result.height <= H264_HW_MAX))
    && (youtube || !result.chroma444 || Boolean(state.machine?.nvenc444 && state.machine.h264.includes('nvenc')))

  return (
    <main className="export">
      <section className="preview-col">
        <div className="stage" onClick={toggle}>
          <video
            ref={videoRef}
            src={result.previewUrl}
            onPlay={() => setPlaying(true)}
            onPause={() => {
              setPlaying(false)
              const mic = micAudioRef.current
              if (mic) {
                mic.pause()
                mic.playbackRate = 1
              }
            }}
            onEnded={() => {
              setPlaying(false)
              const mic = micAudioRef.current
              if (mic) {
                mic.pause()
                mic.playbackRate = 1
              }
            }}
            onWaiting={() => {
              const mic = micAudioRef.current
              if (mic) {
                mic.pause()
                mic.playbackRate = 1
              }
            }}
            onSeeking={() => {
              const mic = micAudioRef.current
              if (mic) {
                mic.pause()
                mic.playbackRate = 1
              }
            }}
            onSeeked={() => {
              const video = videoRef.current
              const mic = micAudioRef.current
              if (mic && video) {
                mic.playbackRate = 1
                mic.currentTime = video.currentTime
              }
            }}
            onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
            onError={() => {
              setUnplayable(true)
              window.lightrec?.logEvent('preview', 'preview_unplayable', {
                videoCodec: result.videoCodec,
                chroma444: result.chroma444,
              }, 'warn')
            }}
          />
          {result.previewMicUrl && <audio ref={micAudioRef} src={result.previewMicUrl} preload="auto" hidden />}
          {!playing && (
            <button type="button" className="stage-play" aria-label="播放">
              <IconPlay />
            </button>
          )}
          <span className="stage-name">{result.filename}</span>
          {preset === 'shorts' && !unplayable && <ShortsCropOverlay width={result.width} height={result.height} options={shorts} onChange={setShorts} track={track} video={getVideo} />}
          {unplayable && (
            <span className="stage-msg">
              {result.chroma444 ? '4:4:4' : result.videoCodec.toUpperCase()} 母版无法在应用内预览，不影响录像本身，导出后可用播放器查看
            </span>
          )}
        </div>
        <div className="transport">
          <button type="button" className="play-mini" onClick={toggle} aria-label={playing ? '暂停' : '播放'}>
            {playing ? <IconPause /> : <IconPlay />}
          </button>
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(time, duration || 0)}
            aria-label="播放进度"
            style={{ ['--pct' as string]: `${duration ? (time / duration) * 100 : 0}%` }}
            onChange={(event) => {
              const next = Number(event.target.value)
              if (videoRef.current) videoRef.current.currentTime = next
              if (micAudioRef.current) {
                micAudioRef.current.playbackRate = 1
                micAudioRef.current.currentTime = next
              }
              setTime(next)
            }}
          />
          <span className="time">{formatPlayer(time)} / {formatPlayer(duration)}</span>
          <button
            type="button"
            className="btn-ghost snap-btn"
            disabled={capturing}
            title="把当前画面存成 1280×720 的 PNG，作为 YouTube 缩略图素材"
            onClick={() => void captureThumbnail()}
          >
            <IconImage /> {capturing ? '正在截取…' : '截取封面'}
          </button>
        </div>
        {thumbnail && 'error' in thumbnail && <Banner error={`截取封面失败：${thumbnail.error}`} />}
        {thumbnail && 'path' in thumbnail && (
          <div className="thumb-card">
            <img src={thumbnail.url} alt="封面预览" />
            <span>
              封面已保存 · {formatPlayer(thumbnail.time)} · 1280×720
              <small title={thumbnail.path}>{thumbnail.path}</small>
            </span>
            <button type="button" className="btn-ghost" onClick={() => void window.lightrec.revealPath(thumbnail.path)}>打开位置</button>
          </div>
        )}
        <div className="facts">
          <div><span>分辨率</span><strong>{resolutionDetail(result.width, result.height)}</strong></div>
          <div><span>母版</span><strong>{result.videoCodec === 'hevc' ? 'HEVC' : 'H.264'} · {result.fps} fps{result.chroma444 ? ' · 4:4:4' : ''}</strong></div>
          <div><span>时长</span><strong>{formatPlayer(result.durationSec)}</strong></div>
          <div><span>母版大小</span><strong>{formatBytes(result.sizeBytes)}</strong></div>
          <div><span>音轨</span><strong>{tracks.length ? tracks.join(' · ') : '无音频'}</strong></div>
        </div>
      </section>

      <section className="card export-col">
        <div className="card-h">
          <div className="card-title">
            <span className="icon-blob"><IconExport /></span>
            <span>
              导出设置
              <small>选择画质预设后导出为 MP4，或单独导出音轨</small>
            </span>
          </div>
        </div>
        <div className="export-scroll">
        <div className="presets" role="radiogroup" aria-label="画质预设">
          {presets.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={preset === item.id}
              disabled={running || (item.id === 'tracks' && !tracks.length)}
              title={item.id === 'tracks' && !tracks.length ? '这段录像没有音轨' : undefined}
              className={preset === item.id ? 'preset on' : 'preset'}
              onClick={() => setPreset(item.id)}
            >
              <i>{preset === item.id && <IconCheck />}</i>
              <span>
                <strong>{item.title} <em>{item.tag}</em></strong>
                <small>{item.desc}</small>
              </span>
            </button>
          ))}
        </div>
        {gifChosen && (
          <GifPanel
            gif={gif}
            onChange={setGif}
            currentTime={() => (!unplayable && videoRef.current ? videoRef.current.currentTime : time)}
            duration={result.durationSec}
            maxWidth={result.width}
            onPreview={previewGif}
          />
        )}
        {preset === 'shorts' && (
          <ShortsPanel width={result.width} height={result.height} durationSec={result.durationSec} options={shorts} onChange={setShorts} hasCursorPath={Boolean(result.hasCursorPath && track?.length)} />
        )}
        {landscape && (
          <AutoZoomControl
            on={autoZoomOn}
            zooms={zoomCount}
            available={
              !result.hasCursorPath
                ? '窗口录制没有记录鼠标轨迹，无法自动放大'
                : cursorPath && !cursorPath.clicks
                  ? '这段录像没有记录点击（旧版本录制），无法自动放大'
                  : null
            }
          />
        )}
        {bothTracks && !wavOnly && !gifChosen && (
          <div className="denoise">
            <div className="denoise-h">
              <span className="row-label">
                导出音轨
                <small>{mixAudio ? '合并为 1 条音轨，播放器与平台可直接听见全部声音' : '保留 2 条独立音轨，方便剪辑软件分别调音'}</small>
              </span>
              <Segmented<'mix' | 'separate'>
                size="sm"
                label="导出音轨"
                value={mixAudio ? 'mix' : 'separate'}
                onChange={(next) => void window.lightrec.updateSettings({ mixAudio: next === 'mix' })}
                options={[
                  { id: 'mix', label: '合并单轨' },
                  { id: 'separate', label: '独立双轨' },
                ]}
              />
            </div>
          </div>
        )}
        {result.hasMicAudio && !gifChosen && (
          <DenoiseControl
            level={state.settings.micDenoise ?? 'off'}
            currentTime={() => videoRef.current?.currentTime ?? 0}
            onPause={() => videoRef.current?.pause()}
          />
        )}
        <div className="save-to">
          <span className="row-label">保存到</span>
          <button type="button" className="path-mini" title={state.settings.saveDir} onClick={() => void window.lightrec.pickDirectory()}>
            <IconFolder /> <span>{state.settings.saveDir}</span>
          </button>
        </div>
        <dl className="out-spec">
          {outNames.map((name, i) => (
            <div key={name}><dt>{wavOnly ? tracks[i] : '文件名'}</dt><dd title={name}>{name}</dd></div>
          ))}
          {gifChosen ? (<>
            <div><dt>片段</dt><dd>{formatClipTime(gif.start)} – {formatClipTime(gif.end)}（{Math.max(0, gif.end - gif.start).toFixed(1)} 秒）</dd></div>
            <div><dt>画面</dt><dd>GIF · {gifWidth}×{gifHeight} · {gif.fps} fps · 循环播放 · 无声音</dd></div>
            {autoZoomOn && zoomCount > 0 && <div><dt>效果</dt><dd>自动跟随放大</dd></div>}
          </>) : wavOnly ? (
            <div><dt>音频</dt><dd>WAV · PCM 24-bit · 48 kHz · {tracks.length} 个文件{denoiseName ? ` · 麦克风降噪（${denoiseName}）` : ''}</dd></div>
          ) : (<>
          <div><dt>视频</dt><dd>{preset === 'shorts' ? `${SHORTS_SIZE.width}×${SHORTS_SIZE.height} · ` : ''}H.264 · {hwCapable ? '硬件加速' : (youtube ? 'CRF 18' : 'CRF 6')} · {youtube ? Math.min(result.fps, 60) : result.fps} fps</dd></div>
          {landscape && autoZoomOn && zoomCount > 0 && <div><dt>效果</dt><dd>自动跟随放大 · {zoomCount} 处</dd></div>}
          <div><dt>色彩</dt><dd>BT.709 · {youtube ? '4:2:0 · 有限范围' : `${result.chroma444 ? '4:4:4' : '4:2:0'} · 全范围`}</dd></div>
          <div><dt>音频</dt><dd>{tracks.length ? `AAC 192 kbps · ${bothTracks && mixAudio ? '合并 1 条音轨' : `${tracks.length} 条音轨`}${denoiseName ? ` · 麦克风降噪（${denoiseName}）` : ''}` : '无音频'}</dd></div>
          </>)}
        </dl>
        </div>
        <Banner error={state.exportJob.error} warning={state.warning} />
        <div className="export-actions">
          {done && (
            <div className="done-card">
              <span className="done-icon"><IconCheck /></span>
              <span>
                导出完成
                {donePaths.map((file) => <small key={file} title={file}>{file}</small>)}
              </span>
              <button type="button" className="btn-ghost" onClick={() => void window.lightrec.revealPath(state.exportJob.outputPath!)}>
                打开位置
              </button>
            </div>
          )}
          <button
            type="button"
            className={running ? 'export-btn running' : 'export-btn'}
            disabled={running || Boolean(gifIssue)}
            style={{ ['--p' as string]: `${running ? pct : 0}%` }}
            onClick={() => void window.lightrec.exportVideo(preset, preset === 'shorts' ? shorts : undefined, gifChosen ? gif : undefined)}
          >
            <span className="export-fill" aria-hidden />
            <span className="export-label">
              <IconExport />
              {running ? `正在导出 ${pct}%` : done ? '再导出一份' : preset === 'shorts' ? '导出 Shorts' : wavOnly ? '导出 WAV' : gifChosen ? '导出 GIF' : '导出 MP4'}
            </span>
          </button>
          {running && (
            <button type="button" className="btn-ghost cancel" onClick={() => void window.lightrec.cancelExport()}>取消导出</button>
          )}
        </div>
      </section>
    </main>
  )
}
