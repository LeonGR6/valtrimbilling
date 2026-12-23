import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  isSupabaseConfigured,
  requireSupabase,
} from '../../../services/api.js'
import {
  ensurePasswordFlowUser,
  establishCapturedPasswordFlow,
} from '../reset-password/services/passwordFlow.js'
import { AuthContext } from './authContext.js'
import { profileRoles } from '../authorization/roleAccess.js'

const PROFILE_COLUMNS = 'id, name, email, phone, role, all_projects, is_active, last_login_at, last_password_login_at'

async function fetchProfile(client, userId) {
  const read = (columns) => client.from('app_users').select(columns).eq('id', userId).maybeSingle()
  let { data, error } = await read(`${PROFILE_COLUMNS}, extra_roles, customer_service_access`)
  // A database from before extra roles (the app may be published first): sign in with the main role only.
  if (error?.code === '42703') ({ data, error } = await read(PROFILE_COLUMNS))

  if (error) throw error
  if (!data) {
    throw new Error('Your account does not have a ValtrimBilling profile.')
  }

  return {
    id: data.id,
    name: data.name,
    email: data.email,
    phone: data.phone ?? '',
    // The main role (start page, Home) and the other roles the person also works as. Permission
    // checks read `roles`, all of them, the main one first, with CUSTOMER_SERVICE when the
    // personal access counts.
    role: data.role,
    extraRoles: data.extra_roles ?? [],
    roles: profileRoles({
      role: data.role,
      extraRoles: data.extra_roles,
      customerServiceAccess: data.customer_service_access === true,
    }),
    allProjects: data.all_projects,
    isActive: data.is_active,
    customerServiceAccess: data.customer_service_access === true,
    lastLoginAt: data.last_login_at,
    lastPasswordLoginAt: data.last_password_login_at,
  }
}

async function recordPasswordLogin(client) {
  const { data, error } = await client.rpc('record_password_login')
  if (error) throw error
  return data
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [sessionLoading, setSessionLoading] = useState(isSupabaseConfigured)
  const [passwordFlow, setPasswordFlow] = useState(null)
  const [passwordFlowError, setPasswordFlowError] = useState(null)
  const [passwordFlowLoading, setPasswordFlowLoading] = useState(isSupabaseConfigured)
  const [error, setError] = useState(
    isSupabaseConfigured
      ? null
      : 'Supabase environment variables are missing.',
  )

  const loadProfile = useCallback(async (userId) => {
    const client = await requireSupabase()

    try {
      const nextProfile = await fetchProfile(client, userId)

      if (!nextProfile.isActive) {
        await client.auth.signOut()
        setProfile(null)
        throw new Error('Your account is inactive. Contact an administrator.')
      }

      setProfile(nextProfile)
      setError(null)
      return nextProfile
    } catch (profileError) {
      setProfile(null)
      setError(profileError.message)
      throw profileError
    }
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined

    let mounted = true
    let subscription

    requireSupabase()
      .then((client) => {
        if (!mounted) return

        const authListener = client.auth.onAuthStateChange((_event, nextSession) => {
          if (!mounted) return
          setSession(nextSession)
          if (!nextSession) {
            setProfile(null)
          }
        })
        subscription = authListener.data.subscription

        establishCapturedPasswordFlow(client)
          .then((nextPasswordFlow) => {
            if (!mounted) return
            setPasswordFlow(nextPasswordFlow)
            setPasswordFlowError(null)
          })
          .catch((passwordError) => {
            if (!mounted) return
            setPasswordFlow(null)
            setPasswordFlowError(passwordError.message)
          })
          .finally(() => {
            if (!mounted) return
            setPasswordFlowLoading(false)

            client.auth.getSession().then(({ data, error: sessionError }) => {
              if (!mounted) return
              setSession(data.session ?? null)
              setError(sessionError?.message ?? null)
              setSessionLoading(false)
            })
          })
      })
      .catch((clientError) => {
        if (!mounted) return
        setError(clientError.message)
        setSessionLoading(false)
        setPasswordFlowError(clientError.message)
        setPasswordFlowLoading(false)
      })

    return () => {
      mounted = false
      subscription?.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!session?.user?.id) return undefined

    // The Auth session is an external source; its user id determines which
    // application profile must be synchronized into this provider.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadProfile(session.user.id).catch(() => {})
    return undefined
  }, [loadProfile, session?.user?.id])

  const signIn = useCallback(async ({ email, password }) => {
    const client = await requireSupabase()
    setError(null)

    const { data, error: signInError } = await client.auth.signInWithPassword({
      email,
      password,
    })

    if (signInError) throw signInError

    try {
      await loadProfile(data.user.id)
      const lastPasswordLoginAt = await recordPasswordLogin(client)
      setProfile((current) => current?.id === data.user.id
        ? { ...current, lastPasswordLoginAt }
        : current)
    } catch (profileError) {
      await client.auth.signOut()
      setSession(null)
      setProfile(null)
      throw profileError
    }

    return data
  }, [loadProfile])

  const signOut = useCallback(async () => {
    const client = await requireSupabase()
    const { error: signOutError } = await client.auth.signOut()
    if (signOutError) throw signOutError
    setSession(null)
    setProfile(null)
    setError(null)
    setPasswordFlow(null)
    setPasswordFlowError(null)
  }, [])

  const requestPasswordReset = useCallback(async (email) => {
    const client = await requireSupabase()
    const redirectTo = `${window.location.origin}/reset-password`
    const { error: resetError } = await client.auth.resetPasswordForEmail(email, {
      redirectTo,
    })
    if (resetError) throw resetError
  }, [])

  const updatePassword = useCallback(async (password, expectedUserId) => {
    const client = await requireSupabase()
    const {
      data: { user },
      error: userError,
    } = await client.auth.getUser()

    if (userError) throw userError
    ensurePasswordFlowUser(user, expectedUserId)

    const { error: updateError } = await client.auth.updateUser({ password })
    if (updateError) throw updateError
    await client.auth.signOut()
    setSession(null)
    setProfile(null)
    setPasswordFlow(null)
    setPasswordFlowError(null)
  }, [])

  const value = useMemo(() => ({
    configured: isSupabaseConfigured,
    session,
    user: session?.user ?? null,
    profile,
    passwordFlow,
    passwordFlowError,
    passwordFlowLoading,
    loading: sessionLoading || Boolean(
      session
      && profile?.id !== session.user.id
      && !error,
    ),
    error,
    signIn,
    signOut,
    requestPasswordReset,
    updatePassword,
    refreshProfile: () => session?.user?.id
      ? loadProfile(session.user.id)
      : Promise.resolve(null),
  }), [
    error,
    loadProfile,
    profile,
    passwordFlow,
    passwordFlowError,
    passwordFlowLoading,
    requestPasswordReset,
    session,
    sessionLoading,
    signIn,
    signOut,
    updatePassword,
  ])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
