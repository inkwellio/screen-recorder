import { useEffect, useRef, useState } from 'react'
import { DENOISE_LEVELS, type DenoiseLevel } from '../../shared/types'
import { Segmented } from './chrome'
import { IconPause, IconPlay } from './icons'

type Clip = 'raw' | 'denoised'

/**
 * Microphone noise reduction for the export, with A/B listening: each button renders a few seconds
 * of the mic track from the preview's current position (raw or denoised) and plays it.
 */
export function DenoiseControl({ level, currentTime, onPause }: { level: DenoiseLevel; currentTime: () => number; onPause: () => void }) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState<Clip | null>(null)
  const [loading, setLoading] = useState<Clip | null>(null)
  const [failed, setFailed] = useState(false)

  // A new level makes the last denoised clip stale.
  useEffect(() => {
    audioRef.current?.pause()
    setPlaying(null)
  }, [level])

  const play = async (clip: Clip) => {
    const audio = audioRef.current
    if (!audio) return
    if (playing === clip) {
      audio.pause()
      setPlaying(null)
      return
    }
    audio.pause()
    onPause()
    setFailed(false)
    setLoading(clip)
    const url = await window.lightrec.denoiseClip(currentTime(), clip === 'raw' ? 'off' : level)
    setLoading(null)
    if (!url) {
      setFailed(true)
      return
    }
    audio.src = url
    await audio.play().catch(() => setFailed(true))
    setPlaying(clip)
  }

  const button = (clip: Clip, label: string, disabled = false) => (
    <button type="button" className={playing === clip ? 'ab-btn on' : 'ab-btn'} disabled={disabled || loading !== null} onClick={() => void play(clip)}>
      {playing === clip ? <IconPause /> : <IconPlay />}
      {loading === clip ? '生成中…' : label}
    </button>
  )

  return (
    <div className="denoise">
      <div className="denoise-h">
        <span className="row-label">
          麦克风降噪
          <small>只处理麦克风音轨，录制的原声不会改变</small>
        </span>
        <Segmented<DenoiseLevel>
          size="sm"
          label="麦克风降噪"
          value={level}
          onChange={(micDenoise) => void window.lightrec.updateSettings({ micDenoise })}
          options={DENOISE_LEVELS.map((item) => ({ id: item.id, label: item.name }))}
        />
      </div>
      <div className="denoise-ab">
        <span className="denoise-hint">{failed ? '试听生成失败，请重试' : '从当前播放位置试听 8 秒'}</span>
        {button('raw', '原声')}
        {button('denoised', '降噪后', level === 'off')}
      </div>
      <audio ref={audioRef} onEnded={() => setPlaying(null)} onPause={() => setPlaying(null)} hidden />
    </div>
  )
}
