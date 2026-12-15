import { Option, Result, Schema } from "effect"
import { dualOptimize, primalOptimize, rowsOf, shift, transpose, type Dual } from "./dual.js"
import { Row } from "./row.js"
import { checkSolution, write } from "./solution.js"
import {
  type Constraint, isDummy, nonFinite, type Preference, Problem, type Rule, type SoftConstraint,
  type Solution, Strength, tolerance, Unstable,
} from "./model.js"

// Only a solve owns mutable rows. Zero and positive ids denote unconstrained
// external variables. Negative ids denote restricted variables, including
// dummy markers fixed at zero for required equations.
type Variable = { readonly id: number; readonly slot: number }
type Metadata = {
  ids: Map<string, Variable>
  next: number
  references: number[]
  vacant: number[]
  markers: { id: string; key: number }[]
  last: number
  readonly maxPivots: number
}
export type State = Metadata & { basis: Map<number, Row>; sharedIds: boolean }

function mutableIds(state: State) {
  if (state.sharedIds) {
    state.ids = new Map(state.ids)
    state.sharedIds = false
  }
  return state.ids
}

// Reserve the adjacent odd id for a dummy. Ordering by allocation time
// is unchanged, including for degenerate pivots.
function restricted(state: State, dummy = false) {
  state.last -= 2
  return dummy ? state.last + 1 : state.last
}

function variable(state: State, name: string) {
  const found = state.ids.get(name)
  if (found !== undefined) return found
  // Reuse the count slot when a name disappears. Symbol ids stay unique
  // across revisions so an old tableau symbol can never alias a new one.
  const slot = state.vacant.pop() ?? state.references.length
  state.references[slot] = 0
  const entry = { id: state.next++, slot }
  mutableIds(state).set(name, entry)
  return entry
}

function reference(state: State, name: string) {
  const { id, slot } = variable(state, name)
  state.references[slot]++
  return id
}
// Store the solved form in every row so adding another relation only needs
// one substitution pass. A fresh objective can reuse this feasible basis.
function insert(state: State, row: Row, key: number, costs: readonly Row[], fresh = false) {
  row.isolate(key)
  // A newly allocated symbol cannot occur in any earlier equation.
  if (!fresh) {
    for (const basic of state.basis.values()) basic.substitute(key, row)
    for (const cost of costs) cost.substitute(key, row)
  }
  state.basis.set(key, row)
}
// Substitute basic variables to express lhs - rhs in the current basis.
function expression(state: State, c: Constraint): Row {
  const row = new Row(-c.rhs)
  for (const [name, n] of Object.entries(c.coefficients)) {
    const id = reference(state, name),
      basic = state.basis.get(id)
    if (basic) row.add(basic, n)
    else row.term(id, n)
  }
  return row
}

// Only a successful false proves infeasibility. Never reduce an unstable
// insertion to a conflict, even during the deletion pass.
export function constrain(state: State, c: Constraint, costs: readonly Row[] = []): Result.Result<boolean, Unstable> {
  // Form 0 = lhs - rhs (+ slack for <=, - slack for >=).
  const firstNew = state.next
  const row = expression(state, c)
  if (!Number.isFinite(row.value)) return nonFinite("Non-finite constraint")
  const marker = restricted(state, c.relation === "=")
  if (c.id !== undefined) state.markers.push({ id: c.id, key: marker })
  row.append(marker, c.relation === ">=" ? -1 : 1)
  for (const id of row.ids)
    if (id >= 0) {
      insert(state, row, id, costs, id >= firstNew)
      return Number.isFinite(row.value) ? Result.succeed(true) : nonFinite("Non-finite solution")
    }
  if (Math.abs(row.value) < tolerance) row.value = 0
  // Keep even a dependent equation. If an earlier equation is removed,
  // its marker can pivot through this zero-valued dummy row.
  if (c.relation === "=" && row.ids.every(isDummy)) {
    if (row.value !== 0) return Result.succeed(false)
    insert(state, row, marker, costs, true)
    return Result.succeed(true)
  }
  if (c.relation !== "=" && (c.relation === "<=" ? row.value <= 0 : row.value >= 0)) {
    insert(state, row, marker, costs, true)
    return Result.succeed(true)
  }
  // Phase I. A restricted pivot can drive *other* slacks below zero.
  // Introduce a temporary basic and minimize it with the usual ratio test.
  const artificial = restricted(state)
  row.append(artificial, row.value >= 0 ? -1 : 1)
  insert(state, row, artificial, costs, true)
  const objective = row.copy()
  return Result.map(minimizeRows(state, [objective], [], artificial, costs), () => {
    if (Math.abs(objective.value) > tolerance) return false
    const redundant = state.basis.get(artificial)
    state.basis.delete(artificial)
    if (redundant) {
      const next = redundant.ids.find((id) => !isDummy(id))
      if (next !== undefined) {
        redundant.value = 0
        insert(state, redundant, next, costs)
      }
    }
    return true
  })
}
// Cassowary §2.6. A dependent equation fixes the marker at zero. Otherwise
// increase the marker to the nearest bound, or decrease it if all rates
// are positive. Only fall back to an external row for an unbounded column.
function markerExit(state: State, marker: number) {
  let best: { id: number; row: Row; rank: number; distance: number } | undefined
  for (const [id, row] of state.basis) {
    const rate = row.get(marker)
    if (rate === undefined) continue
    if (!Number.isFinite(rate)) return nonFinite("Non-finite marker coefficient")
    const rank = isDummy(id) ? 0 : id >= 0 ? 3 : rate < 0 ? 1 : 2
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
    const index = pair ? -1 : state.markers.findIndex((m) => m.id === c.id)
    const marker = pair
      ? state.basis.has(pair.below) ? pair.below : pair.above
      : state.markers[index]?.key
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
      for (const row of state.basis.values()) row.drop(other)
      for (const cost of costs) cost.drop(other)
    }
    if (index >= 0) state.markers.splice(index, 1)
    for (const name of Object.keys(c.coefficients)) {
      const entry = state.ids.get(name)
      if (!entry) return yield* lostMarker()
      if (--state.references[entry.slot] === 0) {
        state.vacant.push(entry.slot)
        mutableIds(state).delete(name)
      }
    }
  })
}

export function build(cs: readonly Constraint[], maxPivots: number) {
  return Result.gen(function* () {
    const state: State = {
      ids: new Map(), next: 0, references: [], vacant: [],
      markers: [], sharedIds: false,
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
  return [...names].sort().map((name) => variable(state, name).id)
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
    if (row) cost.add(row, marker.weight / scale)
    else cost.term(key, marker.weight / scale)
  }
  if (marker.relation !== ">=") charge(marker.above)
  if (marker.relation !== "<=") charge(marker.below)
}

function penalize(
  state: State, row: Row, p: Preference | SoftConstraint,
  relation: Constraint["relation"], costs: readonly Row[] = [],
): Marker {
  const above = restricted(state), below = restricted(state)
  row.append(above, -1)
  row.append(below, 1)
  // Use a free variable before introducing a nonzero error into the basis.
  const free = row.ids.find((key) => key >= 0)
  insert(state, row, free ?? (row.value < 0 ? below : above), costs, free === undefined)
  return { above, below, level: level(p), weight: p.weight, relation }
}

export function optimize(
  state: State, stays: readonly Preference[], soft: readonly SoftConstraint[], rules: readonly Rule[],
) {
  if (!stays.length && !soft.length)
    return Result.flatMap(solution(state), (values) => checkSolution(values, rules))
  return Result.gen(function* () {
    const next = copy(state)
    const { costs, secondary } = yield* fit(next, stays, soft)
    if (preferRows(state, stays.length + soft.length)) {
      yield* minimizeRows(next, costs, secondary)
      return yield* checkSolution(yield* solution(next), rules)
    }
    const dual = transpose(next, costs, secondary, [], rules)
    yield* primalOptimize(dual, state.maxPivots)
    return yield* dual.read(dual.constants)
  })
}

// For one-off solves, use the average row width as a crossover estimate.
// Tiny requests also avoid the fixed cost of preparing a session reader.
function preferRows(state: State, preferences: number) {
  if (preferences <= 4) return true
  if (!state.basis.size) return false
  let terms = 0
  for (const row of state.basis.values()) terms += row.ids.length
  return preferences * state.basis.size <= terms
}

function fit(state: State, stays: readonly Preference[], soft: readonly SoftConstraint[]) {
  const costs: Row[] = Strength.literals.map(() => new Row())
  // Preserve input positions even when the same preference occurs twice.
  const markers: Marker[] = []
  const ordered = Array.from(stays.keys()).sort((left, right) => {
    const a = stays[left], b = stays[right]
    if (a.variable !== b.variable) return a.variable < b.variable ? -1 : 1
    return a.target - b.target || a.weight - b.weight || level(a) - level(b)
  })
  for (const index of ordered) {
    const p = stays[index]
    const id = reference(state, p.variable)
    const row = new Row(-p.target)
    const basic = state.basis.get(id)
    if (basic) row.add(basic, 1)
    else row.append(id, 1)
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
  return Result.succeed({ costs, secondary, markers, scales, variables, penalties })
}

function solution(state: State): Result.Result<Solution, Unstable> {
  const values: Record<string, number> = {}
  for (const [name, { id }] of state.ids) {
    const value = state.basis.get(id)?.value ?? 0
    if (!Number.isFinite(value)) return nonFinite("Non-finite solution")
    write(values, name, value)
  }
  return Result.succeed(values)
}

const limit = () => Result.fail(new Unstable({ code: "PivotLimit", reason: "Pivot limit reached" }))

function pivot(state: State, costs: readonly Row[], row: Row, leaving: number, entering: number) {
  state.basis.delete(leaving)
  row.term(leaving, -1)
  insert(state, row, entering, costs)
}

// Phase I must leave the basis in row form for subsequent insertions.
// Single suggestions with few preferences can use the same pivot loop.
function minimizeRows(
  state: State, costs: readonly Row[], secondary: readonly number[],
  artificial?: number, retained: readonly Row[] = [],
): Result.Result<void, Unstable> {
  const affected = retained.length ? [...costs, ...retained] : costs
  for (let pivots = 0; ; pivots++) {
    let entering = 0
    // A symbol can only improve the first objective it occurs in.
    const fixed = costs.length > 1 || secondary.length ? new Set<number>() : undefined
    for (const cost of costs) {
      if (!Number.isFinite(cost.value)) return nonFinite("Non-finite objective")
      for (let i = 0; i < cost.ids.length; i++) {
        const id = cost.ids[i], n = cost.coefficients[i]
        if (!Number.isFinite(n)) return nonFinite("Non-finite objective coefficient")
        if (isDummy(id) || fixed?.has(id)) continue
        if (n < -tolerance && id < entering) entering = id
        fixed?.add(id)
      }
    }
    if (!entering && fixed) {
      for (const key of secondary) {
        const row = state.basis.get(key)
        if (!row) continue
        for (let i = 0; i < row.ids.length; i++) {
          const id = row.ids[i]
          if (isDummy(id) || fixed.has(id)) continue
          if (row.coefficients[i] < -tolerance && id < entering) entering = id
          fixed.add(id)
        }
      }
    }
    if (!entering) {
      // Fresh suggestions check external values when reading the solution.
      if (artificial !== undefined) {
        for (const [id, row] of state.basis)
          if (id >= 0 && !Number.isFinite(row.value)) return nonFinite("Non-finite solution")
      }
      return Result.succeed(undefined)
    }
    if (pivots >= state.maxPivots) return limit()
    let leaving = 0,
      best = Infinity
    for (const [id, row] of state.basis) {
      if (id >= 0) continue
      const rate = row.get(entering) ?? 0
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
    if (leaving === artificial) {
      // At zero the artificial variable can be retired immediately.
      // It was basic throughout, so no other row refers to it.
      state.basis.delete(artificial)
      insert(state, row, entering, affected)
    } else pivot(state, affected, row, leaving, entering)
  }
}

export function copy(state: State): State {
  const basis = new Map<number, Row>()
  state.basis.forEach((row, id) => basis.set(id, new Row(row.value, row)))
  return fork(state, basis)
}

function fork(state: Metadata, basis: Map<number, Row>): State {
  return {
    ids: state.ids, sharedIds: true,
    next: state.next,
    references: state.references.slice(),
    vacant: state.vacant.slice(),
    markers: state.markers.slice(),
    last: state.last,
    maxPivots: state.maxPivots,
    basis,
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

type Edits = {
  variables: string[]
  penalties: Penalty[]
  markers: Marker[]
  targets: readonly number[]
  rules: readonly Rule[]
  scales: number[]
}

function retain(
  state: Metadata, dual: Dual, edits: Edits, values: Solution, pivots: number,
): EditHandle {
  const { markers, targets, rules, scales } = edits
  return {
    values: Object.freeze(values),
    pivots,
    revise: (id, replacement) => Result.gen(function* () {
      const index = rules.findIndex((r) => r.id === id)
      if (index < 0) return yield* lostMarker()
      const old = rules[index]
      const updated = replacement ? rules.with(index, replacement) : rules.toSpliced(index, 1)
      const { basis, costs } = rowsOf(dual)
      const next = fork(state, basis)
      const penalties = edits.penalties.filter((p) => p.rule.id !== id)
      const removed = edits.penalties.find((p) => p.rule.id === id)
      // Reprice just the changed strengths from surviving error columns.
      // Subtracting a huge penalty directly can erase a small surviving
      // weight. Recompute the scale too if the smallest weight changed.
      const changed = new Set<number>()
      if (removed) changed.add(removed.marker.level)
      if (replacement && "weight" in replacement) changed.add(level(replacement))
      for (const i of changed) costs[i] = new Row()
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
      return yield* startSession(next, costs, secondary, { ...edits, penalties, rules: updated, scales })
    }),
    update: (changes) => Result.gen(function* () {
      const constants = dual.constants.slice()
      const updated = targets.slice()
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
        const { weight, level } = marker
        shift(dual, constants, index, delta, level, weight / scales[level])
      }
      const result = yield* dualOptimize(state.maxPivots, dual, constants)
      const values = yield* result.dual.read(constants)
      return retain(state, result.dual, { ...edits, targets: updated }, values, result.pivots)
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
    const edits = {
      penalties: result.penalties, variables: result.variables,
      markers: result.markers, targets: stays.map((p) => p.target), rules,
      scales: result.scales,
    }
    return yield* startSession(next, result.costs, result.secondary, edits)
  })
}

function startSession(state: State, costs: readonly Row[], secondary: readonly number[], edits: Edits) {
  return Result.gen(function* () {
    const { basis: _, ...metadata } = state
    const dual = transpose(state, costs, secondary, edits.markers, edits.rules)
    const pivots = yield* primalOptimize(dual, state.maxPivots)
    const values = yield* dual.read(dual.constants)
    return retain(metadata, dual, edits, values, pivots)
  })
}
