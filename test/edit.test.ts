import assert from "node:assert/strict"
import { test } from "node:test"
import { Result } from "effect"
import * as C from "@manzanita/effect-cassowary"

const required = [
  { id: "span", label: "span", coefficients: { width: 1, gap: 1 }, relation: "=", rhs: 24 },
  { id: "min", label: "minimum gap", coefficients: { gap: 1 }, relation: ">=", rhs: 6 },
] satisfies C.Constraint[]
const width = { variable: "width", target: 14, weight: 1, strength: "strong" } satisfies C.Preference
const options = { variables: [width] }
const get = Result.getOrThrow

function failure(result: Result.Result<C.EditSession, C.Unstable>, code: C.Unstable["code"]) {
  assert.ok(Result.isFailure(result) && result.failure instanceof C.Unstable)
  assert.equal(result.failure.code, code)
}

test("dragging clips at the bound and reverses, while exact edits still conflict", () => {
  const base = get(C.compile(required))
  const start = get(base.beginEdit(options))
  const edge = get(start.suggestValues({ width: 19 }))
  const back = get(edge.suggestValues({ width: 16 }))
  assert.deepEqual(start.values, { width: 14, gap: 10 })
  assert.deepEqual(edge.values, { width: 18, gap: 6 })
  assert.deepEqual(back.values, { width: 16, gap: 8 })

  const released: C.System = back.endEdit()
  assert.equal(released, base)
  const exact = get(C.tryEdit(released, {
    id: "exact", label: "exact width", coefficients: { width: 1 }, relation: "=", rhs: 19,
  }, []))
  assert.equal(exact._tag, "Rejected")
  assert.deepEqual(exact.ids, ["span", "min", "exact"])
  assert.deepEqual(get(exact.system.suggest([{ ...width, target: 10 }])), { width: 10, gap: 14 })
})

test("batch updates retain omitted targets, including targets that could not be reached", () => {
  const base = get(C.compile([{ ...required[0], relation: "<=" }, required[1]]))
  const gap = { variable: "gap", target: 10, weight: 2, strength: "strong" } satisfies C.Preference
  const start: Result.Result<C.EditSession, C.Unstable> = base.pipe(C.beginEdit({
    variables: [width, gap],
    stays: [{ ...width, target: 0, strength: "weak", weight: 100 }],
  }))
  const moved = get(start.pipe(Result.flatMap(C.suggestValues({ gap: 12, width: 16 }))))
  assert.deepEqual(moved.values, { width: 12, gap: 12 })
  // With room for 18, width should return to the requested 16, not the clipped 12.
  const next = get(C.suggestValues(moved, { gap: 6 }))
  assert.deepEqual(next.values, { width: 16, gap: 6 })
  assert.equal(next.pipe(C.endEdit), base)
})

test("independent coordinates branch from both a system and the same drag", () => {
  const base = get(C.compile([]))
  const x = { variable: "x", target: 1, weight: 1 }
  const y = { variable: "y", target: 2, weight: 1 }
  const start = get(C.beginEdit(base, { variables: [x, y] }))
  const other = get(base.beginEdit({ variables: [x] }))
  const targets = { x: 3, y: 4 }
  const left = get(start.suggestValues(targets))
  x.variable = "z"
  targets.y = 99
  const right = get(start.suggestValues({ x: 5 }))
  assert.deepEqual(get(left.suggestValues({ x: 6 })).values, { x: 6, y: 4 })
  assert.deepEqual(right.values, { x: 5, y: 2 })
  assert.deepEqual(start.values, { x: 1, y: 2 })
  assert.deepEqual(get(other.suggestValues({ x: 7 })).values, { x: 7 })
  assert.deepEqual(get(base.suggest([])), {})
})

test("releasing a session preserves pins, named rules and older sessions", () => {
  const pinned = get(get(C.compile(required)).pin("width", 12))
  const drag = get(pinned.beginEdit(options))
  const released = C.endEdit(drag)
  assert.deepEqual(get(released.suggest([])), { width: 12, gap: 12 })
  const free = get(released.release("width"))
  assert.deepEqual(get(free.beginEdit(options)).values, { width: 14, gap: 10 })
  assert.equal(get(get(free.remove("min")).suggest([{ ...width, target: 19 }])).width, 19)
  assert.equal(get(drag.suggestValues({ width: 19 })).values.width, 12)
})

test("invalid registrations and batches leave the last successful targets available for retry", () => {
  const base = get(C.compile(required))
  for (const variables of [[width, { ...width, target: 15 }], [{ ...width, weight: 0 }]]) {
    failure(base.beginEdit({ variables }), "InvalidInput")
  }
  const start = get(base.beginEdit({
    variables: [width, { variable: "y", target: 1, weight: 1 }],
    stays: [{ variable: "gap", target: 8, weight: 1 }],
  }))
  const good = get(start.suggestValues({ width: 15, y: 2 }))
  failure(good.suggestValues({ width: 17, gap: 7 }), "InvalidInput")
  failure(good.suggestValues({ width: 17, y: Infinity }), "InvalidInput")
  failure(good.suggestValues({ toString: 1 }), "InvalidInput")
  assert.deepEqual(get(good.suggestValues({ y: 3 })).values, { width: 15, gap: 9, y: 3 })
  assert.deepEqual(good.values, { width: 15, gap: 9, y: 2 })
})

test("a failed dual pivot consumes no part of a batch", () => {
  const base = get(C.compile([
    { label: "floor", coefficients: { x: 1 }, relation: ">=", rhs: 0 },
  ], { maxPivots: 0 }))
  const start = get(base.beginEdit({ variables: [
    { variable: "x", target: -1, weight: 1 },
    { variable: "y", target: 2, weight: 1 },
  ] }))
  failure(start.suggestValues({ y: 4, x: 1 }), "PivotLimit")
  assert.deepEqual(get(start.suggestValues({ x: -2 })).values, { x: 0, y: 2 })
})

test("overflow during an update leaves the previous solution usable", () => {
  const base = get(C.compile([
    { label: "double", coefficients: { x: 2, y: -1 }, relation: "=", rhs: 0 },
  ]))
  const start = get(base.beginEdit({ variables: [{ variable: "x", target: 1, weight: 1 }] }))
  failure(start.suggestValues({ x: Number.MAX_VALUE }), "NonFinite")
  assert.deepEqual(get(start.suggestValues({ x: 3 })).values, { x: 3, y: 6 })
  assert.deepEqual(start.values, { x: 1, y: 2 })
})

test("equal cost updates keep the same deterministic optimum as a fresh solve", () => {
  const base = get(C.compile(required))
  const gap = { ...width, variable: "gap", target: 8 }
  const start = get(base.beginEdit({ variables: [gap, width] }))
  const moved = get(start.suggestValues({ width: 12, gap: 6 }))
  const fresh = get(base.suggest([{ ...width, target: 12 }, { ...gap, target: 6 }]))
  assert.deepEqual(fresh, { width: 18, gap: 6 })
  assert.deepEqual(moved.values, fresh)
})
