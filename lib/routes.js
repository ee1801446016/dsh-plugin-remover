import { join } from 'node:path'
import { rm } from 'node:fs/promises'

import { GROUP_KEY, MAX_REPORTED_ROWS, ROUTE, SESSION_ID, name, version } from './constants.js'
import { describe } from './util.js'
import { resolveHome } from './home.js'
import { buildPlan } from './plan.js'
import { purge } from './purge.js'
import { findHiddenSessions } from './sessions.js'
import { readJsonBody, requireOwnPage, sendJson } from './http.js'
import { emptyTrash, emptyTrashUnlocked, groupRow, listManifests, readManifest, safeItemPath, sweepTrash, trashUsedBytes, withTrashLock, writeManifest } from './trash/store.js'
import { readTrashSettings, trashGroups, trashRoot, writeTrashSettings } from './trash/settings.js'
import { restoreGroups } from './trash/restore.js'

/**
 * Mount this plugin's routes.
 * @param ctx - Host plugin context, with `webServer` and `sessionPersistence`.
 */
export function apply(ctx) {
  const server = ctx.webServer

  /** Route bodies share one shape: validate, run, answer, never throw out. */
  const wrap = (handler) => (req, res) => {
    void (async () => {
      try {
        await handler(req, res)
      } catch (error) {
        if (!res.headersSent) sendJson(res, 400, { ok: false, error: describe(error) })
        else res.end()
      }
    })()
  }

  /** Parse and validate one request body's Session id. */
  const sessionIdOf = (body) => {
    const sessionId = body?.sessionId
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || sessionId === '.' || sessionId === '..') {
      throw new Error('会话 id 不合法')
    }
    return sessionId
  }

  /** One POST-only, same-page-only route. */
  const post = (path, label, handler) => ctx.effect(() => server.register({
    kind: 'exact',
    path: `${ROUTE}${path}`,
    handler: wrap(async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: '只接受 POST' })
        return
      }
      requireOwnPage(req)
      await handler(await readJsonBody(req), res)
    }),
  }), `dsh-plugin-remover: ${label} route`)

  ctx.effect(() => server.register({
    kind: 'exact',
    path: `${ROUTE}/health`,
    handler: wrap((req, res) => {
      sendJson(res, 200, { ok: true, plugin: name, version })
    }),
  }), 'dsh-plugin-remover: health route')

  post('/scan', 'scan', async (body, res) => {
    const sessionId = sessionIdOf(body)
    const plan = await buildPlan(ctx, sessionId)
    sendJson(res, 200, {
      ok: true,
      sessionId,
      title: plan.title,
      cwd: plan.cwd,
      // The dialog tells the user where a restore will put the conversation, so
      // this is part of the plan the browser must see, not a Host detail.
      workspace: plan.workspace,
      origin: plan.origin,
      parentSession: plan.parentSession,
      createdAt: plan.createdAt,
      live: plan.live,
      sessions: plan.sessions,
      store: { directories: plan.store.directories, bytes: plan.store.bytes, parents: plan.store.parents },
      children: plan.children.map(child => ({
        sessionId: child.sessionId,
        parentSession: child.parentSession,
        title: child.title,
        cwd: child.cwd,
        origin: child.origin,
        running: child.running,
        bytes: child.bytes,
      })),
      artifacts: plan.artifacts,
      referenced: plan.referenced,
      // Without this line buildPlan computes the group and the dialog never sees
      // it, so the whole feature is invisible while every unit test is green.
      changed: plan.changed,
      folders: plan.folders,
      attachments: plan.attachments,
      projectionCache: plan.projectionCache,
      trash: plan.trash,
      warnings: plan.warnings,
    })
  })

  // Hidden report: subagent Sessions the harness excludes from the sidebar, so
  // it never renders a Session row and this plugin's row menu can never be
  // reached for them. The panel under Plugins is the only surface that lists
  // them, and each row goes through the same delete dialog as any other.
  post('/hidden', 'hidden', async (_body, res) => {
    const home = await resolveHome()
    const rows = await findHiddenSessions(ctx.sessionPersistence, ctx, home)
    sendJson(res, 200, {
      ok: true,
      rows: rows.slice(0, MAX_REPORTED_ROWS),
      total: rows.length,
      orphans: rows.filter(row => row.parentPresent !== true).length,
    })
  })

  post('/purge', 'purge', async (body, res) => {
    const sessionId = sessionIdOf(body)
    const permanent = body?.permanent === true
    const onOverflow = body?.onOverflow
    // A permanent deletion is irreversible by definition; it is only ever
    // executed after the dialog's overflow question was acknowledged.
    if (permanent && body?.confirm !== true) throw new Error('永久删除需要确认')

    let result = await purge(ctx, { ...body, sessionId, permanent })

    if (result.ok === false && result.code === 'trash-overflow' && !permanent && body?.confirm === true) {
      if (onOverflow === 'empty-trash') {
        await emptyTrash(await resolveHome())
        result = await purge(ctx, { ...body, sessionId, permanent: false })
      } else if (onOverflow === 'purge') {
        result = await purge(ctx, { ...body, sessionId, permanent: true })
      }
    }

    if (result.ok === false) {
      const status = result.code === 'trash-overflow' ? 409 : 400
      ctx.logger?.info?.(`dsh-plugin-remover: refused session ${sessionId}: ${result.code ?? result.error}`)
      sendJson(res, status, result)
      return
    }

    ctx.logger?.info?.(
      `dsh-plugin-remover: deleted session ${sessionId} (toTrash=${String(result.toTrash)}, `
      + `dirs=${String(result.removed.directories.length)}, files=${String(result.removed.artifacts.length)}, `
      + `errors=${String(result.errors.length)})`,
    )
    sendJson(res, 200, result)
  })

  post('/trash/list', 'trash list', async (body, res) => {
    const home = await resolveHome()
    await sweepTrash(home, false)
    const settings = await readTrashSettings(home)
    const manifests = await listManifests(home)
    // A discarded sweep leaves expired groups on disk; reporting them is honest.
    const wanted = typeof body?.groupKey === 'string' && GROUP_KEY.test(body.groupKey) ? body.groupKey : null
    const groups = manifests.map(manifest => groupRow(manifest, settings, wanted === manifest.groupKey))
    sendJson(res, 200, {
      ok: true,
      settings,
      directory: trashRoot(home),
      bytes: trashUsedBytes(manifests),
      maxBytes: settings.maxBytes,
      overCapacity: settings.maxBytes > 0 && trashUsedBytes(manifests) > settings.maxBytes,
      groups: groups.slice(0, MAX_REPORTED_ROWS),
      total: groups.length,
    })
  })

  post('/trash/restore', 'trash restore', async (body, res) => {
    // Three accepted shapes: `{groupKey, itemPaths}` for one group (the pre-1.2
    // form, still used by single-row buttons), `{groups: [{groupKey, itemPaths}]}`
    // and `{groupKeys: [...]}` for a multi-selection. `restoreGroups` normalizes
    // all three and isolates each group's failure.
    const single = typeof body?.groupKey === 'string' ? body.groupKey : null
    if (single !== null && !GROUP_KEY.test(single)) throw new Error('回收组 id 不合法')
    const home = await resolveHome()
    const result = await restoreGroups(ctx, home, body ?? {})
    // The single-group answer keeps its old top-level fields, because the panel's
    // per-row buttons read `groupRemoved` from it directly.
    const group = single === null ? undefined : result.groups.find(row => row.groupKey === single)
    sendJson(res, 200, {
      ok: true,
      ...(single === null ? {} : { groupKey: single, groupRemoved: group?.groupRemoved === true }),
      ...result,
    })
  })

  post('/trash/delete', 'trash delete', async (body, res) => {
    // Deleting for good is the one place this plugin insists on an explicit
    // acknowledgement; the client sends it only after the checkbox was ticked.
    if (body?.confirm !== true) throw new Error('永久删除需要确认')
    const home = await resolveHome()
    const all = body?.all === true
    const groupKeys = Array.isArray(body?.groupKeys)
      ? body.groupKeys.filter(key => typeof key === 'string' && GROUP_KEY.test(key))
      : []
    const items = Array.isArray(body?.items)
      ? body.items
        .map(row => ({ groupKey: row?.groupKey, path: safeItemPath(row?.path) }))
        .filter(row => typeof row.groupKey === 'string' && GROUP_KEY.test(row.groupKey) && row.path !== null)
      : []
    if (!all && groupKeys.length === 0 && items.length === 0) throw new Error('没有指定要删除的内容')

    const result = await withTrashLock(async () => {
      const removed = []
      const errors = []
      let bytes = 0
      if (all) {
        const emptied = await emptyTrashUnlocked(home)
        return { removed: emptied.removed.map(key => ({ kind: 'group', groupKey: key })), bytes: emptied.bytes, errors }
      }
      for (const key of groupKeys) {
        const manifest = await readManifest(home, key)
        if (manifest === null) {
          errors.push({ step: 'group', path: key, message: '未找到该回收组' })
          continue
        }
        try {
          await rm(join(trashGroups(home), key), { recursive: true, force: true })
          removed.push({ kind: 'group', groupKey: key })
          bytes += typeof manifest.bytes === 'number' ? manifest.bytes : 0
        } catch (error) {
          errors.push({ step: 'group', path: key, message: describe(error) })
        }
      }
      const byGroup = new Map()
      for (const row of items) {
        const list = byGroup.get(row.groupKey)
        if (list === undefined) byGroup.set(row.groupKey, [row.path])
        else list.push(row.path)
      }
      for (const [key, paths] of byGroup) {
        const manifest = await readManifest(home, key)
        if (manifest === null) {
          errors.push({ step: 'group', path: key, message: '未找到该回收组' })
          continue
        }
        const remaining = []
        for (const item of manifest.items) {
          const itemPath = safeItemPath(item.path)
          if (itemPath === null || !paths.includes(itemPath)) {
            remaining.push(item)
            continue
          }
          try {
            await rm(join(trashGroups(home), key, ...itemPath.split('/')), { recursive: true, force: true })
            removed.push({ kind: 'item', groupKey: key, path: itemPath })
            bytes += Number(item.bytes) || 0
          } catch (error) {
            remaining.push(item)
            errors.push({ step: 'item', path: itemPath, message: describe(error) })
          }
        }
        if (remaining.length === 0) await rm(join(trashGroups(home), key), { recursive: true, force: true })
        else await writeManifest(home, key, { ...manifest, items: remaining })
      }
      return { removed, bytes, errors }
    })
    sendJson(res, 200, { ok: true, ...result })
  })

  post('/trash/sweep', 'trash sweep', async (_body, res) => {
    const home = await resolveHome()
    const result = await sweepTrash(home, true)
    sendJson(res, 200, { ok: true, ...result })
  })

  post('/trash/settings', 'trash settings', async (body, res) => {
    const home = await resolveHome()
    // A request with no field at all is a read; that keeps the panel's first
    // paint, and the sidebar's own probe, to one endpoint without a second route.
    const written = body?.retentionDays !== undefined
      || body?.maxBytes !== undefined
      || body?.showSidebarTrash !== undefined
    const settings = written ? await writeTrashSettings(home, body) : await readTrashSettings(home)
    sendJson(res, 200, { ok: true, settings, directory: trashRoot(home) })
  })
}

// Re-exported for the offline verification suite, which drives the plan, the
// purge, and the recycle bin against a stub Host context and a scratch home.
