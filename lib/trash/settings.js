import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { DEFAULT_SETTINGS, DIALOG_GEARS, DIALOG_MODES, MAX_BYTES_CEILING, RETENTION_MAX_DAYS } from '../constants.js'

/** The recycle-bin root: `<DSH_HOME>/dsh-plugin-remover/trash`. */
export function trashRoot(home) {
  return join(home, 'dsh-plugin-remover', 'trash')
}


/** The groups directory inside the recycle bin. */
export function trashGroups(home) {
  return join(trashRoot(home), 'groups')
}


/** The settings document of the recycle bin. */
export function trashSettingsFile(home) {
  return join(trashRoot(home), 'settings.json')
}


/**
 * Clamp one settings value into its accepted range.
 * @param value - candidate from a request or a stored document.
 * @param fallback - value to use when the candidate is not a number.
 * @param max - inclusive ceiling.
 * @returns the clamped integer.
 */
export function clampSetting(value, fallback, max) {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.min(Math.max(number, 0), max)
}


/**
 * Read one stored setting, falling back when the document does not carry the
 * type the setting needs.
 * @param value - candidate from a stored document or a request.
 * @param fallback - value to use when the candidate is not a boolean.
 * @returns the boolean.
 */
export function booleanSetting(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}


/**
 * Read the stored dialog view mode, falling back when the value is not one the
 * browser half understands.
 * @param value - candidate from a stored document or a request.
 * @param fallback - value to use when the candidate is not a known mode.
 * @returns `'detailed'` or `'simple'`.
 */
export function dialogModeSetting(value, fallback) {
  return DIALOG_MODES.has(value) ? value : fallback
}


/**
 * Read the stored default deletion gear (1-4), falling back when it is not one
 * of the presets.
 * @param value - candidate from a stored document or a request.
 * @param fallback - value to use when the candidate is not a known gear.
 * @returns the gear id.
 */
export function dialogGearSetting(value, fallback) {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : NaN
  return DIALOG_GEARS.has(number) ? number : fallback
}


/**
 * Read the recycle-bin settings, repairing the document when it is missing or
 * out of range. A missing file is created, so the trash panel always has
 * concrete numbers to show.
 *
 * @param home - resolved DSH home.
 * @returns the effective settings.
 */
export async function readTrashSettings(home) {
  const file = trashSettingsFile(home)
  let stored = null
  try {
    stored = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    stored = null
  }
  const settings = {
    formatVersion: 1,
    retentionDays: clampSetting(stored?.retentionDays, DEFAULT_SETTINGS.retentionDays, RETENTION_MAX_DAYS),
    maxBytes: clampSetting(stored?.maxBytes, DEFAULT_SETTINGS.maxBytes, MAX_BYTES_CEILING),
    showSidebarTrash: booleanSetting(stored?.showSidebarTrash, DEFAULT_SETTINGS.showSidebarTrash),
    // The dialog's view and its default scope preset. Both are presentation
    // preferences, so an unreadable value falls back instead of failing a scan.
    dialogMode: dialogModeSetting(stored?.dialogMode, DEFAULT_SETTINGS.dialogMode),
    dialogGear: dialogGearSetting(stored?.dialogGear, DEFAULT_SETTINGS.dialogGear),
  }
  return settings
}


/**
 * Persist the recycle-bin settings atomically, creating the trash root.
 *
 * This is a patch, not a replacement: a field the request does not carry keeps
 * the value already stored. A replacement would let the panel's sidebar toggle
 * silently reset the retention and the cap, which are not on screen when it is
 * flipped.
 *
 * @param home - resolved DSH home.
 * @param candidate - requested values; each is clamped before it is stored.
 * @returns the values actually stored.
 */
export async function writeTrashSettings(home, candidate) {
  const current = await readTrashSettings(home)
  const settings = {
    formatVersion: 1,
    retentionDays: candidate?.retentionDays === undefined
      ? current.retentionDays
      : clampSetting(candidate.retentionDays, current.retentionDays, RETENTION_MAX_DAYS),
    maxBytes: candidate?.maxBytes === undefined
      ? current.maxBytes
      : clampSetting(candidate.maxBytes, current.maxBytes, MAX_BYTES_CEILING),
    showSidebarTrash: candidate?.showSidebarTrash === undefined
      ? current.showSidebarTrash
      : booleanSetting(candidate.showSidebarTrash, current.showSidebarTrash),
    dialogMode: candidate?.dialogMode === undefined
      ? current.dialogMode
      : dialogModeSetting(candidate.dialogMode, current.dialogMode),
    dialogGear: candidate?.dialogGear === undefined
      ? current.dialogGear
      : dialogGearSetting(candidate.dialogGear, current.dialogGear),
  }
  await mkdir(trashRoot(home), { recursive: true })
  const file = trashSettingsFile(home)
  const temporary = `${file}.tmp`
  await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
  return settings
}
