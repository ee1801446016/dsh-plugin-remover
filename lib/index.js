/**
 * dsh-plugin-remover — Host half.
 *
 * One contributed capability, in two halves:
 *
 *   1. Deleting one Session *conversation*: its durable log directories, its
 *      subagent descendants' logs, the files it produced, the files it read,
 *      the projection-cache row, and attachment objects nobody else references.
 *   2. A recycle bin, so a deletion is reversible: every removed file is moved
 *      into one per-deletion group under `<DSH_HOME>/dsh-plugin-remover/trash`,
 *      where it can be restored as a whole or one file at a time, and expires
 *      after a configurable number of days.
 *
 * DSH has no deletion API anywhere: `@deepseek-ai/dsh-session-persistence`
 * documents "No deletion or retention API — pruning stored sessions is
 * out-of-band backend maintenance", and the JSONL backend documents "Nothing
 * deletes session files". This plugin is that out-of-band maintenance, done from
 * inside the process so it can use the backend's own reader instead of
 * re-implementing Zstandard frame handling.
 *
 * Surfaces (all `POST`, all requiring this plugin's own request marker):
 *
 *   /api/health          liveness
 *   /api/scan            build the deletion plan for one Session
 *   /api/purge           execute a plan, into the recycle bin or permanently
 *   /api/hidden          subagent Sessions the harness hides from the sidebar
 *   /api/trash/list      recycle-bin groups and settings
 *   /api/trash/restore   restore a group or individual files
 *   /api/trash/delete    permanently delete groups or individual files
 *   /api/trash/sweep     drop groups past their retention
 *   /api/trash/settings  read or write retention days and size cap
 *
 * Safety invariants, all enforced here rather than in the browser:
 *
 *   * A Session id is validated as a single safe path segment before it is used
 *     to locate anything; no request value is ever concatenated into a path.
 *   * A recycle-bin group key and an item path are validated the same way, so a
 *     tampered request cannot address a file outside the trash root.
 *   * A produced or read file is touched only when its real path is strictly
 *     inside the recorded `cwd` of a Session being deleted, and never when it
 *     lies inside the DSH home.
 *   * The browser sends ids and booleans only. The Host re-derives the whole
 *     plan from the stored logs, so a tampered request cannot widen what is
 *     removed, and an id the Host did not itself produce resolves to nothing.
 *   * An attachment object is removed only after every other stored Session has
 *     been read and none references it; any read failure keeps it.
 *   * A file that cannot be moved into the recycle bin is never half-removed:
 *     the move copies, verifies the byte count, and only then drops the source.
 */

export { name, version, inject } from './constants.js'
export { apply } from './routes.js'
export { internals } from './internals.js'
