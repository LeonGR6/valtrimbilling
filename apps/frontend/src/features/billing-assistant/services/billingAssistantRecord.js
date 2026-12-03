// The conversation with the Valtrim Billing Assistant, as the page keeps it: the questions of the person and the
// answers, each answer with the queries the assistant ran to find it. It lives in sessionStorage, so it survives
// moving to another page and back, and is gone when the tab is closed.

export const CONVERSATION_STORAGE_KEY = 'valtrim.assistant.conversation'
// The messages sent with a new question (the Edge Function keeps the same number), and the ones kept on the page.
export const MAX_SENT_MESSAGES = 20
export const MAX_KEPT_MESSAGES = 60
export const MAX_QUESTION_CHARS = 4000

export const EXAMPLE_QUESTIONS = [
  'How much do we have pending to collect, by Builder?',
  'Which invoices are overdue and by how many days?',
  'Which Packages are still in Draft or Ready to submit?',
  'Which Extra / Change Orders are waiting for approval?',
  'What is on the Calendar next week?',
  'How much did we invoice each month this year?',
]

let lastId = 0
export function newMessageId() {
  lastId += 1
  return `m${Date.now().toString(36)}${lastId}`
}

export function questionMessage(content) {
  return { id: newMessageId(), role: 'user', content: String(content ?? '').trim().slice(0, MAX_QUESTION_CHARS) }
}

const toQuery = (query) => ({
  purpose: typeof query?.purpose === 'string' ? query.purpose : 'Query',
  sql: typeof query?.sql === 'string' ? query.sql : '',
  rowCount: Number.isFinite(query?.rowCount) ? query.rowCount : null,
  truncated: Boolean(query?.truncated),
  error: typeof query?.error === 'string' && query.error ? query.error : null,
})

/** An answer of the billing-assistant function, as a message of the conversation. */
export function answerMessage(data) {
  return {
    id: newMessageId(),
    role: 'assistant',
    content: typeof data?.answer === 'string' ? data.answer : '',
    queries: Array.isArray(data?.queries) ? data.queries.map(toQuery).filter((query) => query.sql) : [],
  }
}

/**
 * What goes to the function with a new question: the last messages, questions and answers, each answer with the
 * queries behind it so a follow-up question can build on them.
 */
export function toRequestMessages(messages) {
  return messages
    .filter((message) => (message.role === 'user' || message.role === 'assistant') && message.content)
    .slice(-MAX_SENT_MESSAGES)
    .map((message) => (message.role === 'assistant'
      ? {
          role: 'assistant',
          content: message.content,
          queries: (message.queries ?? []).filter((query) => !query.error).slice(-3)
            .map(({ purpose, sql }) => ({ purpose, sql })),
        }
      : { role: 'user', content: message.content }))
}

const isMessage = (value) => value
  && typeof value.id === 'string'
  && (value.role === 'user' || value.role === 'assistant')
  && typeof value.content === 'string'

/** The conversation kept in this tab, or none. */
export function loadConversation(storage) {
  try {
    const value = JSON.parse(storage?.getItem(CONVERSATION_STORAGE_KEY) ?? '[]')
    return Array.isArray(value)
      ? value.filter(isMessage).map((message) => (message.role === 'assistant'
        ? { ...message, queries: Array.isArray(message.queries) ? message.queries.map(toQuery) : [] }
        : { id: message.id, role: 'user', content: message.content }))
      : []
  } catch {
    return []
  }
}

export function saveConversation(storage, messages) {
  try {
    if (messages.length === 0) storage?.removeItem(CONVERSATION_STORAGE_KEY)
    else storage?.setItem(CONVERSATION_STORAGE_KEY, JSON.stringify(messages.slice(-MAX_KEPT_MESSAGES)))
  } catch {
    // A full or blocked storage only means the conversation is not kept when leaving the page.
  }
}

/** "1 query" / "3 queries", and how many rows each found, for the line under an answer. */
export function queriesLabel(queries) {
  const count = queries?.length ?? 0
  return `${count} ${count === 1 ? 'query' : 'queries'}`
}

export function rowsLabel(query) {
  if (query.error) return 'Failed, corrected after'
  if (query.rowCount == null) return ''
  const rows = `${query.rowCount} ${query.rowCount === 1 ? 'row' : 'rows'}`
  return query.truncated ? `${rows} (cut)` : rows
}
