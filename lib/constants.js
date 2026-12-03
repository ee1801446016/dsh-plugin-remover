/** Package name the loader mounts this row as; also the browser module id. */
export const name = 'dsh-plugin-remover'

/** Version reported by `/health` and by the browser half's footer. */
export const version = '1.6.0'

/**
 * Services this half requires. `webServer` carries the routes; the persistence
 * seam is the only supported reader of a stored Session log, and it is never
 * absent from a composition that can list Sessions at all.
 */
export const inject = ['webServer', 'sessionPersistence']

/** Route prefix for this plugin's own JSON endpoints. */
export const ROUTE = '/plugins/dsh-plugin-remover/api'

/**
 * A Session id is one path segment: letters, digits, dot, underscore, dash.
 * Every id DSH produces today (`<uuid>` and `session-<uuid>`) matches, and the
 * shape check is what makes joining it onto the sessions root safe.
 */
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/

/** A recycle-bin group key or item path: one safe relative path segment chain. */
export const GROUP_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/

/** Tools that write their target path, and the argument keys that carry it. */
export const WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'create_file'])

/** Tools that only read their target path. Their targets are reported, and are
 * deletable only when the user ticks them: reading a file is not producing it. */
export const READ_TOOLS = new Set(['read', 'read_image'])

/** Argument keys that carry the target path, per writing/reading tool. */
export const PATH_KEYS = ['file_path', 'path']

/** Largest request body this plugin accepts; a 500-row selection fits easily. */
export const MAX_BODY_BYTES = 512 * 1024

/** How many artifact/attachment/group rows one response may carry. */
export const MAX_REPORTED_ROWS = 500

/** Provenance caps, so one busy file cannot bloat a scan response. */
export const MAX_SOURCES_PER_FILE = 16
export const MAX_TOOLS_PER_FILE = 8

/**
 * How many refused paths the scan response carries.
 *
 * A refusal is a file the conversation named that this plugin will not delete,
 * and the reason matters more than the count: "outside the workspace" and "no
 * longer on disk" need completely different reactions from the reader. The list
 * is capped only so one pathological log cannot bloat the response.
 */
export const MAX_REFUSED_ROWS = 200

/** How many folder rows one scan will report before truncating. */
export const MAX_FOLDER_ROWS = 200

/**
 * How many directory entries one folder may hold before it stops being offered
 * for whole-folder deletion. A folder this large is almost certainly a build
 * output or a package store; moving it would take minutes and the reader cannot
 * meaningfully review what is inside, so it is refused with a reason instead.
 */
export const MAX_FOLDER_ENTRIES = 5000

/** How many file ids one folder row carries, so the dialog can nest its files. */
export const MAX_FOLDER_FILE_IDS = 200

/** How many candidates the attachment-mirror check will hash in one plan. */
export const MIRROR_MAX_CANDIDATES = 64

/** Files larger than this are not hashed while looking for an attachment copy. */
export const MIRROR_MAX_BYTES = 64 * 1024 * 1024

/** Recycle-bin and dialog defaults, overridable through `/trash/settings`. */
export const DEFAULT_SETTINGS = {
  formatVersion: 1,
  retentionDays: 30,
  maxBytes: 2 * 1024 * 1024 * 1024,
  // The sidebar-foot shortcut is on by default: it is the fastest way back into
  // the recycle bin, and the plugin page keeps its own entry either way.
  showSidebarTrash: true,
  // The detailed dialog is the historical appearance; simple mode is opt-in.
  dialogMode: 'detailed',
  // Which scope preset simple mode opens with. 1 is the most conservative:
  // delete the conversation itself and nothing from the workspace.
  dialogGear: 1,
}

/** Accepted dialog view modes; anything else falls back to the stored value. */
export const DIALOG_MODES = new Set(['detailed', 'simple'])

/**
 * The four deletion-scope presets simple mode offers.
 *
 * The numbers are stable ids shared with the browser half; the order is the
 * order the dialog renders them in. Gear 2 includes the whole folders, which is
 * why it may take files the detailed plan never listed.
 */
export const DIALOG_GEARS = new Set([1, 2, 3, 4])

/** Accepted bounds for the two numeric settings; `0` disables the rule it belongs to. */
export const RETENTION_MAX_DAYS = 3650
export const MAX_BYTES_CEILING = 1024 * 1024 * 1024 * 1024

/** How deep a subagent tree this plugin will walk. */
export const MAX_DEPTH = 8
