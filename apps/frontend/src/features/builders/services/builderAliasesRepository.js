import { requireSupabase } from '../../../services/api.js'

// Other names of a Builder (finding 3, 8 Dec 2026). Customer Service saves one when the
// coordinator chooses the Builder for an email that named it differently; the email import
// then recognizes that name by itself. A name belongs to one Builder only.

function throwAliasError(error) {
  if (!error) return
  if (error.code === '23505') {
    throw new Error('Another Builder already uses that name.', { cause: error })
  }
  if (error.code === '42501') {
    throw new Error('You do not have permission to change the names of a Builder.', { cause: error })
  }
  if (error.code === '23503') {
    throw new Error('The Builder is no longer available.', { cause: error })
  }
  if (error.code === '23514') {
    throw new Error('That name cannot be remembered.', { cause: error })
  }
  throw new Error(error.message || 'The Builder name could not be saved.', { cause: error })
}

export async function createBuilderAlias({ builderId, alias, aliasKey }) {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('builder_aliases')
    .insert({ builder_id: Number(builderId), alias, alias_key: aliasKey })
    .select('id, alias')
    .single()

  throwAliasError(error)
  return { id: data.id, alias: data.alias }
}
