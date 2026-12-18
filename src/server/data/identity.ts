export function normalizedId(value: string | null) {
  return value?.normalize("NFKC").trim().toLowerCase() || null
}

/** Identity rules must agree for data splits, transfer and federated participants. */
export function identityKeys(member: { digest: string; name: string; cellId: string | null }) {
  const keys = [`digest/${member.digest}`, `name/${normalizedId(member.name)}`]
  const cell = normalizedId(member.cellId)
  if (cell) keys.push(`cell/${cell}`)
  return keys
}
