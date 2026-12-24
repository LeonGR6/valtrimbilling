// The words of the customer's proposal page (block B, step B5), apart from its screen so they
// can be tested (finding H-20b, 14 Dec 2026).

export const longProposalDate = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
  weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
})

// What the page says once the proposal no longer waits for the customer. An accepted visit no
// longer says "We emailed you a confirmation": the email may still be waiting for a retry, or
// the visit may have been accepted by phone with the coordinator.
// Finding H-06 (14 Dec 2026, decided by the user): an old link shows the visit as it is now.
// The server sends current (SUPERSEDED, VISIT, CANCELLED or CLOSED) and the current visit's
// day; a server without that change sends neither, and the page says what it said before.
const currentMessage = (proposal) => ({
  SUPERSEDED: 'Valtrim sent you a newer proposal for this visit. Please use the latest email from Valtrim.',
  VISIT: proposal.visit
    ? `Your service visit is confirmed for ${longProposalDate(proposal.visit.date)}, arrival window ${proposal.visit.windowLabel}.`
    : 'Your service visit is confirmed.',
  CANCELLED: 'This visit was cancelled. Valtrim will contact you.',
  CLOSED: 'This proposal is no longer available. Valtrim will contact you.',
}[proposal.current] ?? null)

// The heading above that message and its icon: CONFIRMED (green check), THANKS (check) or
// INFO (the visit changed).
export function answeredHeading(proposal) {
  if (proposal.current === 'SUPERSEDED') return { title: 'This proposal was replaced', icon: 'INFO' }
  if (proposal.current === 'CANCELLED') return { title: 'An update on your visit', icon: 'INFO' }
  if (proposal.current === 'CLOSED') return { title: 'Thank you', icon: 'INFO' }
  if (proposal.current === 'VISIT' || proposal.status === 'ACCEPTED') return { title: 'You are all set', icon: 'CONFIRMED' }
  return { title: 'Thank you', icon: 'THANKS' }
}

export function answeredMessage(proposal) {
  const current = currentMessage(proposal)
  if (current) return current
  const accepted = proposal.options.find((option) => option.accepted)
  return {
    ACCEPTED: accepted
      ? `Your service visit is confirmed for ${longProposalDate(accepted.date)}, arrival window ${accepted.windowLabel}.`
      : 'Your service visit is confirmed.',
    // The day the customer picked is held for them (2 Dec 2026).
    COUNTER_PROPOSED: proposal.picked
      ? `Thank you. We are holding ${longProposalDate(proposal.picked.date)}, arrival window ${proposal.picked.windowLabel}, for you, and Valtrim will confirm it with you shortly.`
      : 'Thank you. We received the day you chose, and Valtrim will confirm it with you shortly.',
    REJECTED: 'Thank you. Valtrim will call you to find another time.',
  }[proposal.status] ?? 'This proposal is no longer available. Valtrim will contact you.'
}

// The heading and the line below it while the proposal waits. When every offered day has
// started, the page no longer asks to confirm one with its button (there is none): it offers
// the other days and the call, open from the start.
export function waitingCopy(proposal) {
  const several = proposal.options.length > 1
  // "Hi Ana, we are…", or "We are…" with no name.
  const greet = (text) => (proposal.customerName ? `Hi ${proposal.customerName}, ${text}` : text[0].toUpperCase() + text.slice(1))
  const allStarted = proposal.options.length > 0 && proposal.options.every((option) => option.started)
  if (allStarted) {
    return {
      several,
      allStarted,
      title: several ? 'These days are no longer available' : 'This day is no longer available',
      intro: greet(`${several ? 'the days we offered have' : 'the day we offered has'} already started, so ${several ? 'they' : 'it'} can no longer be confirmed. ${
        proposal.alternatives.length ? 'Pick another day below, or ask Valtrim to call you.' : 'Ask Valtrim to call you below to find another time.'}`),
    }
  }
  return {
    several,
    allStarted,
    title: several ? 'Choose a day for your service visit' : 'Can we visit on this day?',
    intro: greet(`we are holding ${several ? 'these times' : 'this time'} for you. Confirm the one that works with its button.`),
  }
}

// Where the page says that an answer was not saved (22 Dec 2026): at the button the customer
// pressed, while it is still there. key: that button (option-2, alternative-0 or none). The
// proposal is read again after a failure, so its button may be gone: OTHERS is the heading of
// the other days, and TOP the start of the page.
export function answerErrorPlace(key, proposal) {
  if (proposal.status !== 'SENT') return 'TOP'
  if (key === 'none') return key
  if (key.startsWith('alternative-')) {
    return proposal.alternatives.some((alternative) => key === `alternative-${alternative.index}`) ? key : 'OTHERS'
  }
  return proposal.options.some((option) => key === `option-${option.number}` && !option.started) ? key : 'TOP'
}
