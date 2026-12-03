import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { MAX_FOLDER_ENTRIES, MAX_REPORTED_ROWS } from './constants.js'
import { describe } from './util.js'
import { blockingRootOf, foldPath, inside, insideFolded } from './paths.js'
import { directoryBytes, directoryStats, moveItem, restoreItem } from './fs-utils.js'
import { attachmentPaths, idsReferencedElsewhere, isLive, projectionCacheFile } from './sessions.js'
import { buildPlan } from './plan.js'
import { newGroupKey, roleOfKind, writeManifest } from './trash/store.js'
import { trashGroups } from './trash/settings.js'

/**
 * Turn the ticked folder ids into move items, re-validating each one.
 *
 * The scan's folder rows are advisory: between the scan and the purge the tree
 * can change, and the request is only a set of ids. Every folder is therefore
 * resolved again here, and every guard rail is re-applied — strict containment
 * in a recorded `cwd`, no link anywhere below it, no system or DSH-home
 * directory. A folder that fails a guard is reported and skipped; it never
 * widens into a partial deletion.
 *
 * Nested selections collapse to the outermost folder, because moving a child
 * after its parent has gone would fail and report a phantom error.
 *
 * @param plan - freshly rebuilt plan.
 * @param selection - normalized `selectionOf()` result.
 * @returns `{ items, errors }` with items shaped like {@link collectSelection}.
 */
export async function expandSelectedFolders(plan, selection) {
  const items = []
  const errors = []
  const wanted = Array.isArray(selection?.folderIds) ? selection.folderIds : []
  if (wanted.length === 0) return { items, errors }
  const known = new Set(wanted)
  const rows = (plan.folders?.items ?? []).filter(row => known.has(row.id))
  const chosen = rows.filter(row => !rows.some(other => other !== row && inside(other.path, row.path)))
  const cwds = Array.isArray(plan.cwds) ? plan.cwds : []
  let realHome = plan.home
  try {
    realHome = await realpath(plan.home)
  } catch {
    // An absent home cannot contain anything that exists.
  }
  const statsCache = new Map()
  for (const row of chosen) {
    if (row.deletable === false) {
      errors.push({ step: 'folder', path: row.path, message: row.reason ?? '该文件夹不支持整目录删除' })
      continue
    }
    let real
    try {
      real = await realpath(row.path)
    } catch {
      errors.push({ step: 'folder', path: row.path, message: '文件夹已不存在' })
      continue
    }
    if (!cwds.some(cwd => inside(cwd, real))) {
      errors.push({ step: 'folder', path: row.path, message: '不在该对话的工作目录内，已跳过' })
      continue
    }
    if (foldPath(real) !== foldPath(row.path) && await lstat(row.path).then(info => info.isSymbolicLink()).catch(() => false)) {
      errors.push({ step: 'folder', path: row.path, message: '文件夹本身是符号链接或目录联接，已跳过' })
      continue
    }
    if (insideFolded(realHome, real)) {
      errors.push({ step: 'folder', path: row.path, message: '位于 DSH 数据目录内，已跳过' })
      continue
    }
    const blocked = blockingRootOf(real)
    if (blocked !== null) {
      errors.push({ step: 'folder', path: row.path, message: `位于系统目录内（${blocked}），已跳过` })
      continue
    }
    const stats = await directoryStats(real, statsCache)
    if (stats.hasSymlink) {
      errors.push({ step: 'folder', path: row.path, message: '文件夹里有符号链接或目录联接，已跳过' })
      continue
    }
    if (stats.truncated) {
      errors.push({ step: 'folder', path: row.path, message: `文件夹过大（超过 ${MAX_FOLDER_ENTRIES} 个条目），已跳过` })
      continue
    }
    items.push({
      source: real,
      path: `folders/${items.length}/${basename(real)}`,
      kind: 'folder',
      scope: 'inside',
      originalPath: row.path,
      bytes: stats.bytes,
      sessionId: plan.sessionId,
    })
  }
  return { items, errors }
}


/**
 * Normalize a purge request into the selection the plan is filtered by.
 *
 * Everything defaults to "the whole conversation", which is what the dialog
 * shows pre-ticked. The request names ids, never paths: the Host re-derives the
 * plan from the stored logs, so a stale or tampered page cannot widen a delete.
 *
 * A `mode` field is deliberately ignored rather than honoured. It belonged to an
 * earlier dialog that could only pick one of three scopes; accepting it would let
 * a request widen the deletion past the per-file selection this plugin now uses.
 *
 * @param body - parsed request body.
 * @returns selection flags plus the id lists the caller ticked.
 */
export function selectionOf(body) {
  const include = body?.include ?? {}
  const idList = (value) => (Array.isArray(value) ? value.filter(id => typeof id === 'string' && id !== '').slice(0, MAX_REPORTED_ROWS * 4) : [])
  // A kept conversation keeps its attachment objects. The log records them only
  // as `sha256:` digests, so deleting one while the conversation survives leaves
  // every image and file in it pointing at nothing — silent corruption the user
  // never asked for, and cannot undo. The client disables the checkbox in the
  // same state; this is the half that actually enforces it.
  const record = include.record !== false
  return {
    record,
    cache: include.cache !== false && record,
    children: include.children !== false,
    // Reporting the forced-off state lets the dialog explain the disabled
    // checkbox instead of showing a tick that does nothing.
    attachments: include.attachments !== false && record,
    attachmentsForcedOff: include.attachments !== false && !record,
    // An absent list means the user ticked nothing, not "everything".
    artifactIds: Array.isArray(body?.artifactIds) ? idList(body.artifactIds) : [],
    // A stale page from 1.3.0 or earlier can still send this. It is counted so
    // the request can be refused by name instead of quietly doing less than it
    // said: referenced files are listed, never deleted, and a caller that asked
    // for one must be told that rather than shown a success page.
    referencedIds: Array.isArray(body?.referencedIds) ? idList(body.referencedIds) : [],
    // Same rule as the two above: these are never implied by a missing field,
    // because their provenance is uncertain and defaulting them to "all" would
    // turn a page that failed to send the field into a much larger deletion.
    changedIds: Array.isArray(body?.changedIds) ? idList(body.changedIds) : [],
    childIds: Array.isArray(body?.childIds) ? idList(body.childIds) : null,
    // Folders ticked for whole-subtree deletion. Like every other id list this
    // is only a set of ids; the Host re-derives the folders from the stored log,
    // so a stale or tampered value cannot reach a directory the conversation
    // never produced.
    folderIds: Array.isArray(body?.folderIds) ? idList(body.folderIds) : [],
    // Removing a storage project directory that this deletion empties carries no
    // data: the directory holds nothing once its Sessions are gone, and a restore
    // recreates it. Defaulting it on is therefore the one deletion-adjacent
    // default that cannot lose work; `false` still turns it off.
    emptyParents: include.emptyParents !== false,
  }
}


/**
 * Stop whatever is writing to the Sessions this deletion is about to move.
 *
 * A subagent has no Workspace row to archive, and `archiveSession` describes the
 * archive set of ordinary Sessions; the Subagent runtime owns its cancellation
 * instead. Interrupting first means a child mid-turn stops writing to the log
 * that is about to be moved into the recycle bin.
 *
 * @param ctx - Host plugin context.
 * @param plan - the plan being executed.
 * @param targets - the Sessions being removed.
 * @returns the steps that succeeded, and the errors.
 */
export async function quiesce(ctx, plan, targets) {
  const errors = []
  const removed = { archived: false, interrupted: [], detached: [] }
  for (const sessionId of targets) {
    const child = plan.children.find(row => row.sessionId === sessionId)
    const origin = child === undefined ? plan.origin : child.origin
    if (!isLive(ctx, sessionId)) continue
    if (origin === 'subagent') {
      try {
        const subagents = ctx.get('subagents')
        if (subagents !== undefined && typeof subagents.interrupt === 'function') {
          subagents.interrupt(sessionId, { kind: 'user' })
          removed.interrupted.push(sessionId)
        }
      } catch (error) {
        errors.push({ step: 'interrupt', path: sessionId, message: describe(error) })
      }
    } else {
      try {
        const registry = ctx.get('workspaceRegistry')
        if (registry !== undefined && typeof registry.archiveSession === 'function') {
          await registry.archiveSession(sessionId, { stopActivity: true })
          removed.archived = true
        }
      } catch (error) {
        errors.push({ step: 'archive', path: sessionId, message: describe(error) })
      }
    }
  }
  // Detach every target from its Workspace accounting so no stale grouping row
  // survives the reload.
  try {
    const registry = ctx.get('workspaceRegistry')
    if (registry !== undefined && typeof registry.list === 'function') {
      const targetSet = new Set(targets)
      for (const workspace of registry.list()) {
        const ids = Array.isArray(workspace?.sessionIds) ? workspace.sessionIds : []
        for (const id of ids) {
          if (!targetSet.has(id)) continue
          await workspace.detachSession(id)
          removed.detached.push(id)
        }
      }
    }
  } catch (error) {
    errors.push({ step: 'detach', path: null, message: describe(error) })
  }
  return { removed, errors }
}


/**
 * Drop one Session's projection-cache row through the open storage domain.
 *
 * The preferred path goes through the *open* `session_projcache` domain, so the
 * in-memory table and the medium move together and the cache service cannot
 * serve, or later rewrite, a row this plugin just deleted.
 *
 * @param ctx - Host plugin context.
 * @param home - resolved DSH home.
 * @param sessionId - validated Session id.
 * @returns what was removed and how.
 */
export async function dropProjectionCache(ctx, home, sessionId) {
  const file = projectionCacheFile(home, sessionId)
  try {
    const facility = ctx.get('storageDomain')
    const domain = typeof facility?.get === 'function' ? facility.get('session_projcache') : undefined
    const table = typeof domain?.table === 'function' ? domain.table('sessions') : undefined
    if (table !== undefined && typeof table.delete === 'function') {
      const existed = await table.delete(sessionId)
      return { path: file, removed: existed, via: 'domain' }
    }
  } catch (error) {
    if (!existsSync(file)) return { path: file, removed: false, via: 'domain', warning: describe(error) }
    return { path: file, removed: false, via: 'domain', warning: describe(error), fallback: true }
  }
  try {
    if (!existsSync(file)) return { path: file, removed: false, via: 'file' }
    await rm(file, { force: true })
    return { path: file, removed: true, via: 'file' }
  } catch (error) {
    return { path: file, removed: false, via: 'file', warning: describe(error) }
  }
}


/**
 * The items one purge request removes, grouped for the recycle bin.
 *
 * Every entry carries the absolute source path and one relative destination
 * inside the group. Nothing here is derived from a request value other than the
 * ids resolved against the freshly rebuilt plan.
 *
 * @param plan - freshly rebuilt plan.
 * @param selection - normalized selection from {@link selectionOf}.
 * @param home - resolved DSH home.
 * @returns the item list and the ids of every Session the deletion removes.
 */
export function collectSelection(plan, selection, home) {
  const items = []
  const sessions = new Set([plan.sessionId])

  if (selection.children) {
    for (const child of plan.children) {
      if (selection.childIds !== null && !selection.childIds.includes(child.sessionId)) continue
      sessions.add(child.sessionId)
      for (const directory of child.directories) {
        items.push({
          source: directory,
          // The backend nests a Session under a readable project directory; the
          // same shape inside the group keeps a restore trivially reversible.
          path: `store/${basename(dirname(directory))}/${basename(directory)}`,
          kind: 'store',
          originalPath: directory,
          bytes: child.bytes,
          sessionId: child.sessionId,
        })
      }
    }
  }

  if (selection.record) {
    for (const directory of plan.store.directories) {
      items.push({
        source: directory,
        path: `store/${basename(dirname(directory))}/${basename(directory)}`,
        kind: 'store',
        originalPath: directory,
        bytes: plan.store.bytes,
        sessionId: plan.sessionId,
      })
    }
    if (plan.projectionCache.exists && selection.cache) {
      items.push({
        source: plan.projectionCache.path,
        path: `cache/${plan.sessionId}.json`,
        kind: 'cache',
        originalPath: plan.projectionCache.path,
        bytes: plan.projectionCache.bytes,
        sessionId: plan.sessionId,
      })
    }
  }

  const wantedArtifacts = selection.artifactIds === null ? null : new Set(selection.artifactIds)
  const wantedChanged = new Set(selection.changedIds)
  const pushFiles = (rows, kind, prefix, wanted) => {
    rows.forEach((row) => {
      if (wanted !== null && !wanted.has(row.id)) return
      items.push({
        source: row.path,
        // Two files can share a name in different directories, so a counter keeps
        // each destination unique without flattening the name out of the path.
        path: `${prefix}/${items.filter(item => item.path.startsWith(`${prefix}/`)).length}/${basename(row.path)}`,
        kind,
        // `inside` or `outside` the conversation's working directory. The bin
        // reports which, because restoring a file that was never part of the
        // project is a different kind of surprise.
        scope: row.scope ?? 'inside',
        // The attachment object holding the same bytes, when the plan found one.
        // Removing the file without its copy would leave the store holding a
        // picture the user just deleted, and the dialog would still list it.
        mirrorAttachment: row.mirrorAttachment ?? null,
        originalPath: row.displayPath,
        bytes: row.bytes,
        sessionId: plan.sessionId,
        sources: row.sources,
      })
    })
  }
  pushFiles(plan.artifacts.items ?? [], 'artifact', 'artifacts', wantedArtifacts)
  pushFiles(plan.artifacts.outside ?? [], 'artifact', 'artifacts-outside', wantedArtifacts)
  pushFiles(plan.changed.items ?? [], 'changed', 'changed', wantedChanged)

  const attachmentItems = []
  if (selection.attachments) {
    for (const id of plan.attachments.ids) {
      for (const candidate of attachmentPaths(home, id)) {
        if (!existsSync(candidate.path)) continue
        attachmentItems.push({
          source: candidate.path,
          path: `attachments/${attachmentItems.length}/${id.includes(':') ? id.slice(id.indexOf(':') + 1) : id}`,
          kind: 'attachment',
          originalPath: candidate.path,
          bytes: 0,
          sessionId: plan.sessionId,
        })
      }
    }
  }

  return { items, attachmentItems, sessions }
}


/**
 * Write one plan into the recycle bin: move every item, then publish the group.
 *
 * The group is built under `<key>.partial` and renamed into place only once its
 * manifest is written, so a crash mid-delete leaves a partial directory rather
 * than a group that looks restorable but is not.
 *
 * The publish step is the part that has to be defended. `rename` fails whenever
 * something holds a handle on the directory being moved — on Windows that
 * includes the Harness itself while the Session log is open, and any file the
 * page is still displaying. When it fails the items are *already* in the partial
 * directory, so letting the error escape would strand them: gone from where the
 * user can see them, invisible to the recycle bin, and never swept. So a failed
 * publish rolls every moved item back to where it came from, and only items that
 * cannot be moved back are left in a partial directory that the panel does list.
 *
 * @param home - resolved DSH home.
 * @param plan - freshly rebuilt plan.
 * @param items - items to move, from {@link collectSelection}.
 * @param meta - what the manifest records about the deletion.
 * @returns the group, its bytes, the per-item errors, and whether it published.
 */
export async function placeGroup(home, plan, items, meta) {
  const key = newGroupKey(plan.sessionId)
  const partial = join(trashGroups(home), `${key}.partial`)
  const final = join(trashGroups(home), key)
  await mkdir(partial, { recursive: true })
  const errors = []
  const stored = []
  let bytes = 0
  for (const item of items) {
    const destination = join(partial, ...item.path.split('/'))
    try {
      const mode = await moveItem(item.source, destination)
      const size = Number(item.bytes) || await directoryBytes(destination)
      stored.push({ ...item, path: item.path, bytes: size, via: mode })
      bytes += size
    } catch (error) {
      errors.push({ step: item.kind, path: item.originalPath, message: describe(error) })
    }
  }
  if (stored.length === 0) {
    await rm(partial, { recursive: true, force: true })
    return { groupKey: null, published: false, rolledBack: 0, bytes: 0, items: [], errors }
  }
  const manifest = {
    formatVersion: 1,
    groupKey: key,
    sessionId: plan.sessionId,
    title: plan.title,
    origin: plan.origin,
    parentSession: plan.parentSession,
    cwd: plan.cwd ?? null,
    // The workspace the conversation was grouped under at deletion time. The
    // restore prefers this over `cwd` because a workspace whose directory moved
    // is still the same workspace, while its stored path no longer matches.
    workspace: plan.workspace ?? null,
    deletedAt: Date.now(),
    mode: meta.mode,
    // Whether the conversation's own log went with it. A files-only deletion
    // leaves this false, and the panel says so instead of implying the
    // conversation is gone.
    recordIncluded: stored.some(item => roleOfKind(item.kind) === 'record'),
    bytes,
    items: stored.map(item => ({
      path: item.path,
      kind: item.kind,
      role: roleOfKind(item.kind),
      scope: item.scope ?? null,
      // Set when this attachment object was taken because the file it duplicates
      // was deleted. The bin says so instead of implying the user ticked it.
      ...item.mirror === true ? { mirror: true } : {},
      originalPath: item.originalPath,
      bytes: item.bytes,
      sessionId: item.sessionId,
      ...item.sources === undefined ? {} : { sources: item.sources },
    })),
  }
  await writeManifest(home, `${key}.partial`, manifest)
  try {
    // `meta.publish` is a fault-injection seam for the offline suite: the real
    // publish is one `rename`, and the only way to test that a failed publish
    // rolls back is to make it fail on purpose.
    if (typeof meta?.publish === 'function') await meta.publish(partial, final)
    else await rename(partial, final)
    return { groupKey: key, published: true, rolledBack: 0, bytes, items: manifest.items, errors }
  } catch (publishError) {
    // Nothing may be lost to a rename failure: put every item back first.
    const stranded = []
    let rolledBack = 0
    for (const item of stored) {
      try {
        await restoreItem(join(partial, ...item.path.split('/')), item.source)
        rolledBack += 1
      } catch (rollbackError) {
        stranded.push({
          step: item.kind,
          path: item.originalPath,
          message: `发布失败后无法放回原处（${describe(rollbackError)}），条目仍在回收站未完成的删除里`,
        })
      }
    }
    errors.push(...stranded, {
      step: 'publish',
      path: key,
      message: `${describe(publishError)}；已回滚 ${rolledBack} 个条目`,
    })
    if (stranded.length === 0) {
      // Everything is back where it was, so the partial directory is just litter.
      await rm(partial, { recursive: true, force: true })
      return { groupKey: null, published: false, rolledBack, bytes: 0, items: [], errors }
    }
    // Something could not go back. Publishing the recoverable remainder is the
    // difference between "visible in the bin" and "gone without a trace".
    try {
      await rename(partial, final)
    } catch {
      // Leaving the `.partial` is still recoverable: `listManifests` reports it.
    }
    return { groupKey: key, published: true, rolledBack, bytes, items: manifest.items, errors }
  }
}


/**
 * Execute one plan.
 *
 * Two destinations: the recycle bin (default, reversible) or permanent deletion
 * (`permanent`, only reachable from the dialog's overflow question, from the
 * recycle-bin panel, or from an explicit permanent request).
 *
 * @param ctx - Host plugin context.
 * @param request - `{sessionId, toTrash, permanent, include, artifactIds, changedIds, childIds}`.
 * @returns a per-step report, or the overflow refusal, which never touches a file.
 */
export async function purge(ctx, request) {
  const sessionId = request.sessionId
  const selection = selectionOf(request)
  const plan = await buildPlan(ctx, sessionId)
  const home = plan.home
  const toTrash = request.permanent !== true
  const errors = []
  const removed = {
    directories: [],
    directoryBytes: 0,
    artifacts: [],
    artifactBytes: 0,
    changed: [],
    changedBytes: 0,
    folders: [],
    folderBytes: 0,
    emptyParents: [],
    attachments: [],
    attachmentCopies: 0,
    projectionCache: null,
    archived: false,
    interrupted: [],
    detached: [],
    children: [],
    groupKey: null,
    direct: false,
  }

  const { items: fileItems, attachmentItems, sessions } = collectSelection(plan, selection, home)
  const folderExpansion = await expandSelectedFolders(plan, selection)
  const folderItems = folderExpansion.items
  errors.push(...folderExpansion.errors)
  // A file inside a ticked folder is already on its way with that folder. Moving
  // it separately would either fail with "source not found" or, worse, leave the
  // bin holding two entries for one path.
  const items = [
    ...fileItems.filter(item => (
      (item.kind !== 'artifact' && item.kind !== 'changed')
      || !folderItems.some(folder => insideFolded(folder.source, item.source))
    )),
    ...folderItems,
  ]

  // Referenced files are listed, never deleted. A page from 1.3.0 or earlier
  // still offers the tick, so a request can arrive asking for one; answering
  // "done" while leaving the file in place is the silent success this plugin
  // exists to avoid. The refusal comes before anything is moved, so it costs
  // nothing and cannot half-apply.
  if (selection.referencedIds.length > 0) {
    const known = new Set((plan.referenced.items ?? []).map(row => row.id))
    const asked = selection.referencedIds.filter(id => known.has(id))
    return {
      ok: false,
      code: 'referenced-not-deletable',
      error: '引用的文件现在只作展示，不会被删除。它们不属于这次对话的产出，删掉可能影响你在别处的工作；如需清理请直接到资源管理器处理。',
      sessionId,
      toTrash,
      removed: null,
      trash: null,
      // Which ids the request named that the fresh plan still recognises. Ids
      // that resolve to nothing are already covered by the stale-page case.
      referencedRequested: selection.referencedIds.length,
      referencedRecognised: asked.length,
      errors,
    }
  }

  // How many attachment objects may actually go: shared ones stay.
  let deletableAttachments = []
  if (selection.attachments && attachmentItems.length > 0) {
    const shared = await idsReferencedElsewhere(ctx.sessionPersistence, sessions, plan.attachments.ids)
    deletableAttachments = attachmentItems.filter(item => {
      const id = basename(item.source)
      return !shared.has(`sha256:${id}`) && !shared.has(id)
    })
  }

  // A file whose bytes are also an attachment object takes the object with it.
  // Only while the conversation itself goes: a kept conversation reads its images
  // back from the store, so removing the object would turn them into dead links.
  // The object is subject to the same "another conversation still uses it" check
  // as an explicitly ticked attachment.
  const mirroredIds = new Map()
  if (selection.record) {
    for (const item of items) {
      if (typeof item.mirrorAttachment === 'string' && item.mirrorAttachment !== '') {
        mirroredIds.set(item.mirrorAttachment, item.originalPath)
      }
    }
  }
  if (mirroredIds.size > 0) {
    const shared = await idsReferencedElsewhere(ctx.sessionPersistence, sessions, [...mirroredIds.keys()])
    const already = new Set(deletableAttachments.map(item => item.source))
    for (const id of mirroredIds.keys()) {
      if (shared.has(id) || shared.has(`sha256:${id.slice(id.indexOf(':') + 1)}`)) continue
      for (const candidate of attachmentPaths(home, id)) {
        if (!existsSync(candidate.path) || already.has(candidate.path)) continue
        already.add(candidate.path)
        deletableAttachments.push({
          source: candidate.path,
          path: `attachments-mirror/${deletableAttachments.length}/${basename(candidate.path)}`,
          kind: 'attachment',
          role: 'file',
          mirror: true,
          originalPath: candidate.path,
          bytes: 0,
          sessionId: plan.sessionId,
        })
      }
    }
  }

  const incomingBytes = [...items, ...deletableAttachments].reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)

  // The capacity check runs before anything is touched: a deletion that cannot
  // be made reversible must be an explicit decision, never a silent fallback.
  if (toTrash && plan.trash.maxBytes > 0) {
    const wouldExceed = plan.trash.usedBytes + incomingBytes > plan.trash.maxBytes
    if (wouldExceed) {
      return {
        ok: false,
        code: 'trash-overflow',
        sessionId,
        incomingBytes,
        usedBytes: plan.trash.usedBytes,
        maxBytes: plan.trash.maxBytes,
        // Even an emptied recycle bin could not hold this deletion.
        onlyPurge: incomingBytes > plan.trash.maxBytes,
        plan: { artifactCount: plan.artifacts.items.length, referencedCount: plan.referenced.items.length },
      }
    }
  }

  // Which conversations actually lose their stored log. Unticking the record
  // group keeps the conversation, so nothing may be archived, interrupted, or
  // detached for it: `archiveSession` would hide a conversation that still
  // exists, and `detachSession` would drop it out of its workspace slot.
  const quiesceTargets = [...new Set(
    items.filter(item => item.kind === 'store').map(item => item.sessionId),
  )]
  const all = await quiesce(ctx, plan, quiesceTargets)
  removed.archived = all.removed.archived
  removed.interrupted = all.removed.interrupted
  removed.detached = all.removed.detached
  errors.push(...all.errors)

  // How much was asked for. `items` already reflects the per-file selection, so a
  // request that ticked things which the fresh plan no longer resolves to (the
  // file vanished, the id came from a stale page) otherwise lands here looking
  // exactly like "the user unticked everything".
  const requested = (selection.artifactIds === null ? 0 : selection.artifactIds.length)
    + selection.changedIds.length
    + selection.folderIds.length
    + (selection.record ? 1 : 0)
    + (selection.attachments ? 1 : 0)

  // An empty selection is a no-op, not a failure: the user may have unticked
  // everything while the dialog still offers the button. A request that named
  // something and matched nothing is a different thing entirely, and saying
  // "done" to it is the silent success this branch used to print.
  if (items.length === 0 && deletableAttachments.length === 0) {
    if (requested > 0) {
      return {
        ok: false,
        code: 'nothing-matched',
        error: '选中的条目已不在磁盘上（可能已被删除或移动），本次没有移动任何文件。',
        sessionId,
        toTrash,
        removed,
        trash: null,
        plan: { sessionId, cwd: plan.cwd, sessions: [...sessions], warnings: plan.warnings },
        errors,
      }
    }
    return {
      ok: true,
      sessionId,
      toTrash,
      empty: true,
      removed,
      trash: null,
      plan: { sessionId, cwd: plan.cwd, sessions: [...sessions], warnings: plan.warnings },
      errors,
    }
  }

  if (!toTrash) {
    // Permanent: remove in place, reporting every step.
    removed.direct = true
    for (const item of [...items, ...deletableAttachments]) {
      try {
        if (item.kind === 'cache') {
          const drop = await dropProjectionCache(ctx, home, item.sessionId)
          if (drop.removed) removed.projectionCache = { path: drop.path, bytes: item.bytes, via: drop.via }
          else if (drop.warning !== undefined) errors.push({ step: 'projection-cache', path: drop.path, message: drop.warning })
          continue
        }
        await rm(item.source, { recursive: true, force: true })
        account(removed, item, sessionId)
      } catch (error) {
        errors.push({ step: item.kind, path: item.originalPath, message: describe(error) })
      }
    }
  } else {
    // A function can only be supplied by an in-process caller, never by the
    // route: a JSON body has no way to encode one. This is the offline suite's
    // way to make the publish step fail, which cannot be provoked portably.
    const publish = typeof request?.publish === 'function' ? request.publish : undefined
    const group = await placeGroup(home, plan, [...items, ...deletableAttachments], { mode: 'custom', publish })
    removed.groupKey = group.groupKey
    errors.push(...group.errors)
    removed.rolledBack = group.rolledBack ?? 0
    if (group.groupKey === null) {
      // Two ways to land here: nothing could be moved at all, or the publish step
      // failed and every item was put back. Both mean the same thing to the
      // reader — nothing was lost — and both must not look like success.
      return {
        ok: false,
        code: 'publish-failed',
        error: group.rolledBack > 0
          ? `回收站未能登记这次删除，已把 ${String(group.rolledBack)} 个条目放回原处，文件都还在。`
          : '没有文件被移入回收站：所有条目都移动失败，源文件都还在。',
        sessionId,
        rolledBack: group.rolledBack ?? 0,
        errors,
      }
    }
    for (const item of group.items) account(removed, item, sessionId)
  }

  // A project directory that only held the Sessions this deletion removed is now
  // empty. It carries no data, but leaving it behind is exactly the litter the
  // author asked about, so it goes too — and a restore recreates it, because
  // putting a Session back calls `mkdir` on its parent recursively.
  if (selection.record && selection.emptyParents) {
    for (const parent of plan.store.parents ?? []) {
      try {
        const left = await readdir(parent.path)
        if (left.length !== 0) continue
        // `rmdir`, not `rm(recursive:false)`: it refuses a non-empty directory
        // atomically, so a file that appears between the check and the call can
        // never be swept away with a folder this plugin only meant to tidy.
        await rmdir(parent.path)
        removed.emptyParents.push(parent.path)
      } catch (error) {
        // A directory another process holds open is not a failed deletion: the
        // conversations are already gone, and this is only tidying the shell.
        errors.push({ step: 'empty-parent', path: parent.path, message: describe(error) })
      }
    }
  }

  // Best-effort removal notice. The archived set and the removed log are the
  // durable truth; this only lets an open page drop the row without a reload.
  // A kept conversation must not be dropped from the page, so this fires only
  // when its own log left.
  if (quiesceTargets.includes(sessionId)) {
    try {
      ctx.emit('api-session/removed', sessionId)
    } catch {
      // Not every composition relays this event to the browser.
    }
  }

  return {
    ok: true,
    sessionId,
    toTrash,
    removed,
    trash: removed.groupKey === null ? null : { groupKey: removed.groupKey, bytes: accountTotal(removed) },
    plan: {
      sessionId,
      cwd: plan.cwd,
      sessions: [...sessions],
      artifactCount: plan.artifacts.items.length,
      folderCount: plan.folders?.items?.length ?? 0,
      foldersSelected: folderItems.length,
      // Listed for context, never subtracted from: a referenced file is not part
      // of this deletion even when the conversation is.
      referencedCount: plan.referenced.items.length,
      referencedDeletable: false,
      attachmentsSelected: deletableAttachments.filter(item => item.mirror !== true).length,
      // Attachment objects removed only because the file they duplicate was
      // deleted. Reported separately so the result page can say so.
      attachmentCopies: removed.attachmentCopies,
      warnings: plan.warnings,
    },
    errors,
  }
}


/**
 * Record one removed item under the right counter.
 * @param removed - the report being built.
 * @param item - the item that was removed.
 * @param root - the Session the deletion was requested for; its own log counts
 *   as the record, not as a child conversation.
 */
export function account(removed, item, root) {
  if (item.kind === 'store') {
    removed.directories.push(item.originalPath)
    removed.directoryBytes += Number(item.bytes) || 0
    if (item.sessionId !== undefined && item.sessionId !== root) removed.children.push(item.sessionId)
    return
  }
  if (item.kind === 'cache') {
    removed.projectionCache = { path: item.originalPath, bytes: item.bytes, via: 'trash' }
    return
  }
  if (item.kind === 'artifact') {
    removed.artifacts.push(item.originalPath)
    removed.artifactBytes += Number(item.bytes) || 0
    return
  }
  if (item.kind === 'changed') {
    removed.changed.push(item.originalPath)
    removed.changedBytes += Number(item.bytes) || 0
    return
  }
  if (item.kind === 'folder') {
    removed.folders.push(item.originalPath)
    removed.folderBytes += Number(item.bytes) || 0
    return
  }
  if (item.kind === 'attachment') {
    removed.attachments.push(item.originalPath)
    // A copy removed because the file it duplicated went with it. Counting it
    // apart lets the result page distinguish "you ticked the attachments" from
    // "this was the same picture you just deleted".
    if (item.mirror === true) removed.attachmentCopies += 1
  }
}


/** Total bytes of everything one purge accounted for. */
export function accountTotal(removed) {
  return removed.directoryBytes + removed.artifactBytes + (removed.changedBytes ?? 0) + (removed.folderBytes ?? 0)
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
