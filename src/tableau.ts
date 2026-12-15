import { Option, Result } from "effect"
import { type Constraint, type Preference, type SoftConstraint, type Solution, Strength, Unstable } from "./model.js"

const tolerance = 1e-9
// Only a solve owns mutable rows. Zero and positive ids denote unconstrained
// external variables. Negative ids denote restricted variables, including
// dummy markers fixed at zero for required equations.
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
  next: number
  references: Map<string, number>
  markers: Map<string, number>
  dummies: Set<number>
  basis: Map<number, Row>
  last: number
  readonly maxPivots: number
}
function variable(state: State, name: string) {
  const id = state.ids.get(name) ?? state.next++
  state.ids.set(name, id)
  return id
}
// Store the solved form in every row so adding another relation only needs
// one substitution pass. A fresh objective can reuse this feasible basis.
function insert(state: State, row: Row, key: number, costs: readonly Row[] = []) {
  isolate(row, key)
  for (const basic of state.basis.values()) substitute(basic, key, row)
  for (const cost of costs) substitute(cost, key, row)
  state.basis.set(key, row)
}
// Substitute basic variables to express lhs - rhs in the current basis.
function expression(state: State, c: Constraint): Row {
  const row: Row = { value: -c.rhs, terms: new Map() }
  for (const [name, n] of Object.entries(c.coefficients)) {
    state.references.set(name, (state.references.get(name) ?? 0) + 1)
    const id = variable(state, name),
      basic = state.basis.get(id)
    if (basic) add(row, basic, n)
    else term(row, id, n)
  }
  return row
}

// Only a successful false proves infeasibility. Never reduce an unstable
// insertion to a conflict, even during the deletion pass.
export function constrain(state: State, c: Constraint): Result.Result<boolean, Unstable> {
  // Form 0 = lhs - rhs (+ slack for <=, - slack for >=).
  const row = expression(state, c)
  if (!Number.isFinite(row.value)) return nonFinite("Non-finite constraint")
  const marker = --state.last
  if (c.id !== undefined) state.markers.set(c.id, marker)
  if (c.relation === "=") state.dummies.add(marker)
  term(row, marker, c.relation === ">=" ? -1 : 1)
  for (const id of row.terms.keys())
    if (id >= 0) {
      insert(state, row, id)
      return Number.isFinite(row.value) ? Result.succeed(true) : nonFinite("Non-finite solution")
    }
  if (Math.abs(row.value) < tolerance) row.value = 0
  // Keep even a dependent equation. If an earlier equation is removed,
  // its marker can pivot through this zero-valued dummy row.
  if (c.relation === "=" && [...row.terms.keys()].every((id) => state.dummies.has(id))) {
    if (row.value !== 0) return Result.succeed(false)
    insert(state, row, marker)
    return Result.succeed(true)
  }
  if (c.relation !== "=" && (c.relation === "<=" ? row.value <= 0 : row.value >= 0)) {
    insert(state, row, marker)
    return Result.succeed(true)
  }
  // Phase I. A restricted pivot can drive *other* slacks below zero.
  // Introduce a temporary basic and minimize it with the usual ratio test.
  const artificial = --state.last
  term(row, artificial, row.value >= 0 ? -1 : 1)
  insert(state, row, artificial)
  const objective = { value: row.value, terms: new Map(row.terms) }
  return Result.map(minimize(state, [objective]), () => {
    if (Math.abs(objective.value) > tolerance) return false
    const redundant = state.basis.get(artificial)
    state.basis.delete(artificial)
    if (redundant) {
      const next = [...redundant.terms.keys()].find((id) => !state.dummies.has(id))
      if (next !== undefined) {
        redundant.value = 0
        insert(state, redundant, next)
      }
    }
    for (const basic of state.basis.values()) basic.terms.delete(artificial)
    return true
  })
}
// Cassowary §2.6. A dependent equation fixes the marker at zero. Otherwise
// increase the marker to the nearest bound, or decrease it if all rates
// are positive. Only fall back to an external row for an unbounded column.
function markerExit(state: State, marker: number) {
  let best: { id: number; row: Row; rank: number; distance: number } | undefined
  for (const [id, row] of state.basis) {
    const rate = row.terms.get(marker)
    if (rate === undefined) continue
    if (!Number.isFinite(rate)) return nonFinite("Non-finite marker coefficient")
    const rank = state.dummies.has(id) ? 0 : id >= 0 ? 3 : rate < 0 ? 1 : 2
    const distance = id >= 0 ? 0 : Math.max(0, row.value) / Math.abs(rate)
    if (!Number.isFinite(distance)) return nonFinite("Non-finite marker distance")
    if (
      !best ||
      rank < best.rank ||
      (rank === best.rank && distance < best.distance) ||
      (rank === best.rank && distance === best.distance && id < best.id)
    ) {
      best = { id, row, rank, distance }
    }
  }
  return best ? Result.succeed(best) : lostMarker()
}

const lostMarker = () => Result.fail(new Unstable({ code: "PrecisionLoss", reason: "Lost constraint marker" }))

export function unconstrain(state: State, c: Constraint) {
  return Result.gen(function* () {
    if (c.id === undefined) return yield* lostMarker()
    const marker = state.markers.get(c.id)
    if (marker === undefined) return yield* lostMarker()
    if (!state.basis.has(marker)) {
      const { id, row } = yield* markerExit(state, marker)
      if (state.maxPivots === 0) return yield* pivotLimitReached()
      state.basis.delete(id)
      term(row, id, -1)
      insert(state, row, marker)
      for (const basic of state.basis.values()) {
        if (!Number.isFinite(basic.value)) return yield* nonFinite("Non-finite deletion")
      }
    }
    state.basis.delete(marker)
    state.dummies.delete(marker)
    state.markers.delete(c.id)
    for (const name of Object.keys(c.coefficients)) {
      const remaining = (state.references.get(name) ?? 0) - 1
      if (remaining > 0) state.references.set(name, remaining)
      else {
        state.references.delete(name)
        state.ids.delete(name)
      }
    }
  })
}

export function build(cs: readonly Constraint[], maxPivots: number) {
  return Result.gen(function* () {
    const state: State = {
      ids: new Map(), next: 0, references: new Map(),
      markers: new Map(), dummies: new Set(),
      basis: new Map(), last: 0, maxPivots,
    }
    for (const c of cs) {
      if (!(yield* constrain(state, c))) return Option.none<State>()
    }
    return Option.some(state)
  })
}
const level = (p: Preference | SoftConstraint) => Strength.literals.indexOf(p.strength ?? "weak")

export function optimize(state: State, stays: readonly Preference[], soft: readonly SoftConstraint[] = []) {
  const costs: Row[] = Strength.literals.map(() => ({ value: 0, terms: new Map() }))
  // Scale each level independently so tiny weights survive the zero test
  // without amplifying unrelated weights at other levels.
  const scales = costs.map(() => 1)
  for (const p of [...stays, ...soft]) {
    const i = level(p)
    if (p.weight <= tolerance) scales[i] = Math.min(scales[i], p.weight)
  }
  // lhs - rhs = above - below. On the satisfied side of an inequality
  // the corresponding variable is a free-of-charge slack.
  function penalize(row: Row, p: Preference | SoftConstraint, relation: Constraint["relation"]) {
    const above = --state.last,
      below = --state.last
    term(row, above, -1)
    term(row, below, 1)
    const i = level(p)
    if (relation !== ">=") term(costs[i], above, p.weight / scales[i])
    if (relation !== "<=") term(costs[i], below, p.weight / scales[i])
    // Substitution can expose a different free variable. Use it to meet
    // this target before introducing a nonzero error into the basis.
    const free = Array.from(row.terms.keys()).find((key) => key >= 0)
    insert(state, row, free ?? (row.value < 0 ? below : above), costs)
  }
  const ordered = stays.toSorted((a, b) => {
    if (a.variable !== b.variable) return a.variable < b.variable ? -1 : 1
    return a.target - b.target || a.weight - b.weight || level(a) - level(b)
  })
  for (const p of ordered) {
    const id = variable(state, p.variable)
    const row: Row = { value: -p.target, terms: new Map([[id, 1]]) }
    const basic = state.basis.get(id)
    if (basic) substitute(row, id, basic)
    penalize(row, p, "=")
  }
  const names = new Set(ordered.map((p) => p.variable))
  for (const c of soft) {
    const row = expression(state, c)
    if (!Number.isFinite(row.value)) return nonFinite("Non-finite soft constraint")
    penalize(row, c, c.relation)
    // A single-variable equation bounds its variable on the optimal face,
    // just like a stay. General expressions and bounds can leave it unbounded.
    if (c.relation === "=") {
      const entries = Object.entries(c.coefficients)
      if (entries.length === 1 && Math.abs(entries[0][1]) >= tolerance) names.add(entries[0][0])
    }
  }
  return minimize(state, costs, [...names].sort().map((name) => variable(state, name)))
}
const nonFinite = (reason: string) => Result.fail(new Unstable({ code: "NonFinite", reason }))
const pivotLimitReached = () => Result.fail(new Unstable({ code: "PivotLimit", reason: "Pivot limit reached" }))

// Only zero-cost directions can improve a secondary objective. For each
// column, its first nonzero coefficient in name order decides the sign.
// Keep Bland's ordering among eligible columns without perturbing weights.
function tieColumn(state: State, fixed: Set<number>, secondary: readonly number[]) {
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

function minimize(
  state: State,
  costs: readonly Row[],
  secondary: readonly number[] = [],
): Result.Result<Solution, Unstable> {
  // Bland's ordering on restricted ids prevents zero-step pivot cycles.
  for (let pivots = 0; ; pivots++) {
    // Each column is a lexicographic reduced cost. Only its first nonzero
    // entry can decide whether the direction improves the objective.
    const fixed = new Set(state.dummies)
    let entering = 0
    for (const cost of costs) {
      if (!Number.isFinite(cost.value)) return nonFinite("Non-finite objective")
      for (const [id, n] of cost.terms) {
        if (!Number.isFinite(n)) return nonFinite("Non-finite objective coefficient")
        if (fixed.has(id)) continue
        if (n < -tolerance && id < entering) entering = id
        fixed.add(id)
      }
    }
    if (!entering && secondary.length) entering = tieColumn(state, fixed, secondary)
    if (!entering) {
      const values = Object.fromEntries(
        Array.from(state.ids, ([name, id]) => [name, state.basis.get(id)?.value ?? 0]),
      )
      if (Object.values(values).every(Number.isFinite)) return Result.succeed(values)
      return nonFinite("Non-finite solution")
    }
    if (pivots >= state.maxPivots) return pivotLimitReached()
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
    insert(state, row, entering, costs)
  }
}
export function copy(state: State): State {
  return {
    ids: new Map(state.ids),
    next: state.next,
    references: new Map(state.references),
    markers: new Map(state.markers),
    dummies: new Set(state.dummies),
    last: state.last,
    maxPivots: state.maxPivots,
    basis: new Map(
      Array.from(state.basis, ([id, row]) => [id, { value: row.value, terms: new Map(row.terms) }]),
    ),
  }
}
