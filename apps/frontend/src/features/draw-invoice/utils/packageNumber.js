// The number of a Package was DP-00000424 until 2026-12-29 and is DP-424 since. The files, the emails and the
// history made before still say the long one, so a search takes either.

/** The text with every Package number in it written without the zeros in front, to compare one with another. */
export function withShortPackageNumbers(text) {
  return String(text ?? '').replace(/\b((?:DP|CP|OP|PA|RP)-)0+(?=\d)/gi, '$1')
}

/** Both ways to write the Package number a search is ("dp-424", "dp-00000424"); null when it is something else. */
export function packageNumberForms(search) {
  const match = /^((?:DP|CP|OP|PA|RP)-)0*([1-9]\d*)$/i.exec(String(search ?? '').trim())
  if (!match) return null
  const [, prefix, number] = match
  return [`${prefix}${number}`, `${prefix}${number.padStart(8, '0')}`]
}
