import { useEffect, useState } from 'react'
import type { AppState, CaptureMode, PipPosition, PipShape, WindowInfo } from '../../shared/types'
import { Banner, Slider, Toggle } from '../components/chrome'
import { IconAudio, IconCamera, IconMic, IconMonitor, IconMouse, IconRegion, IconSpeaker, IconWindow } from '../components/icons'
import { captureLabel } from '../lib/format'

const positions: Array<{ id: PipPosition; label: string }> = [
  { id: 'tl', label: '左上' },
  { id: 'tr', label: '右上' },
  { id: 'bl', label: '左下' },
  { id: 'br', label: '右下' },
]

export function SetupScreen({ state }: { state: AppState }) {
  const { draft } = state
  const patch = (next: Partial<AppState['draft']>) => void window.lightrec.updateDraft(next)
  const size = captureLabel(draft, state.displays)
  const micName = state.devices.mic.find((item) => item.id === state.settings.micDeviceId)?.name ?? '未检测到麦克风'
  const cameraName = state.devices.camera.find((item) => item.id === state.settings.cameraDeviceId)?.name ?? '未检测到摄像头'
  const [picker, setPicker] = useState(false)
  const busy = state.recording.status === 'recording' || state.recording.status === 'countdown' || state.recording.status === 'finalizing'

  const chooseMode = (mode: CaptureMode) => {
    if (mode === 'region' && draft.mode === 'region') {
      void window.lightrec.openRegion()
      return
    }
    if (mode === 'window') {
      patch({ mode, cameraOnly: false })
      setPicker(true)
      return
    }
    patch({ mode, cameraOnly: false })
  }

  return (
    <main className="setup">
      <div className="page-head">
        <div>
          <h1>录制设置</h1>
          <p>选择捕获范围与音视频轨，即刻开始创作</p>
        </div>
        <div className="modes" role="tablist" aria-label="捕获范围">
          <button type="button" className={draft.mode === 'screen' && !draft.cameraOnly ? 'on' : ''} onClick={() => chooseMode('screen')}>
            <IconMonitor /> 全屏
          </button>
          <button type="button" className={draft.mode === 'region' && !draft.cameraOnly ? 'on' : ''} onClick={() => chooseMode('region')}>
            <IconRegion /> 区域
          </button>
          <button type="button" className={draft.mode === 'window' && !draft.cameraOnly ? 'on' : ''} onClick={() => chooseMode('window')}>
            <IconWindow /> 窗口
          </button>
        </div>
      </div>

      {draft.mode === 'window' && draft.windowTitle && !draft.cameraOnly && (
        <button type="button" className="window-chip" onClick={() => setPicker(true)}>
          当前窗口：{draft.windowTitle}
          <span>更换</span>
        </button>
      )}
      {state.displays.length > 1 && draft.mode === 'screen' && !draft.cameraOnly && (
        <div className="display-row">
          {state.displays.map((display, index) => (
            <button
              key={display.id}
              type="button"
              className={draft.displayId === display.id ? 'on' : ''}
              onClick={() => patch({ displayId: display.id })}
            >
              {display.label || `显示器 ${index + 1}`}
            </button>
          ))}
        </div>
      )}

      <Banner error={state.error} warning={state.warning} />

      <div className="cards">
        <section className="card">
          <div className="card-h">
            <div className="card-title">
              <span className="icon-blob"><IconAudio /></span>
              <span>
                音频输入
                <small>两条独立音轨</small>
              </span>
            </div>
            <span className="pill">48 kHz · AAC</span>
          </div>
          <div className="inset">
            <div className="inset-top">
              <div className="track-name"><IconSpeaker /> 系统声音</div>
              <Toggle label="系统声音" on={draft.systemAudioEnabled} onChange={(on) => patch({ systemAudioEnabled: on })} />
            </div>
            <Slider label="音量" value={draft.systemVolume} onChange={(systemVolume) => patch({ systemVolume })} />
          </div>
          <div className="inset">
            <div className="inset-top">
              <div>
                <div className="track-name"><IconMic /> 麦克风</div>
                <div className="device-line">{micName}</div>
              </div>
              <Toggle label="麦克风" on={draft.micEnabled} onChange={(on) => patch({ micEnabled: on })} />
            </div>
            <Slider label="音量" value={draft.micVolume} onChange={(micVolume) => patch({ micVolume })} />
          </div>
        </section>

        <section className="card">
          <div className="card-h">
            <div className="card-title">
              <span className="icon-blob"><IconCamera /></span>
              <span>
                摄像头
                <small>{cameraName}</small>
              </span>
            </div>
            <Toggle label="摄像头" on={draft.cameraEnabled} onChange={(on) => patch({ cameraEnabled: on })} />
          </div>
          <div className={`cam-body ${draft.cameraEnabled ? '' : 'dim'}`}>
            <CameraPreview deviceName={cameraName} shape={draft.pipShape} enabled={draft.cameraEnabled} />
            <div className="cam-controls">
              <div className="field-label">画中画位置</div>
              <div className="pos">
                {positions.map((item) => (
                  <button key={item.id} type="button" className={draft.pipPosition === item.id ? 'on' : ''} onClick={() => patch({ pipPosition: item.id })}>
                    {item.label}
                  </button>
                ))}
              </div>
              <Slider label="画面大小" value={draft.pipSize} onChange={(pipSize) => patch({ pipSize })} />
              <div className="field-label">画中画预览</div>
              <div className="pos">
                {(['circle', 'square'] as PipShape[]).map((shape) => (
                  <button key={shape} type="button" className={draft.pipShape === shape ? 'on' : ''} onClick={() => patch({ pipShape: shape })}>
                    {shape === 'circle' ? '圆形' : '方形'}
                  </button>
                ))}
              </div>
              <div className="only-cam">
                <span>仅摄像头</span>
                <Toggle label="仅摄像头" on={draft.cameraOnly} onChange={(on) => patch({ cameraOnly: on, cameraEnabled: on ? true : draft.cameraEnabled })} />
              </div>
            </div>
          </div>
        </section>
      </div>

      <footer className="setup-foot">
        <div className="mouse-toggle">
          <span className="icon-blob quiet"><IconMouse /></span>
          <span>鼠标高亮与点击效果</span>
          <Toggle label="鼠标高亮与点击效果" on={draft.cursorEffects} onChange={(on) => patch({ cursorEffects: on })} />
        </div>
        <div className="foot-group">
          <span className="foot-label">分辨率</span>
          <button
            type="button"
            className="res-chip"
            title={draft.mode === 'region' ? '点击重新选择区域' : undefined}
            onClick={() => {
              if (draft.mode === 'region') void window.lightrec.openRegion()
            }}
          >
            {size.text}
          </button>
          <span className="foot-label">帧率</span>
          <div className="fps">
            {[30, 60].map((fps) => (
              <button key={fps} type="button" className={draft.fps === fps ? 'on' : ''} onClick={() => patch({ fps: fps as 30 | 60 })}>
                {fps}
              </button>
            ))}
          </div>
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

function CameraPreview({ deviceName, shape, enabled }: { deviceName: string; shape: PipShape; enabled: boolean }) {
  const [hasVideo, setHasVideo] = useState(false)
  useEffect(() => {
    if (!enabled) {
      setHasVideo(false)
      return undefined
    }
    let stream: MediaStream | null = null
    let cancelled = false
    const video = document.getElementById('cam-preview') as HTMLVideoElement | null
    void (async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices()
        const videos = devices.filter((item) => item.kind === 'videoinput')
        const match = videos.find((item) => item.label && (deviceName.includes(item.label) || item.label.includes(deviceName.split('(')[0].trim())))
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: match ? { deviceId: { exact: match.deviceId } } : true,
        })
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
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
    }
  }, [deviceName, enabled])

  return (
    <div className={shape === 'circle' ? 'cam-preview circle' : 'cam-preview square'}>
      <video id="cam-preview" muted autoPlay playsInline style={{ opacity: hasVideo ? 1 : 0 }} />
      <div className="cam-fallback" />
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
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-h">
          <h2>选择窗口</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">×</button>
        </div>
        {!items && <p className="muted">正在读取窗口…</p>}
        {items && !items.length && <p className="muted">没有可录制的窗口</p>}
        <div className="window-grid">
          {items?.map((item) => (
            <button key={item.id} type="button" className={item.id === selected ? 'win on' : 'win'} onClick={() => onPick(item)}>
              {item.thumbnail ? <img src={item.thumbnail} alt="" /> : <span className="win-empty" />}
              <span>{item.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
