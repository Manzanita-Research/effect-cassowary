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
  // Keep small positive weights visible to the tableau's zero test. A
  // common scale preserves the primary objective and its set of optima.
  const least = stays.reduce((w, p) => Math.min(w, p.weight), 1)
  const scale = least <= tolerance ? least : 1
  const ordered = stays.toSorted((a, b) =>
    a.variable < b.variable ? -1 : a.variable > b.variable ? 1 : a.target - b.target || a.weight - b.weight,
  )
  for (const p of ordered) {
    const id = variable(state, p.variable)
    const row: Row = { value: -p.target, terms: new Map([[id, 1]]) }
    const basic = state.basis.get(id)
    if (basic) substitute(row, id, basic)
    const above = --state.last,
      below = --state.last
    term(row, above, -1)
    term(row, below, 1)
    term(cost, above, p.weight / scale)
    term(cost, below, p.weight / scale)
    // Substitution can expose a different free variable. Use it to meet
    // this target before introducing a nonzero error into the basis.
    const free = Array.from(row.terms.keys()).find((key) => key >= 0)
    insert(state, row, free ?? (row.value < 0 ? below : above), cost)
  }
  const names = [...new Set(ordered.map((p) => p.variable))]
  return minimize(state, cost, names.map((name) => variable(state, name)))
}
const nonFinite = (reason: string) => Result.fail(new Unstable({ code: "NonFinite", reason }))

// Only zero-cost directions can improve a secondary objective. For each
// column, its first nonzero coefficient in name order decides the sign.
// Keep Bland's ordering among eligible columns without perturbing weights.
function tieColumn(state: State, cost: Row, secondary: readonly number[]) {
  const fixed = new Set(cost.terms.keys())
  let entering = 0
  for (const key of secondary) {
    const row = state.basis.get(key)
    if (!row) continue
    for (const [id, n] of row.terms) {
      if (fixed.has(id)) continue
      if (n < -tolerance && id < entering) entering = id
      fixed.add(id)
    }
  }
  return entering
}

function minimize(state: State, cost: Row, secondary: readonly number[] = []): Result.Result<Solution, Unstable> {
  // Bland's ordering on restricted ids prevents zero-step pivot cycles.
  for (let pivots = 0; ; pivots++) {
    if (!Number.isFinite(cost.value)) return nonFinite("Non-finite objective")
    let entering = 0
    for (const [id, n] of cost.terms) {
      if (!Number.isFinite(n)) return nonFinite("Non-finite objective coefficient")
      if (n < -tolerance && id < entering) entering = id
    }
    if (!entering && secondary.length) entering = tieColumn(state, cost, secondary)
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
