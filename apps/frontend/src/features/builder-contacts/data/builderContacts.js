// Builder-side contacts: everyone here works for the builder and never signs in
// to the app. The Jobsite Superintendent and the AP Contact are fixed types;
// any other contact carries a type the team typed ("Coordinator", "Land
// Manager"), saved so it can be picked again. Valtrim's own people live in
// features/people as Company Contacts.

export const contactTypeOptions = [
  {
    value: 'JOBSITE_SUPERINTENDENT',
    label: 'Jobsite Superintendent',
    description: 'Runs the jobsite. Signs off on completed work.',
  },
  {
    value: 'AP_CONTACT',
    label: 'AP Contact',
    description: 'Receives the billing package and answers payment questions.',
  },
]

export const OTHER_CONTACT_TYPE = 'OTHER'
export const MAX_CONTACT_TYPE_LENGTH = 60

export const contactTypeLabels = Object.fromEntries(
  contactTypeOptions.map(({ value, label }) => [value, label]),
)

/** Collapses spaces so "Land   manager " and "land manager" are one type. */
export function cleanContactTypeName(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ')
}

/**
 * The stored type for what was typed: a fixed type when the text is its label,
 * otherwise OTHER with the typed name (to be saved as a custom type).
 */
export function resolveContactType(typeName) {
  const name = cleanContactTypeName(typeName)
  const fixed = contactTypeOptions.find(
    (option) => option.label.toLowerCase() === name.toLowerCase(),
  )
  return fixed
    ? { type: fixed.value, name: fixed.label }
    : { type: OTHER_CONTACT_TYPE, name }
}

export const contactTypeDescriptions = Object.fromEntries(
  contactTypeOptions.map(({ value, description }) => [value, description]),
)

// Legacy fixture options are still consumed by the not-yet-persisted Customer
// Service screens. Builder Contacts itself now loads builders from Supabase.
export const builderOptions = [
  { value: 'KB_HOME', label: 'KB Home' },
  { value: 'TRUMARK', label: 'Trumark Homes' },
  { value: 'CITY_VENTURES', label: 'City Ventures' },
  { value: 'BROOKFIELD', label: 'Brookfield Residential' },
]

export const builderLabels = Object.fromEntries(
  builderOptions.map(({ value, label }) => [value, label]),
)

export const emptyContact = {
  name: '',
  // What the contact is: a fixed type's label or any text the team types.
  typeName: 'Jobsite Superintendent',
  builderId: '',
  email: '',
  phone: '',
  officePhone: '',
  notes: '',
  isActive: true,
}

/** Every contact type name to offer: the fixed ones, then the ones saved. */
export function contactTypeNames(customTypes = []) {
  const names = contactTypeOptions.map(({ label }) => label)
  for (const { name } of customTypes) {
    if (!names.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
      names.push(name)
    }
  }
  return names
}
