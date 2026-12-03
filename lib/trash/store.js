import { readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { GROUP_KEY } from '../constants.js'
import { describe } from '../util.js'
import { restoreItem } from '../fs-utils.js'
import { readTrashSettings, trashGroups, trashRoot } from './settings.js'

/**
 * Validate a `/`-free relative item path inside one group.
 * @param value - candidate from a manifest or a request.
 * @returns the path, or null when it could escape the group directory.
 */
export function safeItemPath(value) {
  if (typeof value !== 'string' || value === '' || value.includes('\\') || value.includes('\0')) return null
  const segments = value.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return null
  if (isAbsolute(value)) return null
  return value
}


/**
 * Read one group's manifest.
 * @param home - resolved DSH home.
 * @param key - validated group key.
 * @returns the manifest, or null when it is absent or malformed.
 */
export async function readManifest(home, key) {
  try {
    const parsed = JSON.parse(await readFile(join(trashGroups(home), key, 'manifest.json'), 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return null
    return parsed
  } catch {
    return null
  }
}


/**
 * Write one group's manifest atomically.
 * @param home - resolved DSH home.
 * @param key - validated group key.
 * @param manifest - the document to store.
 */
export async function writeManifest(home, key, manifest) {
  const file = join(trashGroups(home), key, 'manifest.json')
  const temporary = `${file}.tmp`
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
}


/**
 * Every group the recycle bin currently holds, newest first.
 *
 * A `<key>.partial` directory is a deletion that never finished publishing. It
 * normally means a crash or a rename failure, and the older behaviour was to
 * skip it as "not a group" — which was wrong in the one case that matters: those
 * files have already left their original directories, so a partial that cannot
 * be seen is data the user can never get back. Partials whose manifest is
 * readable are therefore reported, with `recovery: true`, and the panel offers to
 * restore them; the `.partial` suffix happens to be legal in a group key, so the
 * existing restore path can finish the job unchanged.
 */
export async function listManifests(home) {
  const root = trashGroups(home)
  if (!existsSync(root)) return []
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const manifests = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !GROUP_KEY.test(entry.name)) continue
    const partial = entry.name.endsWith('.partial')
    // A partial still being written has no manifest yet; skipping it is right,
    // because there is nothing to restore from until the manifest lands.
    const manifest = await readManifest(home, entry.name)
    if (manifest === null) continue
    // The directory name is the key every other operation addresses a group by.
    // A manifest whose own `groupKey` predates the `.partial` suffix would send
    // a restore to a directory that does not exist, so the name wins.
    const row = { ...manifest, groupKey: entry.name }
    manifests.push(partial ? { ...row, recovery: true } : row)
  }
  manifests.sort((left, right) => (right.deletedAt ?? 0) - (left.deletedAt ?? 0))
  return manifests
}


/** Total bytes the recycle bin holds, from the manifests rather than a fresh walk. */
export function trashUsedBytes(manifests) {
  let total = 0
  for (const manifest of manifests) {
    const bytes = typeof manifest.bytes === 'number' ? manifest.bytes : manifest.items.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)
    total += bytes
  }
  return total
}


/** When one group expires under the current retention, or null when it never does. */
export function expiresAt(manifest, settings) {
  if (settings.retentionDays === 0) return null
  const deletedAt = typeof manifest.deletedAt === 'number' ? manifest.deletedAt : 0
  return deletedAt + settings.retentionDays * 24 * 60 * 60 * 1000
}


/**
 * Which of the two things one recycle-bin item is.
 *
 * A group holds both the conversation's own stored log (`store`, `cache`) and
 * the working-directory files it produced or read. Keeping them apart is what
 * lets a group say "the conversation itself is in here" without parsing kinds
 * in the browser, and it is what decides whether a restore has a conversation
 * to hand back to a workspace.
 *
 * @param kind - the item kind as the manifest records it.
 * @returns `record` for the conversation's own storage, `file` for everything else.
 */
export function roleOfKind(kind) {
  return kind === 'store' || kind === 'cache' ? 'record' : 'file'
}


/**
 * One group as the recycle-bin panel lists it.
 * @param manifest - stored manifest.
 * @param settings - current recycle-bin settings.
 * @param withItems - whether to include the per-file rows.
 * @returns the row.
 */
export function groupRow(manifest, settings, withItems) {
  const expires = expiresAt(manifest, settings)
  const items = Array.isArray(manifest.items) ? manifest.items : []
  const roles = { record: 0, file: 0 }
  let fileBytes = 0
  for (const item of items) {
    if (roleOfKind(item.kind) === 'record') roles.record += 1
    else {
      roles.file += 1
      fileBytes += Number(item.bytes) || 0
    }
  }
  const row = {
    groupKey: manifest.groupKey,
    sessionId: manifest.sessionId,
    title: manifest.title ?? null,
    origin: manifest.origin ?? 'session',
    parentSession: manifest.parentSession ?? null,
    deletedAt: typeof manifest.deletedAt === 'number' ? manifest.deletedAt : null,
    expiresAt: expires,
    bytes: typeof manifest.bytes === 'number' ? manifest.bytes : 0,
    itemCount: items.length,
    // Whole folders stored as one item. The panel labels them so a reader does
    // not mistake a directory for a file that failed to report its size.
    folderCount: items.filter(item => item.kind === 'folder').length,
    // A group written by 1.1.0 carries no role counts; deriving them from the
    // item kinds means an older group still renders its labels correctly.
    roles,
    // Whether the conversation itself went into the bin. Without this the panel
    // cannot tell "deleted a conversation" from "deleted only files it produced".
    recordIncluded: manifest.recordIncluded === true || roles.record > 0,
    fileCount: roles.file,
    fileBytes,
    // Where the conversation lived when it was deleted, so a restore can find
    // the same workspace even after the workspace was renamed.
    workspace: manifest.workspace ?? null,
    // A group whose publish never finished. Its files already left their
    // directories, so the panel surfaces it instead of hiding it.
    recovery: manifest.recovery === true,
    // True when every file in the group lived outside the conversation's working
    // directory, which is the case a reader is most likely to want flagged.
    outsideOnly: roles.file > 0 && items.filter(item => roleOfKind(item.kind) === 'file')
      .every(item => item.scope === 'outside'),
  }
  if (withItems) {
    row.items = items.map(item => ({
      path: item.path,
      kind: item.kind,
      role: roleOfKind(item.kind),
      scope: item.scope ?? null,
      mirror: item.mirror === true,
      originalPath: item.originalPath,
      dir: dirname(item.originalPath),
      bytes: Number(item.bytes) || 0,
      sessionId: item.sessionId ?? null,
      sources: Array.isArray(item.sources) ? item.sources : [],
    }))
  }
  return row
}


/**
 * A group key that sorts by deletion time and carries the Session id.
 * @param sessionId - the deleted Session.
 * @returns the key, unique enough to stand alone.
 */
export function newGroupKey(sessionId) {
  const stamp = new Date().toISOString().replace(/[-:.Z]/g, '')
  return `${stamp}-${sessionId}`.slice(0, 180)
}

/** Everything the recycle bin writes, serialized: restoring while sweeping is a data race. */
let trashQueue = Promise.resolve()


/**
 * Run one recycle-bin mutation after every earlier one settled.
 * @param work - the mutation.
 * @returns its result.
 */
export function withTrashLock(work) {
  const next = trashQueue.then(work, work)
  // The queue tail must stay fulfilled, so one failure cannot strand later work.
  trashQueue = next.then(() => {}, () => {})
  return next
}

/** When the last automatic retention sweep ran; `sweepTrash` is throttled by it. */
let lastSweepAt = 0
const SWEEP_MIN_INTERVAL_MS = 60 * 1000


/**
 * Drop the groups whose retention has elapsed.
 *
 * Only retention is enforced here. The size cap is deliberately *not* applied
 * silently: exceeding it is a question for the user at deletion time, because
 * quietly deleting the oldest recycle groups to make room is exactly the
 * behaviour a recycle bin exists to prevent.
 *
 * @param home - resolved DSH home.
 * @param force - bypass the throttling, for the explicit `/trash/sweep` route.
 * @returns what was dropped, and the bytes it held.
 */
export async function sweepTrash(home, force) {
  const now = Date.now()
  if (!force && now - lastSweepAt < SWEEP_MIN_INTERVAL_MS) return { removed: [], bytes: 0, skipped: true }
  lastSweepAt = now
  return withTrashLock(async () => {
    const settings = await readTrashSettings(home)
    if (settings.retentionDays === 0) return { removed: [], bytes: 0 }
    const removed = []
    let bytes = 0
    for (const manifest of await listManifests(home)) {
      // An unfinished deletion is never expired away: it is the only record of
      // where those files came from, and the retention clock never applied to it.
      if (manifest.recovery === true) continue
      const expires = expiresAt(manifest, settings)
      if (expires === null || expires > now) continue
      const groupBytes = typeof manifest.bytes === 'number' ? manifest.bytes : 0
      try {
        await rm(join(trashGroups(home), manifest.groupKey), { recursive: true, force: true })
        removed.push({ groupKey: manifest.groupKey, reason: 'expired', expiresAt: expires })
        bytes += groupBytes
      } catch (error) {
        removed.push({ groupKey: manifest.groupKey, reason: `failed: ${describe(error)}` })
      }
    }
    return { removed, bytes }
  })
}


/**
 * Delete every group the recycle bin holds, assuming the caller already holds
 * the trash lock.
 *
 * Split from {@link emptyTrash} because two callers run inside that lock
 * already: taking it twice would wait on itself forever.
 *
 * @param home - resolved DSH home.
 * @returns what was dropped.
 */
export async function emptyTrashUnlocked(home) {
  const removed = []
  let bytes = 0
  for (const manifest of await listManifests(home)) {
    const groupBytes = typeof manifest.bytes === 'number' ? manifest.bytes : 0
    try {
      await rm(join(trashGroups(home), manifest.groupKey), { recursive: true, force: true })
      removed.push(manifest.groupKey)
      bytes += groupBytes
    } catch {
      // A group that cannot be removed is simply still there; the panel reloads.
    }
  }
  return { removed, bytes }
}


/**
 * Permanently delete every group the recycle bin holds.
 * @param home - resolved DSH home.
 * @returns what was dropped.
 */
export async function emptyTrash(home) {
  return withTrashLock(() => emptyTrashUnlocked(home))
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------
