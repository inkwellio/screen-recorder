import { useEffect, useRef, useState } from 'react'
import type { AppState, ExportPreset } from '../../shared/types'
import { Banner } from '../components/chrome'
import { IconCheck, IconExport, IconFolder, IconPlay } from '../components/icons'
import { formatBytes, formatPlayer, resolutionDetail } from '../lib/format'

export function ExportScreen({ state }: { state: AppState }) {
  const result = state.result
  const videoRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [preset, setPreset] = useState<ExportPreset>(state.exportJob.preset ?? 'high')
  const [progress, setProgress] = useState(state.exportJob.progress)

  useEffect(() => window.lightrec.onExportProgress(setProgress), [])
  useEffect(() => setProgress(state.exportJob.progress), [state.exportJob.progress])

  if (!result) {
    return (
      <main className="export empty">
        <p>还没有可导出的录像</p>
        <button type="button" className="text-btn" onClick={() => void window.lightrec.backToSetup()}>返回录制</button>
      </main>
    )
  }

  const duration = result.durationSec || videoRef.current?.duration || 0
  const toggle = () => {
    const node = videoRef.current
    if (!node) return
    if (node.paused) void node.play()
    else node.pause()
  }

  return (
    <main className="export">
      <section className="preview-col">
        <div className="preview-head">
          <h2>录制预览</h2>
          <span>{result.filename}</span>
        </div>
        <div className="stage" onClick={toggle}>
          <video
            ref={videoRef}
            src={result.previewUrl}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          />
          {!playing && (
            <button type="button" className="stage-play" aria-label="播放">
              <IconPlay />
            </button>
          )}
        </div>
        <div className="transport">
          <button type="button" className="play-mini" onClick={toggle} aria-label={playing ? '暂停' : '播放'}>
            <IconPlay />
          </button>
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(time, duration || 0)}
            style={{ ['--pct' as string]: `${duration ? (time / duration) * 100 : 0}%` }}
            onChange={(event) => {
              const next = Number(event.target.value)
              if (videoRef.current) videoRef.current.currentTime = next
              setTime(next)
            }}
          />
          <span>{formatPlayer(time)} / {formatPlayer(duration)}</span>
        </div>
        <div className="preview-foot">
          <span>
            {result.hasSystemAudio && result.hasMicAudio && '已包含两路独立音轨（系统声音 · 麦克风）'}
            {result.hasSystemAudio && !result.hasMicAudio && '已包含系统声音音轨'}
            {!result.hasSystemAudio && result.hasMicAudio && '已包含麦克风音轨'}
            {!result.hasSystemAudio && !result.hasMicAudio && '本次录像没有音频轨'}
          </span>
          <span>{formatBytes(result.sizeBytes)}</span>
        </div>
      </section>

      <section className="export-col">
        <h2>导出设置</h2>
        <div className="field-label">画质预设</div>
        <button type="button" className={preset === 'high' ? 'preset on' : 'preset'} onClick={() => setPreset('high')}>
          <span>
            <strong>高画质 (H.264)</strong>
            <small>推荐直接上传 YouTube，兼顾清晰度与文件体积</small>
          </span>
          <i>{preset === 'high' && <IconCheck />}</i>
        </button>
        <button type="button" className={preset === 'source' ? 'preset on' : 'preset'} onClick={() => setPreset('source')}>
          <span>
            <strong>原画质 (near-lossless)</strong>
            <small>近乎无损保留细节，适合导入剪辑软件二次调色</small>
          </span>
          <i>{preset === 'source' && <IconCheck />}</i>
        </button>
        <dl className="meta">
          <div><dt>分辨率</dt><dd>{resolutionDetail(result.width, result.height)}</dd></div>
          <div><dt>帧率</dt><dd>{result.fps} fps</dd></div>
          <div>
            <dt>保存路径</dt>
            <dd>
              <button type="button" className="path-mini" onClick={() => void window.lightrec.pickDirectory()}>
                <IconFolder /> {state.settings.saveDir}
              </button>
            </dd>
          </div>
        </dl>
        <Banner error={state.exportJob.error} warning={null} />
        <button
          type="button"
          className="export-btn"
          disabled={state.exportJob.status === 'running'}
          onClick={() => void window.lightrec.exportVideo(preset)}
        >
          <IconExport />
          {state.exportJob.status === 'running' ? `导出中 ${Math.round(progress * 100)}%` : '导出 MP4'}
        </button>
        {state.exportJob.status === 'done' && state.exportJob.outputPath && (
          <button type="button" className="done-link" onClick={() => void window.lightrec.revealPath(state.exportJob.outputPath!)}>
            已导出，打开所在位置
          </button>
        )}
      </section>
    </main>
  )
}
