async function sha256(value: string) {
  return new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
  )
}

/**
 * True only when both secrets exist and are the same. The hashes are compared
 * in full, so the time it takes says nothing about how much of it was right.
 */
export async function cronSecretMatches(
  configured: string | null | undefined,
  supplied: string | null | undefined,
) {
  const expected = configured?.trim()
  const sent = supplied?.trim()
  if (!expected || !sent) return false

  const [left, right] = await Promise.all([sha256(expected), sha256(sent)])
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index]
  }
  return difference === 0
}
