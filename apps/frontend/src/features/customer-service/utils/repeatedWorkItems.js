// Work items of one email that may be the same work (23 Dec 2026). The email's text, its PDF and
// its photos are read apart, and the import joins only the works written exactly the same, so one
// door can arrive three times. This only warns and says where each work was read: the text
// sometimes asks for something the PDF does not list, so nothing is deleted on its own.

const oneLine = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '')
const sameText = (value) => oneLine(value).toLowerCase()
const list = (value) => (Array.isArray(value) ? value : [])

// Words that say nothing about which work it is: grammar, positions and what is asked for.
const COMMON_WORDS = new Set((
  'the and but not does doesnt did didnt will wont dont cant cannot isnt that this these those with when where while from for '
  + 'has have had are was were all any its there theres may might also into onto over under near next out off '
  + 'please need currently look see side left right top bottom corner middle one two both each '
  + 'adjust repair replace fix install check inspect correct work item service issue problem homeowner customer'
).split(' '))
const PLACES = new Set((
  'primary bedroom bathroom kitchen pantry garage laundry closet hall entry back patio living dining office den loft '
  + 'stair powder guest nook family basement attic'
).split(' '))
const SAME_WORD = {
  master: 'primary', bath: 'bathroom', hallway: 'hall', entrance: 'entry', front: 'entry', rear: 'back', staircase: 'stair',
}

// "Doors", "door" and "adjustment", "adjusted" count as the same word.
function wordRoot(word) {
  const known = SAME_WORD[word] ?? word
  const root = known.replace(/(?:ments?|ing|ed|es|s)$/u, '').replace(/e$/u, '')
  return root.length >= 3 ? root : known
}
const COMMON_ROOTS = new Set([...COMMON_WORDS].map(wordRoot))
const PLACE_ROOTS = new Set([...PLACES].map(wordRoot))

function workWords(description) {
  const words = oneLine(description).toLowerCase().replace(/['’]/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(words.filter((word) => word.length >= 3).map(wordRoot).filter((root) => !COMMON_ROOTS.has(root)))
}

function sharedWords(left, right) {
  const shared = [...left].filter((word) => right.has(word))
  const places = (words) => [...words].filter((word) => PLACE_ROOTS.has(word))
  // The kitchen door and the bathroom door are two works, even with the same problem.
  if (places(left).length && places(right).length && !shared.some((word) => PLACE_ROOTS.has(word))) return 0
  return shared.length
}

// PDF first: it is the Builder's own list, so the text and the photos are compared against it.
function sourceOf(sourceId, files) {
  if (sourceId.startsWith('email:')) return { id: sourceId, label: 'email text', rank: 1 }
  const file = files.find(({ attachmentId }) => sourceId === `attachment:${attachmentId}`
    || sourceId.startsWith(`attachment:${attachmentId}:`))
  const name = oneLine(file?.originalFilename)
  if (String(file?.mimeType ?? '').startsWith('image/')) return { id: sourceId, label: name ? `photo ${name}` : 'photo', rank: 2 }
  return { id: sourceId, label: name || 'attached file', rank: 0 }
}

// The works the import added to the request, as it wrote them, each with the sources it was read from.
export function importedWorkItems({ items, excludedItemIndexes, provenance, files } = {}) {
  const excluded = new Set(list(excludedItemIndexes))
  return list(items).flatMap((item, index) => {
    const text = [...new Set([item?.location, item?.description, item?.requestedAction].filter(Boolean))].join(' — ')
    const evidence = [provenance?.[`serviceItems.${index}.description`], provenance?.[`serviceItems.${index}.requestedAction`]]
      .map(list).find((entries) => entries.length) ?? []
    const sourceIds = [...new Set(evidence.map((entry) => entry?.sourceId).filter((id) => typeof id === 'string'))]
    if (excluded.has(index) || !text || !sourceIds.length) return []
    return [{ text, sources: sourceIds.map((id) => sourceOf(id, list(files))) }]
  })
}

// Where each work of the request was read, by its id. Empty when all of them come from one place:
// then it says nothing new. A work somebody already rewrote has no source.
export function workItemSources(savedItems, imported) {
  const byText = new Map()
  imported.forEach((item) => { if (!byText.has(sameText(item.text))) byText.set(sameText(item.text), item.sources) })
  const found = new Map(list(savedItems).flatMap((item) => {
    const sources = byText.get(sameText(item.description))
    return sources ? [[item.id, sources]] : []
  }))
  return new Set([...found.values()].flat().map(({ id }) => id)).size > 1 ? found : new Map()
}

export function workItemSourceText(sources) {
  return [...new Set(list(sources).map(({ label }) => label))].join(' and ')
}

// Groups of works that may be the same one: read from different sources, sharing two or more words
// and not in different rooms. Two works of the same source are never compared: its author listed them apart.
export function possiblyRepeatedWorkItems(items, sourcesById) {
  const groups = []
  list(items)
    .map((item, index) => ({ item, index, sources: sourcesById.get(item.id), words: workWords(item.description) }))
    .filter(({ sources }) => sources)
    .sort((left, right) => Math.min(...left.sources.map(({ rank }) => rank)) - Math.min(...right.sources.map(({ rank }) => rank))
      || left.index - right.index)
    .forEach((entry) => {
      let best = null
      groups.forEach((group) => group.forEach((other) => {
        if (other.sources.some(({ id }) => entry.sources.some((source) => source.id === id))) return
        const shared = sharedWords(entry.words, other.words)
        if (shared >= 2 && shared > (best?.shared ?? 0)) best = { group, shared }
      }))
      if (best) best.group.push(entry)
      else groups.push([entry])
    })
  return groups.filter((group) => group.length > 1)
    .map((group) => group.sort((left, right) => left.index - right.index)
      .map(({ item, sources }) => ({ itemNumber: String(item.itemNumber), sourceText: workItemSourceText(sources) })))
    .sort((left, right) => Number(left[0].itemNumber) - Number(right[0].itemNumber))
}

// e.g. "Item 1 (email text), item 2 (order.pdf) and item 4 (photo door.jpg)"
export function repeatedWorkItemsText(group) {
  const parts = group.map(({ itemNumber, sourceText }) => `item ${itemNumber} (${sourceText})`)
  const text = `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
  return text.charAt(0).toUpperCase() + text.slice(1)
}
