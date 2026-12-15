import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect, Result, Schema } from "effect"
import * as C from "@manzanita/effect-cassowary"

const floor = (id: string, rhs: number) => ({
  id,
  label: "width",
  coefficients: { x: 1 },
  relation: ">=" as const,
  rhs,
})
const stays = [{ variable: "x", target: 0, weight: 1 }]
const x = (s: C.System) => Result.getOrThrow(s.suggest(stays)).x

test("named edits keep their parent snapshots and own all input rows", () => {
  const row = floor("min", 2)
  const rows = [row]
  const base = Result.getOrThrow(C.compile(rows))
  const extra = floor("extra", 3)
  const child = Result.getOrThrow(base.add(extra))
  const replacement = floor("ignored", 1)
  const moved = Result.getOrThrow(
    child.pipe(C.remove("extra"), Result.flatMap(C.replace("min", replacement))),
  )
  const pin = Result.getOrThrow(C.pin(moved, "x", 5))
  rows.length = 0
  row.rhs = 100
  extra.coefficients.x = 0
  replacement.coefficients.x = 2
  const released = Result.getOrThrow(pin.pipe(C.release("x")))
  assert.deepEqual([base, child, moved, pin, released].map(x), [2, 3, 1, 5, 1])
  assert.equal(x(Result.getOrThrow(C.remove(child, "extra"))), 2)
  assert.equal(x(Result.getOrThrow(C.replace(base, "min", floor("other", 6)))), 6)
  assert.equal(x(Result.getOrThrow(C.release(pin, "x"))), 1)
  assert.equal(x(Result.getOrThrow(base.pipe(C.pin("x", 7)))), 7)
  assert.equal(x(Result.getOrThrow(moved.remove("min"))), 0)
})

test("conflicts and rejected edits retain IDs, even with duplicate labels", () => {
  const min = floor("lower", 5)
  const max: C.Constraint = { ...floor("upper", 3), relation: "<=" }
  const base = Result.getOrThrow(C.compile([floor("redundant", 1), min]))
  for (const [result, ids] of [
    [C.compile([min, max]), ["lower", "upper"]],
    [C.solveResult({ required: [min, max], stays }), ["lower", "upper"]],
    [base.add(max), ["lower", "upper"]],
    [base.replace("redundant", max), ["redundant", "lower"]],
  ] as const) {
    assert.ok(result._tag === "Failure" && result.failure instanceof C.Conflict)
    assert.deepEqual(result.failure.conflicts, ["width", "width"])
    assert.deepEqual(result.failure.ids, ids)
  }
  const retry = Result.getOrThrow(base.pipe(C.tryEdit(max, stays)))
  assert.equal(retry._tag, "Rejected")
  assert.equal(retry.system, base)
  assert.deepEqual(retry.ids, ["lower", "upper"])
  assert.equal(x(base), 5)
  const pin = Result.getOrThrow(base.pin("x", 6))
  const conflict = pin.add({ ...max, rhs: 5 })
  assert.ok(Result.isFailure(conflict) && conflict.failure instanceof C.Conflict)
  assert.deepEqual(conflict.failure.ids, ["pin:x", "upper"])
  const legacy = Schema.decodeUnknownSync(C.Conflict)({ _tag: "Conflict", conflicts: ["a"] })
  assert.equal(legacy.message, "Cannot satisfy a")
})

test("malformed inputs and unknown IDs cannot change an existing system", () => {
  const row = floor("min", 2)
  const base = Result.getOrThrow(C.compile([row]))
  const pin = Result.getOrThrow(base.pin("x", 3))
  for (const result of [
    C.compile([row, row]),
    C.compile([floor("", 2)]),
    base.add(row),
    base.remove("width"),
    base.replace("unknown", row),
    base.release("x"),
    pin.pin("x", 4),
    base.pin("x", NaN),
    base.suggest([{ ...stays[0], weight: 0 }]),
  ]) {
    assert.ok(result._tag === "Failure" && result.failure instanceof C.Unstable)
    assert.equal(result.failure.code, "InvalidInput")
  }
  assert.equal(x(pin), 3)
  const duplicate = { required: [row, row], stays }
  for (const result of [C.solveResult(duplicate), Effect.runSync(Effect.result(C.solve(duplicate)))]) {
    assert.ok(Result.isFailure(result) && result.failure._tag === "SchemaError")
  }
})

test("named changes respect the original pivot budget", () => {
  const base = Result.getOrThrow(C.compile([floor("a", 0), floor("b", 0)], { maxPivots: 0 }))
  const pinned = Result.getOrThrow(base.pin("x", 0))
  const higher = [{ ...stays[0], target: 8 }]
  for (const result of [
    base.replace("b", floor("b", 4)),
    base.remove("a").pipe(Result.flatMap(C.suggest(higher))),
    pinned.release("x").pipe(Result.flatMap(C.suggest(higher))),
  ]) {
    assert.ok(result._tag === "Failure" && result.failure instanceof C.Unstable)
    assert.equal(result.failure.code, "PivotLimit")
  }
  assert.equal(x(base), 0)
})

test("discarding runs of redundant rules preserves the ordered irreducible conflict", () => {
  const padding = Array.from({ length: 75 }, (_, i) => ({
    ...floor("padding" + i, 0), coefficients: { ["v" + i]: 1 },
  }))
  const result = C.compile([
    floor("earlier", 7), ...padding.slice(0, 19), floor("later", 6), ...padding.slice(19),
    { ...floor("cap", 5), relation: "<=" },
  ])
  assert.ok(Result.isFailure(result) && result.failure instanceof C.Conflict)
  assert.deepEqual(result.failure.ids, ["later", "cap"])
  assert.deepEqual(result.failure.conflicts, ["width", "width"])
})

test("an inconclusive block deletion falls back to individual conflict probes", () => {
  // Removing both equalities together needs a pivot to satisfy the second
  // floor. Removing either one separately is feasible without any pivots.
  const result = C.compile([
    { ...floor("padding", 0), coefficients: { y: 1 } },
    { ...floor("first", 6), relation: "=" },
    { ...floor("second", 7), relation: "=" },
    floor("minimum", 0), floor("stricter", 4),
  ], { maxPivots: 0 })
  assert.ok(Result.isFailure(result) && result.failure instanceof C.Conflict)
  assert.deepEqual(result.failure.ids, ["first", "second"])
})
