import assert from "node:assert/strict"
import { test } from "node:test"
import { Result } from "effect"
import * as C from "@manzanita/effect-cassowary"

const points = Result.getOrThrow(C.compile([
  { label: "minimum gap", coefficients: { right: 1, left: -1 }, relation: ">=", rhs: 10 },
  { label: "right edge", coefficients: { right: 1 }, relation: "<=", rhs: 100 },
]))
const initial = { left: 10, right: 30 }
const targets = ({ left, right }: C.Solution): C.Preference[] => [
  { variable: "left", target: left, weight: 1 },
  { variable: "right", target: right, weight: 1 },
]
const drag = (target: number): C.Preference =>
  ({ variable: "left", target, strength: "strong", weight: 2 })

test("fixed preferences pull the displaced point back when the drag reverses", () => {
  const fixed = targets(initial)
  assert.deepEqual(Result.getOrThrow(points.suggest([...fixed, drag(50)])), { left: 50, right: 60 })
  assert.deepEqual(Result.getOrThrow(points.suggest([...fixed, drag(15)])), { left: 15, right: 30 })
  assert.deepEqual(Result.getOrThrow(points.suggest(fixed)), initial)
})

// Reference sequence for persistent stays. Like the playground, pass the last
// successful solution back as explicit preferences for each independent solve.
test("tracking the solved positions preserves displacement across reversal and release", () => {
  const start = Result.getOrThrow(points.suggest(targets(initial)))
  const pushed = Result.getOrThrow(points.suggest([...targets(start), drag(50)]))
  assert.deepEqual(pushed, { left: 50, right: 60 })
  const reversed = Result.getOrThrow(points.suggest([...targets(pushed), drag(15)]))
  assert.deepEqual(reversed, { left: 15, right: 60 })

  for (const [target, code] of [[NaN, "InvalidInput"], [Number.MAX_VALUE, "NonFinite"]] as const) {
    const failed = points.suggest([...targets(reversed), drag(target)])
    assert.ok(Result.isFailure(failed) && failed.failure instanceof C.Unstable)
    assert.equal(failed.failure.code, code)
    assert.deepEqual(Result.getOrThrow(points.suggest(targets(reversed))), { left: 15, right: 60 })
  }

  // Only the sibling reaches the edge. Its stay captures 90, even though
  // the pointer requested 110.
  const sibling = Result.getOrThrow(points.suggest([...targets(reversed), drag(110)]))
  assert.deepEqual(sibling, { left: 90, right: 100 })
  assert.deepEqual(Result.getOrThrow(points.suggest(targets(sibling))), sibling)

  const retry = Result.getOrThrow(points.suggest([...targets(reversed), drag(20)]))
  assert.deepEqual(retry, { left: 20, right: 60 })
  const released = Result.getOrThrow(points.suggest(targets(retry)))
  assert.deepEqual(released, { left: 20, right: 60 })
  const next = Result.getOrThrow(points.suggest([...targets(released), drag(5)]))
  assert.deepEqual(next, { left: 5, right: 60 })
  assert.deepEqual(Result.getOrThrow(points.suggest([...targets(sibling), drag(5)])), {
    left: 5, right: 100,
  })
})
