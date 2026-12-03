/** One short human-readable line for a caught value. */
export function describe(error) {
  if (error instanceof Error) return error.message
  return String(error)
}
