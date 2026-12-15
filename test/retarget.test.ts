import assert from "node:assert/strict"
import { test } from "node:test"
import { Result } from "effect"
import {
  compile, solveResult, Strength, type Constraint, type Preference, type Solution,
} from "@manzanita/effect-cassowary"

// Compare objective levels separately. Distinct points can minimize the same
// weighted error, and even a very large weak error cannot offset a strong one.
function checkOptimum(required: readonly Constraint[], stays: readonly Preference[], values: Solution) {
  const fresh = Result.getOrThrow(solveResult({ required, stays }))
  assert.deepEqual(Object.keys(values).sort(), Object.keys(fresh).sort())
  assert.ok(Object.values(values).every(Number.isFinite))
  for (const { label, coefficients, relation, rhs } of required) {
    const lhs = Object.entries(coefficients).reduce((sum, [k, n]) => sum + values[k] * n, 0)
    if (relation !== ">=") assert.ok(lhs <= rhs + 1e-7, label)
    if (relation !== "<=") assert.ok(lhs >= rhs - 1e-7, label)
  }
  for (const strength of Strength.literals) {
    const level = stays.filter((p) => (p.strength ?? "weak") === strength)
    const error = (point: Solution) => level.reduce(
      (sum, p) => sum + p.weight * Math.abs(point[p.variable] - p.target), 0,
    )
    const expected = error(fresh)
    assert.ok(Math.abs(error(values) - expected) <= 1e-9 * Math.max(1, expected), strength)
  }
}

const bounds: readonly Constraint[] = [
  { label: "span", coefficients: { width: 1, gap: 1 }, relation: "=", rhs: 24 },
  { label: "minimum gap", coefficients: { gap: 1 }, relation: ">=", rhs: 6 },
  { label: "minimum width", coefficients: { width: 1 }, relation: ">=", rhs: 2 },
]

test("targets move inside, onto and past both bounds, then away again", () => {
  const system = Result.getOrThrow(compile(bounds))
  for (const target of [14, 15.5, 18, 19, 22, 18, 16, 2, -3, -1, 2, 2.25, 14]) {
    const stays: Preference[] = [
      { variable: "width", target, strength: "strong", weight: 1 },
      { variable: "gap", target: 10, weight: 1e12 },
    ]
    const values = Result.getOrThrow(system.suggest(stays))
    checkOptimum(bounds, stays, values)
    assert.equal(values.width, Math.max(2, Math.min(18, target)))
  }
})

test("simultaneous targets cross while lower priorities break strong ties", () => {
  const system = Result.getOrThrow(compile(bounds))
  // Strong optima lie between the two width targets. Medium prefers [8, 12],
  // then weak prefers a gap of 14 (width 10).
  for (const [a, b, width] of [
    [4, 16, 10], [14, 16, 14], [16, 6, 10], [7, 3, 7], [9, 9, 9], [20, 11, 11],
  ]) {
    const stays: Preference[] = [
      { variable: "width", target: a, strength: "strong", weight: 1 },
      { variable: "width", target: 8, strength: "medium", weight: 1 },
      { variable: "gap", target: 14, weight: 1e6 },
      { variable: "width", target: 12, strength: "medium", weight: 1 },
      { variable: "width", target: b, strength: "strong", weight: 1 },
    ]
    const values = Result.getOrThrow(system.suggest(stays))
    checkOptimum(bounds, stays, values)
    assert.equal(values.width, width)
  }
})

test("name order selects the smallest gap on a flat optimum", () => {
  const system = Result.getOrThrow(compile(bounds))
  for (const target of [10, 18, 24, 4, 0, 10]) {
    const stays = [
      { variable: "width", target, weight: 1 },
      { variable: "gap", target: 14, weight: 1 },
    ]
    const values = Result.getOrThrow(system.suggest(stays))
    checkOptimum(bounds, stays, values)
    assert.equal(values.gap, Math.max(6, Math.min(14, 24 - target)))
  }
})

test("a batch over budget leaves both targets available for independent retries", () => {
  const required: Constraint[] = ["x", "y"].map((name) =>
    ({ label: name, coefficients: { [name]: 1 }, relation: ">=", rhs: 0 }))
  const system = Result.getOrThrow(compile(required, { maxPivots: 1 }))
  const move = (x: number, y: number) => system.suggest([
    { variable: "x", target: x, weight: 1 },
    { variable: "y", target: y, weight: 1 },
  ])
  assert.deepEqual(Result.getOrThrow(move(-1, -2)), { x: 0, y: 0 })
  const failed = move(3, 4)
  assert.ok(Result.isFailure(failed) && failed.failure.code === "PivotLimit")
  assert.deepEqual(Result.getOrThrow(move(3, -2)), { x: 3, y: 0 })
  assert.deepEqual(Result.getOrThrow(move(-1, 4)), { x: 0, y: 4 })
})

test("finite targets can overflow the objective without poisoning a retry", () => {
  const system = Result.getOrThrow(compile([
    { label: "cap", coefficients: { x: 1 }, relation: "<=", rhs: 0 },
  ]))
  const move = (target: number) => system.suggest([{ variable: "x", target, weight: 4 }])
  assert.deepEqual(Result.getOrThrow(move(1)), { x: 0 })
  const failed = move(Number.MAX_VALUE)
  assert.ok(Result.isFailure(failed) && failed.failure.code === "NonFinite")
  assert.deepEqual(Result.getOrThrow(move(-3)), { x: -3 })
})
