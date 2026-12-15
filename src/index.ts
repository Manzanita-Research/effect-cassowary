import { Data, Effect, Function, Option, Pipeable, Result, Schema } from "effect"
import { createSession, type EditOptions, type EditSession, type Snapshot } from "./edit.js"
import {
  Conflict,
  Constraint,
  invalid,
  pivotLimit,
  type Preference,
  Problem,
  type Rule,
  SoftConstraint,
  type Solution,
  Unstable,
} from "./model.js"
import { checkSolution } from "./solution.js"
import { build, constrain, copy, optimize, orderedSoft, type State, unconstrain } from "./tableau.js"

export { beginEdit, EditOptions, type EditSession, endEdit, suggestValues } from "./edit.js"
export {
  Conflict, Constraint, Preference, Problem, type Rule, SoftConstraint, Solution, Strength, Unstable,
} from "./model.js"

type Change<T = System> = Result.Result<T, Conflict | Unstable>
type Revision = <T extends System | EditSession>(self: T) => Change<T extends System ? System : EditSession>
export interface System extends Pipeable.Pipeable {
  readonly add: (constraint: Rule) => Change
  readonly remove: (id: string) => Change
  readonly replace: (id: string, constraint: Rule) => Change
  readonly pin: (variable: string, value: number) => Change
  readonly release: (variable: string) => Change
  readonly suggest: (stays: readonly Preference[]) => Result.Result<Solution, Unstable>
  readonly beginEdit: (options: EditOptions) => Result.Result<EditSession, Unstable>
}

// Grow runs of dispensable rules. If removing a whole run still leaves
// a conflict, deleting any prefix of it would also leave a conflict.
// Split inconclusive probes until a single rule can be decided.
function conflict(required: readonly Constraint[], maxPivots: number) {
  return Result.gen(function* () {
    let subset = required
    for (let i = 0, count = 1; i < subset.length;) {
      const size = Math.min(count, subset.length - i)
      const without = subset.toSpliced(i, size)
      const reduced = build(without, maxPivots)
      if (Result.isSuccess(reduced) && Option.isNone(reduced.success)) {
        subset = without
        count = size * 2
      } else if (size > 1) {
        count = Math.floor(size / 2)
      } else {
        if (Result.isFailure(reduced)) return yield* Result.fail(reduced.failure)
        i++
        count = 1
      }
    }
    return yield* Result.fail(
      new Conflict({
        conflicts: subset.map((c) => c.label),
        ids: subset.map((c) => c.id ?? c.label),
      }),
    )
  })
}

const validRequired = Schema.is(Constraint)
const validRules = Schema.is(Problem.fields.required)
const validSoft = Schema.is(SoftConstraint)
const isSoft = (rule: Rule): rule is SoftConstraint => "weight" in rule
// A malformed soft rule must never fall back to a required constraint.
const validPenalty = (rule: Rule) => (isSoft(rule) || "strength" in rule) ? validSoft(rule) : true
const validRule = (rule: Rule) => validRequired(rule) && validPenalty(rule)
const validStays = Schema.is(Problem.fields.stays)

// A consistent free-variable order also makes solutions without stays
// independent of the order in which coefficient keys were inserted.
function own(c: Rule): Rule {
  const keys = Object.keys(c.coefficients)
  if (keys.length === 1) return { ...c, coefficients: { [keys[0]]: c.coefficients[keys[0]] } }
  return { ...c, coefficients: Object.fromEntries(keys.sort().reverse().map((k) => [k, c.coefficients[k]])) }
}

function snapshot(state: State, rules: readonly Rule[], trackingStays: readonly Preference[] = []): Snapshot {
  const lookup = (id: string) => typeof id === "string" ? rules.findIndex((c) => c.id === id) : -1
  const soft = orderedSoft(rules)
  const revise: Snapshot["revise"] = (id, ...change) => {
    const [input] = change
    if (change.length && !validRule(change[0])) return invalid("Invalid constraint")
    const index = lookup(id)
    if (index < 0) return invalid("Unknown constraint ID " + id)
    const old = rules[index]
    const replacement = input === undefined ? undefined : { ...own(input), id }
    const updated = replacement ? rules.with(index, replacement) : rules.toSpliced(index, 1)
    // Soft rules enter the objective on suggest. A soft-only revision
    // leaves the entire required basis available to both snapshots.
    if (isSoft(old) && (!replacement || isSoft(replacement)))
      return Result.succeed({ source: snapshot(state, updated, trackingStays), replacement })
    return Result.gen(function* () {
      const next = copy(state)
      if (!isSoft(old)) yield* unconstrain(next, old)
      if (replacement && !isSoft(replacement) && !(yield* constrain(next, replacement)))
        return yield* conflict(updated.filter((r) => !isSoft(r)), state.maxPivots)
      return { source: snapshot(next, updated, trackingStays), replacement }
    })
  }
  const system: System = {
    pipe: Pipeable.Prototype.pipe,
    add(input) {
      if (!validRule(input)) return invalid("Invalid constraint")
      if (input.id !== undefined && lookup(input.id) >= 0) return invalid("Duplicate constraint ID " + input.id)
      const c = own(input)
      return Result.gen(function* () {
        const updated = [...rules, c]
        if (isSoft(c)) return snapshot(state, updated, trackingStays).system
        const next = copy(state)
        if (!(yield* constrain(next, c)))
          return yield* conflict(updated.filter((r) => !isSoft(r)), state.maxPivots)
        return snapshot(next, updated, trackingStays).system
      })
    },
    remove(id) {
      return Result.map(revise(id), ({ source }) => source.system)
    },
    replace(id, input) {
      return Result.map(revise(id, input), ({ source }) => source.system)
    },
    pin(variable, value) {
      return system.add({
        id: "pin:" + variable,
        label: variable + " pinned at " + value,
        coefficients: { [variable]: 1 },
        relation: "=",
        rhs: value,
      })
    },
    release(variable) {
      return system.remove("pin:" + variable)
    },
    beginEdit(options) {
      return createSession(state, rules, options, trackingStays, source)
    },
    suggest(stays) {
      if (!validStays(stays)) return invalid("Invalid preferences")
      return Result.gen(function* () {
        const values = yield* optimize(copy(state), stays, soft)
        return yield* checkSolution(values, rules)
      })
    },
  }
  const source: Snapshot = {
    system, revise,
    release: (next) => next.length || trackingStays.length ? snapshot(state, rules, next).system : system,
  }
  return source
}

function compileAtBudget(rules: readonly Rule[], maxPivots: number): Change {
  return Result.gen(function* () {
    const required = rules.filter((r) => !isSoft(r))
    const state = yield* build(required, maxPivots)
    if (Option.isNone(state)) return yield* conflict(required, maxPivots)
    return snapshot(state.value, rules).system
  })
}

const decodeBudget = Schema.decodeUnknownResult(Problem.fields.maxPivots)

/** Build a reusable snapshot from trusted constraints. Each optimization pass has its own pivot budget. */
export function compile(
  input: readonly Rule[],
  options: Pick<Problem, "maxPivots">,
): Result.Result<System, Conflict | Unstable | Schema.SchemaError>
// Keep the unary overload last so Result.flatMap(compile) infers only solver errors.
export function compile(input: readonly Rule[]): Result.Result<System, Conflict | Unstable>
export function compile(input: readonly Rule[], options?: Pick<Problem, "maxPivots">) {
  if (!validRules(input) || !input.every(validPenalty))
    return invalid("Invalid constraint or duplicate ID")
  const rules = input.map(own)
  if (options?.maxPivots === undefined) return compileAtBudget(rules, pivotLimit)
  return Result.flatMap(decodeBudget(options.maxPivots), (budget) => compileAtBudget(rules, budget))
}

/** Add a required or soft constraint, leaving the original system unchanged. */
export const add: {
  (constraint: Rule): (self: System) => Result.Result<System, Conflict | Unstable>
  (self: System, constraint: Rule): Result.Result<System, Conflict | Unstable>
} = Function.dual(2, (self: System, constraint: Rule) => self.add(constraint))

/** Remove the named rule from a new snapshot. */
export const remove: {
  (id: string): Revision
  (self: EditSession, id: string): Change<EditSession>
  (self: System, id: string): Change
} = Function.dual(2, (self: System | EditSession, id: string) => self.remove(id))

/** Replace a rule in place in the ordering, keeping the original ID. */
export const replace: {
  (id: string, constraint: Rule): Revision
  (self: EditSession, id: string, constraint: Rule): Change<EditSession>
  (self: System, id: string, constraint: Rule): Change
} = Function.dual(3, (self: System | EditSession, id: string, constraint: Rule) => self.replace(id, constraint))

/** Add a required equality with ID `pin:<variable>`. */
export const pin: {
  (variable: string, value: number): (self: System) => Change
  (self: System, variable: string, value: number): Change
} = Function.dual(3, (self: System, variable: string, value: number) => self.pin(variable, value))

/** Remove the required equality with ID `pin:<variable>`. */
export const release: {
  (variable: string): (self: System) => Change
  (self: System, variable: string): Change
} = Function.dual(2, (self: System, variable: string) => self.release(variable))

/** Minimize weighted deviations in strong, medium, then weak order. */
export const suggest: {
  (stays: readonly Preference[]): (self: System) => Result.Result<Solution, Unstable>
  (self: System, stays: readonly Preference[]): Result.Result<Solution, Unstable>
} = Function.dual(2, (self: System, stays: readonly Preference[]) => self.suggest(stays))

export type EditOutcome = Data.TaggedEnum<{
  Accepted: { system: System; values: Solution }
  Rejected: { system: System; conflicts: readonly string[]; ids?: readonly string[] }
}>
export const EditOutcome = Data.taggedEnum<EditOutcome>()

/** A conflicting edit returns the original snapshot. Numeric failures remain failures. */
export const tryEdit: {
  (
    constraint: Rule,
    stays: readonly Preference[],
  ): (self: System) => Result.Result<EditOutcome, Unstable>
  (
    self: System,
    constraint: Rule,
    stays: readonly Preference[],
  ): Result.Result<EditOutcome, Unstable>
} = Function.dual(3, (self: System, constraint: Rule, stays: readonly Preference[]) =>
  Result.gen(function* () {
    const system = yield* self.add(constraint)
    const values = yield* system.suggest(stays)
    return EditOutcome.Accepted({ system, values })
  }).pipe(
    Result.orElse((error): Result.Result<EditOutcome, Unstable> =>
      error._tag === "Conflict"
        ? Result.succeed(EditOutcome.Rejected({
            system: self, conflicts: error.conflicts, ids: error.ids ?? error.conflicts,
          }))
        : Result.fail(error),
    ),
  ),
)

const decode = Schema.decodeUnknownResult(Problem, { onExcessProperty: "error" })

/** Validate and solve synchronously. */
export function solveResult(input: unknown) {
  return Result.gen(function* () {
    const problem = yield* decode(input)
    const rules = [...problem.required, ...(problem.soft ?? [])].map(own)
    const system = yield* compileAtBudget(rules, problem.maxPivots ?? pivotLimit)
    return yield* system.suggest(problem.stays)
  })
}

/** Validate and solve when the Effect runs. */
export const solve = Effect.fn("Cassowary.solve")(function* (input: unknown) {
  return yield* Effect.fromResult(solveResult(input))
})
