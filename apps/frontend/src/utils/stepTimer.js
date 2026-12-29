/**
 * Measures the steps of something that takes a while. Steps can overlap, so each one says when it started
 * (`start_ms`, since the timer was made) and how long it took (`ms`). `ok` is false for a step that failed or gave
 * nothing back.
 */
export function createStepTimer(now = () => performance.now()) {
  const startedAt = now()
  const steps = []
  const since = (moment) => Math.max(0, Math.round(moment - startedAt))

  return {
    async time(name, work) {
      const start = now()
      const add = (ok) => steps.push({ name, start_ms: since(start), ms: Math.max(0, Math.round(now() - start)), ok })
      try {
        const result = await work()
        add(result !== null)
        return result
      } catch (error) {
        add(false)
        throw error
      }
    },
    /** Steps measured somewhere else, e.g. by the server; their `start_ms` counts from its own start. */
    include(prefix, measured) {
      for (const step of measured ?? []) steps.push({ ...step, name: `${prefix}.${step.name}` })
    },
    total: () => since(now()),
    steps: () => [...steps],
  }
}

/** For work that nobody is measuring. */
export const NO_TIMER = { time: (_name, work) => work() }
