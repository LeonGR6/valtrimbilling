// A new Job from the Hyphen orders of a community that has none. Pure (tests/hyphen-communities.test.mjs).

export function toHyphenCommunity(row) {
  return {
    key: `${row.account_number}|${row.subdivision}`,
    accountNumber: row.account_number,
    subdivision: row.subdivision,
    builderId: row.builder_id ?? null,
    hyphenBuilder: row.hyphen_builder_name ?? '',
    orderCount: Number(row.order_count),
    lotCount: Number(row.lot_count),
    plans: row.plans ?? [],
    firstDate: row.first_date ?? null,
  }
}

/** The community the way the Jobs write it: "2040P - Oakmont at Sample Park" → "OAKMONT". */
export function communityName(subdivision) {
  const name = String(subdivision ?? '').trim()
    .replace(/^[0-9]+[A-Z]*\s*-\s*/u, '')
    .replace(/\s+at\s+.*$/iu, '')
    .replace(/\s*-\s*market\s+rate$/iu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return (name || String(subdivision ?? '').trim()).toUpperCase().slice(0, 100)
}

/** The draft the Job form opens with. The Job#, the team and the billing setup are always the person's. */
export function jobDraftFromHyphen(community, builders) {
  const builder = builders.find((candidate) => candidate.isActive && candidate.id === community.builderId) ?? null
  const from = { source: 'hyphen', text: 'From the Hyphen orders.' }
  return {
    title: 'New job from Hyphen',
    subtitle: 'The builder and the community are filled in. Complete the Job#, the team and the billing setup.',
    submitLabel: 'Create job',
    values: { builder: builder?.name ?? '', community: communityName(community.subdivision) },
    notes: { ...(builder ? { builder: from } : {}), community: { ...from, text: `Hyphen calls it "${community.subdivision}".` } },
    hints: builder ? {} : { builder: `Hyphen says ${community.hyphenBuilder || 'nothing'}. Choose the Builder.` },
  }
}
