import { homedir } from 'node:os'
import { join } from 'node:path'

/** Resolve the DSH home exactly as the rest of the harness does. */
export async function resolveHome() {
  const fromEnv = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  if (fromEnv !== '') return fromEnv
  try {
    // Present in every shipped composition; a dynamic import keeps this half
    // loadable even where the library cannot be resolved.
    const library = await import('@deepseek-ai/dsh-home-paths')
    if (typeof library.resolveDshHome === 'function') return library.resolveDshHome()
  } catch {
    // Fall through to the documented default.
  }
  return join(homedir(), '.dsh')
}
