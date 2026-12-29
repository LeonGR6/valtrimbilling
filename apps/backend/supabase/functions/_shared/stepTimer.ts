// How long each step of a request took, so a slow one can be found later. Steps can overlap: each one says when it
// started, counted from the start of the request.

export interface TimedStep {
  name: string
  start_ms: number
  ms: number
  ok: boolean
}

export interface StepTimer {
  time<T>(name: string, work: () => Promise<T>): Promise<T>
  steps(): TimedStep[]
}

export function createStepTimer(now: () => number = () => performance.now()): StepTimer {
  const startedAt = now()
  const steps: TimedStep[] = []

  return {
    async time(name, work) {
      const start = now()
      let ok = false
      try {
        const result = await work()
        ok = true
        return result
      } finally {
        steps.push({
          name,
          start_ms: Math.max(0, Math.round(start - startedAt)),
          ms: Math.max(0, Math.round(now() - start)),
          ok,
        })
      }
    },
    steps: () => [...steps],
  }
}
