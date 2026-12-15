import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect, Result, Schema } from "effect"
import { compile, solve, solveResult, Strength, type Preference } from "@manzanita/effect-cassowary"

const stay = (variable: string, target: number, strength: Strength, weight = 1): Preference =>
  ({ variable, target, strength, weight })

test("101 weak stays beat weight 100 only at the same strength", () => {
  const zeros = Array.from({ length: 101 }, () => stay("x", 0, "weak"))
  const fit = (drag: Preference, count = 101) =>
    Result.getOrThrow(solveResult({ required: [], stays: [drag, ...zeros.slice(0, count)] })).x
  const legacy = { variable: "x", target: 100, weight: 100 }
  assert.equal(fit(stay("x", 100, "strong", 100)), 100)
  assert.equal(fit(stay("x", 100, "weak", 100)), 0)
  assert.equal(fit(legacy), 0)
  assert.equal(fit(legacy, 99), 100)
})

test("required bounds win even when a tiny strong weight outranks a huge weak one", () => {
  const stays = [stay("x", 0, "weak", 1e150), stay("x", 100, "strong", 1e-200)]
  const required = [{ label: "cap", coefficients: { x: 1 }, relation: "<=", rhs: 60 }]
  assert.deepEqual(Effect.runSync(solve({ required, stays })), { x: 60 })
})

test("medium, weak and finally name order resolve ties on the same snapshot", () => {
  const base = Result.getOrThrow(compile([
    { label: "span", coefficients: { x: 1, y: 1 }, relation: "=", rhs: 10 },
  ]))
  // Strong ties on [0, 10], medium on [4, 8].
  const strong = [stay("x", 0, "strong"), stay("y", 0, "strong")]
  const medium = [stay("x", 4, "medium", 1e-12), stay("x", 8, "medium", 1e-12)]
  for (const [weak, x] of [
    [[stay("x", 20, "weak", 1e12)], 8],
    [[stay("x", 6, "weak")], 6],
    [[stay("x", 5, "weak"), stay("x", 7, "weak")], 5],
    [[], 4],
  ] as const) {
    const stays = [...strong, ...medium, ...weak]
    for (const order of [stays, stays.toReversed()]) {
      assert.deepEqual(Result.getOrThrow(base.suggest(order)), { x, y: 10 - x })
    }
  }
})

test("strengths share one pivot budget", () => {
  const required = ["x", "y"].map((name) =>
    ({ label: name, coefficients: { [name]: 1 }, relation: ">=", rhs: 0 }))
  const stays = [stay("x", 1, "strong"), stay("y", 2, "medium")]
  const limited = solveResult({ required, stays, maxPivots: 1 })
  assert.ok(Result.isFailure(limited) && limited.failure._tag === "Unstable")
  assert.equal(limited.failure.code, "PivotLimit")
  assert.deepEqual(Result.getOrThrow(solveResult({ required, stays, maxPivots: 2 })), { x: 1, y: 2 })
})

test("strength is a public schema and required is never a preference strength", () => {
  assert.equal(Schema.decodeUnknownSync(Strength)("medium"), "medium")
  const stays = [{ variable: "x", target: 1, weight: 1, strength: "required" }] as const
  const decoded = solveResult({ required: [], stays })
  assert.ok(Result.isFailure(decoded) && decoded.failure._tag === "SchemaError")
  // @ts-expect-error exercise the runtime guard for untyped snapshot callers
  const suggested = Result.getOrThrow(compile([])).suggest(stays)
  assert.ok(Result.isFailure(suggested) && suggested.failure.code === "InvalidInput")
})
