import { readdir, realpath, stat as fsStat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { MAX_REFUSED_ROWS, MAX_REPORTED_ROWS } from './constants.js'
import { resolveHome } from './home.js'
import { foldPath, inside, insideFolded, samePath } from './paths.js'
import { directoryBytes } from './fs-utils.js'
import {
  classifyItems,
  collectAttachmentIds,
  collectAttachmentMeta,
  collectFolderRows,
  collectTimeWindow,
  collectToolPaths,
  mergeProvenance,
  scanChangedInWindow,
} from './scan.js'
import {
  cachedTitle,
  descendantsOf,
  findAttachmentMirrors,
  findSessionDirectories,
  headerMap,
  headerOf,
  isLive,
  projectionCacheFile,
  readEvents,
  sessionBytes,
} from './sessions.js'
import { listManifests, trashUsedBytes } from './trash/store.js'
import { readTrashSettings, trashRoot } from './trash/settings.js'

/**
 * The Workspace one conversation currently belongs to, as a restore hint.
 *
 * Everything here is best effort: the workspace registry is optional in a
 * composition, its methods can throw, and a conversation outside every
 * workspace is a normal state. None of that may fail a scan, so every failure
 * path returns `null` and the caller treats it as "no workspace".
 *
 * @param ctx - Host plugin context.
 * @param cwd - the conversation's recorded working directory, if any.
 * @returns `{id, title, path}`, or `null` when no workspace owns that directory.
 */
export function workspaceSlotOf(ctx, cwd) {
  if (typeof cwd !== 'string' || cwd === '') return null
  const registry = (() => {
    try {
      return ctx.get('workspaceRegistry')
    } catch {
      return undefined
    }
  })()
  if (registry === undefined || registry === null) return null
  const slot = (workspace) => ({
    id: typeof workspace?.id === 'string' ? workspace.id : String(workspace?.id ?? ''),
    title: typeof workspace?.title === 'string' ? workspace.title : null,
    path: typeof workspace?.path === 'string' ? workspace.path : cwd,
  })
  try {
    if (typeof registry.list === 'function') {
      const found = registry.list().find(workspace => samePath(workspace?.path, cwd))
      if (found !== undefined) return slot(found)
    }
  } catch {
    // Fall through: the registry is advisory here.
  }
  return null
}


/**
 * Build the complete deletion plan for one Session.
 * @param ctx - Host plugin context.
 * @param sessionId - validated Session id.
 * @returns the plan the browser renders and the purge route re-derives.
 */
export async function buildPlan(ctx, sessionId) {
  const home = await resolveHome()
  const persistence = ctx.sessionPersistence
  const warnings = []
  // One scan, three memo tables. A conversation tree touches the same session
  // directories and the same workspace subtrees repeatedly; measuring each of
  // them once is what keeps a 500-file scan inside a second.
  const caches = { sessionDirs: new Map(), bytes: new Map(), stats: new Map() }

  const headers = await headerMap(persistence, home)
  const header = headers.get(sessionId) ?? headerOf(await persistence.stat(sessionId).catch(() => null))
  const cwd = typeof header?.cwd === 'string' ? header.cwd : undefined

  // The conversation tree: the Session itself plus every subagent it spawned.
  const childHeaders = descendantsOf(headers, sessionId)
  const tree = [
    {
      sessionId,
      origin: header?.origin === 'subagent' ? 'subagent' : 'session',
      parentSession: typeof header?.parentSession === 'string' ? header.parentSession : null,
      title: cachedTitle(home, sessionId),
      cwd,
      header,
    },
    ...childHeaders.map(child => ({
      sessionId: child.id,
      origin: child.origin === 'subagent' ? 'subagent' : 'session',
      parentSession: typeof child.parentSession === 'string' ? child.parentSession : null,
      title: cachedTitle(home, child.id),
      cwd: typeof child.cwd === 'string' ? child.cwd : undefined,
      header: child,
    })),
  ]

  // Every working directory the deleted tree reported, resolved once.
  const cwds = []
  for (const node of tree) {
    if (node.cwd === undefined) continue
    try {
      const real = await realpath(node.cwd)
      if (!cwds.includes(real)) cwds.push(real)
    } catch {
      // A working directory that no longer exists authorizes nothing.
    }
  }

  const written = new Map()
  const read = new Map()
  const attachmentIds = new Set()
  const attachments = new Map()
  // The union of every Session's event span, so one subagent that ran for two
  // minutes does not shrink the window its own parent opened an hour earlier.
  let windowStart = Infinity
  let windowEnd = -Infinity
  const children = []
  for (const node of tree) {
    const { events, warning } = await readEvents(persistence, node.sessionId)
    if (warning !== undefined) warnings.push(`${node.sessionId}: ${warning}`)
    const paths = collectToolPaths(events, node.cwd)
    mergeProvenance(written, paths.written, {
      sessionId: node.sessionId,
      title: node.title,
      origin: node.origin,
      parentSession: node.parentSession,
    })
    mergeProvenance(read, paths.read, {
      sessionId: node.sessionId,
      title: node.title,
      origin: node.origin,
      parentSession: node.parentSession,
    })
    collectAttachmentIds(events, attachmentIds)
    collectAttachmentMeta(events, attachments)
    const span = collectTimeWindow(events)
    if (span !== null) {
      if (span.start < windowStart) windowStart = span.start
      if (span.end > windowEnd) windowEnd = span.end
    }
    if (node.sessionId === sessionId) continue
    children.push({
      sessionId: node.sessionId,
      parentSession: node.parentSession,
      title: node.title,
      cwd: node.cwd ?? null,
      origin: node.origin,
      running: isLive(ctx, node.sessionId),
      bytes: await sessionBytes(home, node.sessionId, caches),
      directories: await findSessionDirectories(home, node.sessionId, caches.sessionDirs),
    })
  }

  // A path some Session both wrote and read is a produced file: reporting it
  // twice would let the dialog show the same file under two headings.
  for (const path of written.keys()) read.delete(path)

  const produced = await classifyItems(written, cwds, home, 'artifact')
  const referenced = await classifyItems(read, cwds, home, 'referenced')

  // Outside files are reported under their own heading because deleting one is a
  // different act from deleting a product of the conversation: the dialog keeps
  // them collapsed and unticked, and a reader who wants one has to say so.
  const splitScope = (rows) => ({
    inside: rows.filter(row => row.scope === 'inside'),
    outside: rows.filter(row => row.scope === 'outside'),
  })
  const artifactScope = splitScope(produced.allowed)
  const referencedScope = splitScope(referenced.allowed)

  // Files the conversation changed without ever naming a path in a tool call.
  // `known` carries every path already reported so nothing appears twice, and
  // the window spans the whole Session tree rather than one node.
  const knownPaths = new Set()
  for (const row of [...produced.allowed, ...referenced.allowed]) knownPaths.add(row.path)
  for (const path of [...written.keys(), ...read.keys()]) knownPaths.add(path)
  const window = Number.isFinite(windowStart) && Number.isFinite(windowEnd)
    ? { start: windowStart, end: windowEnd }
    : null
  const changed = await scanChangedInWindow(cwds, window, home, knownPaths)

  // Folders the reader can remove as one unit. Only produced and changed files
  // inside a working directory take part; a file the log names somewhere else
  // stays a single-file row, because one written file is not evidence that the
  // whole directory around it belongs to the conversation.
  const folderSources = [
    ...artifactScope.inside.map(row => ({ id: row.id, path: row.path })),
    ...changed.rows.map(row => ({ id: row.id, path: row.path })),
  ]
  const folders = await collectFolderRows(folderSources, cwds, home, changed.emptyFolders, caches.stats)

  const directories = await findSessionDirectories(home, sessionId, caches.sessionDirs)
  const storeBytes = (await Promise.all(directories.map(directory => directoryBytes(directory, caches.bytes))))
    .reduce((a, b) => a + b, 0)

  // Session-storage project directories that this deletion empties. The backend
  // nests each Session under `<home>/sessions/<project>/<id>`, so removing the
  // last conversation leaves an empty folder behind that nothing else cleans.
  // Only a directory whose every child is itself being deleted qualifies.
  const sessionSet = new Set(tree.map(node => node.sessionId))
  const storeParents = []
  const seenParents = new Set()
  const allStoreDirectories = [...directories]
  for (const child of children) allStoreDirectories.push(...(child.directories ?? []))
  for (const directory of allStoreDirectories) {
    const parent = dirname(directory)
    const key = foldPath(parent)
    if (seenParents.has(key)) continue
    seenParents.add(key)
    let entries
    try {
      entries = await readdir(parent, { withFileTypes: true })
    } catch {
      continue
    }
    const children = entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
    if (children.length === 0) continue
    if (!children.every(name => sessionSet.has(name))) continue
    storeParents.push({ path: parent, name: basename(parent), sessionCount: children.length })
  }

  const cacheFile = projectionCacheFile(home, sessionId)
  const cacheBytes = existsSync(cacheFile) ? await fsStat(cacheFile).then(info => info.size).catch(() => 0) : 0

  const settings = await readTrashSettings(home)
  const usedBytes = trashUsedBytes(await listManifests(home))

  const attachmentIdsList = [...attachmentIds]
  const attachmentRows = [...attachments.values()]
  // Which attachment objects are byte-identical to a *produced* file. Only those
  // rows take part, and for the opposite reason the 1.3.0 rule applied to all of
  // them: folding is a promise that deleting the file also takes the copy. A
  // referenced row cannot be deleted, so folding its copy would leave that copy
  // reachable from nowhere — visible in neither list, removable from neither.
  // Such a copy stays its own row in the attachment list, where it can be
  // deleted on its own terms.
  const mirrors = await findAttachmentMirrors(
    [...artifactScope.inside, ...artifactScope.outside],
    attachmentRows,
    home,
  )
  const mirrorOf = new Map(mirrors.map(row => [row.attachmentId, row.path]))

  const withMirror = (row) => {
    const attached = [...mirrorOf.entries()].find(([, path]) => path === row.path)
    return attached === undefined ? row : { ...row, mirrorAttachment: attached[0] }
  }

  return {
    home,
    sessionId,
    title: cachedTitle(home, sessionId),
    cwd,
    // The resolved working directories of the whole conversation tree. Internal
    // only: the browser ticks folders by id, and the purge request re-derives
    // them, so no path ever crosses the wire.
    cwds,
    // The Workspace this conversation is grouped under right now. A restore
    // records it, so putting the conversation back does not depend on the
    // workspace still being named after the same path.
    workspace: workspaceSlotOf(ctx, cwd),
    origin: header?.origin === 'subagent' ? 'subagent' : 'session',
    parentSession: typeof header?.parentSession === 'string' ? header.parentSession : null,
    createdAt: typeof header?.createdAt === 'number' ? header.createdAt : null,
    live: isLive(ctx, sessionId),
    // Every Session this deletion removes, so callers can reason about the
    // whole footprint instead of the root record alone.
    sessions: tree.map(node => node.sessionId),
    store: { directories, bytes: storeBytes, parents: storeParents },
    children,
    projectionCache: { path: cacheFile, exists: cacheBytes > 0, bytes: cacheBytes },
    artifacts: {
      items: artifactScope.inside.slice(0, MAX_REPORTED_ROWS).map(withMirror),
      outside: artifactScope.outside.slice(0, MAX_REPORTED_ROWS).map(withMirror),
      refused: produced.refused.slice(0, MAX_REFUSED_ROWS),
      refusedTotal: produced.refused.length,
      totalBytes: artifactScope.inside.reduce((sum, row) => sum + row.bytes, 0),
      outsideBytes: artifactScope.outside.reduce((sum, row) => sum + row.bytes, 0),
      truncated: artifactScope.inside.length > MAX_REPORTED_ROWS,
    },
    referenced: {
      // Listed, never deleted. The dialog shows what the conversation read so
      // the reader can see its footprint, but no request can remove one of
      // these: a file that was only read belongs to whatever the reader was
      // doing, not to the conversation, and there is no way for this plugin to
      // tell "I generated this and read it back" from "this was already here".
      deletable: false,
      // One list rather than inside/outside: with no deletion decision left to
      // make, which working directory a file sat under no longer changes what
      // the reader can do. The absolute path is on every row.
      items: [...referencedScope.inside, ...referencedScope.outside]
        .slice(0, MAX_REPORTED_ROWS)
        .map(withMirror),
      refused: referenced.refused.slice(0, MAX_REFUSED_ROWS),
      refusedTotal: referenced.refused.length,
      totalBytes: referencedScope.inside.reduce((sum, row) => sum + row.bytes, 0)
        + referencedScope.outside.reduce((sum, row) => sum + row.bytes, 0),
      truncated: referencedScope.inside.length + referencedScope.outside.length > MAX_REPORTED_ROWS,
    },
    changed: {
      items: changed.rows.slice(0, MAX_REPORTED_ROWS),
      totalBytes: changed.rows.reduce((sum, row) => sum + row.bytes, 0),
      truncated: changed.truncated || changed.rows.length > MAX_REPORTED_ROWS,
      window: window === null ? null : { start: window.start, end: window.end },
    },
    folders: {
      items: folders.items,
      truncated: folders.truncated,
    },
    attachments: {
      ids: attachmentIdsList.slice(0, MAX_REPORTED_ROWS),
      // Ids stay the contract for deleting; this is only what the dialog shows.
      // A row carries `mirrorOf` when the same bytes are already listed as a
      // workspace file, so the panel can fold it into that row.
      items: attachmentRows.slice(0, MAX_REPORTED_ROWS).map(row => (
        mirrorOf.has(row.id) ? { ...row, mirrorOf: mirrorOf.get(row.id) } : row
      )),
    },
    trash: {
      retentionDays: settings.retentionDays,
      maxBytes: settings.maxBytes,
      usedBytes,
      directory: trashRoot(home),
      // The dialog's saved view and default scope preset, so opening it needs no
      // second request. An older Host half omits both; the browser then renders
      // the detailed view.
      dialogMode: settings.dialogMode,
      dialogGear: settings.dialogGear,
    },
    warnings,
  }
}
