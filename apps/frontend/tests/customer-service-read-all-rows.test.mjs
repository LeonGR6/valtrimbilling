import assert from 'node:assert/strict'
import test from 'node:test'
import { readAllRows } from '../src/features/customer-service/services/readAllRows.js'

// Finding 16 (23 Dec 2026): the database answers at most 1,000 rows and does not say it cut a list.
const table = (total) => Array.from({ length: total }, (_, index) => ({ id: index + 1 }))
const partsOf = (rows, reads = []) => async (from, to) => {
  reads.push([from, to])
  return { data: rows.slice(from, to + 1), error: null }
}

test('a list longer than one answer is read whole, in parts', async () => {
  const reads = []
  const { data, error } = await readAllRows(partsOf(table(1203), reads))
  assert.equal(error, null)
  assert.equal(data.length, 1203)
  assert.deepEqual(reads, [[0, 499], [500, 999], [1000, 1499]])
  assert.equal((await readAllRows(partsOf(table(500)))).data.length, 500)
  assert.deepEqual((await readAllRows(partsOf([]))).data, [])
})

test('a part that fails fails the whole list instead of showing half of it', async () => {
  const failure = { message: 'timeout' }
  const { data, error } = await readAllRows(async (from) => (
    from === 0 ? { data: table(500), error: null } : { data: null, error: failure }))
  assert.equal(data, null)
  assert.equal(error, failure)
})

test('a row that moves to the next part while reading is listed once', async () => {
  const rows = table(600)
  const { data } = await readAllRows(async (from, to) => {
    const part = rows.slice(from, to + 1)
    // A new request arrives at the top after the first part.
    if (from === 0) rows.unshift({ id: 'new' })
    return { data: part, error: null }
  })
  assert.equal(data.length, 600)
  assert.equal(new Set(data.map((row) => row.id)).size, 600)
})
