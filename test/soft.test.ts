import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect, Result, Schema } from "effect"
import * as C from "@manzanita/effect-cassowary"

const ratio = {
  id: "ratio", label: "twice as wide", coefficients: { left: 1, right: -2 },
  relation: "=", rhs: 0, weight: 2,
} satisfies C.SoftConstraint
const minimum = {
  id: "gap", label: "room to breathe", coefficients: { gap: 1 },
  relation: ">=", rhs: 8, weight: 1,
} satisfies C.SoftConstraint
const cap = {
  id: "cap", label: "available space", coefficients: { gap: 1 }, relation: "<=", rhs: 6,
} satisfies C.Constraint
const layout = {
  required: [
    { label: "columns", coefficients: { left: 1, right: 1 }, relation: "=", rhs: 30 },
    cap,
  ],
  soft: [ratio, minimum],
  stays: [],
} satisfies C.Problem

test("a preferred ratio and an impossible minimum return only external variables", () => {
  const expected = { left: 20, right: 10, gap: 6 }
  assert.deepEqual(Effect.runSync(C.solve(layout)), expected)
  assert.deepEqual(Result.getOrThrow(C.solveResult(layout)), expected)
  assert.deepEqual(Schema.decodeUnknownSync(C.SoftConstraint)(ratio), ratio)
  assert.deepEqual(Schema.decodeUnknownSync(C.Problem)(layout), layout)
})

test("bounds charge only violations and equations charge both signs of error", () => {
  for (const relation of ["<=", ">=", "="] as const) {
    for (const target of [3, 12]) {
      const expected = relation === "<=" ? Math.min(8, target)
        : relation === ">=" ? Math.max(8, target) : 8
      const stays = [{ variable: "gap", target, weight: 1 }]
      const soft = [{ ...minimum, relation, weight: 2 }]
      assert.deepEqual(Result.getOrThrow(C.solveResult({ required: [], soft, stays })), { gap: expected })
    }
  }
})

test("strict decoding rejects invalid soft rules and IDs shared with required rules", () => {
  for (const rule of [
    cap, { ...minimum, weight: 0 }, { ...minimum, weight: Infinity },
    { ...minimum, strength: "required" }, { ...minimum, relation: "<" },
    { ...minimum, id: cap.id }, { ...minimum, id: ratio.id }, { ...minimum, extra: 1 },
  ]) {
    const input = { ...layout, soft: [ratio, rule] }
    for (const result of [C.solveResult(input), Effect.runSync(Effect.result(C.solve(input)))]) {
      assert.ok(Result.isFailure(result) && result.failure._tag === "SchemaError")
    }
  }
})

test("named soft edits own their inputs and never enter a required conflict", () => {
  const row = { ...minimum, coefficients: { gap: 1 } }
  const base = Result.getOrThrow(C.compile([cap, row]))
  const moved = Result.getOrThrow(base.pipe(C.replace("gap", { ...minimum, rhs: 4 })))
  row.coefficients.gap = 0
  const stays = [{ variable: "gap", target: 0, weight: 0.5 }]
  const removed = Result.getOrThrow(C.remove(moved, "gap"))
  const edit = Result.getOrThrow(C.tryEdit(removed, minimum, stays))
  assert.equal(edit._tag, "Accepted")
  assert.deepEqual(edit.values, { gap: 6 })
  assert.deepEqual([base, moved, removed].map((s) => Result.getOrThrow(s.suggest(stays)).gap), [6, 4, 0])
  const conflict = base.add({ ...cap, relation: ">=", rhs: 9, id: "floor" })
  assert.ok(Result.isFailure(conflict) && conflict.failure instanceof C.Conflict)
  assert.deepEqual(conflict.failure.ids, ["cap", "floor"])
  for (const result of [
    base.add(minimum), C.compile([minimum, minimum]),
    removed.add({ ...minimum, weight: 0 }), C.compile([{ ...minimum, weight: -1 }]),
  ]) {
    assert.ok(Result.isFailure(result) && result.failure instanceof C.Unstable)
    assert.equal(result.failure.code, "InvalidInput")
  }
})

test("multi-variable bounds share strength and weight scaling with stays", () => {
  const bound = {
    ...minimum, coefficients: { end: 1, start: -1 }, strength: "medium", weight: 2e-12,
  } satisfies C.SoftConstraint
  const required = [{ ...cap, coefficients: { start: 1 }, relation: "=", rhs: 3 }] satisfies C.Constraint[]
  for (const [relation, target] of [["<=", 20], [">=", 0]] as const) {
    const soft = [{ ...bound, relation }]
    for (const [strength, weight, end] of [
      ["weak", 1e12, 11], ["medium", 1e-12, 11],
      ["medium", 3e-12, target], ["strong", 1, target],
    ] as const) {
      const stays = [{ variable: "end", target, strength, weight }]
      assert.deepEqual(Result.getOrThrow(C.solveResult({ required, soft, stays })), { start: 3, end })
    }
  }
})

test("soft optimization respects the snapshot pivot limit and reports non-finite costs", () => {
  const required = [{ ...cap, relation: ">=", rhs: 0 }] satisfies C.Constraint[]
  const base = Result.getOrThrow(C.compile([...required, minimum], { maxPivots: 0 }))
  const limited = base.suggest([])
  assert.ok(Result.isFailure(limited) && limited.failure instanceof C.Unstable)
  assert.equal(limited.failure.code, "PivotLimit")
  const overflow = C.solveResult({
    required: [cap], soft: [{ ...minimum, weight: Number.MAX_VALUE }], stays: [],
  })
  assert.ok(Result.isFailure(overflow) && overflow.failure instanceof C.Unstable)
  assert.equal(overflow.failure.code, "NonFinite")
})

test("soft ties survive permutations without minimizing unbounded variables", () => {
  const low = { ...minimum, relation: "=" as const, rhs: 1 }
  const high = { ...low, id: "high", rhs: 10 }
  for (const soft of [[low, high], [high, low]]) {
    assert.deepEqual(Result.getOrThrow(C.solveResult({ required: [cap], soft, stays: [] })), { gap: 1 })
  }
  const range = [minimum, { ...minimum, id: "max", relation: "<=", rhs: 12 }]
  const fit = (soft: unknown) => Result.getOrThrow(C.solveResult({ required: [], soft, stays: [] }))
  assert.deepEqual(fit(range), fit(range.toReversed()))
  assert.deepEqual(fit([{ ...minimum, relation: "<=" }]), { gap: 8 })
})

test("mixed soft objectives agree with exhaustive search at every strength", () => {
  // With y = 6 - x the breakpoints below are all integral.
  const required = [
    { ...cap, coefficients: { x: 1, y: 1 }, relation: "=", rhs: 6 },
    { ...cap, id: "min", coefficients: { x: 1 }, relation: ">=", rhs: 0 },
    { ...cap, id: "max", coefficients: { x: 1 } },
  ] satisfies C.Constraint[]
  for (const limit of [0, 2, 4, 6]) {
    for (const floor of [0, 2, 4, 6]) {
      for (const target of [-4, 0, 4]) {
        const soft = [
          { ...minimum, coefficients: { x: 1 }, rhs: floor, strength: "strong" },
          { ...minimum, id: "upper", coefficients: { x: 1 }, relation: "<=", rhs: limit, strength: "strong" },
          { ...ratio, coefficients: { x: 1, y: -1 }, rhs: target, strength: "medium" },
        ] satisfies C.SoftConstraint[]
        const stays = [
          { variable: "x", target: 5, weight: 4, strength: "medium" },
          { variable: "y", target: 3, weight: 100 },
        ] satisfies C.Preference[]
        const strong = (x: number) => Math.max(0, floor - x) + Math.max(0, x - limit)
        const medium = (x: number) => 2 * Math.abs(2 * x - 6 - target) + 4 * Math.abs(x - 5)
        const weak = (x: number) => 100 * Math.abs(6 - x - 3)
        const [x] = [0, 1, 2, 3, 4, 5, 6].sort((a, b) =>
          strong(a) - strong(b) || medium(a) - medium(b) || weak(a) - weak(b) || a - b,
        )
        assert.deepEqual(Result.getOrThrow(C.solveResult({ required, soft, stays })), { x, y: 6 - x })
      }
    }
  }
})
