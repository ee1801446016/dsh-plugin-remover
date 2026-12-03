import { cp, mkdir, readdir, realpath, rename, rm, stat as fsStat } from 'node:fs/promises'
import { createReadStream, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'

import { MAX_FOLDER_ENTRIES } from './constants.js'
import { foldPath } from './paths.js'

/**
 * Sum the bytes of every regular file under one directory, missing paths read as 0.
 *
 * @param directory - the tree to measure.
 * @param cache - optional Map keyed by folded real path. One plan shares one
 *   cache, so a parent and each of its subfolders are measured once each instead
 *   of once per row that mentions them.
 * @returns the total byte count.
 */
export async function directoryBytes(directory, cache = null) {
  const key = cache === null ? null : foldPath(directory)
  if (key !== null) {
    const hit = cache.get(key)
    if (typeof hit === 'number') return hit
  }
  let total = 0
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    if (key !== null) cache.set(key, 0)
    return 0
  }
  for (const entry of entries) {
    const child = join(directory, entry.name)
    if (entry.isDirectory()) total += await directoryBytes(child, cache)
    else if (entry.isFile()) {
      try {
        total += (await fsStat(child)).size
      } catch {
        // A file that vanished mid-walk contributes nothing.
      }
    }
  }
  if (key !== null) cache.set(key, total)
  return total
}


/**
 * Everything a whole-folder deletion must know before it is offered.
 *
 * Three facts decide whether one directory can be moved as a single unit: how
 * many files and bytes it holds (the capacity check and the row summary need
 * both), and whether its subtree contains a symbolic link or junction. A link
 * is the one thing that must stop the operation: a cross-volume copy would
 * follow it and pull in data that lives outside the folder the reader ticked,
 * while a same-volume rename would keep it and restore it as a link into
 * wherever it pointed before. Neither is something this plugin can promise to
 * make reversible, so a linked folder is refused rather than guessed about.
 *
 * The walk is bottom-up and memoized: each directory's totals are computed once
 * and reused by every ancestor that contains it. Without this, one scan of a
 * project with N nested folders walked the same files N times, which is where
 * the dialog's scan time came from.
 *
 * @param directory - the folder to inspect.
 * @param cache - optional Map keyed by folded real path, shared by one plan.
 * @param depth - recursion guard for pathological trees.
 * @returns `{ files, bytes, hasSymlink, entries, truncated }`.
 */
export async function directoryStats(directory, cache = null, depth = 0) {
  const key = cache === null ? null : foldPath(directory)
  if (key !== null) {
    const hit = cache.get(key)
    if (hit !== undefined) return hit
  }
  const stats = { files: 0, bytes: 0, hasSymlink: false, entries: 0, truncated: false }
  if (depth > 32) {
    stats.truncated = true
    return stats
  }
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    // An unreadable directory contributes nothing and is not a deletion target.
  }
  for (const entry of entries ?? []) {
    stats.entries += 1
    if (stats.entries > MAX_FOLDER_ENTRIES) {
      stats.truncated = true
      break
    }
    if (entry.isSymbolicLink()) {
      stats.hasSymlink = true
      continue
    }
    const child = join(directory, entry.name)
    if (entry.isDirectory()) {
      const sub = await directoryStats(child, cache, depth + 1)
      stats.files += sub.files
      stats.bytes += sub.bytes
      stats.entries += sub.entries
      if (sub.hasSymlink) stats.hasSymlink = true
      if (sub.truncated) stats.truncated = true
      continue
    }
    if (!entry.isFile()) continue
    try {
      stats.bytes += (await fsStat(child)).size
      stats.files += 1
    } catch {
      // A file that vanished mid-walk contributes nothing.
    }
  }
  if (key !== null) cache.set(key, stats)
  return stats
}


/**
 * Copy one file or directory, verify the copy, then drop the source.
 *
 * The only reason this exists is that `rename` cannot cross volumes, and the
 * recycle bin lives under the DSH home while the files it takes in usually live
 * on another drive. The verification is the point: a copy that silently
 * truncated would otherwise be reported as a successful delete.
 *
 * @param source - existing file or directory.
 * @param destination - path that does not exist yet.
 * @returns the transfer mode that succeeded.
 */
export async function copyThenRemove(source, destination) {
  await mkdir(dirname(destination), { recursive: true })
  await cp(source, destination, { recursive: true, force: false, errorOnExist: true })
  const sourceBytes = await directoryBytes(source)
  const destinationBytes = await directoryBytes(destination)
  if (sourceBytes !== destinationBytes) {
    // Keep the source: a partial copy must never become a deletion.
    throw new Error(`复制校验失败（源 ${sourceBytes} 字节，目标 ${destinationBytes} 字节），已保留源文件`)
  }
  await rm(source, { recursive: true, force: true })
  return 'copy'
}


/**
 * Move one file or directory into place, across volumes when necessary.
 * @param source - existing path.
 * @param destination - target path; its parent directory is created first, so
 *   a nested group layout (`store/<project>/<session>`) needs no pre-pass.
 * @returns the transfer mode that succeeded.
 */
export async function moveItem(source, destination) {
  await mkdir(dirname(destination), { recursive: true })
  try {
    await rename(source, destination)
    return 'rename'
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
  }
  return copyThenRemove(source, destination)
}


/**
 * Move one file or directory back to its original location.
 * @param source - path inside the group.
 * @param destination - its recorded original path.
 */
export async function restoreItem(source, destination) {
  if (existsSync(destination)) throw new Error('目标已存在，未覆盖')
  await mkdir(dirname(destination), { recursive: true })
  return moveItem(source, destination)
}


/**
 * The SHA-256 of one file's bytes, streamed.
 *
 * Streaming rather than a single read keeps a large attached file from being
 * loaded into memory just to decide whether the dialog should show it twice.
 *
 * @param path - existing regular file.
 * @returns the lowercase hex digest.
 */
export async function hashFile(path) {
  const hash = createHash('sha256')
  await new Promise((settle, fail) => {
    const stream = createReadStream(path)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', fail)
    stream.on('end', settle)
  })
  return hash.digest('hex')
}
