// Finding a Package by the number of the Builder's Purchase Order. The database looks for it in the Options POs, the
// POs of the Extras / COs and the KB Home orders (valtrim.find_packages_by_po).

import { requireSupabase } from '../../../services/api.js'
import { packagesByPo } from '../utils/packagePoMatches.js'

export async function findPackagesByPo(search) {
  const client = await requireSupabase()
  const { data, error } = await client.rpc('find_packages_by_po', { p_search: search })
  if (error) throw new Error('The Purchase Orders could not be searched.', { cause: error })
  return packagesByPo(data)
}
