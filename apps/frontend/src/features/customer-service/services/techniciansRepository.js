import { requireSupabase } from '../../../services/api.js'

// Every technician works the general Customer Service workday: the workday per
// technician was retired (decision D7, migration 20261130150000).
const COLUMNS = ['id', 'name', 'email', 'phone', 'is_active'].join(', ')

function toTechnician(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email ?? '',
    phone: row.phone ?? '',
    isActive: row.is_active,
  }
}

function checkError(error) {
  if (!error) return
  if (error.code === '23505') {
    throw new Error('A person with that email already exists.', { cause: error })
  }
  if (error.code === '42501') {
    throw new Error('You do not have permission to manage technicians.', { cause: error })
  }
  if (error.code === '22023' || error.code === '23514') {
    throw new Error('Review the technician’s details.', { cause: error })
  }
  throw new Error(error.message || 'The technicians request failed.', { cause: error })
}

export async function listTechnicians() {
  const client = await requireSupabase()
  const { data, error } = await client
    .from('service_technician_roster')
    .select(COLUMNS)
    .order('name', { ascending: true })

  checkError(error)
  return data.map(toTechnician)
}

export async function createTechnician(technician) {
  const client = await requireSupabase()
  const { data: id, error } = await client.rpc('create_service_technician', {
    p_name: technician.name,
    p_email: technician.email || null,
    p_phone: technician.phone || null,
  })
  checkError(error)

  const { data, error: loadError } = await client
    .from('service_technician_roster')
    .select(COLUMNS)
    .eq('id', id)
    .single()
  checkError(loadError)
  return toTechnician(data)
}

export async function updateTechnician(id, technician) {
  const client = await requireSupabase()
  const { error } = await client.rpc('update_service_technician', {
    p_technician_id: id,
    p_name: technician.name,
    p_email: technician.email || null,
    p_phone: technician.phone || null,
    p_is_active: technician.isActive,
  })
  checkError(error)

  const { data, error: loadError } = await client
    .from('service_technician_roster')
    .select(COLUMNS)
    .eq('id', id)
    .single()

  checkError(loadError)
  return toTechnician(data)
}
