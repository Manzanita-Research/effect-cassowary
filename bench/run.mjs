import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { arch, cpus, platform, release, totalmem } from "node:os"
import { parseArgs } from "node:util"
import { layout, paths, validate } from "./layout.mjs"
import { cassowary, kiwiSolver, releases } from "./solvers.mjs"

const { values: { smoke } } = parseArgs({ options: { smoke: { type: "boolean" } } })
const sizes = smoke ? [4] : [4, 16, 48]
const samples = smoke ? 2 : 100
const warmup = smoke ? 1 : 20
const engines = []
for (const name of [...Object.keys(releases), "current"]) engines.push(await cassowary(name))
engines.push(kiwiSolver)

function checkConflict(labels) {
  assert.deepEqual([...labels].sort(), ["impossible", "inset0", "span0"])
}

function cases(input, engine) {
  const initial = input.stays(12)
  const state = engine.compile()
  // Each factory prepares one repetition outside the timer, then returns
  // one operation or a sequence of updates sharing a single drag session.
  const result = {
    compile: () => () => engine.compile(),
    setup: () => {
      const base = engine.compile()
      return () => engine.drag(base, initial)
    },
    add: () => {
      const base = engine.compile()
      return () => engine.add(base)
    },
    remove: () => {
      const pinned = engine.add(engine.compile())
      return () => engine.remove(pinned)
    },
    detect: engine.detect,
    reject: engine.reject && (() => () => engine.reject(state)),
    explain: engine.explain && (() => engine.explain),
  }
  function trace(drag, targets) {
    const steps = targets.map(input.stays)
    const start = () => {
      const session = drag(engine.compile(), initial)
      return { initialValues: session.initialValues, moves: steps.map(session.prepare) }
    }
    const { initialValues, moves } = start()
    validate(input, initialValues, initial)
    for (const [i, move] of moves.entries()) validate(input, move(), steps[i])
    return () => start().moves
  }
  for (const [name, targets] of Object.entries(paths)) {
    result[name] = trace(engine.drag, targets)
    if (engine.control) result[`fresh-${name}`] = trace(engine.control, targets)
  }

  validate(input, engine.read(state))
  const add = result.add()
  const added = add()
  validate(input, engine.read(added), [], true)
  validate(input, engine.drag(added, initial).initialValues, initial, true)
  const remove = result.remove()
  const removed = remove()
  validate(input, engine.read(removed))
  validate(input, engine.drag(removed, initial).initialValues, initial)
  const detect = engine.detect()
  assert.equal(detect(), false)
  if (engine.reject) {
    const edit = engine.reject(state)
    assert.equal(edit._tag, "Rejected")
    assert.equal(edit.system, state)
    checkConflict(edit.conflicts)
    checkConflict(engine.explain())
    validate(input, engine.read(state))
  }
  return result
}

const groups = sizes.map((size) => {
  const input = layout(size)
  const runs = engines.map((create) => {
    const engine = create(input)
    try {
      return cases(input, engine)
    } catch (cause) {
      throw new Error(`${engine.name} failed preflight at ${size} panels`, { cause })
    }
  })
  return { size, runs }
})

function measure(prepare) {
  if (!prepare) return "unsupported"
  const times = []
  for (let i = -warmup; i < samples; i++) {
    const operations = [prepare()].flat()
    for (const operation of operations) {
      const start = process.hrtime.bigint()
      operation()
      const elapsed = process.hrtime.bigint() - start
      if (i >= 0) times.push(Number(elapsed) / 1000)
    }
  }
  times.sort((a, b) => a - b)
  const middle = (times.length - 1) / 2
  const median = (times[Math.floor(middle)] + times[Math.ceil(middle)]) / 2
  const p95 = times[Math.ceil(times.length * 0.95) - 1]
  return `${median.toFixed(2)} / ${p95.toFixed(2)}`
}

const table = [
  "| Panels | Operation | v0.2.0 | v0.2.1 | Current | kiwi.js 1.1.3 |",
  "| ---: | --- | ---: | ---: | ---: | ---: |",
]
const controls = [
  "| Panels | Current fresh inside | Current fresh crossing |",
  "| ---: | ---: | ---: |",
]
for (const { size, runs } of groups) {
  const current = runs.find((run) => run["fresh-inside"])
  controls.push(`| ${size} | ${measure(current["fresh-inside"])} | ${measure(current["fresh-crossing"])} |`)
  for (const key of ["compile", "setup", "inside", "crossing", "add", "remove", "detect", "reject", "explain"]) {
    const cells = runs.map((run) => measure(run[key]))
    if (key === "remove") {
      cells[0] += " (recompile)"
      cells[1] += " (internal rebuild)"
      cells[2] += " (incremental)"
    }
    table.push(`| ${size} | ${key} | ${cells.join(" | ")} |`)
  }
}
if (smoke) {
  console.log("Smoke passed for all four engines. Timings suppressed.")
} else {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
  console.log(`Current commit \`${head}\`, Node ${process.version}, V8 ${process.versions.v8}.`)
  console.log(`${platform()} ${release()} ${arch()}, ${cpus()[0].model}, ${cpus().length} logical CPUs, ${totalmem() / 2 ** 30} GiB RAM.`)
  console.log(`\nMedian / p95 in µs per operation. ${warmup} warmup and ${samples} measured repetitions, eight updates per drag trace.\n`)
  console.log(table.join("\n"))
  console.log("\nSame revision using fresh `suggest` calls on a compiled snapshot\n")
  console.log(controls.join("\n"))
}
