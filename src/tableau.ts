import { Option, Result, Schema } from "effect"
import {
  type Constraint, type Preference, Problem, type Rule, type SoftConstraint, type Solution, Strength, Unstable,
} from "./model.js"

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
export function constrain(state: State, c: Constraint, costs: readonly Row[] = []): Result.Result<boolean, Unstable> {
  // Form 0 = lhs - rhs (+ slack for <=, - slack for >=).
  const row = expression(state, c)
  if (!Number.isFinite(row.value)) return nonFinite("Non-finite constraint")
  const marker = --state.last
  if (c.id !== undefined) state.markers.set(c.id, marker)
  if (c.relation === "=") state.dummies.add(marker)
  term(row, marker, c.relation === ">=" ? -1 : 1)
  for (const id of row.terms.keys())
    if (id >= 0) {
      insert(state, row, id, costs)
      return Number.isFinite(row.value) ? Result.succeed(true) : nonFinite("Non-finite solution")
    }
  if (Math.abs(row.value) < tolerance) row.value = 0
  // Keep even a dependent equation. If an earlier equation is removed,
  // its marker can pivot through this zero-valued dummy row.
  if (c.relation === "=" && [...row.terms.keys()].every((id) => state.dummies.has(id))) {
    if (row.value !== 0) return Result.succeed(false)
    insert(state, row, marker, costs)
    return Result.succeed(true)
  }
  if (c.relation !== "=" && (c.relation === "<=" ? row.value <= 0 : row.value >= 0)) {
    insert(state, row, marker, costs)
    return Result.succeed(true)
  }
  // Phase I. A restricted pivot can drive *other* slacks below zero.
  // Introduce a temporary basic and minimize it with the usual ratio test.
  const artificial = --state.last
  term(row, artificial, row.value >= 0 ? -1 : 1)
  insert(state, row, artificial, costs)
  const objective = { value: row.value, terms: new Map(row.terms) }
  return Result.map(minimize(state, [objective], [], costs), () => {
    if (Math.abs(objective.value) > tolerance) return false
    const redundant = state.basis.get(artificial)
    state.basis.delete(artificial)
    if (redundant) {
      const next = [...redundant.terms.keys()].find((id) => !state.dummies.has(id))
      if (next !== undefined) {
        redundant.value = 0
        insert(state, redundant, next, costs)
      }
    }
    for (const basic of state.basis.values()) basic.terms.delete(artificial)
    for (const cost of costs) cost.terms.delete(artificial)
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

export function unconstrain(state: State, c: Constraint, costs: readonly Row[] = [], pair?: Marker) {
  return Result.gen(function* () {
    if (c.id === undefined) return yield* lostMarker()
    // Either side of a soft rule identifies its row. Prefer a basic side
    // to avoid a pivot. The two columns are opposites until one is basic.
    const marker = pair
      ? state.basis.has(pair.below) ? pair.below : pair.above
      : state.markers.get(c.id)
    if (marker === undefined) return yield* lostMarker()
    if (!state.basis.has(marker)) {
      const { id, row } = yield* markerExit(state, marker)
      if (state.maxPivots === 0) return yield* limit()
      pivot(state, costs, row, id, marker)
      for (const basic of state.basis.values()) {
        if (!Number.isFinite(basic.value)) return yield* nonFinite("Non-finite deletion")
      }
    }
    state.basis.delete(marker)
    if (pair) {
      const other = marker === pair.above ? pair.below : pair.above
      for (const row of state.basis.values()) row.terms.delete(other)
      for (const cost of costs) cost.terms.delete(other)
    }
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

export function orderedSoft(rules: readonly Rule[]) {
  // Canonical insertion order keeps a tied optimum independent of soft
  // rule order. The copied coefficient keys are already in a stable order.
  return rules.filter((r): r is SoftConstraint => "weight" in r).sort((a, b) => {
    const order = a.rhs - b.rhs || a.weight - b.weight
    if (order) return order
    const left = JSON.stringify([a.coefficients, a.relation, a.strength ?? "weak"])
    const right = JSON.stringify([b.coefficients, b.relation, b.strength ?? "weak"])
    return left < right ? -1 : left > right ? 1 : 0
  })
}

export function checkSolution(values: Solution, rules: readonly Rule[]): Result.Result<Solution, Unstable> {
  for (const rule of rules) {
    const { coefficients, rhs, relation } = rule
    const lhs = Object.entries(coefficients).reduce((v, [k, n]) => v + n * values[k], 0)
    const delta = lhs - rhs
    if (!Number.isFinite(delta)) return nonFinite("Non-finite residual")
    if ("weight" in rule) continue
    if ((relation !== "<=" && delta < -1e-7) || (relation !== ">=" && delta > 1e-7))
      return Result.fail(new Unstable({ code: "PrecisionLoss", reason: "Required constraint lost precision" }))
  }
  return Result.succeed(values)
}

type Marker = {
  above: number
  below: number
  level: number
  weight: number
  relation: Constraint["relation"]
}
type Penalty = { rule: SoftConstraint; marker: Marker }

function secondaryOrder(state: State, variables: readonly string[], soft: readonly Penalty[]) {
  const names = new Set(variables)
  for (const { rule } of soft) {
    // A single-variable equation bounds its variable on the optimal face.
    if (rule.relation !== "=") continue
    const entries = Object.entries(rule.coefficients)
    if (entries.length === 1 && Math.abs(entries[0][1]) >= tolerance) names.add(entries[0][0])
  }
  return [...names].sort().map((name) => variable(state, name))
}

function scalesFor(markers: readonly Marker[]) {
  const scales = Strength.literals.map(() => 1)
  for (const { level, weight } of markers)
    if (weight <= tolerance) scales[level] = Math.min(scales[level], weight)
  return scales
}

// Express the penalty in the current basis. A basic error contributes
// its entire solved row, a nonbasic error just its column.
function price(state: State, cost: Row, marker: Marker, scale: number) {
  function charge(key: number) {
    const row = state.basis.get(key)
    if (row) add(cost, row, marker.weight / scale)
    else term(cost, key, marker.weight / scale)
  }
  if (marker.relation !== ">=") charge(marker.above)
  if (marker.relation !== "<=") charge(marker.below)
}

function penalize(
  state: State, row: Row, p: Preference | SoftConstraint,
  relation: Constraint["relation"], costs: readonly Row[] = [],
): Marker {
  const above = --state.last, below = --state.last
  term(row, above, -1)
  term(row, below, 1)
  // Use a free variable before introducing a nonzero error into the basis.
  const free = Array.from(row.terms.keys()).find((key) => key >= 0)
  insert(state, row, free ?? (row.value < 0 ? below : above), costs)
  return { above, below, level: level(p), weight: p.weight, relation }
}

export function optimize(state: State, stays: readonly Preference[], soft: readonly SoftConstraint[] = []) {
  return Result.map(fit(state, stays, soft), (result) => result.values)
}

function fit(state: State, stays: readonly Preference[], soft: readonly SoftConstraint[]) {
  const costs: Row[] = Strength.literals.map(() => ({ value: 0, terms: new Map() }))
  // Preserve input positions even when the same preference occurs twice.
  const markers: Marker[] = []
  const ordered = Array.from(stays.keys()).sort((left, right) => {
    const a = stays[left], b = stays[right]
    if (a.variable !== b.variable) return a.variable < b.variable ? -1 : 1
    return a.target - b.target || a.weight - b.weight || level(a) - level(b)
  })
  for (const index of ordered) {
    const p = stays[index]
    state.references.set(p.variable, (state.references.get(p.variable) ?? 0) + 1)
    const id = variable(state, p.variable)
    const row: Row = { value: -p.target, terms: new Map([[id, 1]]) }
    const basic = state.basis.get(id)
    if (basic) substitute(row, id, basic)
    markers[index] = penalize(state, row, p, "=")
  }
  const penalties: Penalty[] = []
  for (const c of soft) {
    const row = expression(state, c)
    if (!Number.isFinite(row.value)) return nonFinite("Non-finite soft constraint")
    penalties.push({ rule: c, marker: penalize(state, row, c, c.relation) })
  }
  const variables = stays.map((p) => p.variable)
  const secondary = secondaryOrder(state, variables, penalties)
  const all = [...ordered.map((i) => markers[i]), ...penalties.map((p) => p.marker)]
  const scales = scalesFor(all)
  for (const m of all) price(state, costs[m.level], m, scales[m.level])
  return Result.map(minimize(state, costs, secondary), (fit) => ({
    ...fit, costs, secondary, markers, scales, variables, penalties,
  }))
}
const nonFinite = (reason: string) => Result.fail(new Unstable({ code: "NonFinite", reason }))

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

function solution(state: State): Result.Result<Solution, Unstable> {
  const values = Object.fromEntries(
    Array.from(state.ids, ([name, id]) => [name, state.basis.get(id)?.value ?? 0]),
  )
  if (Object.values(values).every(Number.isFinite)) return Result.succeed(values)
  return nonFinite("Non-finite solution")
}

const limit = () => Result.fail(new Unstable({ code: "PivotLimit", reason: "Pivot limit reached" }))

function pivot(state: State, costs: readonly Row[], row: Row, leaving: number, entering: number) {
  state.basis.delete(leaving)
  term(row, leaving, -1)
  insert(state, row, entering, costs)
}

function minimize(
  state: State,
  costs: readonly Row[],
  secondary: readonly number[] = [],
  retained: readonly Row[] = [],
): Result.Result<{ values: Solution; pivots: number }, Unstable> {
  // Phase I pivots also substitute through any retained objective.
  const affected = retained.length ? [...costs, ...retained] : costs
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
    if (!entering) return Result.map(solution(state), (values) => ({ values, pivots }))
    if (pivots >= state.maxPivots) return limit()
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
    pivot(state, affected, row, leaving, entering)
  }
}

function copyRow(row: Row): Row {
  return { value: row.value, terms: new Map(row.terms) }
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
    basis: new Map(Array.from(state.basis, ([id, row]) => [id, copyRow(row)])),
  }
}

export interface EditHandle {
  readonly values: Solution
  /** Pivots in just this optimization pass. */
  readonly pivots: number
  /** Apply a validated change from the corresponding required snapshot. */
  readonly revise: (id: string, replacement?: Rule) => Result.Result<EditHandle, Unstable>
  /** Absolute targets keyed by original preference index. All changes share one budget. */
  readonly update: (targets: ReadonlyMap<number, number>) => Result.Result<EditHandle, Unstable>
}

type Objective = { costs: Row[]; secondary: number[]; scales: number[] }
type Edits = {
  variables: string[]
  penalties: Penalty[]
  markers: Marker[]
  targets: readonly number[]
  rules: readonly Rule[]
  columns: Map<number, Map<number, number>>
}

// Index the columns used for edits once per basis. A basic marker affects
// only its own row. Nonbasic ones can move several variables and slacks.
function editColumns(state: State, markers: readonly Marker[]) {
  const columns: Edits["columns"] = new Map()
  for (const { above } of markers)
    columns.set(above, state.basis.has(above) ? new Map([[above, -1]]) : new Map())
  for (const [id, row] of state.basis)
    for (const [key, rate] of row.terms) columns.get(key)?.set(id, rate)
  return columns
}

// Dual ratio test in the same order as minimize, including name-order
// tie-breaks. External variables are unrestricted and never leave the basis.
function dualEntering(state: State, objective: Objective, row: Row): Result.Result<number, Unstable> {
  const priorities = [...objective.costs, ...objective.secondary.map((id) => state.basis.get(id))]
  let best = 0, bestRate = 1
  for (const [id, rate] of row.terms) {
    if (!Number.isFinite(rate)) return nonFinite("Non-finite pivot coefficient")
    if (id >= 0 || state.dummies.has(id) || rate <= tolerance) continue
    if (!best) {
      best = id
      bestRate = rate
      continue
    }
    let order = 0
    for (const cost of priorities) {
      if (!cost) continue
      const ratio = (cost.terms.get(id) ?? 0) / rate
      const previous = (cost.terms.get(best) ?? 0) / bestRate
      if (!Number.isFinite(ratio) || !Number.isFinite(previous)) return nonFinite("Non-finite dual ratio")
      // A difference that vanishes under substitution at either rate is
      // roundoff, so let the next priority decide.
      if (Math.abs(ratio - previous) * Math.max(rate, bestRate) >= tolerance) {
        order = ratio < previous ? -1 : 1
        break
      }
    }
    if (order < 0 || (!order && id < best)) {
      best = id
      bestRate = rate
    }
  }
  // Changing an optional target cannot make the required system infeasible.
  if (!best) return Result.fail(new Unstable({ code: "PrecisionLoss", reason: "No usable dual pivot" }))
  return Result.succeed(best)
}

function dualOptimize(
  state: State, objective: Objective, affected: Set<number>,
): Result.Result<number, Unstable> {
  const { costs } = objective
  const pending = new Set<number>()
  // Only restricted rows need repair. Recheck a row after each substitution,
  // since a pivot can fix other negative constants or introduce new ones.
  function track(id: number) {
    const row = state.basis.get(id)
    if (!row || !Number.isFinite(row.value)) return false
    if (id < 0 && row.value < -tolerance) pending.add(id)
    else pending.delete(id)
    return true
  }
  for (const id of affected) if (!track(id)) return nonFinite("Non-finite edit row")
  let pivots = 0
  while (pending.size) {
    if (pivots >= state.maxPivots) return limit()
    let leaving = 0
    for (const id of pending) if (id < leaving) leaving = id
    const row = state.basis.get(leaving)
    if (!row) return Result.fail(new Unstable({ code: "PrecisionLoss", reason: "Missing dual pivot row" }))
    const entry = dualEntering(state, objective, row)
    if (Result.isFailure(entry)) return entry
    const entering = entry.success
    // Detach only the coefficient maps that the shared pivot will mutate.
    const touched = [entering]
    for (const [id, basic] of state.basis) {
      if (id === leaving || !basic.terms.has(entering)) continue
      touched.push(id)
      state.basis.set(id, copyRow(basic))
    }
    for (const cost of costs) if (cost.terms.has(entering)) cost.terms = new Map(cost.terms)
    pivot(state, costs, copyRow(row), leaving, entering)
    pivots++
    pending.delete(leaving)
    for (const id of touched) {
      if (!track(id)) return nonFinite("Non-finite pivot")
      for (const n of state.basis.get(id)?.terms.values() ?? [])
        if (!Number.isFinite(n)) return nonFinite("Non-finite pivot coefficient")
    }
  }
  for (const cost of costs) {
    if (!Number.isFinite(cost.value)) return nonFinite("Non-finite objective")
    if (pivots) {
      for (const n of cost.terms.values())
        if (!Number.isFinite(n)) return nonFinite("Non-finite objective coefficient")
    }
  }
  return Result.succeed(pivots)
}

function retain(
  state: State, objective: Objective, edits: Edits, values: Solution, pivots: number,
): EditHandle {
  const { markers, columns, targets, rules } = edits
  return {
    values: Object.freeze(values),
    pivots,
    revise: (id, replacement) => Result.gen(function* () {
      const index = rules.findIndex((r) => r.id === id)
      if (index < 0) return yield* lostMarker()
      const old = rules[index]
      const updated = replacement ? rules.with(index, replacement) : rules.toSpliced(index, 1)
      const next = copy(state)
      const costs = objective.costs.map(copyRow)
      const penalties = edits.penalties.filter((p) => p.rule.id !== id)
      const removed = edits.penalties.find((p) => p.rule.id === id)
      // Reprice just the changed strengths from surviving error columns.
      // Subtracting a huge penalty directly can erase a small surviving
      // weight. Recompute the scale too if the smallest weight changed.
      const changed = new Set<number>()
      if (removed) changed.add(removed.marker.level)
      if (replacement && "weight" in replacement) changed.add(level(replacement))
      for (const i of changed) costs[i] = { value: 0, terms: new Map() }
      yield* unconstrain(next, old, costs, removed?.marker)
      if (replacement) {
        if ("weight" in replacement) {
          const row = expression(next, replacement)
          if (!Number.isFinite(row.value)) return yield* nonFinite("Non-finite soft constraint")
          penalties.push({ rule: replacement, marker: penalize(next, row, replacement, replacement.relation, costs) })
        } else if (!(yield* constrain(next, replacement, costs))) {
          // The required snapshot has already established feasibility.
          return yield* Result.fail(new Unstable({ code: "PrecisionLoss", reason: "Inconsistent edit basis" }))
        }
      }
      const all = [...markers, ...penalties.map((p) => p.marker)]
      const scales = scalesFor(all)
      for (const m of all) if (changed.has(m.level)) price(next, costs[m.level], m, scales[m.level])
      const secondary = secondaryOrder(next, edits.variables, penalties)
      const result = yield* minimize(next, costs, secondary)
      const values = yield* checkSolution(result.values, updated)
      return retain(next, { costs, secondary, scales }, {
        ...edits, penalties, rules: updated, columns: editColumns(next, markers),
      }, values, result.pivots)
    }),
    update: (changes) => Result.gen(function* () {
      // Share unchanged rows and all coefficient maps until a pivot is needed.
      const next = { ...state, basis: new Map(state.basis) }
      const costs = objective.costs.map((cost) => ({ ...cost }))
      const updated = targets.slice()
      const affected = new Set<number>()
      for (const [index, target] of changes) {
        const marker = markers[index]
        if (!Number.isInteger(index) || !marker || !Number.isFinite(target))
          return yield* Result.fail(new Unstable({ code: "InvalidInput", reason: "Invalid edit target" }))
        const delta = target - targets[index]
        if (!Number.isFinite(delta)) return yield* nonFinite("Non-finite target delta")
        if (!delta) continue
        if (Math.abs(targets[index] + delta - target) > 1e-7)
          return yield* Result.fail(new Unstable({ code: "PrecisionLoss", reason: "Target delta lost precision" }))
        updated[index] = target
        const { above, weight, level } = marker
        // x = target + above - below. Raising the target acts like raising
        // a nonbasic above, or decreasing a basic above directly.
        for (const [id, rate] of columns.get(above) ?? []) {
          const row = next.basis.get(id)
          if (!row) continue
          next.basis.set(id, { ...row, value: row.value + rate * delta })
          affected.add(id)
        }
        // The reduced cost includes the marker's own penalty. A target
        // shift changes only the contribution through the basic variables.
        for (const [i, cost] of costs.entries())
          cost.value += ((cost.terms.get(above) ?? 0) - (i === level ? weight / objective.scales[i] : 0)) * delta
      }
      const goal = { costs, secondary: objective.secondary, scales: objective.scales }
      const count = yield* dualOptimize(next, goal, affected)
      const values = yield* checkSolution(yield* solution(next), rules)
      const index = count ? editColumns(next, markers) : columns
      return retain(next, goal, { ...edits, targets: updated, columns: index }, values, count)
    }),
  }
}

const validStays = Schema.is(Problem.fields.stays)

/** Start from the snapshot's required basis and its owned required and soft rules. */
export function startEdit(
  state: State, stays: readonly Preference[], rules: readonly Rule[],
): Result.Result<EditHandle, Unstable> {
  if (!validStays(stays))
    return Result.fail(new Unstable({ code: "InvalidInput", reason: "Invalid preferences" }))
  return Result.gen(function* () {
    const next = copy(state)
    const result = yield* fit(next, stays, orderedSoft(rules))
    const values = yield* checkSolution(result.values, rules)
    const edits = {
      penalties: result.penalties, variables: result.variables,
      markers: result.markers, targets: stays.map((p) => p.target), rules,
      columns: editColumns(next, result.markers),
    }
    return retain(next, result, edits, values, result.pivots)
  })
}
