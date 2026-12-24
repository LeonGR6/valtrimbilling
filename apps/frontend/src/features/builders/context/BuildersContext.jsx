import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../../auth/context/useAuth.js'
import {
  PLANNING_ROLES,
  SCHEDULING_ROLES,
  canWork,
  rolesOf,
} from '../../auth/authorization/roleAccess.js'
import {
  createBuilder as createBuilderRecord,
  deactivateBuilder as deactivateBuilderRecord,
  listBuilders,
  updateBuilder as updateBuilderRecord,
  updateBuilderDateConfiguration as updateBuilderDateConfigurationRecord,
} from '../services/buildersRepository.js'
import { createBuilderAlias } from '../services/builderAliasesRepository.js'
import { BuildersContext } from './buildersContext.js'

function sortBuilders(builders) {
  return [...builders].sort((left, right) => left.name.localeCompare(right.name))
}

export function BuildersProvider({ children }) {
  const { profile } = useAuth()
  const [builders, setBuilders] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  // Builders are created and edited from the Jobs screen.
  const canManageBuilders = canWork(profile?.roles, PLANNING_ROLES)
  const canManageBuilderDateConfiguration = canWork(profile?.roles, SCHEDULING_ROLES)
  // The roles the builder_aliases policies let save a name: Customer Service, from the request
  // window, and Project Management, who keeps the Builders (as for the names of a community).
  const canManageBuilderAliases = canWork(rolesOf(profile), ['ADMIN', 'CUSTOMER_SERVICE', 'PROJECT_MANAGEMENT'])

  const refreshBuilders = useCallback(async () => {
    if (!profile?.id) {
      setBuilders([])
      setError(null)
      return []
    }

    setLoading(true)
    try {
      const records = await listBuilders()
      setBuilders(records)
      setError(null)
      return records
    } catch (loadError) {
      setError(loadError.message)
      throw loadError
    } finally {
      setLoading(false)
    }
  }, [profile?.id])

  useEffect(() => {
    if (!profile?.id) {
      // Authentication is the source of truth for clearing tenant data.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBuilders([])
      setError(null)
      setLoading(false)
      return undefined
    }

    refreshBuilders().catch(() => {})
    return undefined
  }, [profile?.id, refreshBuilders])

  const createBuilder = useCallback(async (builder) => {
    const created = await createBuilderRecord(builder)
    setBuilders((current) => sortBuilders([created, ...current]))
    setError(null)
    return created
  }, [])

  const updateBuilder = useCallback(async (builderId, builder) => {
    const updated = await updateBuilderRecord(builderId, builder)
    setBuilders((current) => sortBuilders(current.map((item) => (
      item.id === builderId ? updated : item
    ))))
    setError(null)
    return updated
  }, [])

  const deactivateBuilder = useCallback(async (builderId) => {
    const updated = await deactivateBuilderRecord(builderId)
    setBuilders((current) => current.map((item) => (
      item.id === builderId ? updated : item
    )))
    setError(null)
    return updated
  }, [])

  const updateBuilderDateConfiguration = useCallback(async (builderId, configuration) => {
    const updated = await updateBuilderDateConfigurationRecord(builderId, configuration)
    setBuilders((current) => current.map((item) => (
      item.id === builderId ? updated : item
    )))
    setError(null)
    return updated
  }, [])

  const addBuilderAlias = useCallback(async ({ builderId, alias, aliasKey }) => {
    const created = await createBuilderAlias({ builderId, alias, aliasKey })
    setBuilders((current) => current.map((builder) => (
      String(builder.id) === String(builderId)
        ? {
            ...builder,
            builderAliases: [...(builder.builderAliases ?? []), created]
              .sort((left, right) => left.alias.localeCompare(right.alias)),
          }
        : builder
    )))
    return created
  }, [])

  const value = useMemo(() => ({
    builders,
    loading,
    error,
    canManageBuilders,
    canManageBuilderDateConfiguration,
    canManageBuilderAliases,
    addBuilderAlias,
    refreshBuilders,
    createBuilder,
    updateBuilder,
    deactivateBuilder,
    updateBuilderDateConfiguration,
  }), [
    addBuilderAlias,
    builders,
    canManageBuilderAliases,
    canManageBuilderDateConfiguration,
    canManageBuilders,
    createBuilder,
    deactivateBuilder,
    error,
    loading,
    refreshBuilders,
    updateBuilder,
    updateBuilderDateConfiguration,
  ])

  return <BuildersContext.Provider value={value}>{children}</BuildersContext.Provider>
}
