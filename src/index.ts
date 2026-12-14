import { Effect, Result, Schema as S } from "effect"

// A relation compares the scalar product of the coefficients and the solution to rhs.
export const Constraint = S.Struct({
  label: S.String,
  coefficients: S.Record(S.String, S.Finite),
  relation: S.Literals(["=", "<=", ">="]),
  rhs: S.Finite,
})
export interface Constraint extends S.Schema.Type<typeof Constraint> {}
export const Preference = S.Struct({
  variable: S.String,
  target: S.Finite,
  weight: S.Finite.check(S.isGreaterThan(0)),
})
export interface Preference extends S.Schema.Type<typeof Preference> {}
export const Problem = S.Struct({ required: S.Array(Constraint), stays: S.Array(Preference) })
export class Conflict extends S.TaggedError<Conflict>()("Conflict", { conflicts: S.Array(S.String) }) {
  override get message() {
    return "Cannot satisfy " + this.conflicts.join(" · ")
  }
}
export class Unstable extends S.TaggedError<Unstable>()("Unstable", { reason: S.String }) {
  override get message() {
    return this.reason
  }
}
const tolerance = 1e-9
// Only a solve owns mutable rows. Zero and positive ids denote unconstrained
// external variables. Negative ids denote non-negative slacks or errors.
type Row = { value: number; terms: Map<number, number> }
function term(row: Row, id: number, coefficient: number) {
  const value = (row.terms.get(id) ?? 0) + coefficient
  if (Math.abs(value) < tolerance) row.terms.delete(id)
  else row.terms.set(id, value)
}
function add(row: Row, source: Row, scale: number) {
  row.value += source.value * scale
  for (const [id, n] of source.terms) term(row, id, n * scale)
}
function substitute(row: Row, key: number, basic: Row) {
  const n = row.terms.get(key)
  if (n === undefined) return
  row.terms.delete(key)
  add(row, basic, n)
}
function isolate(row: Row, key: number) {
  const k = -1 / (row.terms.get(key) ?? 0)
  row.terms.delete(key)
  row.value *= k
  for (const [id, n] of row.terms) row.terms.set(id, k * n)
}
type State = { ids: Map<string, number>; basis: Map<number, Row>; last: number }
const empty = (): State => ({ ids: new Map(), basis: new Map(), last: 0 })
function variable(state: State, name: string) {
  const id = state.ids.get(name) ?? state.ids.size
  state.ids.set(name, id)
  return id
}
// Store the solved form in every row so adding another relation only needs
// one substitution pass. A fresh objective can reuse this feasible basis.
function insert(state: State, row: Row, key: number, objective?: Row) {
  isolate(row, key)
  for (const basic of state.basis.values()) substitute(basic, key, row)
  if (objective) substitute(objective, key, row)
  state.basis.set(key, row)
}
function constrain(state: State, c: Constraint) {
  // Form 0 = lhs - rhs (+ slack for <=, - slack for >=).
  const row: Row = { value: -c.rhs, terms: new Map() }
  for (const [name, n] of Object.entries(c.coefficients)) {
    const id = variable(state, name),
      basic = state.basis.get(id)
    if (basic) add(row, basic, n)
    else term(row, id, n)
  }
  if (c.relation !== "=") term(row, --state.last, c.relation === "<=" ? 1 : -1)
  for (const id of row.terms.keys())
    if (id >= 0) {
      insert(state, row, id)
      return true
    }
  if (Math.abs(row.value) < tolerance) row.value = 0
  const slack = row.terms.get(state.last)
  if (c.relation !== "=" && slack !== undefined && slack * row.value <= 0) {
    insert(state, row, state.last)
    return true
  }
  if (!row.terms.size) return row.value === 0
  // Phase I. A restricted pivot can drive *other* slacks below zero.
  // Introduce a temporary basic and minimize it with the usual ratio test.
  const artificial = --state.last
  term(row, artificial, row.value >= 0 ? -1 : 1)
  insert(state, row, artificial)
  const objective = { value: row.value, terms: new Map(row.terms) }
  const feasible = minimize(state, objective)
  if (Result.isFailure(feasible)) return feasible.failure
  if (!Number.isFinite(objective.value)) return new Unstable({ reason: "Non-finite Phase I objective" })
  if (Math.abs(objective.value) > tolerance) return false
  const redundant = state.basis.get(artificial)
  state.basis.delete(artificial)
  if (redundant) {
    const next = redundant.terms.keys().next()
    if (!next.done) {
      redundant.value = 0
      insert(state, redundant, next.value)
    }
  }
  for (const basic of state.basis.values()) basic.terms.delete(artificial)
  return true
}
function build(cs: readonly Constraint[]) {
  const state = empty()
  for (const c of cs) {
    const inserted = constrain(state, c)
    if (inserted !== true) return inserted || undefined
  }
  return state
}
function optimize(state: State, stays: readonly Preference[]) {
  const cost: Row = { value: 0, terms: new Map() }
  for (const p of stays) {
    const id = variable(state, p.variable)
    const row: Row = { value: -p.target, terms: new Map([[id, 1]]) }
    const basic = state.basis.get(id)
    if (basic) substitute(row, id, basic)
    const above = --state.last,
      below = --state.last
    term(row, above, -1)
    term(row, below, 1)
    term(cost, above, p.weight)
    term(cost, below, p.weight)
    // A free external first. Otherwise start at its current residual.
    insert(state, row, basic ? (row.value < 0 ? below : above) : id, cost)
  }
  return minimize(state, cost)
}
function minimize(state: State, cost: Row) {
  // Bland's ordering on restricted ids prevents zero-step pivot cycles.
  for (let left = 10000; left > 0; left--) {
    let entering = 0
    for (const [id, n] of cost.terms) if (n < -tolerance && id < entering) entering = id
    if (!entering) {
      const values = Object.fromEntries(
        Array.from(state.ids, ([name, id]) => [name, state.basis.get(id)?.value ?? 0]),
      )
      if (Object.values(values).every(Number.isFinite)) return Result.succeed(values)
      return Result.fail(new Unstable({ reason: "Non-finite solution" }))
    }
    let leaving = 0,
      best = Infinity
    for (const [id, row] of state.basis) {
      if (id >= 0) continue
      const rate = row.terms.get(entering) ?? 0
      if (rate >= -tolerance) continue
      const distance = Math.max(0, row.value) / -rate
      if (distance < best - tolerance || (Math.abs(distance - best) <= tolerance && id < leaving)) {
        leaving = id
        best = distance
      }
    }
    const row = state.basis.get(leaving)
    if (!leaving || !row) return Result.fail(new Unstable({ reason: "Unbounded objective" }))
    state.basis.delete(leaving)
    term(row, leaving, -1)
    insert(state, row, entering, cost)
  }
  return Result.fail(new Unstable({ reason: "Pivot limit reached" }))
}
function copy(state: State): State {
  return {
    ids: new Map(state.ids),
    last: state.last,
    basis: new Map(
      Array.from(state.basis, ([id, row]) => [id, { value: row.value, terms: new Map(row.terms) }]),
    ),
  }
}
function conflict(cs: readonly Constraint[]) {
  let subset = cs
  for (const c of cs) {
    const without = subset.filter((other) => other !== c)
    const reduced = build(without)
    if (reduced instanceof Unstable) return reduced
    if (!reduced) subset = without
  }
  return new Conflict({ conflicts: subset.map((c) => c.label) })
}
function snapshot(state: State, required: readonly Constraint[]): System {
  return {
    add(c) {
      const next = copy(state)
      const inserted = constrain(next, c)
      if (inserted instanceof Unstable) return Result.fail(inserted)
      return inserted
        ? Result.succeed(snapshot(next, [...required, c]))
        : Result.fail(conflict([...required, c]))
    },
    suggest(stays) {
      const result = optimize(copy(state), stays)
      if (Result.isFailure(result)) return result
      const values = result.success
      for (const { coefficients, rhs, relation } of required) {
        const lhs = Object.entries(coefficients).reduce((v, [k, n]) => v + n * values[k], 0)
        const delta = lhs - rhs
        if (
          !Number.isFinite(delta) ||
          (relation !== "<=" && delta < -1e-7) ||
          (relation !== ">=" && delta > 1e-7)
        )
          return Result.fail(new Unstable({ reason: "Required constraint lost precision" }))
      }
      return result
    },
  }
}
export interface System {
  readonly add: (constraint: Constraint) => Result.Result<System, Conflict | Unstable>
  readonly suggest: (
    stays: readonly Preference[],
  ) => Result.Result<Readonly<Record<string, number>>, Unstable>
}
export function compile(cs: readonly Constraint[]): Result.Result<System, Conflict | Unstable> {
  const state = build(cs)
  if (state instanceof Unstable) return Result.fail(state)
  return state ? Result.succeed(snapshot(state, cs)) : Result.fail(conflict(cs))
}
export const solve = Effect.fn("Cassowary.solve")(function* (input: unknown) {
  const problem = yield* S.decodeUnknownEffect(Problem, { onExcessProperty: "error" })(input)
  const system = yield* Effect.fromResult(compile(problem.required))
  return yield* Effect.fromResult(system.suggest(problem.stays))
})
