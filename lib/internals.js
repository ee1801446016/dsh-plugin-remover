// Re-exported for the offline verification suite, which drives the plan, the
// purge, and the recycle bin against a stub Host context and a scratch home.
import { MAX_FOLDER_ENTRIES, MAX_FOLDER_ROWS, MIRROR_MAX_BYTES, MIRROR_MAX_CANDIDATES } from './constants.js'
import { describe } from './util.js'
import { blockedRoots, blockingRootOf, foldPath, insideFolded, relativeInside, samePath } from './paths.js'
import { resolveHome } from './home.js'
import { copyThenRemove, directoryStats, hashFile, moveItem } from './fs-utils.js'
import { CHANGED_MAX_FILES, NOISE_DIRECTORIES, artifactId, classifyItems, collectAttachmentIds, collectAttachmentMeta, collectFolderRows, collectTimeWindow, collectToolPaths, folderId, scanChangedInWindow } from './scan.js'
import { attachmentPaths, cachedTitle, countSessionDirectories, descendantsOf, findAttachmentMirrors, findHiddenSessions, findSessionDirectories, firstZstdFrame, headerMap, headerOf, idsReferencedElsewhere, projectionCacheFile, sessionRow } from './sessions.js'
import { readTrashSettings, trashGroups, trashRoot, writeTrashSettings } from './trash/settings.js'
import { emptyTrash, emptyTrashUnlocked, expiresAt, groupRow, listManifests, newGroupKey, readManifest, roleOfKind, safeItemPath, sweepTrash, trashUsedBytes, withTrashLock, writeManifest } from './trash/store.js'
import { reattachConversation, restoreGroups } from './trash/restore.js'
import { buildPlan, workspaceSlotOf } from './plan.js'
import { collectSelection, dropProjectionCache, expandSelectedFolders, placeGroup, purge, selectionOf } from './purge.js'
import { requireOwnPage } from './http.js'

export const internals = {
  CHANGED_MAX_FILES,
  MAX_FOLDER_ENTRIES,
  MAX_FOLDER_ROWS,
  MIRROR_MAX_CANDIDATES,
  MIRROR_MAX_BYTES,
  NOISE_DIRECTORIES,
  artifactId,
  attachmentPaths,
  blockedRoots,
  blockingRootOf,
  buildPlan,
  cachedTitle,
  classifyItems,
  collectAttachmentIds,
  collectAttachmentMeta,
  collectFolderRows,
  collectSelection,
  collectTimeWindow,
  collectToolPaths,
  copyThenRemove,
  countSessionDirectories,
  descendantsOf,
  directoryStats,
  dropProjectionCache,
  emptyTrash,
  emptyTrashUnlocked,
  expandSelectedFolders,
  expiresAt,
  findAttachmentMirrors,
  findHiddenSessions,
  findSessionDirectories,
  firstZstdFrame,
  foldPath,
  folderId,
  groupRow,
  hashFile,
  headerMap,
  headerOf,
  insideFolded,
  listManifests,
  moveItem,
  newGroupKey,
  placeGroup,
  projectionCacheFile,
  purge,
  readTrashSettings,
  reattachConversation,
  relativeInside,
  requireOwnPage,
  resolveHome,
  restoreGroups,
  roleOfKind,
  safeItemPath,
  samePath,
  scanChangedInWindow,
  selectionOf,
  sweepTrash,
  trashGroups,
  trashRoot,
  trashUsedBytes,
  workspaceSlotOf,
  writeTrashSettings,
}
