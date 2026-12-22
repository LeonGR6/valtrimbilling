import assert from 'node:assert/strict'
import test from 'node:test'
import {
  builderByOptionCodes,
  jobDraftFromDocuments,
  missingJobFields,
  namesMatch,
  setupDifferences,
  setupSuggestion,
  similarJobs,
  statedBillingTerms,
} from '../src/features/jobs/utils/jobFromDocuments.js'
import { fieldsFromDocuments } from '../src/features/builder-draw-schedules/utils/setupForm.js'

// Sample data only: invented builders, people, projects and prices.

const builders = [
  { id: 1, name: 'SAMPLE HOMES SO CAL', isActive: true },
  { id: 2, name: 'EXAMPLE RESIDENTIAL LLC', isActive: true },
]
const option = (code) => ({ code })
const jobs = [
  { id: 10, code: '1001', builderId: 1, builder: 'SAMPLE HOMES SO CAL', community: 'Oak', isActive: true, sequenceSheet: { plans: [{ options: ['DOOR000100', 'DOOR000110', 'HARD000100'].map(option) }] } },
  { id: 11, code: '1002', builderId: 2, builder: 'EXAMPLE RESIDENTIAL LLC', community: 'Pine Walk', isActive: true, sequenceSheet: { plans: [{ options: [option('DOOR000100'), option('1')] }] } },
]
const rows = [
  { kind: 'plan', plan: '1A', option: '', price: '100.00', hardware_price: '10.00', flags: [] },
  ...['DOOR000100', 'DOOR000110', 'HARD000100', 'NEWX000100'].map((code) => ({ kind: 'option', plan: '1A', option: code, price: '5.00', flags: [] })),
]
const fact = (key, value, extra = {}) => ({ key, value, source: 'a.xlsx, S!B3', by: 'code', printed: true, ...extra })
const read = (jobFacts = [], extra = {}) => ({ rows, jobFacts, questions: [], files: [{ name: 'a.xlsx' }], billingTerms: {}, ...extra })

test('names match with more words on one side, not on a shared generic word', () => {
  assert.equal(namesMatch('Sample Landing - Linden', 'LINDEN'), true)
  assert.equal(namesMatch('Sample Homes, LLC', 'SAMPLE HOMES SO CAL'), true)
  assert.equal(namesMatch('Sample Landing', 'SAMPLE WALK'), false)
  assert.equal(namesMatch('', 'OAK'), false)
})

test('the community is filled, and the Builder is suggested from its OPT #s', () => {
  const draft = jobDraftFromDocuments(read([fact('community', 'Sample Landing - Linden'), fact('contract_number', 'C-1')]), { builders, jobs })
  assert.equal(draft.values.community, 'Sample Landing - Linden')
  assert.equal(draft.notes.community.source, 'documents')
  assert.equal(draft.values.builder, 'SAMPLE HOMES SO CAL')
  assert.equal(draft.notes.builder.source, 'suggested')
  assert.match(draft.notes.builder.text, /3 of the 4 OPT #s .* Job 1001/)
  assert.deepEqual(draft.details.map((detail) => detail.value), ['C-1'])
  assert.equal(draft.summary.text, '1 Plan, 4 Option prices')
  assert.equal(draft.values.code, '')
})

test('a Builder the documents print wins; one that is not printed never fills the form', () => {
  const printed = jobDraftFromDocuments(read([fact('builder', 'Example Residential')]), { builders, jobs })
  assert.equal(printed.values.builder, 'EXAMPLE RESIDENTIAL LLC')
  assert.equal(printed.notes.builder.source, 'documents')
  const guessed = jobDraftFromDocuments(read([fact('builder', 'Example Residential', { by: 'ai', printed: false })]), { builders, jobs: [] })
  assert.equal(guessed.values.builder, '')
  const unknown = jobDraftFromDocuments(read([fact('builder', 'Another Company')]), { builders, jobs: [] })
  assert.equal(unknown.values.builder, '')
  assert.match(unknown.hints.builder, /Another Company/)
})

test('the page Builder is kept, with a warning when the documents look like another', () => {
  const draft = jobDraftFromDocuments(read(), { builders, jobs, pageBuilder: builders[1] })
  assert.equal(draft.values.builder, 'EXAMPLE RESIDENTIAL LLC')
  assert.match(draft.builderWarning, /look like SAMPLE HOMES SO CAL/)
  assert.equal(jobDraftFromDocuments(read(), { builders, jobs, pageBuilder: builders[0] }).builderWarning, null)
})

test('a few shared or short codes do not suggest a Builder', () => {
  assert.equal(builderByOptionCodes([{ kind: 'option', option: '1' }], jobs), null)
  assert.equal(builderByOptionCodes(rows.slice(0, 3), jobs), null)
})

test('the superintendent is matched to the Builder’s contacts or asked for', () => {
  const contacts = [{ id: 7, name: 'Pat Example', type: 'JOBSITE_SUPERINTENDENT', builderId: 1, isActive: true, email: 'pat@example.com' }]
  const facts = [fact('builder', 'Sample Homes'), fact('superintendent', 'Pat Example')]
  assert.equal(jobDraftFromDocuments(read(facts), { builders, jobs, contacts }).values.superintendentId, 7)
  const missing = jobDraftFromDocuments(read(facts), { builders, jobs, contacts: [] })
  assert.equal(missing.values.superintendentId, null)
  assert.match(missing.hints.superintendentId, /Pat Example/)
})

test('the missing list shrinks as the form is filled', () => {
  const draft = jobDraftFromDocuments(read([fact('community', 'Linden')]), { builders, jobs })
  assert.deepEqual(missingJobFields(draft.values, draft.hints).map((field) => field.field), ['code', 'supervisorId', 'superintendentId'])
  assert.deepEqual(missingJobFields({ ...draft.values, code: '1003', supervisorId: 1, superintendentId: 7 }), [])
})

test('a Job with that community is found, for the Builder when it is known', () => {
  assert.deepEqual(similarJobs('Sample Landing - Oak', jobs, 1).map((job) => job.code), ['1001'])
  assert.deepEqual(similarJobs('Sample Landing - Oak', jobs, 2), [])
  assert.deepEqual(similarJobs('', jobs), [])
})

test('billing terms are split into stated and not mentioned', () => {
  const { stated, unstated } = statedBillingTerms([
    { key: 'draws', label: 'Draws', value: '15% / 85%' },
    { key: 'retention', label: 'Retention', value: 'Not in the documents' },
    { key: 'wrap', label: 'Wrap / OCIP', value: '' },
  ])
  assert.deepEqual(stated.map((term) => term.key), ['draws'])
  assert.deepEqual(unstated, ['Retention', 'Wrap / OCIP'])
})

test('only what the documents state is compared with the billing setup', () => {
  const setup = { draws: [{ percentage: 15 }, { percentage: 85 }], separateHardwarePrice: true, retentionEnabled: false }
  assert.deepEqual(setupDifferences(read([], { billingTerms: { draws: '15% / 85%', retention: 'Not in the documents' } }), setup), [])
  const different = setupDifferences(
    read([], { billingTerms: { draws: '50% / 50%', retention: '10%' } }),
    { ...setup, separateHardwarePrice: false },
  )
  assert.equal(different.length, 3)
})

test('the setup editor is offered only what the documents state and the setup lacks', () => {
  const setup = { draws: [{ percentage: 100 }], separateHardwarePrice: true, retentionEnabled: false }
  const item = read([], { billingTerms: { draws: '15% / 85%', retention: 'Not in the documents' } })
  assert.deepEqual(setupSuggestion(item, setup), {
    lines: ['Draws: 15% / 85%'],
    values: { drawPercentages: [15, 85] },
  })
  assert.equal(setupSuggestion(item, { ...setup, draws: [{ percentage: 15 }, { percentage: 85 }] }), null)
  assert.deepEqual(setupSuggestion(item, null).values, { drawPercentages: [15, 85], separateHardwarePrice: true })
  assert.equal(setupSuggestion(read([], { billingTerms: { draws: '15% at trim' } }), setup), null)
})

test('values from the documents never stop the Options from being billed', () => {
  const form = { draws: [{ name: 'TRIM', percentage: 100, eventType: 'DM', lag: null }], optionsBillingDrawIndex: 0 }
  const fields = Object.fromEntries(fieldsFromDocuments(form, { drawPercentages: [15, 85] }))
  assert.deepEqual(fields.draws.map((draw) => [draw.percentage, draw.eventType]), [[15, ''], [85, '']])
  assert.equal(fields.optionsBillingDrawIndex, 1)
  const same = Object.fromEntries(fieldsFromDocuments(form, { drawPercentages: [100] }))
  assert.equal(same.draws[0].eventType, 'DM')
  assert.equal('optionsBillingDrawIndex' in same, false)
  const none = Object.fromEntries(fieldsFromDocuments({ ...form, optionsBillingDrawIndex: null }, { drawPercentages: [15, 85] }))
  assert.equal('optionsBillingDrawIndex' in none, false)
})
