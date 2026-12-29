/**
 * Keeps the last thing that was built, so asking again for the same one does not build it again. `key` says what it is
 * made from: with another key it is built from scratch. One still being built is shared, and one that failed is not kept.
 */
export function createLastBuild() {
  let last = null

  return (key, make) => {
    if (last?.key === key) return last.result

    const entry = { key, result: Promise.resolve().then(make) }
    last = entry
    entry.result.catch(() => {
      if (last === entry) last = null
    })
    return entry.result
  }
}
