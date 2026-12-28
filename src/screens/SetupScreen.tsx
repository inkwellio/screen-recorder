import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { AppState, CaptureMode, DisplayInfo, DraftConfig, FpsSetting, PipPosition, PipShape, WindowInfo } from '../../shared/types'
import { DEFAULT_DEVICE_ID, HDR_NOTE, resolveFps } from '../../shared/types'
import { autoQuality } from '../../shared/quality'
import { Banner, Keys, Segmented, Slider, Toggle } from '../components/chrome'
import { openCamera } from '../lib/camera'
import { runCutout } from '../lib/cutout'
import { IconAudio, IconCamera, IconCheck, IconClose, IconMic, IconMonitor, IconMouse, IconRegion, IconScript, IconSpeaker, IconText, IconWindow } from '../components/icons'
import { captureLabel } from '../lib/format'
import { PrompterEditor, scriptLength } from '../components/PrompterEditor'

const corners: Array<{ id: PipPosition; label: string }> = [
  { id: 'tl', label: '左上' },
  { id: 'tr', label: '右上' },
  { id: 'bl', label: '左下' },
  { id: 'br', label: '右下' },
]

export function SetupScreen({ state }: { state: AppState }) {
  const { draft } = state
  const patch = (next: Partial<AppState['draft']>) => void window.lightrec.updateDraft(next)
  const size = captureLabel(draft, state.displays)
  const loading = state.devicesLoading
  const deviceName = (list: AppState['devices']['mic'], id: string, missing: string) => {
    if (id === DEFAULT_DEVICE_ID) return list[0] ? `默认 · ${list[0].name}` : (loading ? '正在读取设备…' : missing)
    return list.find((item) => item.id === id)?.name ?? (loading ? '正在读取设备…' : missing)
  }
  const micName = deviceName(state.devices.mic, state.settings.micDeviceId, '未检测到麦克风')
  const systemName = deviceName(state.devices.system, state.settings.systemDeviceId, state.platform === 'darwin' ? '未检测到虚拟声卡' : '默认输出设备')
  const cameraName = deviceName(state.devices.camera, state.settings.cameraDeviceId, '未检测到摄像头')
  const [picker, setPicker] = useState(false)
  const [editing, setEditing] = useState(false)
  const prompter = state.settings.prompter
  const words = scriptLength(prompter.text)
  const busy = state.recording.status !== 'idle'
  const mode: CaptureMode = draft.mode
  const display = activeDisplay(draft, state.displays)
  const hz = display?.refreshRate ?? 0
  // The same function the main process records with, so what is shown is what gets recorded.
  const auto = autoQuality(state.machine, {
    width: draft.cameraOnly ? 0 : size.width || (display ? display.bounds.width * display.scaleFactor : 0),
    height: draft.cameraOnly ? 0 : size.height || (display ? display.bounds.height * display.scaleFactor : 0),
    refreshRate: hz,
  })
  const fps = draft.autoQuality ? auto.fps : resolveFps(draft.fps, hz)
  const chroma444 = draft.autoQuality ? auto.chroma444 : draft.chroma444
  const detecting = state.machineDetecting && !state.machine
  const cutout = usesCutout(draft, state.platform)
  const showHdr = Boolean(display?.hdr) && !draft.cameraOnly

  const chooseMode = (next: CaptureMode) => {
    if (next === 'region' && draft.mode === 'region' && !draft.cameraOnly) {
      void window.lightrec.openRegion()
      return
    }
    patch({ mode: next, cameraOnly: false })
    if (next === 'window') setPicker(true)
  }

  return (
    <main className="setup">
      <div className="page-head">
        <div>
          <h1>录制设置</h1>
          <p>选择捕获范围与音视频轨，即刻开始创作</p>
        </div>
        <Segmented<CaptureMode>
          label="捕获范围"
          value={draft.cameraOnly ? ('none' as CaptureMode) : mode}
          onChange={chooseMode}
          options={[
            { id: 'screen', label: <><IconMonitor /> 全屏</> },
            { id: 'region', label: <><IconRegion /> 区域</> },
            { id: 'window', label: <><IconWindow /> 窗口</> },
          ]}
        />
      </div>

      <Banner error={state.error} warning={state.warning} />

      <div className="setup-grid">
        <section className="card stage-card">
          <div className="stage-top">
            <div className="stage-caption">
              <span className={busy ? 'live-dot on' : 'live-dot'} />
              {draft.cameraOnly ? '仅摄像头' : mode === 'screen' ? '全屏录制' : mode === 'region' ? '区域录制' : '窗口录制'}
              <em>{size.text} · {fps} fps</em>
            </div>
            {!draft.cameraOnly && mode === 'region' && (
              <button type="button" className="chip-btn" onClick={() => void window.lightrec.openRegion()}>
                <IconRegion /> 重新框选
              </button>
            )}
            {!draft.cameraOnly && mode === 'window' && (
              <button type="button" className="chip-btn" onClick={() => setPicker(true)}>
                <IconWindow /> {draft.windowTitle ? '更换窗口' : '选择窗口'}
              </button>
            )}
            {!draft.cameraOnly && mode === 'screen' && state.displays.length > 1 && (
              <Segmented<number>
                size="sm"
                label="显示器"
                value={draft.displayId ?? state.displays[0].id}
                onChange={(displayId) => patch({ displayId })}
                options={state.displays.map((display, index) => ({ id: display.id, label: display.label || `显示器 ${index + 1}` }))}
              />
            )}
          </div>

          <CapturePreview
            draft={draft}
            displays={state.displays}
            cutout={cutout}
            cameraName={cameraName}
            devicesLoading={loading}
            recordingActive={busy}
            onPickWindow={() => setPicker(true)}
            onPickRegion={() => void window.lightrec.openRegion()}
          />

          {showHdr && <p className="stage-note">{HDR_NOTE}</p>}

          <div className="stage-foot">
            <div className="foot-item">
              <span className="foot-label">画质</span>
              <Segmented<'auto' | 'custom'>
                size="sm"
                label="画质"
                value={draft.autoQuality ? 'auto' : 'custom'}
                onChange={(next) => patch({ autoQuality: next === 'auto' })}
                options={[{ id: 'auto', label: '自动' }, { id: 'custom', label: '自定义' }]}
              />
            </div>
            {draft.autoQuality ? (
              <div className="auto-summary" title={auto.reasons.join('；')}>
                {detecting ? (
                  <span className="detecting">正在检测本机配置…</span>
                ) : (
                  <>
                    <strong>{fps} fps · {chroma444 ? '4:4:4' : '4:2:0'}</strong>
                    <span>{auto.reasons[0]}</span>
                  </>
                )}
              </div>
            ) : (
              <>
                <Segmented<FpsSetting>
                  size="sm"
                  label="帧率"
                  value={draft.fps}
                  onChange={(next) => patch({ fps: next })}
                  options={[
                    { id: 30, label: '30' },
                    { id: 60, label: '60' },
                    { id: 'auto', label: hz ? `跟随 ${hz}Hz` : '跟随屏幕' },
                  ]}
                />
                <label className="foot-item" title="保留完整色度（4:4:4），彩色小字和细线更锐利，适合录代码和文档。需要 NVIDIA 显卡或较强的 CPU，文件更大，应用内预览可能无法播放；设备不支持时自动改用 4:2:0。">
                  <IconText className="foot-icon" />
                  <span>4:4:4</span>
                  <Toggle label="文字锐利 4:4:4" on={draft.chroma444} onChange={(on) => patch({ chroma444: on })} />
                </label>
              </>
            )}
            <label className="foot-item push" title="录制时显示鼠标光圈和点击波纹">
              <IconMouse className="foot-icon" />
              <span>鼠标特效</span>
              <Toggle label="鼠标高亮与点击效果" on={draft.cursorEffects} onChange={(on) => patch({ cursorEffects: on })} />
            </label>
          </div>
        </section>

        <div className="side">
          <section className="card">
            <div className="card-h">
              <div className="card-title">
                <span className="icon-blob"><IconAudio /></span>
                <span>
                  音频
                  <small>母版分轨录制，导出时可选合并单轨或保留双轨</small>
                </span>
              </div>
              <span className="pill">48 kHz · AAC</span>
            </div>
            <TrackRow
              icon={<IconSpeaker />}
              name="系统声音"
              device={systemName}
              on={draft.systemAudioEnabled}
              volume={draft.systemVolume}
              onToggle={(on) => patch({ systemAudioEnabled: on })}
              onVolume={(systemVolume) => patch({ systemVolume })}
            />
            <TrackRow
              icon={<IconMic />}
              name="麦克风"
              device={micName}
              on={draft.micEnabled}
              volume={draft.micVolume}
              onToggle={(on) => patch({ micEnabled: on })}
              onVolume={(micVolume) => patch({ micVolume })}
            />
          </section>

          <section className="card">
            <div className="card-h">
              <div className="card-title">
                <span className="icon-blob"><IconCamera /></span>
                <span>
                  摄像头画中画
                  <small>{cameraName}</small>
                </span>
              </div>
              <Toggle label="摄像头" on={draft.cameraEnabled} onChange={(on) => patch({ cameraEnabled: on, cameraOnly: on ? draft.cameraOnly : false })} />
            </div>
            <div className={draft.cameraEnabled ? 'rows' : 'rows dim'}>
              <div className="row split">
                <span className="row-label">位置</span>
                <div className="corner-pick" role="radiogroup" aria-label="画中画位置">
                  {corners.map((corner) => (
                    <button
                      key={corner.id}
                      type="button"
                      role="radio"
                      aria-checked={draft.pipPosition === corner.id}
                      aria-label={corner.label}
                      title={corner.label}
                      className={`${corner.id} ${draft.pipPosition === corner.id ? 'on' : ''}`}
                      disabled={!draft.cameraEnabled || draft.cameraOnly}
                      onClick={() => patch({ pipPosition: corner.id })}
                    />
                  ))}
                </div>
                {!cutout && (
                  <>
                    <span className="row-label push">形状</span>
                    <Segmented<PipShape>
                      size="sm"
                      label="画中画形状"
                      value={draft.pipShape}
                      onChange={(pipShape) => patch({ pipShape })}
                      options={[{ id: 'circle', label: '圆形' }, { id: 'square', label: '方形' }]}
                    />
                  </>
                )}
              </div>
              {state.platform === 'win32' && !draft.cameraOnly && (
                <div className="row">
                  <span className="row-label" title="不显示背景时，只把人像叠在录屏上。抠图在本机完成，不会上传画面">
                    背景 {cutout && <em className="row-note">只保留人像</em>}
                  </span>
                  <Segmented<'show' | 'hide'>
                    size="sm"
                    label="摄像头背景"
                    value={cutout ? 'hide' : 'show'}
                    onChange={(value) => patch({ pipCutout: value === 'hide' })}
                    options={[{ id: 'show', label: '显示' }, { id: 'hide', label: '不显示' }]}
                  />
                </div>
              )}
              <div className="row">
                <span className="row-label">大小</span>
                <Slider label="画中画大小" showLabel={false} value={draft.pipSize} onChange={(pipSize) => patch({ pipSize })} />
              </div>
              <div className="row">
                <span className="row-label" title="不录屏幕，只录摄像头画面">仅摄像头 <em className="row-note">不录屏幕</em></span>
                <Toggle label="仅摄像头" on={draft.cameraOnly} onChange={(on) => patch({ cameraOnly: on, cameraEnabled: on ? true : draft.cameraEnabled })} />
              </div>
            </div>
          </section>
        </div>
      </div>

      <footer className="setup-foot">
        <div className="prompter-entry">
          <button type="button" className="chip-btn script-btn" onClick={() => setEditing(true)} title="编辑解说词">
            <IconScript /> 提词器
            <em>{words ? `${words} 字` : '未填写'}</em>
          </button>
          {words > 0 && (
            <label className="foot-item" title="录制时在屏幕上方显示解说词，不会被录进视频">
              <span>录制时显示</span>
              <Toggle
                label="录制时显示提词器"
                on={prompter.enabled}
                onChange={(enabled) => void window.lightrec.updateSettings({ prompter: { ...prompter, enabled } })}
              />
            </label>
          )}
        </div>
        <div className="shortcut-hint">
          <span><Keys accel={state.settings.hotkeys.toggle} /> 开始 / 暂停</span>
          <span><Keys accel={state.settings.hotkeys.stop} /> 停止</span>
        </div>
        <button
          type="button"
          className={busy ? 'record-btn busy' : 'record-btn'}
          onClick={() => void (busy ? window.lightrec.stopRecording() : window.lightrec.startRecording())}
        >
          <i />
          {busy ? '停止录制' : '开始录制'}
        </button>
      </footer>
      {editing && <PrompterEditor prompter={prompter} captureExclusion={state.captureExclusion} onClose={() => setEditing(false)} />}
      {picker && (
        <WindowPicker
          selected={draft.windowId}
          onClose={() => setPicker(false)}
          onPick={(item) => {
            patch({ mode: 'window', windowId: item.id, windowTitle: item.name, cameraOnly: false })
            setPicker(false)
          }}
        />
      )}
    </main>
  )
}

function TrackRow({
  icon,
  name,
  device,
  on,
  volume,
  onToggle,
  onVolume,
}: {
  icon: ReactNode
  name: string
  device: string
  on: boolean
  volume: number
  onToggle: (on: boolean) => void
  onVolume: (volume: number) => void
}) {
  return (
    <div className={on ? 'track' : 'track off'}>
      <div className="track-top">
        <span className="track-icon">{icon}</span>
        <div className="track-text">
          <div className="track-name">{name}</div>
          <div className="device-line" title={device}>{device}</div>
        </div>
        <Toggle label={name} on={on} onChange={onToggle} />
      </div>
      <Slider label={`${name}音量`} showLabel={false} value={volume} onChange={onVolume} />
    </div>
  )
}

type Box = { left: number; top: number; width: number; height: number }

function activeDisplay(draft: DraftConfig, displays: DisplayInfo[]): DisplayInfo | undefined {
  const id = draft.mode === 'region' ? draft.region?.displayId ?? draft.displayId : draft.displayId
  return displays.find((item) => item.id === id) ?? displays.find((item) => item.primary) ?? displays[0]
}

/** The captured area as percentages of the display. */
function frameBox(draft: DraftConfig, display: DisplayInfo | undefined): Box {
  if (draft.cameraOnly || !display) return { left: 0, top: 0, width: 100, height: 100 }
  if (draft.mode === 'window') return { left: 16, top: 14, width: 68, height: 70 }
  if (draft.mode === 'region' && draft.region) {
    const b = display.bounds
    const clamp = (value: number) => Math.min(100, Math.max(0, value))
    const left = clamp(((draft.region.x - b.x) / b.width) * 100)
    const top = clamp(((draft.region.y - b.y) / b.height) * 100)
    return {
      left,
      top,
      width: Math.min(100 - left, (draft.region.width / b.width) * 100),
      height: Math.min(100 - top, (draft.region.height / b.height) * 100),
    }
  }
  return { left: 0, top: 0, width: 100, height: 100 }
}

/** Whether the picture-in-picture shows only the person; camera-only recordings keep the full picture. */
function usesCutout(draft: DraftConfig, platform: string): boolean {
  return platform === 'win32' && draft.pipCutout && !draft.cameraOnly
}

/** Mirrors pipFor() in the main process: size is a share of the frame's short side. */
function pipStyle(draft: DraftConfig, frame: { w: number; h: number }, cutout: boolean): CSSProperties {
  const basis = Math.max(1, Math.min(frame.w, frame.h))
  const sizePx = Math.max(basis * 0.08, Math.min(basis * 0.8, (basis * draft.pipSize) / 100))
  const margin = basis * 0.025
  const style: CSSProperties = { width: `${(sizePx / frame.w) * 100}%` }
  const mx = `${(margin / frame.w) * 100}%`
  const my = `${(margin / frame.h) * 100}%`
  if (draft.pipPosition.startsWith('t')) style.top = my
  else style.bottom = cutout ? 0 : my
  if (draft.pipPosition.endsWith('l')) style.left = mx
  else style.right = mx
  return style
}

function CapturePreview({
  draft,
  displays,
  cutout,
  cameraName,
  devicesLoading,
  recordingActive,
  onPickWindow,
  onPickRegion,
}: {
  draft: DraftConfig
  displays: DisplayInfo[]
  cutout: boolean
  cameraName: string
  devicesLoading: boolean
  recordingActive: boolean
  onPickWindow: () => void
  onPickRegion: () => void
}) {
  const display = activeDisplay(draft, displays)
  const ratio = display ? display.bounds.width / display.bounds.height : 16 / 9
  const box = frameBox(draft, display)
  const frame = { w: box.width * ratio, h: box.height }
  const camera = draft.cameraEnabled || draft.cameraOnly

  return (
    <div className="preview-wrap">
      <div className={`screen mode-${draft.cameraOnly ? 'camera' : draft.mode}`} style={{ ['--ar' as string]: String(ratio) }}>
        {draft.cameraOnly ? (
          <CameraPreview deviceName={cameraName} shape="square" enabled={!devicesLoading && !recordingActive} className="cam-full" />
        ) : (
          <>
            <div className="wallpaper" />
            {draft.mode === 'region' && <div className="region-hit" onClick={onPickRegion} title="点击重新框选" />}
            <div
              className="frame"
              style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }}
              onClick={draft.mode === 'window' ? onPickWindow : draft.mode === 'region' ? onPickRegion : undefined}
            >
              {draft.mode === 'window' && (
                <div className="mock-window">
                  <div className="mock-bar"><i /><i /><i /><span>{draft.windowTitle ?? '点击选择要录制的窗口'}</span></div>
                </div>
              )}
              {draft.mode === 'region' && <span className="corner-marks" aria-hidden />}
              {camera && (
                <div className={`pip ${cutout ? 'cutout' : draft.pipShape}`} style={pipStyle(draft, frame, cutout)}>
                  {cutout ? (
                    <CutoutPreview deviceName={cameraName} enabled={draft.cameraEnabled && !devicesLoading && !recordingActive} />
                  ) : (
                    <CameraPreview deviceName={cameraName} shape={draft.pipShape} enabled={draft.cameraEnabled && !devicesLoading && !recordingActive} className="cam-fill" />
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** Live preview of the person without the background, as it will be recorded. */
function CutoutPreview({ deviceName, enabled }: { deviceName: string; enabled: boolean }) {
  const [hasVideo, setHasVideo] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    setHasVideo(false)
    const canvas = canvasRef.current
    if (!enabled || !canvas) return undefined
    const abort = new AbortController()
    runCutout({ deviceName, canvas, size: 480, signal: abort.signal, onFrame: () => setHasVideo(true) }).catch((error) => {
      if (abort.signal.aborted) return
      setHasVideo(false)
      window.lightrec.logEvent('preview', 'cutout_preview_failed', { error: error instanceof Error ? error.message : String(error) }, 'warn')
    })
    return () => abort.abort()
  }, [deviceName, enabled])

  return (
    <div className="cam-fill">
      {!hasVideo && <img className="cam-fallback" src="./cam-fallback.png" alt="" aria-hidden="true" draggable={false} />}
      <canvas ref={canvasRef} style={{ opacity: hasVideo ? 1 : 0 }} />
    </div>
  )
}

function CameraPreview({ deviceName, enabled, className }: { deviceName: string; shape: PipShape; enabled: boolean; className: string }) {
  const [hasVideo, setHasVideo] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!enabled) {
      setHasVideo(false)
      if (videoRef.current) videoRef.current.srcObject = null
      return undefined
    }
    let stream: MediaStream | null = null
    let cancelled = false
    void (async () => {
      try {
        stream = await openCamera(deviceName)
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        const video = videoRef.current
        if (video) {
          video.srcObject = stream
          await video.play().catch(() => undefined)
          setHasVideo(true)
        }
      } catch {
        if (!cancelled) setHasVideo(false)
      }
    })()
    return () => {
      cancelled = true
      stream?.getTracks().forEach((track) => track.stop())
      if (videoRef.current) videoRef.current.srcObject = null
    }
  }, [deviceName, enabled])

  return (
    <div className={className}>
      <img className="cam-fallback" src="./cam-fallback.png" alt="" aria-hidden="true" draggable={false} />
      <video ref={videoRef} muted autoPlay playsInline style={{ opacity: hasVideo ? 1 : 0 }} />
    </div>
  )
}

function WindowPicker({
  selected,
  onClose,
  onPick,
}: {
  selected: string | null
  onClose: () => void
  onPick: (item: WindowInfo) => void
}) {
  const [items, setItems] = useState<WindowInfo[] | null>(null)
  useEffect(() => {
    void window.lightrec.listWindows().then(setItems)
  }, [])
  return (
    <div className="modal-back" onClick={onClose}>
      {/* Header stays put; only the list scrolls, vertically. */}
      <div className="modal picker" role="dialog" aria-label="选择窗口" onClick={(event) => event.stopPropagation()}>
        <div className="modal-h">
          <div>
            <h2>选择窗口</h2>
            <p className="modal-sub">{items ? (items.length ? `共 ${items.length} 个窗口，点击选择要录制的窗口` : '没有可录制的窗口') : '正在读取窗口…'}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭"><IconClose /></button>
        </div>
        <div className="picker-body">
          {!items && <p className="muted">正在读取窗口…</p>}
          {items && !items.length && <p className="muted">先打开要录制的程序，再回来选择</p>}
          <div className="window-grid">
            {items?.map((item) => (
              <button
                key={item.id}
                type="button"
                className={item.id === selected ? 'win on' : 'win'}
                title={item.name}
                aria-pressed={item.id === selected}
                onClick={() => onPick(item)}
              >
                <span className="win-thumb">
                  {item.thumbnail ? <img src={item.thumbnail} alt="" draggable={false} /> : <span className="win-empty" />}
                  {item.id === selected && <i className="win-check"><IconCheck /></i>}
                </span>
                <span className="win-name">
                  {item.appIcon && <img className="win-icon" src={item.appIcon} alt="" draggable={false} />}
                  <span>{item.name}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
