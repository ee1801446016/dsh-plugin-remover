/**
 * Run every offline verification suite in order and summarise the result.
 *
 *   node verify/run-all.mjs          # all offline suites
 *   node verify/run-all.mjs --live   # also the live served-bundle suite
 *
 * The suites are independent processes on purpose: one that leaves a module in a
 * bad state cannot influence the next, and a crash is attributable to exactly one
 * file. This runner only sequences them and reads their summary line.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const HERE = import.meta.dirname
const LIVE = process.argv.includes('--live')

/**
 * Every suite, in the order a failure is cheapest to diagnose: the pure host
 * logic first, the browser halves next, the live instance last.
 */
const SUITES = [
  { file: 'verify-host.mjs', label: 'host' },
  { file: 'verify-client.cjs', label: 'client' },
  { file: 'verify-render.mjs', label: 'render' },
  { file: 'verify-routes-120.mjs', label: 'routes' },
  { file: 'verify-runtime.mjs', label: 'runtime' },
  { file: 'verify-scan.mjs', label: 'scan' },
  { file: 'verify-structure.mjs', label: 'structure' },
  ...LIVE ? [{ file: 'verify-served.mjs', label: 'served', live: true }] : [],
]

const results = []
for (const suite of SUITES) {
  const path = join(HERE, suite.file)
  if (!existsSync(path)) {
    results.push({ ...suite, summary: 'missing', ok: false })
    continue
  }
  process.stdout.write(`\n=== ${suite.label} (${suite.file})\n`)
  const started = Date.now()
  const run = spawnSync(process.execPath, [path], { stdio: 'inherit', cwd: dirname(HERE) })
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  results.push({ ...suite, summary: `exit ${String(run.status)} · ${seconds}s`, ok: run.status === 0 })
}

console.log('\n=== summary')
for (const row of results) {
  console.log(`  ${row.ok ? 'ok  ' : 'FAIL'} ${row.label.padEnd(10)} ${row.summary}`)
}
const broken = results.filter(row => row.ok !== true)
if (!LIVE) console.log('\n(the live suite runs with --live; it needs DSH_WEB_URL and a running instance)')
console.log(broken.length === 0 ? '\nall suites passed' : `\n${String(broken.length)} suite(s) failed`)
if (broken.length > 0) process.exitCode = 1
