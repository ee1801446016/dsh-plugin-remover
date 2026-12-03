import { readdir, readFile, realpath, stat as fsStat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { basename, dirname, join } from 'node:path'

import { MAX_DEPTH, MIRROR_MAX_BYTES, MIRROR_MAX_CANDIDATES } from './constants.js'
import { directoryBytes, hashFile } from './fs-utils.js'
import { resolveHome } from './home.js'
import { collectAttachmentIds } from './scan.js'
import { describe } from './util.js'

/**
 * The Session creation header, whatever shape the backend's snapshot uses.
 * @param snapshot - result of `sessionPersistence.stat`.
 * @returns the header record, or null when the snapshot carries none.
 */
export function headerOf(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object') return null
  const nested = snapshot.header
  if (nested !== null && typeof nested === 'object' && typeof nested.id === 'string') return nested
  if (typeof snapshot.id === 'string' && typeof snapshot.version === 'number') return snapshot
  return null
}


/**
 * Read one Session's stored events through the persistence seam.
 * @param persistence - the `sessionPersistence` service.
 * @param sessionId - validated Session id.
 * @returns the event list, plus a warning when the log could not be read.
 */
export async function readEvents(persistence, sessionId) {
  let handle
  try {
    handle = await persistence.open(sessionId, 'read')
    const result = await handle.read()
    const events = Array.isArray(result?.events) ? result.events : []
    return { events, warning: undefined }
  } catch (error) {
    return { events: [], warning: `读取会话日志失败：${describe(error)}` }
  } finally {
    try {
      await handle?.close?.()
    } catch {
      // A close failure never changes the plan.
    }
  }
}


/**
 * Locate this Session's storage directories under the sessions root.
 *
 * The backend escapes a Session id into one safe path segment and nests it under
 * a readable project directory; the id itself is already a safe segment for
 * every id DSH produces, so the search is an exact directory-name match across
 * every project directory. Nothing is joined from an unvalidated value.
 *
 * @param home - resolved DSH home.
 * @param sessionId - validated Session id.
 * @param cache - optional Map keyed by Session id, shared by one plan so a
 *   Session tree costs one pass over the projects root instead of one per node.
 * @returns absolute session directories, plus any legacy one-file generation.
 */
export async function findSessionDirectories(home, sessionId, cache = null) {
  if (cache !== null) {
    const hit = cache.get(sessionId)
    if (hit !== undefined) return hit
  }
  const root = join(home, 'sessions')
  const found = []
  if (!existsSync(root)) {
    if (cache !== null) cache.set(sessionId, found)
    return found
  }
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    if (cache !== null) cache.set(sessionId, found)
    return found
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const candidate = join(root, project.name, sessionId)
    if (!existsSync(candidate)) continue
    try {
      if (!(await fsStat(candidate)).isDirectory()) continue
    } catch {
      continue
    }
    found.push(candidate)
  }
  if (cache !== null) cache.set(sessionId, found)
  return found
}


/**
 * The projection-cache document this Session's state is checkpointed into.
 *
 * `@deepseek-ai/dsh-session-projection-cache` keeps one version-stamped document
 * per Session on the `session_projcache` storage domain; the shipped JSON
 * backend stores it at `<home>/storages/session_projcache/sessions/<id>.json`.
 * It is derived data, but it is *this* Session's derived data: with the log gone
 * it can never be reconciled again, and it keeps the id alive in every
 * cache-driven listing path.
 *
 * @param home - resolved DSH home.
 * @param sessionId - validated Session id.
 * @returns the document path, whether or not it exists.
 */
export function projectionCacheFile(home, sessionId) {
  return join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
}


/**
 * The title the projection cache recorded for one Session, best effort.
 *
 * Only used to label a row in a report; a missing or unreadable cache document
 * just means the caller shows the id.
 *
 * @param home - resolved DSH home.
 * @param sessionId - Session id.
 * @returns the title, or null.
 */
export function cachedTitle(home, sessionId) {
  try {
    const file = projectionCacheFile(home, sessionId)
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const title = parsed?.record?.rows?.title?.val
    return typeof title === 'string' && title !== '' ? title : null
  } catch {
    return null
  }
}


/**
 * Every Session header the persistence seam reports, keyed by id.
 *
 * A single unreadable log can make the backend's `list()` reject outright, which
 * would otherwise hide every Session from this plugin at once: the hidden list
 * would come back empty, and a parent's subagent tree would look childless while
 * the children sit on disk. When that happens — or when the seam reports fewer
 * Sessions than there are directories — the missing headers are recovered from
 * disk, which is what every other reader of the sessions root does anyway.
 *
 * The disk pass is skipped in the normal case, so a healthy profile pays only
 * one cheap directory count per request.
 *
 * @param persistence - the `sessionPersistence` service.
 * @param home - resolved DSH home.
 * @returns a Map from Session id to header, empty only when nothing is stored.
 */
export async function headerMap(persistence, home) {
  const headers = new Map()
  let listed = false
  if (typeof persistence.list === 'function') {
    try {
      const snapshots = await persistence.list()
      listed = true
      for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
        const header = headerOf(snapshot)
        if (header !== null && typeof header.id === 'string') headers.set(header.id, header)
      }
    } catch {
      // Fall through to the disk pass below.
    }
  }
  const stored = await countSessionDirectories(home)
  if (listed && headers.size >= stored) return headers
  for (const header of await readHeadersFromDisk(home)) {
    if (!headers.has(header.id)) headers.set(header.id, header)
  }
  return headers
}


/**
 * How many Session directories the sessions root holds.
 * @param home - resolved DSH home.
 * @returns the count; 0 when the root cannot be read.
 */
export async function countSessionDirectories(home) {
  const root = join(home, 'sessions')
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const project of projects) {
    if (!project.isDirectory()) continue
    try {
      const entries = await readdir(join(root, project.name), { withFileTypes: true })
      total += entries.filter(entry => entry.isDirectory()).length
    } catch {
      // An unreadable project directory contributes nothing.
    }
  }
  return total
}


/**
 * Session headers read straight off disk, for Sessions the seam could not report.
 *
 * The log's first Zstandard frame holds exactly the header line, so only that
 * frame is decompressed — the event frames of a multi-megabyte log are never
 * touched. A file that cannot be read is skipped: this pass exists to recover
 * what is recoverable, so one bad log must not abort it.
 *
 * @param home - resolved DSH home.
 * @returns every header it could decode.
 */
export async function readHeadersFromDisk(home) {
  const root = join(home, 'sessions')
  const found = []
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return found
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    let entries
    try {
      entries = await readdir(join(root, project.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const file = join(root, project.name, entry.name, 'session.v4.jsonl.zstd')
      let header
      try {
        const bytes = await readFile(file)
        // Only the first frame is needed: the format puts the header there alone.
        const firstFrame = firstZstdFrame(bytes)
        const text = zstdDecompressSync(bytes.subarray(0, firstFrame)).toString('utf8')
        header = JSON.parse(text.slice(0, text.indexOf('\n')))
      } catch {
        continue
      }
      if (header !== null && typeof header === 'object' && typeof header.id === 'string') {
        found.push({
          ...header,
          // The seam reports the decoded header with the current format version;
          // an on-disk line carries `type` and no inherited count.
          version: typeof header.version === 'number' ? header.version : 4,
        })
      }
    }
  }
  return found
}


/**
 * The byte length of the first Zstandard frame in one buffered log.
 *
 * The container is a plain concatenation of frames, so the boundary is the next
 * frame's magic number. A log whose first frame is also its last returns its
 * whole length, which is correct for a header-only Session.
 *
 * @param bytes - the whole file.
 * @returns the end offset of the first frame.
 */
export function firstZstdFrame(bytes) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const next = bytes.indexOf(magic, 4)
  return next === -1 ? bytes.length : next
}


/**
 * One Session's stored size, best effort.
 * @param home - resolved DSH home.
 * @param sessionId - Session id.
 * @param caches - optional `{ sessionDirs, bytes }` Maps shared by one plan.
 * @returns the total bytes of its stored directories.
 */
export async function sessionBytes(home, sessionId, caches = null) {
  const directories = await findSessionDirectories(home, sessionId, caches?.sessionDirs ?? null)
  let total = 0
  for (const directory of directories) total += await directoryBytes(directory, caches?.bytes ?? null)
  return total
}


/**
 * One Session as the plan and the panels describe it.
 * @param home - resolved DSH home.
 * @param header - that Session's stored header.
 * @param ctx - Host plugin context, used only to report the running state.
 * @returns the row, with its size and cached title filled in.
 */
export async function sessionRow(home, header, ctx) {
  return {
    sessionId: header.id,
    parentSession: typeof header.parentSession === 'string' ? header.parentSession : null,
    cwd: typeof header.cwd === 'string' ? header.cwd : null,
    createdAt: typeof header.createdAt === 'number' ? header.createdAt : null,
    origin: header.origin === 'subagent' ? 'subagent' : 'session',
    running: isLive(ctx, header.id),
    title: cachedTitle(home, header.id),
    bytes: await sessionBytes(home, header.id),
    directories: await findSessionDirectories(home, header.id),
  }
}


/**
 * Every stored Session the product's own Session list hides from the user.
 *
 * A Session whose header says `origin: 'subagent'` is filtered out of the
 * sidebar by the harness itself — `sessionVisible()` in the Workspace browser
 * returns false for it before any pin/archive/blank rule runs, and
 * `session.list` drops it on the Host side too. So it never renders a Session
 * row, and therefore never gets the row menu this plugin's "delete
 * conversation" entry hangs from. That is true whether or not its parent still
 * exists: a live parent only exposes the child through the Conversation
 * header's subagent switcher, which has no delete affordance either.
 *
 * @param persistence - the `sessionPersistence` service.
 * @param ctx - Host plugin context, used only to report the running state.
 * @param home - resolved DSH home.
 * @returns one row per hidden Session, most recent first.
 */
export async function findHiddenSessions(persistence, ctx, home) {
  const headers = await headerMap(persistence, home)
  const rows = []
  for (const header of headers.values()) {
    if (header.origin !== 'subagent') continue
    const parent = typeof header.parentSession === 'string' ? header.parentSession : null
    rows.push({
      ...await sessionRow(home, header, ctx),
      // A parent that is gone can never surface the child again through its
      // subagent switcher; one that survives still can, for use.
      parentPresent: parent !== null && headers.has(parent),
      parentTitle: parent === null ? null : cachedTitle(home, parent),
    })
  }
  rows.sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0) || left.sessionId.localeCompare(right.sessionId))
  return rows
}


/**
 * Every subagent descendant of one Session, breadth first, capped in depth.
 *
 * A conversation's children are not stored inside its own record: each is a
 * separate Session whose header names `parentSession`. Deleting a conversation
 * therefore has to walk that relation, or the children outlive their parent as
 * rows nothing in the UI can ever reach again.
 *
 * @param headers - the full Session header map.
 * @param sessionId - the Session whose descendants to collect.
 * @returns descendant headers, parents before their own children.
 */
export function descendantsOf(headers, sessionId) {
  const children = new Map()
  for (const header of headers.values()) {
    const parent = typeof header.parentSession === 'string' ? header.parentSession : null
    if (parent === null) continue
    const list = children.get(parent)
    if (list === undefined) children.set(parent, [header])
    else list.push(header)
  }
  const found = []
  const seen = new Set([sessionId])
  let frontier = [sessionId]
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth += 1) {
    const next = []
    for (const id of frontier) {
      for (const header of children.get(id) ?? []) {
        if (seen.has(header.id)) continue
        seen.add(header.id)
        found.push(header)
        next.push(header.id)
      }
    }
    frontier = next
  }
  return found
}


/**
 * Attachment object paths implied by one attachment id.
 *
 * `@deepseek-ai/attachment-local` stores images at
 * `<home>/attachments/v1/objects/<sha256-prefix>/<sha256>`, generic file bytes at
 * `file-objects/...`, and one read-only hard-link directory per stored file name
 * at `files/<sha256-prefix>/<sha256>/`. An id this plugin does not recognize
 * resolves to nothing, and therefore deletes nothing.
 *
 * @param home - resolved DSH home.
 * @param attachmentId - id as stored in the Session log.
 * @returns candidate paths, most specific first.
 */
export function attachmentPaths(home, attachmentId) {
  const raw = typeof attachmentId === 'string' ? attachmentId : ''
  const hash = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw
  if (!/^[0-9a-fA-F]{16,128}$/.test(hash)) return []
  const digest = hash.toLowerCase()
  const prefix = digest.slice(0, 2)
  const base = join(home, 'attachments', 'v1')
  return [
    { path: join(base, 'objects', prefix, digest), kind: 'image-object' },
    { path: join(base, 'file-objects', prefix, digest), kind: 'file-object' },
    { path: join(base, 'files', prefix, digest), kind: 'file-reference' },
  ]
}


/**
 * Which listed files are byte-identical to an attachment object.
 *
 * An image pasted into a conversation is stored twice on this machine: once as
 * the file the user had, and once in the attachment store under its digest. The
 * dialog listed both, so the same picture appeared under "referenced files" and
 * under "attachment objects", and ticking the attachment removed the copy nobody
 * could see while the visible file stayed. Deciding identity by content is the
 * only honest answer; a name is not unique and a byte count alone is a guess.
 *
 * Candidates are pre-filtered by byte count (the store records it) and by name,
 * then confirmed by hashing. Nothing is guessed: a file whose digest cannot be
 * read is simply not merged, which costs one duplicate row and never a file.
 *
 * @param rows - every file row the plan reports (inside and outside).
 * @param attachments - attachment metadata rows, each with `id` and `bytes`.
 * @param home - resolved DSH home.
 * @returns `{attachmentId, path}` pairs, empty when nothing matches.
 */
export async function findAttachmentMirrors(rows, attachments, home) {
  const known = new Map()
  for (const row of attachments) {
    if (typeof row?.id !== 'string') continue
    known.set(row.id, row)
  }
  if (known.size === 0 || rows.length === 0) return []
  const storeBytes = (id) => {
    const digest = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id
    const candidate = attachmentPaths(home, id).find(entry => existsSync(entry.path))
    return candidate === undefined ? null : digest
  }
  const found = []
  let budget = MIRROR_MAX_CANDIDATES
  for (const row of rows) {
    if (budget <= 0) break
    if (!Number.isFinite(row.bytes) || row.bytes > MIRROR_MAX_BYTES) continue
    // Only an attachment whose recorded size matches can be the same bytes.
    const candidates = [...known.values()].filter(meta =>
      typeof meta.bytes === 'number' && meta.bytes === row.bytes)
    if (candidates.length === 0) continue
    budget -= 1
    let digest
    try {
      digest = await hashFile(row.path)
    } catch {
      continue
    }
    for (const meta of candidates) {
      const stored = storeBytes(meta.id)
      if (stored === null || stored !== digest) continue
      found.push({ attachmentId: meta.id, path: row.path })
    }
  }
  return found
}


/**
 * Attachment ids some *other* stored Session references.
 *
 * Conservative by construction: every other Session is read, and a read failure
 * marks every still-unresolved id as shared. Sessions being deleted together
 * are excluded from the reader set, so two files of the same conversation
 * cannot protect each other's attachments.
 *
 * @param persistence - the `sessionPersistence` service.
 * @param deleted - ids of every Session the current deletion removes.
 * @param ids - candidate attachment ids.
 * @returns the ids at least one surviving Session references.
 */
export async function idsReferencedElsewhere(persistence, deleted, ids) {
  const shared = new Set()
  const pending = new Set(ids)
  if (pending.size === 0) return shared
  const headers = await headerMap(persistence, await resolveHome())
  if (headers.size === 0) return new Set(ids)
  for (const other of headers.keys()) {
    if (pending.size === 0) break
    if (deleted.has(other)) continue
    const { events, warning } = await readEvents(persistence, other)
    if (warning !== undefined) {
      for (const id of pending) shared.add(id)
      pending.clear()
      break
    }
    const found = new Set()
    collectAttachmentIds(events, found)
    for (const id of [...pending]) {
      if (found.has(id)) {
        shared.add(id)
        pending.delete(id)
      }
    }
  }
  return shared
}

// ---------------------------------------------------------------------------
// Recycle bin
// ---------------------------------------------------------------------------


/** Whether the Session is currently live in this process. */
export function isLive(ctx, sessionId) {
  try {
    const sessions = ctx.get('sessions')
    if (sessions === undefined || typeof sessions.get !== 'function') return false
    return sessions.get(sessionId) !== undefined
  } catch {
    return false
  }
}
