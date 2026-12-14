import { test } from "node:test"
import assert from "node:assert/strict"
import { Effect, Result, Schema } from "effect"
import {
  add,
  compile,
  Conflict,
  type Constraint,
  EditOutcome,
  Problem,
  Solution,
  solve,
  solveResult,
  suggest,
  tryEdit,
  Unstable,
} from "@manzanita/effect-cassowary"

const layout = {
  required: [
    { label: "span", coefficients: { width: 1, gap: 1 }, relation: "=", rhs: 24 },
    { label: "minimum gap", coefficients: { gap: 1 }, relation: ">=", rhs: 6 },
  ],
  stays: [{ variable: "width", target: 21, weight: 2 }],
} satisfies Problem
const width = (rhs: number): Constraint => ({
  label: "width",
  coefficients: { width: 1 },
  relation: "=",
  rhs,
})
const fit: Solution = { width: 18, gap: 6 }
const overflow: Constraint = {
  label: "overflow",
  coefficients: { x: 0.1 },
  relation: "=",
  rhs: Number.MAX_VALUE,
}

test("solveResult and solve share strict decoding, value types and errors", () => {
  const inputs = [
    [layout, "Success"],
    [{ ...layout, extra: false }, "SchemaError"],
    [{ ...layout, required: [{ ...width(1), extra: 0 }] }, "SchemaError"],
    [{ ...layout, stays: [{ ...layout.stays[0], weight: 0 }] }, "SchemaError"],
    [{ ...layout, required: [...layout.required, width(19)] }, "Conflict"],
    [{ required: [overflow], stays: [] }, "Unstable"],
  ] as const
  for (const [input, expected] of inputs) {
    for (const result of [solveResult(input), Effect.runSync(Effect.result(solve(input)))]) {
      assert.equal(Result.isFailure(result) ? result.failure._tag : "Success", expected)
      if (Result.isSuccess(result)) {
        assert.ok(Schema.is(Solution)(result.success))
        assert.deepEqual(result.success, fit)
      } else if (result.failure instanceof Conflict) {
        assert.deepEqual(result.failure.conflicts, ["span", "minimum gap", "width"])
      } else if (result.failure instanceof Unstable) {
        assert.equal(result.failure.code, "NonFinite")
      }
    }
  }
  assert.ok(Schema.is(Problem)(layout))
  assert.ok(!Schema.is(Solution)({ width: Infinity }))
})

test("solve defers decoding and runs again on each execution", () => {
  let reads = 0
  const input = {
    ...layout,
    get stays() {
      reads++
      return layout.stays
    },
  }
  const program = solve(input)
  assert.equal(reads, 0)
  assert.deepEqual(Effect.runSync(program), fit)
  const once = reads
  assert.ok(once > 0)
  assert.deepEqual(Effect.runSync(program), fit)
  assert.equal(reads, 2 * once)
})

test("methods, data-first calls and pipelines branch from the same snapshot", () => {
  const base = Result.getOrThrow(compile(layout.required))
  const rule = width(16)
  const direct = Result.gen(function* () {
    const fixed = yield* add(base, rule)
    return yield* suggest(fixed, layout.stays)
  })
  const piped = base.pipe(add(rule), Result.flatMap(suggest(layout.stays)))
  const composed: Result.Result<Solution, Conflict | Unstable> = Result.succeed(layout.required).pipe(
    Result.flatMap(compile),
    Result.flatMap(add(rule)),
    Result.flatMap(suggest(layout.stays)),
  )
  const methods = Result.gen(function* () {
    const fixed = yield* base.add(rule)
    return yield* fixed.suggest(layout.stays)
  })
  for (const result of [direct, piped, composed, methods]) {
    assert.deepEqual(Result.getOrThrow(result), { width: 16, gap: 8 })
  }
  assert.deepEqual(Result.getOrThrow(base.pipe(suggest(layout.stays))), fit)
  const conflict = compile(layout.required).pipe(
    Result.flatMap(add(width(19))),
    Result.flatMap(suggest(layout.stays)),
  )
  assert.ok(Result.isFailure(conflict) && conflict.failure instanceof Conflict)
})

test("tryEdit returns the same system on rejection and a new one on retry", () => {
  const base = Result.getOrThrow(compile(layout.required))
  const rejected = Result.getOrThrow(tryEdit(base, width(19), layout.stays))
  assert.equal(rejected._tag, "Rejected")
  assert.equal(rejected.system, base)
  assert.deepEqual(rejected.conflicts, ["span", "minimum gap", "width"])
  const accepted = Result.getOrThrow(rejected.system.pipe(tryEdit(width(16), layout.stays)))
  assert.equal(accepted._tag, "Accepted")
  assert.notEqual(accepted.system, base)
  assert.deepEqual(accepted.values, { width: 16, gap: 8 })
  assert.deepEqual(Result.getOrThrow(accepted.system.suggest([])), accepted.values)
  assert.deepEqual(Result.getOrThrow(base.suggest(layout.stays)), fit)
  const describe = EditOutcome.$match({
    Accepted: ({ values }) => values.width,
    Rejected: ({ conflicts }) => conflicts.join(", "),
  })
  assert.equal(describe(accepted), 16)
  assert.equal(describe(rejected), "span, minimum gap, width")
})

test("numeric failures during insertion and suggestion stay in the error channel", () => {
  const base = Result.getOrThrow(compile(layout.required))
  const precision: Constraint = {
    label: "large",
    coefficients: { x: 11 },
    relation: "=",
    rhs: 1e11,
  }
  for (const [rule, code] of [
    [overflow, "NonFinite"],
    [precision, "PrecisionLoss"],
  ] as const) {
    const result: Result.Result<EditOutcome, Unstable> = tryEdit(base, rule, layout.stays)
    assert.ok(Result.isFailure(result))
    assert.equal(result.failure._tag, "Unstable")
    assert.equal(result.failure.code, code)
    assert.deepEqual(Result.getOrThrow(base.suggest(layout.stays)), fit)
  }
})

test("pivot budgets distinguish limits from infeasibility in both phases", () => {
  const floor: Constraint = { ...width(0), relation: ">=" }
  const required = [floor]
  const stays = layout.stays
  const stricter = { ...floor, rhs: 4 }
  const base = Result.getOrThrow(compile(required, { maxPivots: 0 }))
  assert.deepEqual(Result.getOrThrow(base.suggest([])), { width: 0 })
  for (const result of [
    base.add(stricter),
    base.suggest(stays),
    tryEdit(base, stricter, stays),
    // A conflict is known, but reducing it would require another pivot.
    compile([width(1), width(2), floor, stricter], { maxPivots: 0 }),
    solveResult({ required, stays, maxPivots: 0 }),
    solveResult({ required: [floor, stricter], stays: [], maxPivots: 0 }),
  ]) {
    assert.ok(result._tag === "Failure" && result.failure instanceof Unstable)
    assert.equal(result.failure.code, "PivotLimit")
  }
  // Reaching the budget exactly is allowed, and each pass gets its own budget.
  assert.deepEqual(
    Result.getOrThrow(solveResult({ required: [floor, stricter], stays, maxPivots: 1 })),
    { width: 21 },
  )
  for (const maxPivots of [-1, 1.5, Infinity, 10_001]) {
    const invalid = solveResult({ ...layout, maxPivots })
    assert.ok(Result.isFailure(invalid) && invalid.failure._tag === "SchemaError")
    const invalidBudget = compile(required, { maxPivots })
    assert.ok(Result.isFailure(invalidBudget) && invalidBudget.failure._tag === "SchemaError")
  }
})

test("an improving objective with no usable leaving row reports Unbounded", () => {
  // The slack changes width by 1e-9, at the pivot tolerance. Its doubled
  // objective coefficient still exceeds the threshold for entering.
  const result = solveResult({
    required: [{ ...width(0), coefficients: { width: 1e9 }, relation: ">=" }],
    stays: layout.stays,
  })
  assert.ok(Result.isFailure(result) && result.failure instanceof Unstable)
  assert.equal(result.failure.code, "Unbounded")
})

test("reason-only errors from v0.1 callers still construct and decode", () => {
  const reason = "legacy failure"
  for (const error of [
    new Unstable({ reason }),
    Schema.decodeUnknownSync(Unstable)({ _tag: "Unstable", reason }),
  ]) {
    assert.equal(error.code, "Unspecified")
    assert.equal(error.message, reason)
    assert.equal(error._tag, "Unstable")
  }
})
