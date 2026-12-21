import { useState } from 'react'
import { Alert, Box, Button, Checkbox, Chip, Paper, Stack, Typography } from '@mui/material'
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded'
import { getBuilderDateConfiguration } from '../../builders/data/builders.js'
import { formatDate } from '../../draw-invoice/utils/drawInvoiceFormatters.js'
import HyphenChanges from '../../hyphen-orders/components/HyphenChanges.jsx'
import { acknowledgeHyphen } from '../../hyphen-orders/services/hyphenOperationRepository.js'
import { calendarEventSchema } from '../schemas/calendarEventSchema.js'
import { describeNotice, noticeItems } from '../utils/dateNotice.js'
import { applyHyphenDates, followingChanges } from '../utils/hyphenDates.js'
import DateNoticeDialog from './DateNoticeDialog.jsx'
import { findJobBuilder } from './calendarSchedulerUtils.js'

function reasonText(item) {
  return {
    past: 'Our date already passed, so the work is probably done.',
    confirmed: 'This date is confirmed by the superintendent.',
    partial: `Only ${item.coveredCount} of its ${item.lotCount} Lots have an order from Hyphen.`,
  }[item.reason] ?? null
}

function PhaseDates({ group, configuration, today, busy, onSave, onKeep }) {
  const { draft, items } = group
  // What Hyphen should not decide alone starts unticked.
  const [chosen, setChosen] = useState(() => new Set(items.filter((item) => !item.reason).map((item) => item.key)))
  const picked = items.filter((item) => chosen.has(item.key))
  const moved = applyHyphenDates(draft, picked, { configuration, today })
  const following = followingChanges(draft, moved, picked)

  const toggle = (key) => setChosen((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })

  return (
    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
      <Typography sx={{ fontWeight: 700 }}>Job {draft.jobCode} · {draft.community}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {[draft.phase, draft.building].filter(Boolean).join(' · ')} · Lots {draft.lotStart}–{draft.lotEnd}
      </Typography>
      <Stack spacing={1}>
        {items.map((item) => (
          <Stack key={item.key} direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
            <Checkbox
              size="small"
              checked={chosen.has(item.key)}
              disabled={busy}
              onChange={() => toggle(item.key)}
              slotProps={{ input: { 'aria-label': `Move ${item.eventType} to ${formatDate(item.to)}` } }}
              sx={{ p: 0.25 }}
            />
            <Box>
              <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography sx={{ fontWeight: 700 }}>{item.eventType}</Typography>
                <Typography color="text.secondary">{formatDate(item.from)}</Typography>
                <ArrowForwardRoundedIcon fontSize="small" color="action" titleAccess="to" />
                <Typography sx={{ fontWeight: 700 }}>{formatDate(item.to)}</Typography>
                {item.until > item.to && (
                  <Typography variant="body2" color="text.secondary">Hyphen has it until {formatDate(item.until)}</Typography>
                )}
              </Stack>
              {item.reason && <Typography variant="body2" color="warning.main">{reasonText(item)}</Typography>}
            </Box>
          </Stack>
        ))}
      </Stack>
      {following.length > 0 && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          These move with it: {following.map((change) => `${change.label} ${formatDate(change.from)} → ${formatDate(change.to)}`).join(', ')}.
        </Typography>
      )}
      <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
        <Button variant="contained" disabled={busy || picked.length === 0} onClick={() => onSave(moved, picked)}>
          {busy ? 'Saving…' : `Confirm the new ${items.length === 1 ? 'date' : 'dates'}`}
        </Button>
        <Button color="inherit" disabled={busy} onClick={() => onKeep(items)}>
          Keep our {items.length === 1 ? 'date' : 'dates'}
        </Button>
      </Stack>
    </Paper>
  )
}

/**
 * What Hyphen says of the Calendar: orders changed or cancelled that are still scheduled, and the events the builders
 * have on another date, already worked out. A person confirms; nothing moves alone. Then the email that asks the
 * Superintendent to confirm the new date opens, to read and send. `notices` are the last ones, with their answers.
 */
export default function HyphenDates({ groups, error, jobs, builders, today, changes, notices, onSaveActivity, onSaved, onReload, onNoticeSent }) {
  const [busyId, setBusyId] = useState(null)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState(null)

  const run = async (group, work) => {
    setBusyId(group.activityId)
    setFailure('')
    try {
      await work()
    } catch (workError) {
      setFailure(workError.message)
    } finally {
      setBusyId(null)
    }
  }
  const save = (group) => (moved, picked) => run(group, async () => {
    // The same check as the event's own form.
    const checked = calendarEventSchema.safeParse(moved)
    if (!checked.success) throw new Error(checked.error.issues[0].message)
    await onSaveActivity(checked.data)
    setNotice({
      activityId: group.activityId,
      items: noticeItems(group.draft, moved, picked.map((item) => item.scheduleId)),
    })
    onSaved(`Job ${group.draft.jobCode}: ${picked.map((item) => `${item.eventType} moved to ${formatDate(item.to)}`).join(', ')}.`)
  })
  const keep = (group) => (items) => run(group, async () => {
    await acknowledgeHyphen('DATE', items.map((item) => item.key))
    onReload()
  })

  return (
    // The Calendar page clips its content, so this tab scrolls on its own.
    <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: { xs: 2.5, md: 4 } }}>
      <Stack spacing={2} sx={{ maxWidth: 860 }}>
        <HyphenChanges area="calendar" {...changes} />
        {error && (
          <Alert severity="error" action={<Button color="inherit" onClick={onReload}>Retry</Button>}>{error}</Alert>
        )}
        {failure && <Alert severity="error" onClose={() => setFailure('')}>{failure}</Alert>}
        {groups.length > 0 ? (
          <Typography sx={{ fontWeight: 600 }}>
            The builder has other dates in Hyphen. Check them and confirm: nothing moves until you do.
          </Typography>
        ) : !error && (
          <Typography color="text.secondary">
            No dates to check. When a builder asks for another one in Hyphen, it shows up here.
          </Typography>
        )}
        {groups.map((group) => (
          <PhaseDates
            key={`${group.activityId}:${group.items.map((item) => item.key).join()}`}
            group={group}
            configuration={getBuilderDateConfiguration(findJobBuilder(jobs.find((job) => job.id === group.jobId), builders))}
            today={today}
            busy={busyId === group.activityId}
            onSave={save(group)}
            onKeep={keep(group)}
          />
        ))}
        {notices.length > 0 && (
          <Box component="section">
            <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 700, mb: 0.5 }}>Sent to Superintendents</Typography>
            <Stack spacing={0.75}>
              {notices.map((sent) => {
                const { tone, text } = describeNotice(sent, formatDate)
                return (
                  <Stack key={sent.id} direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                    <Chip
                      size="small"
                      variant="outlined"
                      color={tone}
                      label={{ success: 'Confirmed', warning: 'Changed', info: 'Waiting', default: 'No answer' }[tone]}
                      sx={{ minWidth: 88 }}
                    />
                    <Typography variant="body2">
                      <strong>Job {sent.jobCode} · {sent.community}, Phase {sent.phaseCode}.</strong> {text}
                      {sent.note ? ` "${sent.note}"` : ''}
                    </Typography>
                  </Stack>
                )
              })}
            </Stack>
          </Box>
        )}
      </Stack>
      {notice && (
        <DateNoticeDialog
          notice={notice}
          onClose={() => setNotice(null)}
          onSent={(message) => { setNotice(null); onNoticeSent(message) }}
        />
      )}
    </Box>
  )
}
