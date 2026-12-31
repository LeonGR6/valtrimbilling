import { createContext, useContext } from 'react'

export const ToastsContext = createContext(null)

/**
 * `toast(text, severity = 'success')` or `toast({ message, severity, persist, action: { label, onClick } })` shows a notice
 * over every page. Several at once are all seen, one under the other; an error or a warning stays until it is closed.
 */
export function useToast() {
  const toast = useContext(ToastsContext)
  if (!toast) throw new Error('useToast must be used within ToastsProvider.')
  return toast
}
