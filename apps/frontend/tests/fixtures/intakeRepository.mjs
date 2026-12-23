import { createCustomerServiceIntakeRepository as createRepository } from '../../src/features/customer-service/services/customerServiceIntakeRepository.js'

// The request list is read in parts (finding 16), and the tests' clients answer a plain promise:
// this gives it the range() of a Supabase query. Their lists fit in one part.
export const createCustomerServiceIntakeRepository = ({ getClient, ...options }) => createRepository({
  ...options,
  getClient: async () => {
    const client = await getClient()
    return {
      ...client,
      rpc: (...args) => Object.assign(Promise.resolve(client.rpc(...args)), { range() { return this } }),
    }
  },
})
