// PostgREST answers at most 1,000 rows and does not say when it cuts a list, so a long one looked
// complete (finding 16, 23 Dec 2026). This reads it in parts until a part comes short. If any
// part fails the whole read fails, and the screen says so instead of showing half a list.
const rowsPerPart = 500

// readPart(from, to): a query with a fixed order and .range(from, to). keyOf: what identifies a
// row, so one that moved to the next part while reading is not listed twice.
export async function readAllRows(readPart, keyOf = (row) => row.id) {
  const rows = new Map()
  for (let from = 0; ; from += rowsPerPart) {
    const { data, error } = await readPart(from, from + rowsPerPart - 1)
    if (error) return { data: null, error }
    for (const row of data ?? []) rows.set(String(keyOf(row)), row)
    if ((data?.length ?? 0) < rowsPerPart) return { data: [...rows.values()], error: null }
  }
}
