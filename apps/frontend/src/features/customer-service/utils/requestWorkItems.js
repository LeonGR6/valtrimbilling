import {
  calculateGeneralFixDuration,
  maxRequestedWorkItemDescriptionCharacters,
  maxServiceDurationMinutes,
  renumberRequestedWorkItems,
} from './newRequestPrototype.js'
import { describedRequestedWorkItemCount } from './requestFormValues.js'

// The work items of the request window and the duration they suggest (M9 block 5, 8 Dec 2026).

// A General fix takes its duration from the described items until someone types one; null
// means the duration stays as it is.
export function autoDurationFor(items, { serviceTask, manualDuration }) {
  if (serviceTask !== 'GENERAL_FIX' || manualDuration) return null
  return calculateGeneralFixDuration(describedRequestedWorkItemCount(items))
}

export function withWorkItemChanged(items, itemIndex, values) {
  return items.map((item, index) => (index === itemIndex ? { ...item, ...values } : item))
}

export function withoutWorkItem(items, itemIndex) {
  return renumberRequestedWorkItems(items.filter((_, index) => index !== itemIndex))
}

// The item that stays open after one is deleted: the same position, or the one before when
// the last was deleted; an open item after the deleted one moves up with it.
export function expandedIndexAfterRemoval(currentIndex, removedIndex, remainingCount) {
  if (remainingCount === 0) return null
  if (currentIndex === removedIndex) return Math.min(removedIndex, remainingCount - 1)
  if (currentIndex > removedIndex) return currentIndex - 1
  return currentIndex
}

export function workItemDescriptionCounter(description) {
  return `${description.length.toLocaleString('en-US')} / ${maxRequestedWorkItemDescriptionCharacters.toLocaleString('en-US')}`
}

// e.g. "items 1, 3; items 2, 4"
export function duplicateWorkItemsText(duplicates) {
  return duplicates.map((entry) => `items ${entry.itemNumbers.join(', ')}`).join('; ')
}

export function durationHelperText({ planningLocked, serviceTask, manualDuration, describedCount }) {
  if (planningLocked) return 'Locked · existing planning is preserved'
  const suggested = calculateGeneralFixDuration(describedCount)
  const items = `${describedCount} described ${describedCount === 1 ? 'item' : 'items'}`
  const source = serviceTask === 'GENERAL_FIX'
    ? manualDuration
      ? `Manual duration · ${suggested} minutes suggested for ${items}`
      : `${suggested} minutes for ${items} · updates automatically`
    : 'Suggested by the selected task · editable'
  return `${source} · Max ${maxServiceDurationMinutes} so work and pickup fit the arrival window`
}
