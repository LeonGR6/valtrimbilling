import { useEffect, useRef, useState } from 'react'

import { useAuth } from '../../auth/context/useAuth.js'
import {
  canScheduleChangeOrderEvents,
  eventsCreatedNotice,
  linesNeedingEvent,
} from '../services/changeOrderEventRecord.js'
import { getChangeOrder, listChangeOrderEvents } from '../services/changeOrderRepository.js'
import ApprovedEmailDialog from './ApprovedEmailDialog.jsx'
import ChangeOrderEventDialog from './ChangeOrderEventDialog.jsx'

/**
 * What follows the approval of an Extra / CO, one question after the other:
 *
 *   1. the email that tells the Job Coordinator and Scheduling what was approved (send it, or not);
 *   2. the event of their own on the Calendar for the lines that are not charged with an EXT, DM or HW
 *      event: one for the whole Extra / CO or one for each line, now or later.
 *
 * The second only shows when there is a line waiting and the person may schedule. `onFinished(notices)`
 * runs once both are answered, with what was done ("Email sent to…", "The CO event was created…");
 * nothing was done when it is empty.
 */
export default function ChangeOrderApprovalSteps({ changeOrderId, onFinished }) {
  const { profile } = useAuth()
  const maySchedule = canScheduleChangeOrderEvents(profile?.roles)
  // The lines still waiting for an event, read while the email is reviewed: null until known.
  const [waiting, setWaiting] = useState(null)
  const [step, setStep] = useState('email') // 'email' | 'events'
  const [notices, setNotices] = useState([])

  useEffect(() => {
    let cancelled = false
    if (!maySchedule) return undefined

    Promise.all([getChangeOrder(changeOrderId), listChangeOrderEvents(changeOrderId)])
      .then(([order, events]) => {
        if (cancelled) return
        setWaiting({ order, lines: order ? linesNeedingEvent(order.lines, events) : [] })
      })
      // The events can still be scheduled from the Extra / CO or from the Calendar.
      .catch(() => {
        if (!cancelled) setWaiting({ order: null, lines: [] })
      })

    return () => {
      cancelled = true
    }
  }, [changeOrderId, maySchedule])

  const known = !maySchedule || waiting !== null
  const hasEvents = maySchedule && (waiting?.lines.length ?? 0) > 0

  // Told once, however it ends.
  const finished = useRef(false)
  const finish = (said) => {
    if (finished.current) return
    finished.current = true
    onFinished(said)
  }

  const afterEmail = (said) => {
    if (said) setNotices((current) => [...current, said])
    setStep('events')
  }

  // The email is answered and there is nothing to schedule (or it could not be read): that was all. It
  // waits for the lines when the email was answered before they were read.
  useEffect(() => {
    if (step === 'events' && known && !hasEvents) finish(notices)
  })

  if (step === 'email') {
    return (
      <ApprovedEmailDialog
        changeOrderId={changeOrderId}
        step={hasEvents ? 'Approved · Step 1 of 2' : 'Approved'}
        skipLabel={hasEvents ? "Don't send, continue" : "Don't send"}
        onClose={() => afterEmail('')}
        onSent={afterEmail}
      />
    )
  }

  if (!hasEvents) return null

  return (
    <ChangeOrderEventDialog
      order={waiting.order}
      lines={waiting.lines}
      step="Approved · Step 2 of 2"
      cancelLabel="Schedule later"
      onClose={() => finish(notices)}
      onSaved={(_, result) => finish([...notices, eventsCreatedNotice(result?.count ?? 1)])}
    />
  )
}
