import { Effect, Result, Schema as S } from "effect"

// A relation compares the scalar product of the coefficients and the solution to rhs.
export const Constraint = S.Struct({
  id: S.optionalKey(S.NonEmptyString),
  label: S.String,
  coefficients: S.Record(S.String, S.Finite),
  relation: S.Literals(["=", "<=", ">="]),
  rhs: S.Finite,
})
export interface Constraint extends S.Schema.Type<typeof Constraint> {}

/** In descending priority order. Required constraints always take precedence. */
export const Strength = S.Literals(["strong", "medium", "weak"])
export type Strength = typeof Strength.Type

export const Preference = S.Struct({
  variable: S.String,
  target: S.Finite,
  weight: S.Finite.check(S.isGreaterThan(0)),
  /** Defaults to weak. Weights trade off only within a strength. */
  strength: S.optionalKey(Strength),
})
export interface Preference extends S.Schema.Type<typeof Preference> {}

export const SoftConstraint = S.Struct({
  ...Constraint.fields,
  weight: Preference.fields.weight,
  strength: Preference.fields.strength,
})
export interface SoftConstraint extends S.Schema.Type<typeof SoftConstraint> {}
export type Rule = Constraint | SoftConstraint

function uniqueIds(rows: readonly Constraint[]) {
  const ids = new Set<string>()
  for (const { id } of rows) {
    if (id === undefined) continue
    if (ids.has(id)) return "Duplicate constraint ID " + id
    ids.add(id)
  }
  return true
}

// Each new restricted symbol gets a fresh pair of negative ids. Odd
// ids identify zero-valued dummies without a separate lookup table.
export const isDummy = (id: number) => id < 0 && (id & 1) !== 0
export const tolerance = 1e-9
export const pivotLimit = 10_000
export const Problem = S.Struct({
  required: S.Array(Constraint).check(S.makeFilter(uniqueIds)),
  soft: S.optionalKey(S.Array(SoftConstraint)),
  stays: S.Array(Preference),
  /** Maximum pivots per optimization pass, including feasibility checks. */
  maxPivots: S.optionalKey(S.Int.check(S.isBetween({ minimum: 0, maximum: pivotLimit }))),
}).check(S.makeFilter(({ required, soft }) => soft ? uniqueIds([...required, ...soft]) : true))
export interface Problem extends S.Schema.Type<typeof Problem> {}

export const Solution = S.Record(S.String, S.Finite)
export interface Solution extends S.Schema.Type<typeof Solution> {}

export class Conflict extends S.TaggedError<Conflict>()("Conflict", {
  conflicts: S.Array(S.String),
  // Older serialized conflicts only contain the display labels.
  ids: S.optionalKey(S.Array(S.String)),
}) {
  override get message() {
    return "Cannot satisfy " + this.conflicts.join(" · ")
  }
}

// Older callers and serialized failures only supplied a reason.
const unspecified = Effect.succeed("Unspecified" as const)
export class Unstable extends S.TaggedError<Unstable>()("Unstable", {
  code: S.Literals(["NonFinite", "PrecisionLoss", "Unbounded", "PivotLimit", "InvalidInput", "Unspecified"]).pipe(
    S.withDecodingDefaultKey(unspecified),
    S.withConstructorDefault(unspecified),
  ),
  reason: S.String,
}) {
  override get message() {
    return this.reason
  }
}

export const nonFinite = (reason: string) => Result.fail(new Unstable({ code: "NonFinite", reason }))
export const invalid = (reason: string) => Result.fail(new Unstable({ code: "InvalidInput", reason }))
