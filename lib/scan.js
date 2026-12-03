import { lstat, readdir, realpath, stat as fsStat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import {
  MAX_FOLDER_ENTRIES,
  MAX_FOLDER_FILE_IDS,
  MAX_FOLDER_ROWS,
  MAX_SOURCES_PER_FILE,
  MAX_TOOLS_PER_FILE,
  PATH_KEYS,
  READ_TOOLS,
  WRITE_TOOLS,
} from './constants.js'
import { blockingRootOf, foldPath, inside, insideFolded, relativeInside } from './paths.js'
import { directoryStats } from './fs-utils.js'

/**
 * Every attachment id any nested value in one event names.
 * @param value - event payload to walk.
 * @param into - accumulator.
 */
export function collectAttachmentIds(value, into) {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectAttachmentIds(item, into)
    return
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'attachmentId' && typeof child === 'string' && child !== '') into.add(child)
    else collectAttachmentIds(child, into)
  }
}


/**
 * Attachment ids plus the display metadata stored beside them.
 *
 * The id alone is a sha256 digest, which tells a person nothing: two images
 * pasted into the same conversation are two identical-looking hashes. The log
 * also records the original name, size and media type next to the id, so they
 * are collected here and shown in the dialog. Only the id is ever used to locate
 * bytes on disk; the rest is presentation.
 *
 * @param value - event payload to walk.
 * @param into - Map from attachment id to `{ id, name, bytes, mediaType }`.
 */
export function collectAttachmentMeta(value, into) {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectAttachmentMeta(item, into)
    return
  }
  const id = value.attachmentId
  if (typeof id === 'string' && id !== '') {
    const known = into.get(id)
    if (known === undefined) {
      into.set(id, {
        id,
        name: typeof value.name === 'string' && value.name !== '' ? value.name : null,
        bytes: typeof value.bytes === 'number' && value.bytes >= 0 ? value.bytes : null,
        mediaType: typeof value.mediaType === 'string' ? value.mediaType : null,
      })
    }
  }
  for (const child of Object.values(value)) collectAttachmentMeta(child, into)
}


/**
 * The file targets one Session's own tool calls named, with provenance.
 *
 * Written and read targets are kept apart: a written target is what the
 * conversation *produced*, a read target is only what it *looked at*. Both may
 * be deleted, but only after the user ticks them, and the dialog shows which is
 * which. A target whose relative path cannot be resolved (no recorded `cwd`)
 * is dropped rather than guessed.
 *
 * @param events - stored Session events.
 * @param cwd - the Session's recorded working directory, if any.
 * @returns `{ written, read }`, each a Map from absolute candidate path to
 *   `{ ops, tools: Set<string> }`.
 */
export function collectToolPaths(events, cwd) {
  const written = new Map()
  const read = new Map()
  for (const event of events) {
    if (event?.type !== 'tool/call') continue
    const data = event.data ?? {}
    const tool = data.name
    if (typeof tool !== 'string') continue
    const target = WRITE_TOOLS.has(tool) ? written : READ_TOOLS.has(tool) ? read : null
    if (target === null) continue
    let args
    try {
      args = JSON.parse(typeof data.arguments === 'string' ? data.arguments : '{}')
    } catch {
      continue
    }
    if (args === null || typeof args !== 'object') continue
    const raw = PATH_KEYS.map(key => args[key]).find(value => typeof value === 'string' && value.trim() !== '')
    if (raw === undefined) continue
    const absolute = isAbsolute(raw) ? raw : cwd === undefined ? undefined : resolve(cwd, raw)
    if (absolute === undefined) continue
    const existing = target.get(absolute)
    if (existing === undefined) target.set(absolute, { ops: 1, tools: new Set([tool]) })
    else {
      existing.ops += 1
      existing.tools.add(tool)
    }
  }
  return { written, read }
}

/**
 * Directory names never worth walking while looking for changed files.
 *
 * These are dependency stores, version-control internals and build output. They
 * are not conversation products even when the conversation changed them, they
 * appear in enormous numbers, and listing them would bury the files a person
 * actually wants to see under thousands of rows. The walk is also depth- and
 * count-limited; this set is the cheap first filter.
 */
export const NOISE_DIRECTORIES = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', '.next', '.nuxt',
  '__pycache__', '.venv', 'venv', 'target', '.idea', '.vscode', '.cache', 'coverage',
])

/** How deep the changed-file walk descends below each working directory. */
const CHANGED_MAX_DEPTH = 6

/** How many files one changed-file scan will report before truncating. */
export const CHANGED_MAX_FILES = 2000

/** Slack added to each end of the window to absorb filesystem timestamp skew. */
const CHANGED_WINDOW_SLACK_MS = 5000


/**
 * The wall-clock span a Session's stored events cover.
 *
 * This is the only honest evidence of *when* a conversation could have touched
 * a file: the log records an event time, not a write time. A window is therefore
 * a candidate filter, never proof of authorship.
 *
 * @param events - stored Session events.
 * @returns `{ start, end }` in epoch milliseconds, or null when the log carries
 *   no usable timestamps.
 */
export function collectTimeWindow(events) {
  let start = Infinity
  let end = -Infinity
  for (const event of events) {
    const time = event?.time
    if (typeof time !== 'number' || !Number.isFinite(time)) continue
    if (time < start) start = time
    if (time > end) end = time
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  return { start: start - CHANGED_WINDOW_SLACK_MS, end: end + CHANGED_WINDOW_SLACK_MS }
}


/**
 * Walk one directory, reporting regular files whose mtime falls inside a window.
 *
 * @param root - directory to walk; already known to be a real path.
 * @param window - `{ start, end }` from {@link collectTimeWindow}.
 * @param out - accumulator of absolute candidate paths.
 * @param depth - current recursion depth.
 * @param budget - mutable `{ left }` count so one huge tree cannot run forever.
 * @param emptyOut - accumulator of `{path, mtimeMs}` directories that are empty
 *   and were touched inside the window. A conversation that creates a folder and
 *   never writes into it leaves exactly this trace, and nothing else.
 */
export async function walkWindow(root, window, out, depth, budget, emptyOut = null) {
  if (depth > CHANGED_MAX_DEPTH || budget.left <= 0) return
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (budget.left <= 0) return
    const child = join(root, entry.name)
    if (entry.isDirectory()) {
      if (NOISE_DIRECTORIES.has(entry.name)) continue
      const before = out.length
      await walkWindow(child, window, out, depth + 1, budget, emptyOut)
      // The child was not descended into (or held only noise), so ask the disk
      // itself whether it is truly empty before offering it for deletion.
      if (emptyOut !== null && out.length === before) {
        try {
          const info = await fsStat(child)
          if (info.mtimeMs >= window.start && info.mtimeMs <= window.end) {
            const inner = await readdir(child)
            if (inner.length === 0) emptyOut.push({ path: child, mtimeMs: info.mtimeMs })
          }
        } catch {
          // A directory that vanished mid-walk contributes nothing.
        }
      }
      continue
    }
    if (!entry.isFile()) continue
    let info
    try {
      info = await fsStat(child)
    } catch {
      continue
    }
    if (info.mtimeMs < window.start || info.mtimeMs > window.end) continue
    budget.left -= 1
    out.push({ path: child, bytes: info.size, mtimeMs: info.mtimeMs })
  }
}


/**
 * Files that changed inside a working directory during a Session's time window.
 *
 * This exists because a conversation often does not write its products with a
 * tool that names a path: it runs a script through `pwsh`, or hands work to an
 * office tool, and the file appears without any `file_path` ever being recorded.
 * Those files are real and a person deleting the conversation wants to see them,
 * but the log cannot prove the conversation made them — so they are reported in
 * their own group, unselected by default, never folded into the produced list.
 *
 * Excluded by construction: anything already named by a tool call (so no path is
 * reported twice), anything under the DSH home, and anything outside the working
 * directory after resolving symlinks.
 *
 * @param cwds - real working directories of the Sessions being deleted.
 * @param window - `{ start, end }` from {@link collectTimeWindow}.
 * @param home - resolved DSH home.
 * @param known - absolute paths already reported by tool calls.
 * @returns `{ rows, emptyFolders, truncated }` with rows shaped like
 *   {@link classifyItems} and empty folders reported separately.
 */
export async function scanChangedInWindow(cwds, window, home, known) {
  const rows = []
  const emptyFolders = []
  if (window === null || cwds.length === 0) return { rows, emptyFolders, truncated: false }
  let realHome = home
  try {
    realHome = await realpath(home)
  } catch {
    // An absent home cannot contain anything that exists.
  }
  const budget = { left: CHANGED_MAX_FILES }
  const seen = new Set()
  const seenDirs = new Set()
  for (const cwd of cwds) {
    const found = []
    const emptyFound = []
    await walkWindow(cwd, window, found, 0, budget, emptyFound)
    for (const candidate of emptyFound) {
      let real
      try {
        real = await realpath(candidate.path)
      } catch {
        continue
      }
      if (seenDirs.has(real)) continue
      if (!inside(cwd, real)) continue
      if (inside(realHome, real)) continue
      seenDirs.add(real)
      emptyFolders.push({ path: real, mtimeMs: candidate.mtimeMs })
    }
    for (const candidate of found) {
      let real
      try {
        real = await realpath(candidate.path)
      } catch {
        continue
      }
      if (seen.has(real)) continue
      if (!inside(cwd, real)) continue
      if (inside(realHome, real)) continue
      if (known.has(real)) continue
      seen.add(real)
      rows.push({
        id: artifactId(real),
        path: real,
        displayPath: candidate.path,
        dir: dirname(real),
        bytes: candidate.bytes,
        ops: 1,
        kind: 'changed',
        mtime: candidate.mtimeMs,
        tools: [],
        // Deliberately empty: nothing in the log attributes this file to a
        // conversation, and inventing a source would make the group look proven.
        sources: [],
      })
    }
  }
  rows.sort((left, right) => (right.mtime ?? 0) - (left.mtime ?? 0))
  return { rows, emptyFolders, truncated: budget.left <= 0 }
}


/**
 * Merge one Session's targets into the tree-wide map, remembering who named it.
 * @param into - Map from absolute path to `{ ops, tools, sources }`.
 * @param from - that Session's targets from {@link collectToolPaths}.
 * @param source - the Session that reported them.
 */
export function mergeProvenance(into, from, source) {
  for (const [path, row] of from) {
    let entry = into.get(path)
    if (entry === undefined) {
      entry = { ops: 0, tools: new Set(), sources: new Map() }
      into.set(path, entry)
    }
    entry.ops += row.ops
    for (const tool of row.tools) entry.tools.add(tool)
    const known = entry.sources.get(source.sessionId)
    if (known === undefined) {
      entry.sources.set(source.sessionId, { sessionId: source.sessionId, ops: row.ops, tools: new Set(row.tools), ...source })
    } else {
      known.ops += row.ops
      for (const tool of row.tools) known.tools.add(tool)
    }
  }
}


/**
 * A stable, path-independent id for one on-disk file.
 *
 * The browser selects files by id, never by path: the Host re-derives the same
 * ids from the stored logs on the purge request, so a tampered or stale
 * selection can only ever match files this conversation actually names.
 *
 * @param real - resolved absolute path.
 * @returns `a` plus the first 12 hex digits of its SHA-1.
 */
export function artifactId(real) {
  return `a${createHash('sha1').update(real).digest('hex').slice(0, 12)}`
}


/**
 * A stable, path-independent id for one on-disk folder.
 *
 * Same contract as {@link artifactId}: the browser ticks a folder by id, and the
 * Host re-derives the id from the stored log on the purge request, so a stale or
 * tampered selection cannot address a directory this conversation never
 * produced. Folding case keeps a row ticked across a request that re-reports the
 * same directory with different casing.
 *
 * @param real - resolved absolute path.
 * @returns `f` plus the first 12 hex digits of its SHA-1.
 */
export function folderId(real) {
  return `f${createHash('sha1').update(foldPath(real)).digest('hex').slice(0, 12)}`
}


/**
 * Resolve which of the named paths may actually be deleted.
 *
 * A path is deletable when it is a regular file outside the DSH home (the app's
 * own data is never a conversation artifact) and outside the operating system's
 * own directories. Everything else is reported with the reason it was refused,
 * so the dialog can show why a file the conversation mentioned is not on the
 * list — a refusal the reader cannot see is indistinguishable from a bug.
 *
 * Each surviving row records its `scope`: `inside` when the file sits under a
 * working directory of a Session being deleted, `outside` otherwise. Files
 * outside used to be refused outright, which made a file the conversation
 * genuinely read in another directory impossible to delete from this dialog.
 * They are kept now, reported separately, and still have to be ticked one by
 * one: a path the log names is evidence that the conversation touched it, never
 * permission to remove a whole directory tree the user never looked at.
 *
 * @param paths - merged target map from {@link mergeProvenance}.
 * @param cwds - real paths of the working directories of the Sessions deleted.
 * @param home - resolved DSH home.
 * @param kind - `'artifact'` or `'referenced'`, recorded on each row.
 * @returns `allowed` rows and `refused` rows with a reason.
 */
export async function classifyItems(paths, cwds, home, kind) {
  const allowed = []
  const refused = []
  if (cwds.length === 0) {
    for (const path of paths.keys()) refused.push({ path, reason: '会话未记录可用的工作目录，无法确认来源' })
    return { allowed, refused }
  }
  let realHome = home
  try {
    realHome = await realpath(home)
  } catch {
    // An absent home cannot contain anything that exists.
  }
  for (const [path, row] of paths) {
    let info
    try {
      info = await fsStat(path)
    } catch {
      refused.push({ path, reason: '文件已不存在' })
      continue
    }
    if (!info.isFile()) {
      refused.push({ path, reason: '不是普通文件，已跳过' })
      continue
    }
    let real
    try {
      real = await realpath(path)
    } catch {
      refused.push({ path, reason: '无法解析真实路径，已跳过' })
      continue
    }
    const scope = cwds.some(cwd => inside(cwd, real)) ? 'inside' : 'outside'
    if (scope === 'outside') {
      const blocking = blockingRootOf(real)
      if (blocking !== null) {
        refused.push({ path, reason: `位于系统目录内（${blocking}），已跳过` })
        continue
      }
    }
    if (inside(realHome, real)) {
      refused.push({ path, reason: '位于 DSH 数据目录内，已跳过' })
      continue
    }
    const sources = []
    for (const source of row.sources.values()) {
      if (sources.length >= MAX_SOURCES_PER_FILE) break
      sources.push({
        sessionId: source.sessionId,
        title: source.title,
        origin: source.origin,
        parentSession: source.parentSession,
        ops: source.ops,
        tools: [...source.tools].slice(0, MAX_TOOLS_PER_FILE),
      })
    }
    allowed.push({
      id: artifactId(real),
      path: real,
      displayPath: path,
      // The directory the file came from, which is what a person needs in order
      // to recognize a generated file among many similarly named ones.
      dir: dirname(real),
      bytes: info.size,
      ops: row.ops,
      kind,
      // Whether the file lived under a working directory of the conversation, or
      // merely somewhere the log named. The second kind is deletable, but only
      // ever by an explicit tick, and the dialog says so.
      scope,
      tools: [...row.tools].slice(0, MAX_TOOLS_PER_FILE),
      sources,
    })
  }
  return { allowed, refused }
}


/**
 * The directories a whole-folder deletion may be offered for.
 *
 * Derived from the files the plan already trusts, never from a directory listing
 * of its own: a folder row exists only because at least one produced or
 * changed file sits under it, so the dialog can never offer to delete an
 * unrelated tree. The working directory itself is deliberately absent — ticking
 * it would take the entire project, which is not a decision this dialog gets to
 * offer by accident. Only strict descendants of a recorded `cwd` qualify;
 * produced files outside the working directory stay file-by-file rows.
 *
 * `listed` is how many of the folder's files the plan already shows. When it is
 * smaller than `files`, the extra entries are files the conversation never named
 * but a whole-folder move would take with it, and the dialog says so on the row.
 *
 * @param sources - `{id, path}` rows from the produced and changed groups.
 * @param cwds - real working directories of the Sessions being deleted.
 * @param home - resolved DSH home.
 * @param emptyFolders - `{path}` directories that were created during the
 *   Session and are still empty; they contain nothing to lose.
 * @returns `{ items, truncated }`.
 */
export async function collectFolderRows(sources, cwds, home, emptyFolders = [], statsCache = null) {
  const items = []
  if (cwds.length === 0) return { items, truncated: false }
  let realHome = home
  try {
    realHome = await realpath(home)
  } catch {
    // An absent home cannot contain anything that exists.
  }
  const byPath = new Map()
  const ensure = (dir, cwd) => {
    const key = foldPath(dir)
    let row = byPath.get(key)
    if (row === undefined) {
      row = { path: dir, cwd, fileIds: new Set() }
      byPath.set(key, row)
    }
    return row
  }
  for (const source of sources) {
    const file = source?.path
    if (typeof file !== 'string') continue
    const cwd = cwds.find(root => inside(root, file))
    if (cwd === undefined) continue
    let dir = dirname(file)
    let guard = 0
    while (dir !== cwd && inside(cwd, dir) && guard < 64) {
      ensure(dir, cwd).fileIds.add(source.id)
      const next = dirname(dir)
      if (next === dir) break
      dir = next
      guard += 1
    }
  }
  for (const row of emptyFolders) {
    if (typeof row?.path !== 'string') continue
    const cwd = cwds.find(root => inside(root, row.path))
    if (cwd === undefined) continue
    ensure(row.path, cwd)
  }
  let truncated = false
  for (const row of byPath.values()) {
    if (items.length >= MAX_FOLDER_ROWS) {
      truncated = true
      break
    }
    let real
    try {
      real = await realpath(row.path)
    } catch {
      continue
    }
    // Dependency stores and build output are never a conversation's product. The
    // changed-file scan already skips them, but a `write` call can name a path
    // inside one; offering that folder for whole-tree deletion would put a
    // package store one tick away from the recycle bin.
    const relativeForNoise = relativeInside(row.cwd, row.path)
    if (relativeForNoise === null) continue
    if (relativeForNoise.split(/[\\/]/).some(segment => NOISE_DIRECTORIES.has(segment))) continue
    // A directory that is itself a junction or symlink resolves elsewhere; moving
    // it would move the target's contents out from under wherever they really
    // live. It is still listed (the reader should see it), but never deletable.
    const linked = await lstat(row.path).then(info => info.isSymbolicLink()).catch(() => false)
    if (!cwds.some(cwd => inside(cwd, real))) continue
    const stats = await directoryStats(real, statsCache)
    const blocked = blockingRootOf(real)
    const inHome = insideFolded(realHome, real)
    let deletable = true
    let reason
    if (linked) {
      deletable = false
      reason = '文件夹本身是符号链接或目录联接，整删会动到链接目标，已跳过'
    } else if (stats.hasSymlink) {
      deletable = false
      reason = '文件夹里有符号链接或目录联接，整删会把链接目标一起带走，已跳过'
    } else if (stats.truncated) {
      deletable = false
      reason = `文件夹过大（超过 ${MAX_FOLDER_ENTRIES} 个条目），请到资源管理器处理`
    } else if (blocked !== null) {
      deletable = false
      reason = `位于系统目录内（${blocked}），已跳过`
    } else if (inHome) {
      deletable = false
      reason = '位于 DSH 数据目录内，已跳过'
    }
    const relative = relativeInside(row.cwd, real) ?? basename(real)
    items.push({
      id: folderId(real),
      path: real,
      displayPath: real,
      relative,
      name: basename(real),
      depth: relative.split(/[\\/]/).filter(Boolean).length,
      files: stats.files,
      bytes: stats.bytes,
      listed: row.fileIds.size,
      fileIds: [...row.fileIds].slice(0, MAX_FOLDER_FILE_IDS),
      empty: stats.files === 0,
      deletable,
      ...reason === undefined ? {} : { reason },
    })
  }
  items.sort((left, right) => left.relative.localeCompare(right.relative))
  return { items, truncated }
}
