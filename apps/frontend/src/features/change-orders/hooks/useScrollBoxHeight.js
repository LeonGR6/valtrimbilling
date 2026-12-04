import { useEffect, useState } from 'react'

/**
 * The height of the box that scrolls the page `ref` is in, kept up to date while `enabled`: a pane that stays in
 * sight beside the page (the builder's PO) is as tall as that box. Null until it is measured.
 */
export function useScrollBoxHeight(ref, enabled) {
  const [height, setHeight] = useState(null)

  useEffect(() => {
    if (!enabled) return undefined
    let box = ref.current?.parentElement
    while (box && !/(auto|scroll)/.test(window.getComputedStyle(box).overflowY)) box = box.parentElement
    if (!box || typeof ResizeObserver === 'undefined') return undefined
    // It answers once when it starts looking, then each time the box changes.
    const observer = new ResizeObserver(() => setHeight(box.clientHeight))
    observer.observe(box)
    return () => observer.disconnect()
  }, [ref, enabled])

  return height
}
