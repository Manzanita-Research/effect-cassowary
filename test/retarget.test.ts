import assert from "node:assert/strict"
import { test } from "node:test"
import { Option, Result } from "effect"
import {
  solveResult, Strength, type Constraint, type Preference, type SoftConstraint, type Solution,
} from "@manzanita/effect-cassowary"
import { build, startEdit, type EditHandle } from "../dist/tableau.js"

function start(
  required: readonly Constraint[], stays: readonly Preference[],
  soft: readonly SoftConstraint[] = [], budget = 10_000,
) {
  const state = Option.getOrThrow(Result.getOrThrow(build(required, budget)))
  return Result.getOrThrow(startEdit(state, stays, [...required, ...soft]))
}

// Compare objective levels separately. Distinct points can minimize the same
// weighted error, and even a very large weak error cannot offset a strong one.
function checkOptimum(
  required: readonly Constraint[], stays: readonly Preference[], values: Solution,
  soft: readonly SoftConstraint[] = [],
) {
  const fresh = Result.getOrThrow(solveResult({ required, stays, soft }))
  assert.deepEqual(Object.keys(values).sort(), Object.keys(fresh).sort())
  assert.ok(Object.values(values).every(Number.isFinite))
  for (const { label, coefficients, relation, rhs } of required) {
    const lhs = Object.entries(coefficients).reduce((sum, [k, n]) => sum + values[k] * n, 0)
    if (relation !== ">=") assert.ok(lhs <= rhs + 1e-7, label)
    if (relation !== "<=") assert.ok(lhs >= rhs - 1e-7, label)
  }
  for (const strength of Strength.literals) {
    const level = stays.filter((p) => (p.strength ?? "weak") === strength)
    const penalties = soft.filter((p) => (p.strength ?? "weak") === strength)
    const error = (point: Solution) => penalties.reduce((sum, p) => {
      const lhs = Object.entries(p.coefficients).reduce((v, [k, n]) => v + point[k] * n, 0)
      const d = lhs - p.rhs
      const violation = p.relation === "=" ? Math.abs(d) : Math.max(0, p.relation === "<=" ? d : -d)
      return sum + p.weight * violation
    }, 0) + level.reduce(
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
  let edit: EditHandle | undefined
  for (const target of [14, 15.5, 18, 19, 22, 18, 16, 2, -3, -1, 2, 2.25, 14]) {
    const stays: Preference[] = [
      { variable: "width", target, strength: "strong", weight: 1 },
      { variable: "gap", target: 10, weight: 1e12 },
    ]
    edit = edit ? Result.getOrThrow(edit.update(new Map([[0, target]]))) : start(bounds, stays)
    const { values } = edit
    checkOptimum(bounds, stays, values)
    assert.equal(values.width, Math.max(2, Math.min(18, target)))
  }
})

test("simultaneous targets cross while lower priorities break strong ties", () => {
  let edit: EditHandle | undefined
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
    edit = edit ? Result.getOrThrow(edit.update(new Map([[0, a], [4, b]]))) : start(bounds, stays)
    const { values } = edit
    checkOptimum(bounds, stays, values)
    assert.equal(values.width, width)
  }
})

test("name order selects the smallest gap on a flat optimum", () => {
  let edit: EditHandle | undefined
  for (const target of [10, 18, 24, 4, 0, 10]) {
    const stays = [
      { variable: "width", target, weight: 1 },
      { variable: "gap", target: 14, weight: 1 },
    ]
    edit = edit ? Result.getOrThrow(edit.update(new Map([[0, target]]))) : start(bounds, stays)
    const { values } = edit
    checkOptimum(bounds, stays, values)
    assert.equal(values.gap, Math.max(6, Math.min(14, 24 - target)))
  }
})

test("a batch over budget leaves both targets available for independent retries", () => {
  const required: Constraint[] = ["x", "y"].map((name) =>
    ({ label: name, coefficients: { [name]: 1 }, relation: ">=", rhs: 0 }))
  const base = start(required, [
    { variable: "x", target: -1, weight: 1 },
    { variable: "y", target: -2, weight: 1 },
  ], [], 1)
  const failed = base.update(new Map([[0, 3], [1, 4]]))
  assert.ok(Result.isFailure(failed) && failed.failure.code === "PivotLimit")
  const x = Result.getOrThrow(base.update(new Map([[0, 3]])))
  const y = Result.getOrThrow(base.update(new Map([[1, 4]])))
  assert.deepEqual(base.values, { x: 0, y: 0 })
  assert.deepEqual(x.values, { x: 3, y: 0 })
  assert.deepEqual(y.values, { x: 0, y: 4 })
  const both = Result.getOrThrow(x.update(new Map([[1, 4]])))
  assert.deepEqual(both.values, { x: 3, y: 4 })
  assert.equal(both.pivots, 1)
  // A fresh build needs two pivots and would exceed the retained budget.
  const stays = [{ variable: "x", target: 5, weight: 1 }, { variable: "y", target: 6, weight: 1 }]
  const fresh = solveResult({ required, stays, maxPivots: 1 })
  assert.ok(Result.isFailure(fresh) && fresh.failure._tag === "Unstable" && fresh.failure.code === "PivotLimit")
  const moved = Result.getOrThrow(both.update(new Map([[0, 5], [1, 6]])))
  assert.equal(moved.pivots, 0)
  assert.deepEqual(moved.values, { x: 5, y: 6 })
  assert.deepEqual(Result.getOrThrow(y.update(new Map([[0, 1]]))).values, { x: 1, y: 4 })
})

test("finite targets can overflow the objective without poisoning a retry", () => {
  const base = start([
    { label: "cap", coefficients: { x: 1 }, relation: "<=", rhs: 0 },
  ], [{ variable: "x", target: 1, weight: 4 }])
  const failed = base.update(new Map([[0, Number.MAX_VALUE]]))
  assert.ok(Result.isFailure(failed) && failed.failure.code === "NonFinite")
  assert.deepEqual(Result.getOrThrow(base.update(new Map([[0, -3]]))).values, { x: -3 })
})

test("soft bounds and a ratio retain their one-sided and absolute penalties", () => {
  const soft: SoftConstraint[] = [
    { label: "ratio", coefficients: { width: 1, gap: -2 }, relation: "=", rhs: 0, weight: 1 },
    { label: "floor", coefficients: { width: 1 }, relation: ">=", rhs: 7, weight: 2, strength: "medium" },
    { label: "cap", coefficients: { width: 1 }, relation: "<=", rhs: 17, weight: 2, strength: "medium" },
  ]
  let edit: EditHandle | undefined
  for (const target of [9, 3, 6, 12, 19, 16, 20, -1, 14]) {
    const stays: Preference[] = [{ variable: "width", target, weight: 1, strength: "medium" }]
    edit = edit ? Result.getOrThrow(edit.update(new Map([[0, target]]))) : start(bounds, stays, soft)
    checkOptimum(bounds, stays, edit.values, soft)
    assert.equal(edit.values.width, Math.max(7, Math.min(17, target)))
  }
})

test("fractional pivot ratios tied at medium let weak costs decide", () => {
  const required: Constraint[] = [
    { label: "span", coefficients: { z: 1, y: 1, x: 1 }, relation: "=", rhs: 30 },
    ...["x", "y", "z"].map((v) =>
      ({ label: v, coefficients: { [v]: 1 }, relation: ">=" as const, rhs: 0 })),
  ]
  const soft: SoftConstraint[] = [
    { label: "floor", coefficients: { y: 1, x: 3 }, relation: ">=", rhs: -3, weight: 1, strength: "medium" },
    { label: "cap", coefficients: { y: 2, x: 1 }, relation: "<=", rhs: 1, weight: 2, strength: "medium" },
    { label: "ratio", coefficients: { y: -2, x: 3 }, relation: "=", rhs: 3, weight: 3 },
  ]
  const stays: Preference[] = [
    { variable: "x", target: 29, weight: 4 },
    { variable: "y", target: 6, weight: 1 },
    { variable: "z", target: 2, weight: 2, strength: "medium" },
    { variable: "x", target: 35, weight: 3 },
  ]
  let edit = start(required, stays, soft)
  for (const [i, target] of [[0, -9], [2, 9], [0, -7], [2, 21], [0, 6], [2, 40], [0, 29], [2, 13]]) {
    stays[i] = { ...stays[i], target }
    edit = Result.getOrThrow(edit.update(new Map([[i, target]])))
    checkOptimum(required, stays, edit.values, soft)
  }
})

test("invalid batches and unrepresentable deltas leave the prior handle usable", () => {
  const base = start([], [{ variable: "x", target: Number.MAX_VALUE, weight: 1 }])
  for (const [index, target, code] of [
    [1, 1, "InvalidInput"], [0, Infinity, "InvalidInput"],
    [0, -Number.MAX_VALUE, "NonFinite"], [0, 1, "PrecisionLoss"],
  ] as const) {
    const result = base.update(new Map([[index, target]]))
    assert.ok(Result.isFailure(result) && result.failure.code === code)
  }
  const moved = Result.getOrThrow(base.update(new Map([[0, 0]])))
  assert.equal(moved.values.x, 0)
  assert.equal(base.values.x, Number.MAX_VALUE)
})

test("a zero budget permits constant changes up to the first required pivot", () => {
  const base = start([
    { label: "cap", coefficients: { x: 1 }, relation: "<=", rhs: 5 },
  ], [{ variable: "x", target: 8, weight: 1 }], [], 0)
  const atBound = Result.getOrThrow(base.update(new Map([[0, 5]])))
  assert.equal(atBound.pivots, 0)
  assert.equal(atBound.values.x, 5)
  const failed = atBound.update(new Map([[0, 4]]))
  assert.ok(Result.isFailure(failed) && failed.failure.code === "PivotLimit")
  const retry = Result.getOrThrow(atBound.update(new Map([[0, 7]])))
  assert.equal(retry.pivots, 0)
  assert.equal(retry.values.x, 5)
})
