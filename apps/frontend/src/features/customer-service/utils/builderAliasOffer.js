import { normalizeAlias } from '../data/customerServiceJobCatalog.js'

// Remembering the Builder name an email used (finding 3, decided 8 Dec 2026). When a work
// order says "Pulte Homes Inc" and the coordinator chooses Pulte, the review offers to save
// that name so the next email finds the Builder by itself. Like the community names: it is
// saved only when she checks the box, never for a generic name, and never for a name another
// Builder already answers to.

export const minimumBuilderAliasLength = 2
export const maximumBuilderAliasLength = 120

// Words that describe a company, or nothing, never which Builder it is.
const genericWords = new Set([
  'a', 'and', 'builder', 'builders', 'co', 'communities', 'community', 'company', 'construction',
  'corp', 'corporation', 'customer', 'group', 'home', 'homes', 'inc', 'llc', 'ltd', 'n', 'na',
  'new', 'none', 'null', 'of', 'residential', 'service', 'services', 'tba', 'tbd', 'test', 'the',
  'unknown', 'warranty',
])

// "Homes", "N/A", "LLC", an email or web address, a street address or a ZIP code would
// send unrelated emails to one Builder, so they are never offered. `key` is normalized.
export function isGenericBuilderName(name, key) {
  if (key.length < minimumBuilderAliasLength || !/[a-z]/u.test(key)) return true
  if (/@|www\.|https?:/iu.test(name)) return true
  const words = key.split(' ')
  if (words.every((word) => genericWords.has(word) || /^\d+$/u.test(word))) return true
  if (words.length > 1 && /^\d+$/u.test(words[0])) return true
  return words.some((word) => /^\d{5}$/u.test(word))
}

// What the review offers once a Builder is chosen for the Builder name the source used:
// - null: nothing (no name or Builder, a name the Builder already has, or a generic name);
// - { status: 'OFFER', name, key }: the name can be remembered for this Builder;
// - { status: 'TAKEN', name, otherBuilders }: another Builder already answers to that name.
export function builderAliasOffer({ extractedName, builderOption, builderOptions = [] }) {
  const name = String(extractedName ?? '').trim().replace(/\s+/gu, ' ')
  const key = normalizeAlias(name)
  if (!key || !builderOption || name.length > maximumBuilderAliasLength) return null
  const answersTo = (option) => (option.aliases ?? []).some((alias) => normalizeAlias(alias) === key)
  if (answersTo(builderOption) || isGenericBuilderName(name, key)) return null
  const otherBuilders = builderOptions
    .filter((other) => String(other.builderId) !== String(builderOption.builderId) && answersTo(other))
  return otherBuilders.length ? { status: 'TAKEN', name, otherBuilders } : { status: 'OFFER', name, key }
}
