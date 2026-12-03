import assert from 'node:assert/strict'
import test from 'node:test'
import {
  answerMessage,
  CONVERSATION_STORAGE_KEY,
  loadConversation,
  MAX_QUESTION_CHARS,
  MAX_SENT_MESSAGES,
  queriesLabel,
  questionMessage,
  rowsLabel,
  saveConversation,
  toRequestMessages,
} from '../src/features/billing-assistant/services/billingAssistantRecord.js'

function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values,
  }
}

test('a question is trimmed and cut to the longest the assistant takes', () => {
  assert.equal(questionMessage('  How many Jobs?  ').content, 'How many Jobs?')
  assert.equal(questionMessage('x'.repeat(MAX_QUESTION_CHARS + 50)).content.length, MAX_QUESTION_CHARS)
  assert.notEqual(questionMessage('a').id, questionMessage('a').id)
})

test('an answer of the function keeps its text and the queries behind it', () => {
  const answer = answerMessage({
    answer: 'There are **48** Jobs.',
    queries: [
      { purpose: 'Count Jobs', sql: 'select count(*) from jobs', rowCount: 1, truncated: false, error: null },
      { purpose: 'Empty', sql: '' },
    ],
  })
  assert.equal(answer.role, 'assistant')
  assert.equal(answer.content, 'There are **48** Jobs.')
  assert.deepEqual(answer.queries, [
    { purpose: 'Count Jobs', sql: 'select count(*) from jobs', rowCount: 1, truncated: false, error: null },
  ])
  assert.deepEqual(answerMessage(null).queries, [])
})

test('a new question goes with the last messages, and answers carry their queries that worked', () => {
  const messages = [
    questionMessage('How many Jobs?'),
    answerMessage({
      answer: '48',
      queries: [
        { purpose: 'Wrong', sql: 'select nope from jobs', error: 'column "nope" does not exist' },
        { purpose: 'Count Jobs', sql: 'select count(*) from jobs', rowCount: 1 },
      ],
    }),
    questionMessage('And Lots?'),
  ]
  assert.deepEqual(toRequestMessages(messages), [
    { role: 'user', content: 'How many Jobs?' },
    { role: 'assistant', content: '48', queries: [{ purpose: 'Count Jobs', sql: 'select count(*) from jobs' }] },
    { role: 'user', content: 'And Lots?' },
  ])

  const many = Array.from({ length: 30 }, (_, index) => questionMessage(`Question ${index}`))
  const sent = toRequestMessages(many)
  assert.equal(sent.length, MAX_SENT_MESSAGES)
  assert.equal(sent.at(-1).content, 'Question 29')
})

test('the conversation is kept in the tab and comes back as it was', () => {
  const storage = memoryStorage()
  const messages = [
    questionMessage('How many Jobs?'),
    answerMessage({ answer: '48', queries: [{ purpose: 'Count Jobs', sql: 'select count(*) from jobs', rowCount: 1 }] }),
  ]
  saveConversation(storage, messages)
  assert.deepEqual(loadConversation(storage), messages)

  saveConversation(storage, [])
  assert.equal(storage.values.has(CONVERSATION_STORAGE_KEY), false)
  assert.deepEqual(loadConversation(storage), [])

  storage.setItem(CONVERSATION_STORAGE_KEY, '{not json')
  assert.deepEqual(loadConversation(storage), [])
  storage.setItem(CONVERSATION_STORAGE_KEY, JSON.stringify([{ id: 'a', role: 'system', content: 'x' }, { nope: 1 }]))
  assert.deepEqual(loadConversation(storage), [])
  assert.deepEqual(loadConversation(null), [])
})

test('the labels under an answer say how many queries and rows', () => {
  assert.equal(queriesLabel([{}]), '1 query')
  assert.equal(queriesLabel([{}, {}]), '2 queries')
  assert.equal(rowsLabel({ rowCount: 1 }), '1 row')
  assert.equal(rowsLabel({ rowCount: 200, truncated: true }), '200 rows (cut)')
  assert.equal(rowsLabel({ rowCount: null, error: 'bad' }), 'Failed, corrected after')
})
