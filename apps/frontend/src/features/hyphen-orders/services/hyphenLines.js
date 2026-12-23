// The lines of a Hyphen order. Pure: no I/O.

const text = (value) => String(value ?? '').trim()

// The lines in force: a quantity change comes as a -1 line that cancels an earlier one.
export function linesInForce(lines) {
  const kept = []
  const problems = []
  for (const line of lines) {
    if (Number(line.quantity) >= 0) {
      kept.push(line)
      continue
    }
    const cancelled = kept.findLastIndex((other) => (
      text(other.description) === text(line.description) && Number(other.total) === -Number(line.total)
    ))
    if (cancelled >= 0) kept.splice(cancelled, 1)
    else if (line.item_options || Number(line.total) < 0) problems.push('A line that takes something out could not be paired with its original line.')
  }
  return { kept, problems }
}
