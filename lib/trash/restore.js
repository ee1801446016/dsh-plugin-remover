import { readFile, rm, stat as fsStat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { GROUP_KEY } from '../constants.js'
import { describe } from '../util.js'
import { moveItem, restoreItem } from '../fs-utils.js'
import { samePath } from '../paths.js'
import { readManifest, roleOfKind, safeItemPath, withTrashLock, writeManifest } from './store.js'
import { trashGroups } from './settings.js'

/**
 * Put a restored conversation back where it came from.
 *
 * The order matters and is not negotiable: the log has to be on disk before the
 * workspace will take the conversation back, because `attachSession` validates
 * the stored header's `cwd` against the workspace directory and refuses an id
 * the persistence seam cannot report.
 *
 * Three outcomes, and the caller reports which one happened rather than
 * claiming success unconditionally:
 *
 *   * `re-attached` — a workspace already owns the recorded directory.
 *   * `created` — the directory is back but its registration was deleted, so a
 *     workspace for that same directory is recreated and the conversation is
 *     attached to it.
 *   * `ungrouped` — the directory itself is gone, so it is impossible to
 *     validate the conversation against any workspace. Rewriting the stored
 *     `cwd` to force it into another workspace would change the conversation's
 *     recorded working directory permanently, which a restore must never do;
 *     it stays in the browser's Ungrouped bucket instead.
 *
 * Subagent conversations are skipped: they never appear in a workspace list, and
 * their parent owns the grouping.
 *
 * Everything here is best effort. Files are already back by the time this runs,
 * so a registry failure is reported as a warning against that conversation and
 * never rolls the restore back.
 *
 * @param ctx - Host plugin context.
 * @param manifest - the group's manifest, which records what was deleted.
 * @param restoredPaths - item paths that this restore actually moved back.
 * @returns `{ archived, workspace }` plus warnings, per conversation.
 */
export async function reattachConversation(ctx, manifest, restoredPaths) {
  const sessionId = manifest.sessionId
  const warnings = []
  const restoredRecord = (manifest.items ?? []).some(item =>
    roleOfKind(item.kind) === 'record' && restoredPaths.includes(item.path))
  const result = {
    sessionId,
    // False when the group held only files: there is no conversation to hand back.
    conversationRestored: manifest.recordIncluded === true || restoredRecord,
    archived: false,
    workspace: null,
  }
  if (!result.conversationRestored) return { ...result, warnings }
  // The whole conversation is only really back when its own log is; a group that
  // recorded the log but could not move it is reported as incomplete.
  if (!restoredRecord) {
    warnings.push(`${sessionId}: 对话日志未恢复，未重新挂回工作区`)
    return { ...result, warnings }
  }

  const registry = (() => {
    try {
      return ctx.get('workspaceRegistry')
    } catch {
      return undefined
    }
  })()
  if (registry === undefined || registry === null) {
    result.workspace = { status: 'ungrouped', reason: '没有工作区服务，无法挂回原工作区', path: manifest.cwd ?? null }
    return { ...result, warnings }
  }

  // Leaving the archive set is not optional: an archived conversation stays
  // grayed out and unopenable even though its log is back, which makes the
  // restore look like it did nothing.
  try {
    if (typeof registry.unarchiveSession === 'function') {
      await registry.unarchiveSession(sessionId)
      result.archived = true
    }
  } catch (error) {
    warnings.push(`${sessionId}: 未能解除归档：${describe(error)}`)
  }

  if (manifest.origin === 'subagent') {
    result.workspace = { status: 'subagent', reason: '子代理对话不进工作区列表', path: manifest.cwd ?? null }
    return { ...result, warnings }
  }

  // Prefer the workspace recorded at deletion time; the directory it was found
  // by is the fallback for groups written before that field existed.
  const recorded = manifest.workspace
  const candidatePath = typeof recorded?.path === 'string' && recorded.path !== ''
    ? recorded.path
    : (typeof manifest.cwd === 'string' && manifest.cwd !== '' ? manifest.cwd : null)
  if (candidatePath === null) {
    result.workspace = { status: 'ungrouped', reason: '删除时没有记录工作目录', path: null }
    return { ...result, warnings }
  }

  let directoryExists = false
  try {
    directoryExists = (await fsStat(candidatePath)).isDirectory()
  } catch {
    directoryExists = false
  }
  if (!directoryExists) {
    result.workspace = {
      status: 'ungrouped',
      reason: `原工作区目录已不存在（${candidatePath}），对话已恢复到「未分组」`,
      path: candidatePath,
    }
    return { ...result, warnings }
  }

  const attach = async (workspace) => {
    if (typeof workspace?.attachSession !== 'function') throw new Error('工作区服务不支持挂载对话')
    await workspace.attachSession(sessionId)
    result.workspace = {
      status: 're-attached',
      workspaceId: typeof workspace.id === 'string' ? workspace.id : String(workspace.id ?? ''),
      title: typeof workspace.title === 'string' ? workspace.title : null,
      path: candidatePath,
    }
  }

  try {
    let workspace
    if (typeof registry.resolveByPath === 'function') {
      workspace = await registry.resolveByPath(candidatePath).catch(() => undefined)
    }
    if (workspace === undefined && typeof registry.list === 'function') {
      workspace = registry.list().find(row => samePath(row?.path, candidatePath))
    }
    if (workspace !== undefined) {
      await attach(workspace)
      return { ...result, warnings }
    }
    // The directory is back but its registration is not, so recreate the same
    // workspace instead of dropping the conversation into Ungrouped.
    if (typeof registry.create !== 'function') {
      result.workspace = { status: 'ungrouped', reason: '原工作区记录已不存在，且无法重建', path: candidatePath }
      return { ...result, warnings }
    }
    const created = await registry.create(candidatePath, recorded?.title ?? undefined)
    await attach(created)
    result.workspace = { ...result.workspace, status: 'created' }
    return { ...result, warnings }
  } catch (error) {
    // The conversation is on disk; only its grouping failed. Say which and why.
    result.workspace = {
      status: 'ungrouped',
      reason: `已恢复但未能挂回原工作区：${describe(error)}`,
      path: candidatePath,
    }
    warnings.push(`${sessionId}: 未能挂回原工作区：${describe(error)}`)
    return { ...result, warnings }
  }
}


/**
 * Restore one or more recycle-bin groups, or a selection of their items.
 *
 * Batch-shaped on purpose: the panel lets several groups be ticked at once, and
 * doing them one request at a time would let a failure in the middle leave the
 * panel's selection meaning something the user cannot see. Every group is still
 * isolated — one that fails does not stop the others.
 *
 * Inside one group, the item move rules are unchanged from the single-group
 * version this replaces: a destination that already exists is never overwritten,
 * a failed item stays in the group, and the group directory is dropped only when
 * nothing is left in it.
 *
 * @param ctx - Host plugin context.
 * @param home - resolved DSH home.
 * @param request - `{groups: Array<{groupKey, itemPaths}>, groupKeys: string[]}`.
 * @returns the per-group outcomes and a flattened report.
 */
export async function restoreGroups(ctx, home, request) {
  // Normalize three accepted request shapes into one group -> wanted-items map.
  // `null` means "every item in this group".
  const wanted = new Map()
  const addWanted = (key, itemPaths) => {
    if (typeof key !== 'string' || !GROUP_KEY.test(key)) return
    const paths = Array.isArray(itemPaths)
      ? itemPaths.map(safeItemPath).filter(path => path !== null)
      : null
    // "The whole group" wins over any item list for the same key: asking for a
    // group and also for one of its files must restore it whole, not twice.
    if (paths === null) {
      wanted.set(key, null)
      return
    }
    const current = wanted.get(key)
    if (current === null) return
    if (current === undefined) {
      wanted.set(key, new Set(paths))
      return
    }
    for (const path of paths) current.add(path)
  }
  if (Array.isArray(request?.groups)) {
    for (const group of request.groups) addWanted(group?.groupKey, group?.itemPaths)
  }
  if (Array.isArray(request?.groupKeys)) {
    for (const key of request.groupKeys) addWanted(key, null)
  }
  // The pre-1.2 request shape, kept working: one group, optional item list.
  if (typeof request?.groupKey === 'string') addWanted(request.groupKey, request.itemPaths)
  if (wanted.size === 0) throw new Error('没有指定要恢复的回收组')

  return withTrashLock(async () => {
    const restored = []
    const failed = []
    const warnings = []
    const groups = []
    for (const [groupKey, chosen] of wanted) {
      const manifest = await readManifest(home, groupKey)
      if (manifest === null) {
        failed.push({ groupKey, path: null, reason: '未找到该回收组' })
        groups.push({ groupKey, restored: [], failed: [{ path: null, reason: '未找到该回收组' }], groupRemoved: false, sessions: [] })
        continue
      }
      const groupRestored = []
      const groupFailed = []
      const remaining = []
      const restoredPaths = []
      for (const item of manifest.items ?? []) {
        const itemPath = safeItemPath(item.path)
        if (itemPath === null) {
          remaining.push(item)
          groupFailed.push({ path: String(item.path), reason: '回收组记录里的路径不合法' })
          continue
        }
        if (chosen !== null && !chosen.has(itemPath)) {
          remaining.push(item)
          continue
        }
        try {
          await restoreItem(join(trashGroups(home), groupKey, ...itemPath.split('/')), item.originalPath)
          restoredPaths.push(itemPath)
          groupRestored.push({ path: itemPath, originalPath: item.originalPath, bytes: item.bytes, kind: item.kind, role: roleOfKind(item.kind) })
        } catch (error) {
          remaining.push(item)
          groupFailed.push({ path: itemPath, reason: describe(error) })
        }
      }

      // The conversation goes back to its workspace after its log is on disk.
      let sessions = []
      if (restoredPaths.length > 0) {
        const outcome = await reattachConversation(ctx, manifest, restoredPaths)
        warnings.push(...outcome.warnings)
        sessions = [{
          sessionId: outcome.sessionId,
          conversationRestored: outcome.conversationRestored,
          workspace: outcome.workspace,
        }]
      }

      const next = { ...manifest, items: remaining }
      const groupRemoved = remaining.length === 0
      if (groupRemoved) await rm(join(trashGroups(home), groupKey), { recursive: true, force: true })
      else await writeManifest(home, groupKey, next)

      restored.push(...groupRestored.map(row => ({ groupKey, ...row })))
      failed.push(...groupFailed.map(row => ({ groupKey, ...row })))
      groups.push({ groupKey, sessionId: manifest.sessionId, restored: groupRestored, failed: groupFailed, groupRemoved, sessions })
    }
    return { restored, failed, warnings, groups }
  })
}
