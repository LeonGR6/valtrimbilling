// What the database says about a save it refused. Its functions word their own messages for the person
// ("Every added Option needs a current price on the Package date"), and those are shown as they are.
// The ones of Postgres itself name tables and constraints and say nothing to a person: for them, and
// when there is no message, the screen's own words are used.

const POSTGRES_OWN = /violates |duplicate key value|invalid input syntax|null value in column|out of range|is still referenced|deadlock detected|canceling statement|could not serialize/i

export function databaseMessage(error, fallback) {
  const message = String(error?.message ?? '').trim()
  if (!message || POSTGRES_OWN.test(message)) return fallback
  return /[.!?]$/.test(message) ? message : `${message}.`
}
