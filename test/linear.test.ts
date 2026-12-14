import { test } from "node:test"
import assert from "node:assert/strict"
import { Effect, Result } from "effect"
import { compile, solve, type Constraint } from "@manzanita/effect-cassowary"
const c = (
  coefficients: Record<string, number>,
  relation: Constraint["relation"],
  rhs: number,
  label = "rule",
): Constraint => ({ coefficients, relation, rhs, label })
const stay = (variable: string, target: number, weight = 1) => ({ variable, target, weight })
test("a stronger stay wins, even across a required equality", () => {
  const roots = Result.getOrThrow(compile([c({ x: 1, y: 1 }, "=", 20), c({ x: 1 }, ">=", 5)]))
  const child = Result.getOrThrow(roots.add(c({ x: 1 }, "<=", 12)))
  const xFirst = [stay("x", 16, 2), stay("y", 11)]
  assert.deepEqual(Result.getOrThrow(child.suggest(xFirst)), { x: 12, y: 8 })
  assert.deepEqual(Result.getOrThrow(roots.suggest(xFirst)), { x: 16, y: 4 })
  assert.deepEqual(Result.getOrThrow(roots.suggest([stay("y", 11, 2), stay("x", 16)])), { x: 9, y: 11 })
  assert.ok(Result.isFailure(child.add(c({ x: 1 }, ">=", 14))))
  assert.deepEqual(Result.getOrThrow(child.suggest(xFirst)), { x: 12, y: 8 })
})
test("Phase I respects previous slacks and redundant rows", () => {
  const required = [
    c({ x: 1 }, ">=", 0),
    c({ x: 1 }, "<=", 7),
    c({ y: 1 }, ">=", 0),
    c({ x: 1, y: 1 }, "=", 10),
    c({ x: 2, y: 2 }, "=", 20),
  ]
  assert.deepEqual(Effect.runSync(solve({ required, stays: [stay("y", 0)] })), { x: 7, y: 3 })
})
test("malformed preferences fail validation, conflicts identify only relevant rules", () => {
  const result = Effect.runSync(Effect.result(solve({ required: [], stays: [stay("x", 1, -1)] })))
  assert.ok(Result.isFailure(result) && result.failure._tag === "SchemaError")
  const unsat = compile([c({ x: 1 }, "=", 1, "lock"), c({ y: 1 }, "=", 0), c({ x: 1 }, ">=", 2, "min")])
  assert.ok(Result.isFailure(unsat) && unsat.failure._tag === "Conflict")
  assert.deepEqual(unsat.failure.conflicts, ["lock", "min"])
})
test("small bounded linear systems agree with an independent integer optimum", () => {
  for (let sum = -4; sum <= 4; sum++)
    for (let x = -4; x <= 4; x++)
      for (let y = -4; y <= 4; y++) {
        const required = [
          c({ x: 1, y: 1 }, "=", sum),
          c({ x: 1 }, ">=", -3),
          c({ x: 1 }, "<=", 3),
          c({ y: 1 }, ">=", -3),
          c({ y: 1 }, "<=", 3),
        ]
        const best = Effect.runSync(solve({ required, stays: [stay("x", x, 2), stay("y", y)] }))
        const cost = (u: number, v: number) => 2 * Math.abs(u - x) + Math.abs(v - y)
        const feasible = Array.from({ length: 7 }, (_, i) => i - 3).filter((v) => Math.abs(sum - v) <= 3)
        assert.equal(cost(best.x, best.y), Math.min(...feasible.map((v) => cost(v, sum - v))))
      }
})

test("branching on a fixed gap preserves fractional suggestions on the original system", () => {
  const required = [c({ width: 1, gap: 1 }, "=", 24, "span"), c({ gap: 1 }, ">=", 6, "minimum gap")]
  const stays = [stay("width", 21, 2), stay("gap", 8)]
  assert.deepEqual(Effect.runSync(solve({ required, stays })), { width: 18, gap: 6 })
  const base = Result.getOrThrow(compile(required))
  const fixed = Result.getOrThrow(base.add(c({ gap: 1 }, "=", 10, "fixed gap")))
  assert.deepEqual(Result.getOrThrow(fixed.suggest(stays)), { width: 14, gap: 10 })
  assert.deepEqual(Result.getOrThrow(base.suggest([stay("width", 15.5)])), { width: 15.5, gap: 8.5 })
})

test("solve rejects non-finite inputs, zero weights and unexpected keys", () => {
  for (const problem of [
    { required: [c({ x: Infinity }, "=", 1)], stays: [] },
    { required: [c({ x: 1 }, "=", NaN)], stays: [] },
    { required: [], stays: [stay("x", 1, 0)] },
    { required: [], stays: [stay("x", -Infinity)] },
    { required: [], stays: [], extra: true },
  ]) {
    const result = Effect.runSync(Effect.result(solve(problem)))
    assert.ok(Result.isFailure(result) && result.failure._tag === "SchemaError")
  }
})
