import { Result } from "effect"
import { isDummy, nonFinite, type Rule, tolerance, Unstable } from "./model.js"
import { Row } from "./row.js"
import { reader } from "./solution.js"
import type { State } from "./tableau.js"

// Both primal and dual pivots replace just the columns occurring in the
// leaving equation. An edit adds a multiple of one column to the constants.
// Old sessions can keep sharing every untouched column.
// Slots are appended in order at registration. Pivots merge two sorted
// columns, preserving that order and omitting cancelled coefficients.
class Column {
  readonly id: number
  readonly slots: number[] = []
  readonly rates: number[] = []

  constructor(id: number) {
    this.id = id
  }

  append(slot: number, rate: number) {
    this.slots.push(slot)
    this.rates.push(rate)
  }

  get(slot: number) {
    let lo = 0, hi = this.slots.length - 1
    if (hi < 0 || slot < this.slots[lo] || slot > this.slots[hi]) return
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      if (this.slots[mid] === slot) return this.rates[mid]
      if (this.slots[mid] < slot) lo = mid + 1
      else hi = mid - 1
    }
  }
}

export type Dual = {
  constants: number[]
  basic: number[]
  columns: Column[]
  // A marker's position is its row slot when basic or its complemented
  // column index otherwise. Only exchanging two symbols changes positions.
  markerIndex: Map<number, number>
  positions: (number | undefined)[]
  read: ReturnType<typeof reader>
  priorities: number[]
}

export function transpose(
  state: State, costs: readonly Row[], secondary: readonly number[],
  markers: readonly { above: number }[], rules: readonly Rule[],
): Dual {
  const byId = new Map<number, Column>()
  const constants: number[] = []
  const basic: number[] = []
  const slots = new Map<number, number>()
  function append(row: Row) {
    const slot = constants.push(row.value) - 1
    for (let i = 0; i < row.ids.length; i++) {
      const id = row.ids[i], n = row.coefficients[i]
      let column = byId.get(id)
      if (!column) {
        column = new Column(id)
        byId.set(id, column)
      }
      column.append(slot, n)
    }
    return slot
  }
  for (const [id, row] of state.basis) {
    slots.set(id, append(row))
    basic.push(id)
  }
  // The objective constants follow the basic variables. Unrestricted
  // variables never leave during dual pivots, so their slots stay fixed.
  const priorities = costs.map(append)
  for (const id of secondary) {
    const slot = slots.get(id)
    if (slot !== undefined) priorities.push(slot)
  }
  const columns = Array.from(byId.values())
  const markerIndex = new Map<number, number>()
  const positions = markers.map(({ above }, i) => {
    markerIndex.set(above, i)
    return slots.get(above)
  })
  columns.forEach(({ id }, j) => {
    const i = markerIndex.get(id)
    if (i !== undefined) positions[i] = ~j
  })
  const read = reader(state.ids, slots, rules)
  return { constants, basic, read, columns, priorities, markerIndex, positions }
}

// A structural revision needs the usual row operations. Restore the current
// basis, including pivots since registration, without solving from scratch.
export function rowsOf(dual: Dual) {
  const rows: Row[] = dual.constants.map((value) => new Row(value))
  for (const { id, slots, rates } of dual.columns)
    for (let i = 0; i < slots.length; i++) rows[slots[i]].append(id, rates[i])
  const basis = new Map<number, Row>()
  dual.basic.forEach((id, i) => basis.set(id, rows[i]))
  return { basis, costs: rows.slice(dual.basic.length) }
}

// A basic marker moves only its own row. A nonbasic one moves its entire
// column, including the objectives. Subtract its own penalty from the
// reduced cost before multiplying so that cancellation precedes overflow.
export function shift(
  dual: Dual, constants: number[], index: number, delta: number, level: number, penalty: number,
) {
  const position = dual.positions[index]
  const cost = dual.basic.length + level
  if (position !== undefined && position >= 0) constants[position] -= delta
  const column = position !== undefined && position < 0 ? dual.columns[~position] : undefined
  if (column) {
    for (let i = 0; i < column.slots.length; i++) {
      const slot = column.slots[i]
      if (slot !== cost) constants[slot] += column.rates[i] * delta
    }
  }
  constants[cost] += ((column?.get(cost) ?? 0) - penalty) * delta
}

// Compare reduced costs in strength order, then by preferred variable name.
function entering(dual: Dual, slot: number) {
  const touched: number[] = []
  let best = -1, bestRate = 1
  for (let j = 0; j < dual.columns.length; j++) {
    const candidate = dual.columns[j]
    const { id } = candidate
    const rate = candidate.get(slot)
    if (rate === undefined) continue
    touched.push(j)
    if (!Number.isFinite(rate)) return nonFinite("Non-finite pivot coefficient")
    if (id >= 0 || rate <= tolerance || isDummy(id)) continue
    let order = 0
    if (best >= 0) {
      for (const i of dual.priorities) {
        const ratio = (candidate.get(i) ?? 0) / rate
        const previous = (dual.columns[best].get(i) ?? 0) / bestRate
        if (!Number.isFinite(ratio) || !Number.isFinite(previous)) return nonFinite("Non-finite dual ratio")
        // Let the next priority decide if substitution would erase the difference.
        if (Math.abs(ratio - previous) * Math.max(rate, bestRate) >= tolerance) {
          order = ratio < previous ? -1 : 1
          break
        }
      }
    }
    if (best < 0 || order < 0 || (!order && id < dual.columns[best].id)) {
      best = j
      bestRate = rate
    }
  }
  if (best < 0) return Result.fail(new Unstable({ code: "PrecisionLoss", reason: "No usable dual pivot" }))
  return Result.succeed({ column: best, rate: bestRate, touched })
}

// Merge the source with a scaled pivot column in a single pass. The
// pivot row itself now gives the entering variable in terms of the rest.
function combine(source: Column, column: Column, pivot: number, scale: number) {
  const next = new Column(source.id)
  let i = 0
  function copyTerm() {
    next.append(source.slots[i], source.rates[i])
    i++
  }
  for (let t = 0; t < column.slots.length; t++) {
    const slot = column.slots[t]
    while (i < source.slots.length && source.slots[i] < slot) copyTerm()
    const previous = source.slots[i] === slot ? source.rates[i++] : 0
    const coefficient = slot === pivot ? scale : previous + column.rates[t] * scale
    if (!Number.isFinite(coefficient)) return
    if (slot === pivot || Math.abs(coefficient) >= tolerance) next.append(slot, coefficient)
  }
  while (i < source.slots.length) copyTerm()
  return next
}

// Isolate the entering variable in row s and substitute into every other
// equation, including the objectives. The new basic variable reuses slot s.
function pivot(dual: Dual, s: number, j: number, rate: number, touched?: number[]) {
  const { basic, positions, markerIndex, columns, constants } = dual
  const column = columns[j]
  const leaving = basic[s]
  const inverse = 1 / rate
  const value = -constants[s] * inverse
  constants[s] = value
  const replacement = new Column(leaving)
  for (let i = 0; i < column.slots.length; i++) {
    const slot = column.slots[i]
    if (slot === s) {
      replacement.append(s, inverse)
      continue
    }
    constants[slot] += column.rates[i] * value
    const coefficient = column.rates[i] * inverse
    if (!Number.isFinite(coefficient)) return false
    if (Math.abs(coefficient) >= tolerance) replacement.append(slot, coefficient)
  }
  // Dual ratio tests already located the affected columns. A primal
  // pivot only inspected the entering column, so find the others here.
  const count = touched ? touched.length : columns.length
  for (let i = 0; i < count; i++) {
    const k = touched ? touched[i] : i
    if (k === j) continue
    const source = columns[k]
    const n = source.get(s)
    if (n === undefined) continue
    const scale = -n * inverse
    if (!Number.isFinite(scale)) return false
    const next = combine(source, column, s, scale)
    if (!next) return false
    columns[k] = next
  }
  columns[j] = replacement
  const from = markerIndex.get(leaving), to = markerIndex.get(column.id)
  if (from !== undefined) positions[from] = ~j
  if (to !== undefined) positions[to] = s
  basic[s] = column.id
  return true
}

export function dualOptimize(
  maxPivots: number, previous: Dual, constants: number[],
): Result.Result<{ dual: Dual; pivots: number }, Unstable> {
  const dual = { ...previous, constants }
  for (let pivots = 0; ; pivots++) {
    let slot = -1, leaving = 0
    for (let i = 0; i < constants.length; i++) {
      if (!Number.isFinite(constants[i])) return nonFinite("Non-finite edit row or objective")
      if (i < dual.basic.length && constants[i] < -tolerance && dual.basic[i] < leaving) {
        slot = i
        leaving = dual.basic[i]
      }
    }
    if (slot < 0) return Result.succeed({ dual, pivots })
    if (pivots >= maxPivots)
      return Result.fail(new Unstable({ code: "PivotLimit", reason: "Pivot limit reached" }))
    const entry = entering(dual, slot)
    if (Result.isFailure(entry)) return Result.fail(entry.failure)
    if (!pivots) {
      dual.basic = previous.basic.slice()
      dual.positions = previous.positions.slice()
      dual.columns = previous.columns.slice()
    }
    const { column, rate, touched } = entry.success
    if (!pivot(dual, slot, column, rate, touched)) return nonFinite("Non-finite pivot coefficient")
  }
}

// Only directions with zero cost at every strength can break a tie.
// The first affected variable in name order decides the sign.
function tieColumn(dual: Dual, levels: number) {
  let entering = 0, index = -1
  for (let j = 0; j < dual.columns.length; j++) {
    const column = dual.columns[j]
    if (column.id >= entering || isDummy(column.id) || !column.slots.length) continue
    if (column.slots[column.slots.length - 1] >= dual.basic.length) continue
    for (let i = levels; i < dual.priorities.length; i++) {
      const n = column.get(dual.priorities[i])
      if (n === undefined) continue
      if (n < -tolerance) {
        entering = column.id
        index = j
      }
      break
    }
  }
  return index
}

// This initial fit owns the columns. Later edits share them and use
// dualOptimize to restore feasibility after a target moves.
export function primalOptimize(dual: Dual, maxPivots: number): Result.Result<number, Unstable> {
  const { columns, basic, constants } = dual
  const levels = constants.length - basic.length
  for (let pivots = 0; ; pivots++) {
    for (let i = basic.length; i < constants.length; i++)
      if (!Number.isFinite(constants[i])) return nonFinite("Non-finite objective")
    // The objective terms are a sorted suffix of each column. Check all
    // for overflow, then use only the strongest to select a direction.
    // As in the row solver, the lowest eligible symbol id wins.
    let entering = 0, index = -1
    for (let j = 0; j < columns.length; j++) {
      const { id, slots, rates } = columns[j]
      let i = slots.length
      while (i > 0 && slots[i - 1] >= basic.length) {
        if (!Number.isFinite(rates[--i])) return nonFinite("Non-finite objective coefficient")
      }
      if (i < slots.length && rates[i] < -tolerance && id < entering && !isDummy(id)) {
        entering = id
        index = j
      }
    }
    if (!entering && levels < dual.priorities.length) index = tieColumn(dual, levels)
    if (index < 0) {
      for (let i = 0; i < basic.length; i++)
        if (!Number.isFinite(constants[i])) return nonFinite("Non-finite solution")
      return Result.succeed(pivots)
    }
    if (pivots >= maxPivots)
      return Result.fail(new Unstable({ code: "PivotLimit", reason: "Pivot limit reached" }))
    let slot = -1, rate = 0, best = Infinity
    const { slots, rates } = columns[index]
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i], n = rates[i]
      if (s >= basic.length || basic[s] >= 0) continue
      if (!Number.isFinite(n)) return nonFinite("Non-finite pivot coefficient")
      if (n >= -tolerance) continue
      const distance = Math.max(0, constants[s]) / -n
      if (!Number.isFinite(distance)) return nonFinite("Non-finite pivot distance")
      if (distance < best - tolerance || (Math.abs(distance - best) <= tolerance && basic[s] < basic[slot])) {
        best = distance
        slot = s
        rate = n
      }
    }
    if (slot < 0)
      return Result.fail(new Unstable({ code: "Unbounded", reason: "Unbounded objective" }))
    if (!pivot(dual, slot, index, rate)) return nonFinite("Non-finite pivot coefficient")
  }
}
