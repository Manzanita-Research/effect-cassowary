import { Option, Result } from "effect"
import { type Constraint, type Preference, type Solution, Unstable } from "./model.js"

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
export type State = {
  ids: Map<string, number>
  basis: Map<number, Row>
  last: number
  readonly maxPivots: number
}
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
// Only a successful false proves infeasibility. Never reduce an unstable
// insertion to a conflict, even during the deletion pass.
export function constrain(state: State, c: Constraint): Result.Result<boolean, Unstable> {
  // Form 0 = lhs - rhs (+ slack for <=, - slack for >=).
  const row: Row = { value: -c.rhs, terms: new Map() }
  for (const [name, n] of Object.entries(c.coefficients)) {
    const id = variable(state, name),
      basic = state.basis.get(id)
    if (basic) add(row, basic, n)
    else term(row, id, n)
  }
  if (!Number.isFinite(row.value)) return nonFinite("Non-finite constraint")
  if (c.relation !== "=") term(row, --state.last, c.relation === "<=" ? 1 : -1)
  for (const id of row.terms.keys())
    if (id >= 0) {
      insert(state, row, id)
      return Number.isFinite(row.value) ? Result.succeed(true) : nonFinite("Non-finite solution")
    }
  if (Math.abs(row.value) < tolerance) row.value = 0
  const slack = row.terms.get(state.last)
  if (c.relation !== "=" && slack !== undefined && slack * row.value <= 0) {
    insert(state, row, state.last)
    return Result.succeed(true)
  }
  if (!row.terms.size) return Result.succeed(row.value === 0)
  // Phase I. A restricted pivot can drive *other* slacks below zero.
  // Introduce a temporary basic and minimize it with the usual ratio test.
  const artificial = --state.last
  term(row, artificial, row.value >= 0 ? -1 : 1)
  insert(state, row, artificial)
  const objective = { value: row.value, terms: new Map(row.terms) }
  return Result.map(minimize(state, objective), () => {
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
  })
}
export function build(cs: readonly Constraint[], maxPivots: number) {
  return Result.gen(function* () {
    const state: State = { ids: new Map(), basis: new Map(), last: 0, maxPivots }
    for (const c of cs) {
      if (!(yield* constrain(state, c))) return Option.none<State>()
    }
    return Option.some(state)
  })
}
export function optimize(state: State, stays: readonly Preference[]) {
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
const nonFinite = (reason: string) => Result.fail(new Unstable({ code: "NonFinite", reason }))

function minimize(state: State, cost: Row): Result.Result<Solution, Unstable> {
  // Bland's ordering on restricted ids prevents zero-step pivot cycles.
  for (let pivots = 0; ; pivots++) {
    if (!Number.isFinite(cost.value)) return nonFinite("Non-finite objective")
    let entering = 0
    for (const [id, n] of cost.terms) {
      if (!Number.isFinite(n)) return nonFinite("Non-finite objective coefficient")
      if (n < -tolerance && id < entering) entering = id
    }
    if (!entering) {
      const values = Object.fromEntries(
        Array.from(state.ids, ([name, id]) => [name, state.basis.get(id)?.value ?? 0]),
      )
      if (Object.values(values).every(Number.isFinite)) return Result.succeed(values)
      return nonFinite("Non-finite solution")
    }
    if (pivots >= state.maxPivots)
      return Result.fail(new Unstable({ code: "PivotLimit", reason: "Pivot limit reached" }))
    let leaving = 0,
      best = Infinity
    for (const [id, row] of state.basis) {
      if (id >= 0) continue
      const rate = row.terms.get(entering) ?? 0
      if (!Number.isFinite(rate)) return nonFinite("Non-finite pivot coefficient")
      if (rate >= -tolerance) continue
      const distance = Math.max(0, row.value) / -rate
      if (!Number.isFinite(distance)) return nonFinite("Non-finite pivot distance")
      if (distance < best - tolerance || (Math.abs(distance - best) <= tolerance && id < leaving)) {
        leaving = id
        best = distance
      }
    }
    const row = state.basis.get(leaving)
    if (!leaving || !row)
      return Result.fail(new Unstable({ code: "Unbounded", reason: "Unbounded objective" }))
    state.basis.delete(leaving)
    term(row, leaving, -1)
    insert(state, row, entering, cost)
  }
}
export function copy(state: State): State {
  return {
    ids: new Map(state.ids),
    last: state.last,
    maxPivots: state.maxPivots,
    basis: new Map(
      Array.from(state.basis, ([id, row]) => [id, { value: row.value, terms: new Map(row.terms) }]),
    ),
  }
}
