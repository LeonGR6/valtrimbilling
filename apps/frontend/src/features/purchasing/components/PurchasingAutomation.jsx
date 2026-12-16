import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material'

import { CatalogSkeletonRows } from '../../../components/common/CatalogPage'
import {
  AUTOMATION_SWITCHES,
  dash,
  describeSettingChange,
  formatRunTime,
} from '../services/purchasingRecord.js'
import {
  getPurchasingSettings,
  listPurchasingSettingChanges,
  setPurchasingRunTime,
  setPurchasingSwitch,
} from '../services/purchasingRepository.js'

const boxSx = { border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }

const dateTime = (value) => (value
  ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '—')

/**
 * The PO Check automation: the three switches of the cut-over, the time of the scheduled run, and who changed
 * them. Each switch asks first and says what it does.
 */
export default function PurchasingAutomation({ runs, onChanged }) {
  const [settings, setSettings] = useState(null)
  const [changes, setChanges] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [time, setTime] = useState('')

  const load = useCallback(async () => {
    try {
      const [saved, log] = await Promise.all([getPurchasingSettings(), listPurchasingSettingChanges()])
      setSettings(saved)
      onChanged?.(saved)
      setTime(String(saved?.scheduled_run_time ?? '08:00').slice(0, 5))
      setChanges(log)
    } catch (loadError) {
      setError(loadError.message)
      setChanges((current) => current ?? [])
    }
  }, [onChanged])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of the tab's data
    load()
  }, [load])

  const applySwitch = async () => {
    setSaving(true)
    setError(null)
    try {
      await setPurchasingSwitch(confirm.item.key, confirm.enabled)
      setNotice(`${confirm.item.label} turned ${confirm.enabled ? 'on' : 'off'}.`)
      setConfirm(null)
      await load()
    } catch (saveError) {
      setError(saveError.message)
      setConfirm(null)
    } finally {
      setSaving(false)
    }
  }

  const saveTime = async () => {
    setSaving(true)
    setError(null)
    try {
      await setPurchasingRunTime(time)
      setNotice(`The scheduled run is at ${formatRunTime(time)} (California) from now on.`)
      await load()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  const savedTime = String(settings?.scheduled_run_time ?? '').slice(0, 5)
  const scheduledRuns = (runs ?? []).filter((run) => run.trigger === 'SCHEDULED').slice(0, 5)

  return (
    <Stack spacing={2}>
      <Alert severity="info">
        Cut-over from the outside PO Check automation: run both side by side for a few days with only Scheduled runs on
        (the Events tab compares the lines with Google every morning), then turn the outside automation off, and only
        then turn Calendar writes and Report emails on. Turning them off again hands everything back.
      </Alert>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice(null)}>{notice}</Alert>}

      <Box sx={boxSx}>
        {AUTOMATION_SWITCHES.map((item, index) => {
          const enabled = Boolean(settings?.[item.key])
          return (
            <Stack
              key={item.key}
              direction="row"
              spacing={2}
              sx={{ p: 2, alignItems: 'center', justifyContent: 'space-between', borderTop: index ? 1 : 0, borderColor: 'divider' }}
            >
              <Box>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>{item.label}</Typography>
                  <Chip size="small" variant="outlined" color={enabled ? 'success' : 'default'} label={enabled ? 'On' : 'Off'} />
                </Stack>
                <Typography variant="body2" color="text.secondary">{enabled ? item.on : item.off}</Typography>
              </Box>
              <Switch
                checked={enabled}
                disabled={settings === null || saving}
                onChange={(event) => setConfirm({ item, enabled: event.target.checked })}
                slotProps={{ input: { 'aria-label': item.label } }}
              />
            </Stack>
          )
        })}
      </Box>

      <Box sx={{ ...boxSx, p: 2 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 1 }}>Scheduled run time</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
          <TextField
            type="time"
            size="small"
            value={time}
            onChange={(event) => setTime(event.target.value)}
            slotProps={{ htmlInput: { min: '05:00', max: '11:00', step: 300 } }}
            helperText="California time, Monday to Friday, not on US federal holidays"
          />
          <Button variant="outlined" onClick={saveTime} disabled={saving || !time || time === savedTime}>Save time</Button>
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          The outside automation runs at 8:00 AM. Side by side, 8:15 AM lets the app compare with what it wrote that
          morning; after the cut-over, 8:00 AM. A run that stops is tried again 15 minutes later, three times at most.
        </Typography>
        {scheduledRuns.length > 0 && (
          <Typography variant="body2" sx={{ mt: 1 }}>
            Last scheduled runs: {scheduledRuns.map((run) => `${dateTime(run.started_at)} ${run.status === 'SUCCESS' ? 'done' : run.status === 'FAILED' ? 'stopped' : 'running'}`).join(' · ')}
          </Typography>
        )}
      </Box>

      <Box>
        <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 1 }}>Changes</Typography>
        <TableContainer sx={boxSx}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>When</TableCell>
                <TableCell>Change</TableCell>
                <TableCell>By</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {changes === null && <CatalogSkeletonRows columns={3} />}
              {changes?.length === 0 && (
                <TableRow><TableCell colSpan={3}><Typography variant="body2" color="text.secondary">Nothing changed yet: everything is off.</Typography></TableCell></TableRow>
              )}
              {changes?.map((change) => (
                <TableRow key={change.id}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateTime(change.changed_at)}</TableCell>
                  <TableCell>{describeSettingChange(change)}</TableCell>
                  <TableCell>{dash(change.changed_by_user?.name)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      <Dialog open={Boolean(confirm)} onClose={() => !saving && setConfirm(null)} maxWidth="sm" fullWidth>
        <DialogTitle>{confirm && `Turn ${confirm.item.label} ${confirm.enabled ? 'on' : 'off'}?`}</DialogTitle>
        <DialogContent>
          <DialogContentText>{confirm && (confirm.enabled ? confirm.item.confirmOn : confirm.item.confirmOff)}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)} disabled={saving}>Cancel</Button>
          <Button variant="contained" color={confirm?.enabled ? 'primary' : 'inherit'} onClick={applySwitch} disabled={saving}>
            {confirm?.enabled ? 'Turn on' : 'Turn off'}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
