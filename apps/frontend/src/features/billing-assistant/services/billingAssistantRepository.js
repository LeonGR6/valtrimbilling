import { requireSupabase } from '../../../services/api.js'
import { functionErrorMessage } from '../../../services/functionErrors.js'
import { answerMessage, toRequestMessages } from './billingAssistantRecord.js'

const FUNCTION_NAME = 'billing-assistant'

/**
 * Asks the Valtrim Billing Assistant the last question of the conversation. Gemini reads the database with the
 * signed-in person's own permissions and answers; the answer comes back as a message, with the queries behind it.
 */
export async function askBillingAssistant(messages) {
  const client = await requireSupabase()
  const { data, error } = await client.functions.invoke(FUNCTION_NAME, {
    body: { messages: toRequestMessages(messages) },
  })
  if (error || data?.error) {
    throw new Error(await functionErrorMessage(error, data, 'The assistant could not answer. Try again.'))
  }
  const answer = answerMessage(data)
  if (!answer.content) throw new Error('The assistant gave no answer. Try again.')
  return answer
}
