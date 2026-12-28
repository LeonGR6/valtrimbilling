import assert from 'node:assert/strict'
import test from 'node:test'
import { chosenReplacements, companyContactParts, superintendentParts } from '../src/features/jobs/utils/contactJobs.js'
import { databaseMessage } from '../src/services/databaseMessage.js'

// Sample data only: invented people and Jobs.

const job = (id, code, values = {}) => ({ id, code, community: `Sample ${code}`, isActive: true, supervisorId: 1, superintendentId: 50, estimatorId: null, ...values })
const JOBS = [job(1, '1010', { estimatorId: 1 }), job(2, '1002'), job(3, '1001', { supervisorId: 2 }), job(4, '1000', { isActive: false })]
const PEOPLE = [
  { id: 1, name: 'Sample One', isActive: true, types: ['SUPERVISOR', 'ESTIMATOR'] },
  { id: 2, name: 'Sample Two', isActive: true, types: ['SUPERVISOR'] },
  { id: 3, name: 'Sample Three', isActive: false, types: ['SUPERVISOR'] },
]

test('each part a Company Contact has in active Jobs, with who can take it', () => {
  const parts = companyContactParts({ id: 1 }, JOBS, PEOPLE)
  assert.deepEqual(parts.map((part) => [part.type, part.optional, part.jobs.map((own) => own.code), part.candidates.map((person) => person.id)]), [
    ['SUPERVISOR', false, ['1002', '1010'], [2]],
    ['ESTIMATOR', true, ['1010'], []],
  ])
  assert.deepEqual(companyContactParts({ id: 3 }, JOBS, PEOPLE), [])
})

test('a Superintendent is replaced by an active one of the same Builder', () => {
  const contact = (id, builderId, values = {}) => ({ id, builderId, name: `Sample ${id}`, isActive: true, type: 'JOBSITE_SUPERINTENDENT', ...values })
  const contacts = [contact(50, 9), contact(51, 9), contact(52, 8), contact(53, 9, { isActive: false }), contact(54, 9, { type: 'AP_CONTACT' })]
  const [part] = superintendentParts(contacts[0], JOBS, contacts)
  assert.equal(part.jobs.length, 3)
  assert.deepEqual(part.candidates.map((person) => person.id), [51])
  assert.deepEqual(superintendentParts(contacts[1], JOBS, contacts), [])
})

test('nothing is sent until every part has an answer', () => {
  const parts = companyContactParts({ id: 1 }, JOBS, PEOPLE)
  assert.equal(chosenReplacements(parts, { SUPERVISOR: '2' }), null)
  assert.equal(chosenReplacements(parts, { SUPERVISOR: 'NONE', ESTIMATOR: 'NONE' }), null)
  assert.deepEqual(chosenReplacements(parts, { SUPERVISOR: '2', ESTIMATOR: 'NONE' }), { SUPERVISOR: 2, ESTIMATOR: null })
  assert.deepEqual(chosenReplacements([], {}), {})
})

test('the words of our functions are shown; the ones of Postgres are not', () => {
  assert.equal(databaseMessage({ message: 'Every added Option needs a current price on the Package date' }, 'x'), 'Every added Option needs a current price on the Package date.')
  assert.equal(databaseMessage({ message: 'Refresh the page.' }, 'x'), 'Refresh the page.')
  for (const message of [
    'insert or update on table "lots" violates foreign key constraint "lots_plan_id_fkey"',
    'duplicate key value violates unique constraint "plans_job_id_code_key"',
    'null value in column "plan_id" of relation "lots" violates not-null constraint',
    'invalid input syntax for type bigint: "x"',
    '',
  ]) assert.equal(databaseMessage({ message }, 'Our own words.'), 'Our own words.')
  assert.equal(databaseMessage(null, 'Our own words.'), 'Our own words.')
})
