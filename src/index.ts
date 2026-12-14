import { Data, Effect, Function, Option, Pipeable, Result, Schema } from "effect"
import {
  Conflict,
  type Constraint,
  pivotLimit,
  type Preference,
  Problem,
  type Solution,
  Unstable,
} from "./model.js"
import { build, constrain, copy, optimize, type State } from "./tableau.js"

export { Conflict, Constraint, Preference, Problem, Solution, Unstable } from "./model.js"

export interface System extends Pipeable.Pipeable {
  readonly add: (constraint: Constraint) => Result.Result<System, Conflict | Unstable>
  readonly suggest: (stays: readonly Preference[]) => Result.Result<Solution, Unstable>
}

// Delete one row at a time, even if the same object occurs more than once.
function conflict(required: readonly Constraint[], maxPivots: number) {
  return Result.gen(function* () {
    let subset = required
    for (let i = 0; i < subset.length;) {
      const without = subset.filter((_, index) => index !== i)
      const reduced = yield* build(without, maxPivots)
      if (Option.isNone(reduced)) subset = without
      else i++
    }
    return yield* Result.fail(new Conflict({ conflicts: subset.map((c) => c.label) }))
  })
}

function snapshot(state: State, required: readonly Constraint[]): System {
  return {
    pipe: Pipeable.Prototype.pipe,
    add(c) {
      return Result.gen(function* () {
        const next = copy(state)
        const rules = [...required, c]
        if (!(yield* constrain(next, c))) return yield* conflict(rules, state.maxPivots)
        return snapshot(next, rules)
      })
    },
    suggest(stays) {
      return Result.gen(function* () {
        const values = yield* optimize(copy(state), stays)
        for (const { coefficients, rhs, relation } of required) {
          const lhs = Object.entries(coefficients).reduce((v, [k, n]) => v + n * values[k], 0)
          const delta = lhs - rhs
          if (!Number.isFinite(delta))
            return yield* Result.fail(new Unstable({ code: "NonFinite", reason: "Non-finite residual" }))
          if ((relation !== "<=" && delta < -1e-7) || (relation !== ">=" && delta > 1e-7))
            return yield* Result.fail(
              new Unstable({ code: "PrecisionLoss", reason: "Required constraint lost precision" }),
            )
        }
        return values
      })
    },
  }
}

function compileAtBudget(required: readonly Constraint[], maxPivots: number) {
  return Result.gen(function* () {
    const state = yield* build(required, maxPivots)
    if (Option.isNone(state)) return yield* conflict(required, maxPivots)
    return snapshot(state.value, required)
  })
}

const decodeBudget = Schema.decodeUnknownResult(Problem.fields.maxPivots)

/** Build a reusable snapshot from trusted constraints. Each optimization pass has its own pivot budget. */
export function compile(
  required: readonly Constraint[],
  options: Pick<Problem, "maxPivots">,
): Result.Result<System, Conflict | Unstable | Schema.SchemaError>
// Keep the unary overload last so Result.flatMap(compile) infers only solver errors.
export function compile(required: readonly Constraint[]): Result.Result<System, Conflict | Unstable>
export function compile(required: readonly Constraint[], options?: Pick<Problem, "maxPivots">) {
  if (options?.maxPivots === undefined) return compileAtBudget(required, pivotLimit)
  return Result.flatMap(decodeBudget(options.maxPivots), (budget) => compileAtBudget(required, budget))
}

/** Add a hard constraint, leaving the original system unchanged. */
export const add: {
  (constraint: Constraint): (self: System) => Result.Result<System, Conflict | Unstable>
  (self: System, constraint: Constraint): Result.Result<System, Conflict | Unstable>
} = Function.dual(2, (self: System, constraint: Constraint) => self.add(constraint))

/** Minimize weighted deviations from a fresh set of targets. */
export const suggest: {
  (stays: readonly Preference[]): (self: System) => Result.Result<Solution, Unstable>
  (self: System, stays: readonly Preference[]): Result.Result<Solution, Unstable>
} = Function.dual(2, (self: System, stays: readonly Preference[]) => self.suggest(stays))

export type EditOutcome = Data.TaggedEnum<{
  Accepted: { system: System; values: Solution }
  Rejected: { system: System; conflicts: readonly string[] }
}>
export const EditOutcome = Data.taggedEnum<EditOutcome>()

/** A conflicting edit returns the original snapshot. Numeric failures remain failures. */
export const tryEdit: {
  (
    constraint: Constraint,
    stays: readonly Preference[],
  ): (self: System) => Result.Result<EditOutcome, Unstable>
  (
    self: System,
    constraint: Constraint,
    stays: readonly Preference[],
  ): Result.Result<EditOutcome, Unstable>
} = Function.dual(3, (self: System, constraint: Constraint, stays: readonly Preference[]) =>
  Result.gen(function* () {
    const system = yield* self.add(constraint)
    const values = yield* system.suggest(stays)
    return EditOutcome.Accepted({ system, values })
  }).pipe(
    Result.orElse((error): Result.Result<EditOutcome, Unstable> =>
      error._tag === "Conflict"
        ? Result.succeed(EditOutcome.Rejected({ system: self, conflicts: error.conflicts }))
        : Result.fail(error),
    ),
  ),
)

const decode = Schema.decodeUnknownResult(Problem, { onExcessProperty: "error" })

/** Validate and solve synchronously. */
export function solveResult(input: unknown) {
  return Result.gen(function* () {
    const problem = yield* decode(input)
    const system = yield* compileAtBudget(problem.required, problem.maxPivots ?? pivotLimit)
    return yield* system.suggest(problem.stays)
  })
}

/** Validate and solve when the Effect runs. */
export const solve = Effect.fn("Cassowary.solve")(function* (input: unknown) {
  return yield* Effect.fromResult(solveResult(input))
})
