/**
 * Structural verification: the shape of the source tree itself.
 *
 * Every behavioural suite would stay green through a refactor that quietly turned
 * one 3,600-line file back into the only file. This suite asserts the shape the
 * maintainability work is for — module boundaries, no cycles, the `internals`
 * contract, and the two constraints the DSH client loader imposes on the browser
 * half.
 *
 *   node verify/verify-structure.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { internals } from '../lib/index.js'
import harnessModule from './harness.cjs'

const HERE = import.meta.dirname
const LIB = join(HERE, '..', 'lib')

const harness = harnessModule.create()
const { check, equal, group } = harness

/** Every `.js` file under `lib/`, as paths relative to it. */
function libFiles(dir = LIB) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...libFiles(full))
    else if (entry.name.endsWith('.js')) out.push(relative(LIB, full).split('\\').join('/'))
  }
  return out.sort()
}

const files = libFiles()
const lineCount = (file) => readFileSync(join(LIB, file), 'utf8').split('\n').length

group('the host half is split into focused modules', () => {
  const expected = [
    'index.js', 'constants.js', 'internals.js', 'util.js', 'paths.js', 'home.js',
    'fs-utils.js', 'scan.js', 'sessions.js', 'trash/settings.js', 'trash/store.js',
    'trash/restore.js', 'plan.js', 'purge.js', 'http.js', 'routes.js',
  ]
  for (const file of expected) {
    check(`${file} exists`, existsSync(join(LIB, file)))
  }
  equal('no unexpected module is left in lib',
    files.filter(file => file !== 'client.js' && !expected.includes(file)).join(','), '')
})

group('every module declares what it uses', () => {
  // The split shipped a real bug: `home.js` and `routes.js` called `join()` with
  // no `node:path` import. Every behavioural suite stayed green because they all
  // set DSH_HOME, so `resolveHome()` returned before reaching the line that used
  // it — the failure only appeared in a live profile. A module-wide identifier
  // scan catches the whole class.
  //
  // The scan needs two passes to be usable: strip comments and string literals
  // first (prose in a doc comment looks exactly like a call), then collect every
  // name the file binds — imports, declarations, and parameters — and finally
  // report the calls that bind to nothing. Built-ins and keywords are the only
  // exempt names.
  const BUILTINS = new Set([
    'Object', 'Array', 'Set', 'Map', 'WeakMap', 'WeakSet', 'Promise', 'JSON', 'Math', 'Number',
    'String', 'Boolean', 'Symbol', 'Error', 'TypeError', 'RangeError', 'Date', 'RegExp', 'Buffer',
    'URL', 'URLSearchParams', 'BigInt', 'Infinity', 'NaN', 'undefined', 'globalThis', 'Intl',
    'structuredClone', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
    'TextEncoder', 'TextDecoder', 'AbortController', 'fetch', 'process', 'console', 'require',
    'import', 'encodeURIComponent', 'decodeURIComponent', 'parseInt', 'parseFloat', 'isNaN',
  ])
  const KEYWORDS = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'new', 'function',
    'void', 'in', 'of', 'do', 'else', 'async', 'yield', 'delete', 'instanceof', 'throw', 'case',
  ])

  /** Remove comments and string/template literals so only code remains. */
  function codeOnly(source) {
    let out = ''
    let index = 0
    while (index < source.length) {
      const two = source.slice(index, index + 2)
      if (two === '//') {
        const end = source.indexOf('\n', index)
        index = end === -1 ? source.length : end
        continue
      }
      if (two === '/*') {
        const end = source.indexOf('*/', index + 2)
        index = end === -1 ? source.length : end + 2
        out += ' '
        continue
      }
      const char = source[index]
      if (char === '\'' || char === '"' || char === '`') {
        const quote = char
        index += 1
        while (index < source.length) {
          if (source[index] === '\\') { index += 2; continue }
          if (source[index] === quote) { index += 1; break }
          // A template literal may embed `${...}`: keep it, since it is code.
          if (quote === '`' && source.startsWith('${', index)) {
            let depth = 1
            index += 2
            const start = index
            while (index < source.length && depth > 0) {
              if (source[index] === '{') depth += 1
              else if (source[index] === '}') depth -= 1
              index += 1
            }
            out += ` ${source.slice(start, index - 1)} `
            continue
          }
          index += 1
        }
        out += ' '
        continue
      }
      out += char
      index += 1
    }
    return out
  }

  /** Every name `code` binds at any scope. */
  function boundNames(code) {
    const bound = new Set()
    for (const match of code.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*(?:\*\s+as\s+([\w$]+)\s*)?from/g)) {
      if (match[1] !== undefined) bound.add(match[1])
      if (match[3] !== undefined) bound.add(match[3])
      for (const part of (match[2] ?? '').split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()
        if (name) bound.add(name)
      }
    }
    for (const match of code.matchAll(/(?:^|\s)(?:export\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)/g)) bound.add(match[1])
    for (const match of code.matchAll(/(?:^|\s)(?:const|let|var)\s+([\w$]+)/g)) bound.add(match[1])
    for (const match of code.matchAll(/(?:^|\s)(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
      for (const part of match[1].split(',')) {
        const name = part.trim().split(':').pop().trim().split(/\s*=\s*/)[0]
        if (/^[\w$]+$/.test(name)) bound.add(name)
      }
    }
    for (const match of code.matchAll(/(?:^|\s)(?:const|let|var)\s*\[([^\]]*)\]\s*=/g)) {
      for (const part of match[1].split(',')) {
        const name = part.trim().split(/\s*=\s*/)[0]
        if (/^[\w$]+$/.test(name)) bound.add(name)
      }
    }
    for (const match of code.matchAll(/(?:^|\s)class\s+([\w$]+)/g)) bound.add(match[1])
    // Every parameter list: `(a, b = 1, { c }, [d])` and arrow heads.
    for (const match of code.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) {
      for (const part of match[1].split(',')) {
        const name = part.trim().split(/[:=]/)[0].trim()
        if (/^[\w$]+$/.test(name)) bound.add(name)
      }
    }
    for (const match of code.matchAll(/(?:^|[\s,({])([\w$]+)\s*=>/g)) bound.add(match[1])
    return bound
  }

  const missing = []
  for (const file of files.filter(name => name.endsWith('.js') && name !== 'client.js')) {
    const code = codeOnly(readFileSync(join(LIB, file), 'utf8'))
    const bound = boundNames(code)
    for (const match of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = match[1]
      if (KEYWORDS.has(name) || BUILTINS.has(name) || bound.has(name)) continue
      missing.push(`${file}: ${name}()`)
    }
  }
  equal('no module calls a name it never declared or imported', [...new Set(missing)].join(', '), '')
})

group('the entry point is thin', () => {
  const entry = readFileSync(join(LIB, 'index.js'), 'utf8')
  check('index.js stays under 80 lines', lineCount('index.js') < 80, `${String(lineCount('index.js'))} lines`)
  check('index.js exports the name', entry.includes('export { name, version, inject }'))
  check('index.js exports apply', entry.includes("export { apply } from './routes.js'"))
  check('index.js exports internals', entry.includes("export { internals } from './internals.js'"))
  // A business function declared at the entry point would mean the split leaked.
  equal('index.js declares no functions of its own', (entry.match(/^(?:export )?(?:async )?function /gm) ?? []).length, 0)
})

group('no module is a dumping ground', () => {
  // The three largest legitimate modules are the scan walker, the session reader,
  // and the purge executor. A ceiling well above them still catches a regression
  // that moves everything back into one file.
  const ceilings = {
    'client.js': 4000,
    'scan.js': 800,
    'sessions.js': 800,
    'purge.js': 1000,
    'plan.js': 600,
  }
  for (const [file, ceiling] of Object.entries(ceilings)) {
    check(`${file} stays under ${String(ceiling)} lines`, lineCount(file) < ceiling, `${String(lineCount(file))} lines`)
  }
})

group('the module graph has no cycles', () => {
  /** Direct imports of one file, resolved to lib-relative paths. */
  function importsOf(file) {
    const source = readFileSync(join(LIB, file), 'utf8')
    const out = []
    for (const match of source.matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
      const target = join(dirname(join(LIB, file)), match[1])
      const resolved = relative(LIB, target).split('\\').join('/')
      if (existsSync(join(LIB, resolved))) out.push(resolved)
    }
    return out
  }
  const graph = new Map(files.map(file => [file, importsOf(file)]))
  const visiting = new Set()
  const done = new Set()
  const cycles = []
  const walk = (file, trail) => {
    if (done.has(file)) return
    if (visiting.has(file)) {
      cycles.push([...trail, file].join(' → '))
      return
    }
    visiting.add(file)
    for (const next of graph.get(file) ?? []) walk(next, [...trail, file])
    visiting.delete(file)
    done.add(file)
  }
  for (const file of files) walk(file, [])
  equal('no import cycle', cycles.join(' | '), '')
})

group('the internals contract is unchanged', () => {
  // Frozen list: the offline suites and any external script address these names.
  // A key removed by refactor, or added without a matching test, shows up here.
  const CONTRACT = [
    'CHANGED_MAX_FILES', 'MAX_FOLDER_ENTRIES', 'MAX_FOLDER_ROWS', 'MIRROR_MAX_BYTES',
    'MIRROR_MAX_CANDIDATES', 'NOISE_DIRECTORIES', 'artifactId', 'attachmentPaths',
    'blockedRoots', 'blockingRootOf', 'buildPlan', 'cachedTitle', 'classifyItems',
    'collectAttachmentIds', 'collectAttachmentMeta', 'collectFolderRows', 'collectSelection',
    'collectTimeWindow', 'collectToolPaths', 'copyThenRemove', 'countSessionDirectories',
    'descendantsOf', 'directoryStats', 'dropProjectionCache', 'emptyTrash', 'emptyTrashUnlocked',
    'expandSelectedFolders', 'expiresAt', 'findAttachmentMirrors', 'findHiddenSessions',
    'findSessionDirectories', 'firstZstdFrame', 'foldPath', 'folderId', 'groupRow', 'hashFile',
    'headerMap', 'headerOf', 'insideFolded', 'listManifests', 'moveItem', 'newGroupKey',
    'placeGroup', 'projectionCacheFile', 'purge', 'readTrashSettings', 'reattachConversation',
    'relativeInside', 'requireOwnPage', 'resolveHome', 'restoreGroups', 'roleOfKind',
    'safeItemPath', 'samePath', 'scanChangedInWindow', 'selectionOf', 'sweepTrash',
    'trashGroups', 'trashRoot', 'trashUsedBytes', 'workspaceSlotOf', 'writeTrashSettings',
  ]
  const actual = Object.keys(internals).sort()
  equal('the key count is unchanged', actual.length, CONTRACT.length)
  equal('no key was removed', CONTRACT.filter(key => !actual.includes(key)).join(','), '')
  equal('no key was added without a contract update', actual.filter(key => !CONTRACT.includes(key)).join(','), '')
})

group('the browser half is still one bundle', () => {
  const client = readFileSync(join(LIB, 'client.js'), 'utf8')
  equal('exactly one module registration', (client.match(/window\.__ModuleLoader__\.load\(/g) ?? []).length, 1)
  for (const id of ['remover-dialog', 'remover-trash-dialog', 'remover-hidden-dialog', 'remover-trash', 'remover-trash-foot']) {
    check(`the slot id ${id} is still registered`, client.includes(`id: '${id}'`))
  }
  const slots = [...client.matchAll(/name: '([a-z][\w.]*)'/g)].map(match => match[1])
  for (const slot of ['sidebar.workspaces.session.menu.item', 'plugins.detail.section', 'shell.overlay', 'sidebar.footer.action']) {
    check(`the slot ${slot} is still targeted`, slots.includes(slot))
  }
  // One message table, split into the two dictionaries the locale service takes.
  equal('one bilingual message table', (client.match(/const MESSAGES = \{/g) ?? []).length, 1)
  check('the dictionaries are derived, not duplicated', client.includes('for (const [key, pair] of Object.entries(MESSAGES))'))
})

group('the dialog view is a setting, not a code path', () => {
  const constants = readFileSync(join(LIB, 'constants.js'), 'utf8')
  check('the view modes are declared once', constants.includes("DIALOG_MODES = new Set(['detailed', 'simple'])"))
  check('the presets are declared once', constants.includes('DIALOG_GEARS = new Set([1, 2, 3, 4])'))
  const settings = readFileSync(join(LIB, 'trash/settings.js'), 'utf8')
  check('the settings reader falls back on an unknown mode', settings.includes('dialogModeSetting(stored?.dialogMode'))
  check('the settings reader falls back on an unknown preset', settings.includes('dialogGearSetting(stored?.dialogGear'))
  const client = readFileSync(join(LIB, 'client.js'), 'utf8')
  equal('the presets are declared once in the browser half', (client.match(/const GEARS = \[/g) ?? []).length, 1)
  // A preset must not have its own request path: it writes the same state the
  // checkboxes write, so the one submit function stays the only sender.
  equal('presets share the single submit path', (client.match(/callHost\('\/purge'/g) ?? []).length, 1)
})

harness.report()
