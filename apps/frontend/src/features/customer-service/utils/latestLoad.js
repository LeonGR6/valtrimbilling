// Loads that can overlap (the minute check, a Retry, the reload after a save): only the newest
// one is kept, so an older answer that arrives late never covers a newer one (22 Dec 2026). Each
// call resolves once the newest load has finished, so whoever waits for it sees its data.
export function createLatestLoad() {
  let newest = null
  return ({ read, onLoaded, onError }) => {
    const load = {}
    newest = load
    load.promise = (async () => {
      let data
      try {
        data = await read()
      } catch (error) {
        if (newest !== load) return newest.promise
        onError(error)
        return undefined
      }
      if (newest !== load) return newest.promise
      onLoaded(data)
      return undefined
    })()
    return load.promise
  }
}
