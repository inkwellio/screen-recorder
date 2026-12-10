import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconCheck } from './icons'

export interface SelectOption {
  value: string
  label: string
  hint?: string
}

const MENU_MAX = 264
const GAP = 6

/**
 * A styled replacement for <select>. The native popup is drawn by the OS and
 * cannot be themed, so the list is rendered in a portal with fixed positioning
 * (it escapes scrolling cards) and flips above the trigger when space is short.
 */
export function Select({
  label,
  value,
  options,
  onChange,
  icon,
  placeholder = '请选择',
  emptyText = '未检测到设备',
}: {
  label: string
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  icon?: ReactNode
  placeholder?: string
  emptyText?: string
}) {
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number; up: boolean } | null>(null)

  const selectedIndex = options.findIndex((option) => option.value === value)
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null
  const disabled = options.length === 0

  const place = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const below = window.innerHeight - rect.bottom - GAP - 8
    const above = rect.top - GAP - 8
    const up = below < Math.min(MENU_MAX, options.length * 40 + 12) && above > below
    setPos({
      left: rect.left,
      width: rect.width,
      top: up ? undefined : rect.bottom + GAP,
      bottom: up ? window.innerHeight - rect.top + GAP : undefined,
      maxHeight: Math.max(120, Math.min(MENU_MAX, up ? above : below)),
      up,
    })
  }, [options.length])

  const openMenu = () => {
    if (disabled) return
    setActive(selectedIndex >= 0 ? selectedIndex : 0)
    place()
    setOpen(true)
  }

  const close = (refocus = true) => {
    setOpen(false)
    if (refocus) triggerRef.current?.focus()
  }

  const choose = (index: number) => {
    const option = options[index]
    if (option && option.value !== value) onChange(option.value)
    close()
  }

  // Close on outside press, window resize, or any scroll outside the menu.
  useEffect(() => {
    if (!open) return undefined
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      close(false)
    }
    const onScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return
      close(false)
    }
    const onResize = () => close(false)
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('blur', onResize)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', onResize)
    }
  }, [open])

  // Keep the highlighted option in view while navigating with the keyboard.
  useLayoutEffect(() => {
    if (!open) return
    const node = menuRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)
    node?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const onKeyDown = (event: KeyboardEvent) => {
    if (disabled) return
    if (!open) {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault()
        openMenu()
      }
      return
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        setActive((index) => Math.min(options.length - 1, index + 1))
        break
      case 'ArrowUp':
        event.preventDefault()
        setActive((index) => Math.max(0, index - 1))
        break
      case 'Home':
        event.preventDefault()
        setActive(0)
        break
      case 'End':
        event.preventDefault()
        setActive(options.length - 1)
        break
      case 'Enter':
      case ' ':
        event.preventDefault()
        choose(active)
        break
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        close()
        break
      case 'Tab':
        close(false)
        break
    }
  }

  return (
    <div className="select-block">
      <span id={`${id}-label`}>{label}</span>
      <button
        ref={triggerRef}
        type="button"
        className={`select-trigger${open ? ' open' : ''}${disabled ? ' empty' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-controls={open ? `${id}-menu` : undefined}
        aria-activedescendant={open ? `${id}-opt-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onKeyDown}
      >
        {icon && <span className="select-icon">{icon}</span>}
        <span id={`${id}-value`} className="select-value" title={selected?.label}>
          {disabled ? emptyText : selected?.label ?? placeholder}
        </span>
        <svg className="select-chevron" viewBox="0 0 16 16" aria-hidden>
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && pos && createPortal(
        <div
          ref={menuRef}
          id={`${id}-menu`}
          role="listbox"
          aria-labelledby={`${id}-label`}
          className={pos.up ? 'select-menu up' : 'select-menu'}
          style={{ left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value
            return (
              <div
                key={option.value}
                id={`${id}-opt-${index}`}
                data-index={index}
                role="option"
                aria-selected={isSelected}
                className={`select-option${index === active ? ' active' : ''}${isSelected ? ' selected' : ''}`}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
              >
                <span className="select-option-text">
                  {option.label}
                  {option.hint && <small>{option.hint}</small>}
                </span>
                {isSelected && <IconCheck className="select-check" />}
              </div>
            )
          })}
        </div>,
        document.body,
      )}
    </div>
  )
}
