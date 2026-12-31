import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Box, Button, Portal } from '@mui/material'

import { useAuth } from '../../../features/auth/context/useAuth.js'
import { addToast, durationOf, splitToasts, staysOpen, toToast } from './toastQueue.js'
import { ToastsContext } from './toastsContext.js'

function Toast({ toast, paused, onClose }) {
  const { id } = toast
  const timed = !staysOpen(toast)
  const duration = durationOf(toast)
  useEffect(() => {
    if (!timed || paused) return undefined
    const timer = setTimeout(() => onClose(id), duration)
    return () => clearTimeout(timer)
  }, [id, timed, duration, paused, onClose])

  return (
    <Alert
      severity={toast.severity} variant="filled" onClose={() => onClose(id)} role={timed ? 'status' : 'alert'}
      sx={{
        boxShadow: 6, overflowWrap: 'anywhere', pointerEvents: 'auto',
        '@media (prefers-reduced-motion: no-preference)': { animation: 'toast-in 180ms ease-out' },
        '@keyframes toast-in': { from: { opacity: 0, transform: 'translateY(8px)' }, to: { opacity: 1, transform: 'none' } },
      }}
    >
      {toast.text}
      {toast.action && (
        <Button color="inherit" size="small" variant="outlined" onClick={() => { onClose(id); toast.action.onClick() }} sx={{ display: 'block', mt: 1 }}>{toast.action.label}</Button>
      )}
    </Alert>
  )
}

/** The notices of the app, over every page: changing the page does not take them away, and pointing at them holds them. */
export default function ToastsProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const [paused, setPaused] = useState(false)
  const nextId = useRef(1)

  const personId = useAuth().profile?.id ?? null
  // What one person did is not told to the next one who signs in here.
  useEffect(() => () => setToasts([]), [personId])

  const toast = useCallback((value, severity) => {
    const notice = toToast(value, severity)
    if (!notice) return
    const id = nextId.current
    nextId.current += 1
    setToasts((current) => addToast(current, { id, ...notice }))
  }, [])
  const close = useCallback((id) => setToasts((current) => current.filter((other) => other.id !== id)), [])
  const { shown, waiting } = useMemo(() => splitToasts(toasts), [toasts])

  return (
    <ToastsContext.Provider value={toast}>
      {children}
      {shown.length > 0 && (
        <Portal>
          <Box
            role="region" aria-label="Notices" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
            onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
            sx={{
              position: 'fixed', zIndex: 'snackbar', right: { xs: 12, sm: 24 }, left: { xs: 12, sm: 'auto' }, top: { xs: 64, sm: 'auto' }, bottom: { sm: 96 },
              width: { sm: 420 }, maxHeight: 'calc(100vh - 176px)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1,
            }}
          >
            {shown.map((item) => <Toast key={item.id} toast={item} paused={paused} onClose={close} />)}
            {(waiting > 0 || shown.length > 2) && (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                {waiting > 0 && <Alert severity="info" icon={false} sx={{ flex: 1, py: 0, boxShadow: 6 }}>{waiting} more to show</Alert>}
                <Button size="small" variant="contained" color="inherit" onClick={() => { setToasts([]); setPaused(false) }}>Close all</Button>
              </Box>
            )}
          </Box>
        </Portal>
      )}
    </ToastsContext.Provider>
  )
}
