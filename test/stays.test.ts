import assert from "node:assert/strict"
import { test } from "node:test"
import { Result } from "effect"
import * as C from "@manzanita/effect-cassowary"

const get = Result.getOrThrow
const points = get(C.compile([
  { label: "minimum gap", coefficients: { right: 1, left: -1 }, relation: ">=", rhs: 10 },
  { id: "edge", label: "right edge", coefficients: { right: 1 }, relation: "<=", rhs: 100 },
]))
const initial = { left: 10, right: 30 }
const targets = (values: C.Solution) =>
  Object.entries(values).map(([variable, target]) => ({ variable, target, weight: 1 }))
const drag = (target: number): C.Preference =>
  ({ variable: "left", target, strength: "strong", weight: 2 })

test("fixed preferences pull the displaced point back when the drag reverses", () => {
  const start = get(points.beginEdit({ variables: [drag(10)], stays: targets(initial) }))
  const pushed = get(start.suggestValues({ left: 50 }))
  assert.deepEqual(pushed.values, { left: 50, right: 60 })
  assert.deepEqual(get(pushed.suggestValues({ left: 15 })).values, { left: 15, right: 30 })
  assert.equal(pushed.endEdit(), points)
})

test("tracking stays follow successful edits across reversal, release and another drag", () => {
  const start = get(points.beginEdit({ variables: [drag(10)], trackingStays: targets(initial) }))
  assert.deepEqual(start.values, initial)
  const pushed = get(start.suggestValues({ left: 50 }))
  assert.deepEqual(pushed.values, { left: 50, right: 60 })
  const reversed = get(pushed.suggestValues({ left: 15 }))
  assert.deepEqual(reversed.values, { left: 15, right: 60 })

  for (const [left, code] of [[NaN, "InvalidInput"], [Number.MAX_VALUE, "NonFinite"]] as const) {
    const failed = reversed.suggestValues({ left })
    assert.ok(Result.isFailure(failed) && failed.failure instanceof C.Unstable)
    assert.equal(failed.failure.code, code)
  }

  const sibling = get(reversed.suggestValues({ left: 110 }))
  assert.deepEqual(sibling.values, { left: 90, right: 100 })
  const retry = get(reversed.suggestValues({ left: 20 }))
  assert.deepEqual(retry.values, { left: 20, right: 60 })
  const next = { variables: [drag(5)] }
  assert.deepEqual(get(retry.endEdit().beginEdit(next)).values, { left: 5, right: 60 })
  assert.deepEqual(get(sibling.endEdit().beginEdit(next)).values, { left: 5, right: 100 })
  assert.deepEqual(get(start.suggestValues({ left: 15 })).values, { left: 15, right: 30 })
})

test("capture uses the initial fit and keeps same-name fixed and tracking rows separate", () => {
  const seed = targets(initial)
  const start = get(points.pipe(C.beginEdit({
    variables: [drag(50)],
    trackingStays: seed,
    stays: [{ variable: "right", target: 30, weight: 2 }],
  })))
  seed[1].variable = "other"
  seed[1].weight = 100
  seed.length = 0
  assert.deepEqual(start.values, { left: 50, right: 60 })
  // The fixed preference wins while registered. Release drops that row.
  assert.deepEqual(get(start.suggestValues({ left: 15 })).values, { left: 15, right: 30 })
  const released = start.pipe(C.endEdit)
  assert.deepEqual(get(released.beginEdit({ variables: [drag(15)] })).values, { left: 15, right: 60 })
  assert.deepEqual(get(released.suggest(targets(initial))), initial)
})

test("tracking a clipped coordinate leaves its omitted edit target intact", () => {
  const start = get(points.beginEdit({
    variables: [drag(10), { ...drag(30), variable: "right", weight: 3 }],
    trackingStays: targets(initial),
  }))
  const clipped = get(start.suggestValues({ left: 50, right: 40 }))
  assert.deepEqual(clipped.values, { left: 30, right: 40 })
  assert.deepEqual(get(clipped.suggestValues({ right: 80 })).values, { left: 50, right: 80 })
  assert.deepEqual(get(clipped.endEdit().beginEdit({ variables: [] })).values, clipped.values)
})

test("released stays capture clipped positions, survive rule changes and can be reset", () => {
  const start = get(points.beginEdit({ variables: [drag(110)], trackingStays: targets(initial) }))
  const released = start.endEdit()
  const free = get(released.remove("edge"))
  // Without the edge or a pointer, the clipped position must still win.
  const resting = (system: C.System) => get(system.beginEdit({ variables: [] })).values
  assert.deepEqual(resting(free), { left: 90, right: 100 })
  const reset = get(free.beginEdit({ variables: [], trackingStays: targets(initial) }))
  assert.deepEqual(reset.values, initial)
  const cleared = get(free.beginEdit({ variables: [], trackingStays: [] })).endEdit()
  assert.deepEqual(resting(cleared), get(free.suggest([])))
  assert.deepEqual(resting(free), { left: 90, right: 100 })
})

test("exhausting the pivot budget leaves the last solved stay available for release and retry", () => {
  const base = get(C.compile([], { maxPivots: 0 }))
  const start = get(base.beginEdit({
    variables: [{ ...drag(2), weight: 1 }],
    trackingStays: targets({ left: 2 }),
  }))
  const moved = get(start.suggestValues({ left: 4 }))
  // Reversing crosses the updated stay at 4 and needs a pivot.
  const failed = moved.suggestValues({ left: 3 })
  assert.ok(Result.isFailure(failed) && failed.failure.code === "PivotLimit")
  assert.deepEqual(get(moved.endEdit().beginEdit({ variables: [] })).values, { left: 4 })
  assert.deepEqual(get(moved.suggestValues({ left: 5 })).values, { left: 5 })
})

test("invalid tracking stays fail through the typed registration error", () => {
  for (const stay of [{ ...drag(10), weight: 0 }, drag(Infinity)]) {
    const result = points.beginEdit({ variables: [drag(10)], trackingStays: [stay] })
    assert.ok(Result.isFailure(result) && result.failure instanceof C.Unstable)
    assert.equal(result.failure.code, "InvalidInput")
  }
})
