/**
 * The one assertion harness every offline suite uses.
 *
 * Seven suites had each grown their own `check` / `equal` / `group`, with two
 * different failure formats and three different ways of reporting a count. That
 * duplication meant a new suite started by copying a block, and a change to the
 * output format had to be made seven times. This is the single copy.
 *
 * A suite picks its own verbosity because they differ on purpose: the string-
 * matching suites print every passing check so a reader can see what was proved,
 * while the behavioural ones print only failures so the summary stays readable.
 *
 *   const harness = require('./harness.cjs')
 *   const { check, equal, group } = harness.create({ verbose: true })
 *   ...
 *   harness.report(harness.create(...))   // or call report() on the instance
 */

/**
 * One counters-and-printers instance.
 * @param options - `{ verbose }`: print passing checks too.
 * @returns `{ check, equal, same, group, report, passed, failed }`.
 */
function create(options = {}) {
  const verbose = options.verbose === true
  let passed = 0
  const failed = []

  /** Assert one condition. */
  function check(label, condition, detail) {
    if (condition) {
      passed += 1
      if (verbose) console.log(`  ok   ${label}`)
      return true
    }
    const line = detail === undefined ? label : `${label} — ${detail}`
    failed.push(line)
    console.log(`  FAIL ${line}`)
    return false
  }

  /** Assert strict equality, with both values in the failure line. */
  function equal(label, actual, expected) {
    return check(
      label,
      Object.is(actual, expected) || actual === expected,
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    )
  }

  /** Assert deep equality of two JSON-compatible values. */
  function same(label, actual, expected) {
    let left
    let right
    try {
      left = JSON.stringify(actual)
      right = JSON.stringify(expected)
    } catch {
      return check(label, false, 'value is not JSON-serialisable')
    }
    return check(label, left === right, `expected ${right}, got ${left}`)
  }

  /** Start one named block; the return value is the block's own result. */
  function group(label, fn) {
    console.log(`\n# ${label}`)
    return typeof fn === 'function' ? fn() : undefined
  }

  /**
   * Print the summary and set the process exit code.
   * @returns whether every assertion passed.
   */
  function report() {
    const total = passed + failed.length
    if (failed.length === 0) {
      console.log(`\n${String(total)}/${String(total)} checks passed`)
      return true
    }
    console.log(`\n${String(passed)}/${String(total)} checks passed, ${String(failed.length)} failed:`)
    for (const line of failed) console.log(`  - ${line}`)
    process.exitCode = 1
    return false
  }

  return {
    check,
    equal,
    same,
    group,
    report,
    get passed() { return passed },
    get failed() { return failed },
  }
}

module.exports = { create }
