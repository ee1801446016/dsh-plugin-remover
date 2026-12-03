import { sep } from 'node:path'

/** Whether `child` is strictly inside `parent`, comparing real paths. */
export function inside(parent, child) {
  if (parent === child) return false
  const prefix = parent.endsWith(sep) ? parent : parent + sep
  return child.startsWith(prefix)
}


/**
 * Compare two filesystem paths the way a Windows identity check does.
 *
 * Case and separator folding, nothing else: this is used to answer "the same
 * directory?" and "inside this directory?", both of which are exact questions
 * once case is folded. It never resolves symlinks — callers pass real paths.
 *
 * @param left - one absolute path.
 * @param right - the other.
 * @returns whether they name the same location.
 */
export function foldPath(value) {
  const slashed = String(value).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed
}


/**
 * Whether `child` is at or inside `parent`, with case folded.
 * @param parent - directory that must contain the child.
 * @param child - candidate path.
 * @returns `true` when the child sits under the parent.
 */
export function insideFolded(parent, child) {
  const outer = foldPath(parent)
  const inner = foldPath(child)
  if (outer === '') return false
  return inner === outer || inner.startsWith(`${outer}/`)
}


/**
 * Directories this plugin will never delete from, whatever a conversation says.
 *
 * A conversation can name any path it likes, and since 1.3.0 a path outside the
 * working directory is deletable. That makes the operating system's own tree the
 * one boundary that has to be drawn explicitly: an `edit` call against
 * `C:\Windows\...` in a log is far more likely to be a mistaken path than an
 * instruction to remove part of Windows.
 *
 * The DSH home is checked separately, because deleting it would take the plugin's
 * own recycle bin and the Session logs with it.
 *
 * @returns absolute directory paths, folded for comparison by the caller.
 */
export function blockedRoots() {
  const roots = []
  const add = (value) => {
    if (typeof value === 'string' && value.trim() !== '') roots.push(value.trim())
  }
  if (process.platform === 'win32') {
    add(process.env.SystemRoot)
    add(process.env.windir)
    add(process.env.ProgramFiles)
    add(process.env['ProgramFiles(x86)'])
    add(process.env.ProgramData)
    // A machine with these unset is not a machine worth guessing about.
    add('C:\\Windows')
    add('C:\\Program Files')
    add('C:\\Program Files (x86)')
  } else {
    for (const root of ['/etc', '/usr', '/bin', '/sbin', '/lib', '/boot', '/System', '/Library', '/Applications']) add(root)
  }
  return roots
}


/**
 * Whether one resolved path sits inside an operating-system directory.
 * @param real - resolved absolute path.
 * @returns the matching root, or null when the path is ordinary user data.
 */
export function blockingRootOf(real) {
  for (const root of blockedRoots()) {
    if (insideFolded(root, real)) return root
  }
  return null
}


/**
 * Compare two directory paths the way a Workspace identity check does.
 *
 * Windows paths are case-insensitive and accept either separator, so a plain
 * string comparison would miss a workspace whose stored path differs only in
 * case or in `/` versus `\` — which is exactly what a path typed by hand in the
 * Workspace picker can produce.
 *
 * @param left - one absolute path.
 * @param right - the other.
 * @returns whether they name the same directory.
 */
export function samePath(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const fold = (value) => {
    const slashed = value.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? slashed.toLowerCase() : slashed
  }
  return fold(left) === fold(right)
}


/**
 * `path` relative to `root`, or null when it is not strictly inside it.
 * @param root - the containing directory.
 * @param path - the candidate path.
 * @returns the relative tail, using the original separators.
 */
export function relativeInside(root, path) {
  if (!insideFolded(root, path)) return null
  if (foldPath(root) === foldPath(path)) return null
  const trimmed = root.endsWith(sep) ? root.slice(0, -1) : root
  if (path.length <= trimmed.length + 1) return null
  return path.slice(trimmed.length + 1)
}
