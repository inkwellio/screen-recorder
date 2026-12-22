import { useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_DEVICE_ID, type AppState, type DeviceInfo, type Hotkeys } from '../../shared/types'
import { Keys } from '../components/chrome'
import { IconAudio, IconCamera, IconChip, IconFolder, IconHotkey, IconLog, IconMic, IconSave, IconSpeaker } from '../components/icons'
import { Select } from '../components/Select'
import { ENCODER_NAMES, TIER_NAMES } from '../../shared/quality'
import { acceleratorFromEvent } from '../lib/format'

export function SettingsScreen({ state }: { state: AppState }) {
  const [listening, setListening] = useState<keyof Hotkeys | null>(null)
  const [hint, setHint] = useState<string | null>(null)

  useEffect(() => {
    if (!listening) return undefined
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
        setListening(null)
        setHint(null)
        return
      }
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

  const hotkeys: Array<{ key: keyof Hotkeys; label: string; desc: string }> = [
    { key: 'toggle', label: '开始 / 暂停', desc: '空闲时开始录制，录制中暂停或继续' },
    { key: 'stop', label: '停止录制', desc: '结束录制并进入导出' },
    { key: 'region', label: '选择区域', desc: '打开框选浮层，重新划定录制区域' },
  ]

  const withDefault = (kind: 'system' | 'mic', list: DeviceInfo[]): DeviceInfo[] => {
    if (state.platform !== 'win32' || (!list.length && state.devicesLoading)) return list
    const head: DeviceInfo = {
      id: DEFAULT_DEVICE_ID,
      name: list[0] ? `跟随系统默认（${list[0].name}）` : '跟随系统默认',
      kind,
    }
    return [head, ...list]
  }
  const systemDevices = withDefault('system', state.devices.system)
  const micDevices = withDefault('mic', state.devices.mic)

  return (
    <main className="settings">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p>热键、设备与保存位置会自动保存</p>
        </div>
      </div>
      <div className="settings-grid">
        <div className="side">
          <section className="card">
            <div className="card-h">
              <div className="card-title">
                <span className="icon-blob"><IconHotkey /></span>
                <span>
                  全局热键
                  <small>在任意全屏应用或游戏内均可触发</small>
                </span>
              </div>
            </div>
            <div className="rows">
              {hotkeys.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={listening === item.key ? 'row hotkey on' : 'row hotkey'}
                  onClick={() => {
                    setHint(null)
                    setListening(listening === item.key ? null : item.key)
                  }}
                >
                  <span className="row-label">
                    {item.label}
                    <small>{item.desc}</small>
                  </span>
                  {listening === item.key ? <span className="listening">请按下组合键…</span> : <Keys accel={state.settings.hotkeys[item.key]} />}
                </button>
              ))}
            </div>
            {hint ? <p className="hint">{hint}</p> : <p className="sub-hint">点击一行后按下新的组合键，按 Esc 取消</p>}
          </section>
          <section className="card">
            <div className="card-h">
              <div className="card-title">
                <span className="icon-blob"><IconSave /></span>
                <span>
                  保存文件夹
                  <small>导出的视频默认存放在这里</small>
                </span>
              </div>
            </div>
            <div className="path-row">
              <IconFolder />
              <span title={state.settings.saveDir}>{state.settings.saveDir}</span>
              <button type="button" className="btn-ghost" onClick={() => void window.lightrec.pickDirectory()}>更改</button>
            </div>
          </section>
          <section className="card">
            <div className="card-h">
              <div className="card-title">
                <span className="icon-blob"><IconLog /></span>
                <span>
                  诊断日志
                  <small>记录录制性能、音画同步与导出耗时，便于排查与优化</small>
                </span>
              </div>
            </div>
            <div className="path-row">
              <IconFolder />
              <span title={state.logDir}>{state.logDir}</span>
              <button type="button" className="btn-ghost" onClick={() => void window.lightrec.openLogDir()}>打开日志</button>
            </div>
          </section>
        </div>

        <div className="side">
          <section className="card">
            <div className="card-h">
              <div className="card-title">
                <span className="icon-blob"><IconAudio /></span>
                <span>
                  音频设备
                  <small>{state.platform === 'darwin' ? 'macOS 系统声音需选择 BlackHole 等虚拟声卡' : '指定系统回环输出与麦克风输入源'}</small>
                </span>
              </div>
            </div>
            <DeviceSelect
              label={state.platform === 'darwin' ? '系统声音（虚拟声卡输入）' : '系统声音（输出设备）'}
              value={state.settings.systemDeviceId}
              devices={systemDevices}
              loading={state.devicesLoading}
              icon={<IconSpeaker />}
              onChange={(systemDeviceId) => void window.lightrec.updateSettings({ systemDeviceId })}
            />
            <DeviceSelect
              label="麦克风（输入设备）"
              value={state.settings.micDeviceId}
              devices={micDevices}
              loading={state.devicesLoading}
              icon={<IconMic />}
              onChange={(micDeviceId) => void window.lightrec.updateSettings({ micDeviceId })}
            />
          </section>

          <section className="card">
            <div className="card-h">
              <div className="card-title">
                <span className="icon-blob"><IconCamera /></span>
                <span>
                  摄像头设备
                  <small>用于口播画中画的视频输入</small>
                </span>
              </div>
            </div>
            <DeviceSelect
              label="视频输入设备"
              value={state.settings.cameraDeviceId}
              devices={state.devices.camera}
              loading={state.devicesLoading}
              icon={<IconCamera />}
              onChange={(cameraDeviceId) => void window.lightrec.updateSettings({ cameraDeviceId })}
            />
          </section>

          <MachineCard state={state} />
        </div>
      </div>
    </main>
  )
}

function MachineCard({ state }: { state: AppState }) {
  const machine = state.machine
  const detecting = state.machineDetecting
  const encoders = machine?.h264.length
    ? machine.h264.map((encoder) => ENCODER_NAMES[encoder]).join('、') + (machine.hevc.length ? ' · 支持 HEVC' : '')
    : '不可用，使用软件编码'
  return (
    <section className="card">
      <div className="card-h">
        <div className="card-title">
          <span className="icon-blob"><IconChip /></span>
          <span>
            本机配置
            <small>自动画质根据这些信息选择帧率与色度</small>
          </span>
        </div>
        <button type="button" className="btn-ghost" disabled={detecting} onClick={() => void window.lightrec.redetectMachine()}>
          {detecting ? '检测中…' : '重新检测'}
        </button>
      </div>
      {!machine ? (
        <p className="sub-hint">{detecting ? '正在试编码并测试处理器性能，大约需要几秒钟…' : '尚未检测'}</p>
      ) : (
        <dl className="out-spec machine">
          <div><dt>处理器</dt><dd title={machine.cpuModel}>{machine.cpuModel} · {machine.threads} 线程</dd></div>
          <div><dt>显卡</dt><dd title={machine.gpuName}>{machine.gpuName}</dd></div>
          <div><dt>内存</dt><dd>{machine.memoryGb} GB</dd></div>
          <div><dt>硬件编码</dt><dd title={encoders}>{encoders}</dd></div>
          <div><dt>软件编码</dt><dd>1080p 约 {machine.x264Fps1080} fps</dd></div>
          <div><dt>性能档位</dt><dd><span className={`tier ${machine.tier}`}>{TIER_NAMES[machine.tier]}</span></dd></div>
        </dl>
      )}
    </section>
  )
}

function DeviceSelect({
  label,
  value,
  devices,
  loading,
  icon,
  onChange,
}: {
  label: string
  value: string
  devices: DeviceInfo[]
  loading: boolean
  icon: ReactNode
  onChange: (id: string) => void
}) {
  return (
    <Select
      label={label}
      emptyText={loading ? '正在读取设备…' : '未检测到设备'}
      value={value}
      icon={icon}
      onChange={onChange}
      options={devices.map((device) => ({
        value: device.id,
        label: device.name,
        hint: device.id.startsWith('dshow:') ? '兼容模式（DirectShow）' : undefined,
      }))}
    />
  )
}
