import { useEffect, useState } from 'react'
import type { AppState, Hotkeys } from '../../shared/types'
import { IconAudio, IconCamera, IconHotkey, IconSave } from '../components/icons'
import { acceleratorFromEvent } from '../lib/format'

export function SettingsScreen({ state }: { state: AppState }) {
  const [listening, setListening] = useState<keyof Hotkeys | null>(null)
  const [hint, setHint] = useState<string | null>(null)

  useEffect(() => {
    if (!listening) return undefined
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const accel = acceleratorFromEvent(event)
      if (!accel) return
      const others = (Object.entries(state.settings.hotkeys) as Array<[keyof Hotkeys, string]>).filter(([key]) => key !== listening)
      if (others.some(([, value]) => value === accel)) {
        setHint('这个快捷键已经用于其他操作')
        return
      }
      setHint(null)
      setListening(null)
      void window.lightrec.updateSettings({ hotkeys: { ...state.settings.hotkeys, [listening]: accel } })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [listening, state.settings.hotkeys])

  return (
    <main className="settings">
      <div className="settings-grid">
        <section className="card">
          <div className="card-title">
            <span className="icon-blob"><IconHotkey /></span>
            <span>
              全局热键
              <small>在任意全屏应用或游戏内均可触发</small>
            </span>
          </div>
          <HotkeyRow label="开始 / 暂停" value={listening === 'toggle' ? '请按下快捷键' : state.settings.hotkeys.toggle} active={listening === 'toggle'} onClick={() => setListening('toggle')} />
          <HotkeyRow label="停止" value={listening === 'stop' ? '请按下快捷键' : state.settings.hotkeys.stop} active={listening === 'stop'} onClick={() => setListening('stop')} />
          <HotkeyRow label="选择区域" value={listening === 'region' ? '请按下快捷键' : state.settings.hotkeys.region} active={listening === 'region'} onClick={() => setListening('region')} />
          {hint && <p className="hint">{hint}</p>}
        </section>

        <section className="card">
          <div className="card-title">
            <span className="icon-blob"><IconAudio /></span>
            <span>
              音频设备
              <small>指定系统回环输出与麦克风输入源</small>
            </span>
          </div>
          <label className="select-block">
            <span>系统声音（输出设备）</span>
            <select
              value={state.settings.systemDeviceId}
              onChange={(event) => void window.lightrec.updateSettings({ systemDeviceId: event.target.value })}
            >
              {state.devices.system.length === 0 && <option value="">未检测到设备</option>}
              {state.devices.system.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
            </select>
          </label>
          <label className="select-block">
            <span>麦克风（输入设备）</span>
            <select
              value={state.settings.micDeviceId}
              onChange={(event) => void window.lightrec.updateSettings({ micDeviceId: event.target.value })}
            >
              {state.devices.mic.length === 0 && <option value="">未检测到设备</option>}
              {state.devices.mic.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
            </select>
          </label>
        </section>

        <section className="card">
          <div className="card-title">
            <span className="icon-blob"><IconSave /></span>
            <span>
              保存文件夹
              <small>录制完成的视频与独立音轨默认存放位置</small>
            </span>
          </div>
          <div className="path-row">
            <span>{state.settings.saveDir}</span>
            <button type="button" onClick={() => void window.lightrec.pickDirectory()}>更改位置</button>
          </div>
        </section>

        <section className="card">
          <div className="card-title">
            <span className="icon-blob"><IconCamera /></span>
            <span>
              摄像头设备
              <small>选择用于口播画中画的默认视频输入</small>
            </span>
          </div>
          <label className="select-block">
            <span>视频输入设备</span>
            <select
              value={state.settings.cameraDeviceId}
              onChange={(event) => void window.lightrec.updateSettings({ cameraDeviceId: event.target.value })}
            >
              {state.devices.camera.length === 0 && <option value="">未检测到设备</option>}
              {state.devices.camera.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
            </select>
          </label>
        </section>
      </div>
    </main>
  )
}

function HotkeyRow({ label, value, active, onClick }: { label: string; value: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" className={active ? 'hotkey on' : 'hotkey'} onClick={onClick}>
      <span>{label}</span>
      <kbd>{value}</kbd>
    </button>
  )
}
