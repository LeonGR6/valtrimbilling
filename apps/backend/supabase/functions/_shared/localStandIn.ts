// A local copy may send the calls to outside services (Google, Microsoft) to a stand-in server on this
// machine instead, for tests in Docker. Only a plain-http address on this machine is taken (localhost,
// 127.0.0.1, host.docker.internal); anything else is ignored, so a deployed function always talks to the
// real service.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', 'host.docker.internal'])

/** The origin of a stand-in server on this machine, or null. */
export function localStandInBase(value: string | undefined | null): string | null {
  if (!value?.trim()) return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname) ? url.origin : null
  } catch {
    return null
  }
}

/** localStandInBase of an environment variable; null when it is not set or cannot be read. */
export function localStandInFromEnv(name: string): string | null {
  try {
    return localStandInBase(Deno.env.get(name))
  } catch {
    return null
  }
}
