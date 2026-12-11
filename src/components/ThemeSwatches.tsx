import { PROMPTER_THEMES, type PrompterTheme } from '../../shared/types'

/** Prompter theme picker: each swatch previews its panel and text colours. */
export function ThemeSwatches({
  value,
  onChange,
  compact = false,
}: {
  value: PrompterTheme
  onChange: (theme: PrompterTheme) => void
  /** One row of chips with the name inside, for tight layouts. */
  compact?: boolean
}) {
  return (
    <div className={compact ? 'theme-swatches compact' : 'theme-swatches'} role="radiogroup" aria-label="提词器主题">
      {PROMPTER_THEMES.map((theme) => (
        <button
          key={theme.id}
          type="button"
          role="radio"
          aria-checked={theme.id === value}
          className={theme.id === value ? 'theme-swatch on' : 'theme-swatch'}
          onClick={() => onChange(theme.id)}
        >
          <i style={{ background: `rgb(${theme.panel})`, color: `rgb(${theme.text})` }}>{compact ? theme.name : '文'}</i>
          {!compact && theme.name}
        </button>
      ))}
    </div>
  )
}
