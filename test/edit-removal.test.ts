import assert from "node:assert/strict"
import { test } from "node:test"
import { Result } from "effect"
import * as C from "@manzanita/effect-cassowary"

const get = Result.getOrThrow
const target = (variable: string, target: number): C.Preference => ({ variable, target, weight: 1 })
const rule = (id: string, relation: C.Constraint["relation"], rhs: number): C.Constraint => ({
  id, label: "width", coefficients: { x: 1 }, relation, rhs,
})

test("deleting a soft rule keeps a basis that restarting the edit cannot afford", () => {
  const floors = [rule("x", ">=", 0), { ...rule("y", ">=", 0), coefficients: { y: 1 } }]
  const cap = { ...rule("cap", "<=", 2), weight: 3 }
  const base = get(C.compile([...floors, cap], { maxPivots: 1 }))
  const start = get(base.beginEdit({ variables: [target("x", -1), target("y", -2)] }))
  const x = get(start.suggestValues({ x: 2 }))
  const both = get(x.suggestValues({ y: 4 }))
  const clipped = get(both.suggestValues({ x: 8 }))
  assert.deepEqual(clipped.values, { x: 2, y: 4 })
  const restart = get(base.remove("cap")).beginEdit({ variables: [target("x", 8), target("y", 4)] })
  assert.ok(Result.isFailure(restart) && restart.failure.code === "PivotLimit")
  const free = get(clipped.pipe(C.remove("cap")))
  assert.deepEqual(free.values, { x: 8, y: 4 })
  assert.deepEqual(get(free.suggestValues({ y: 5 })).values, { x: 8, y: 5 })
  const replaced = get(C.replace(clipped, "cap", { ...cap, rhs: 6 }))
  assert.deepEqual(replaced.values, { x: 6, y: 4 })
  assert.deepEqual(get(clipped.suggestValues({ y: 5 })).values, { x: 2, y: 5 })
})

test("retained revisions agree with fresh solves across soft and required relations", () => {
  const span: C.Constraint = { ...rule("span", "=", 10), coefficients: { x: 1, y: 1 } }
  const floor = rule("min", ">=", 2)
  const original = { ...rule("limit", "=", 6), strength: "strong" as const, weight: 1 }
  const stay = target("y", 3)
  const base = get(C.compile([span, floor, original]))
  const drag = get(base.beginEdit({ variables: [target("x", 1)], stays: [stay] }))
  for (const relation of ["=", ">=", "<="] as const) {
    const hard = rule("limit", relation, 4)
    for (const replacement of [hard, { ...hard, strength: "medium" as const, weight: 1e-12 }]) {
      const revised = get(drag.pipe(C.replace("limit", replacement)))
      const rest = get(C.remove(revised, "min"))
      const free = get(rest.remove("limit"))
      for (const [session, rules] of [
        [revised, [span, floor, replacement]], [rest, [span, replacement]], [free, [span]],
      ] as const) {
        let current: C.EditSession = session
        for (const x of [1, 9, -2, 5]) {
          current = get(current.suggestValues({ x }))
          const expected = get(get(C.compile(rules)).suggest([target("x", x), stay]))
          assert.deepEqual(current.values, expected)
        }
      }
      assert.deepEqual(get(free.endEdit().suggest([target("x", 9)])), { x: 9, y: 1 })
    }
  }
  assert.deepEqual(drag.values, { x: 6, y: 4 })
})

test("failed revisions leave retries and conflict explanations independent", () => {
  const base = get(C.compile([rule("a", "=", 4), rule("b", "=", 4), rule("c", "<=", 8)]))
  const drag = get(base.beginEdit({ variables: [target("x", 12)] }))
  const one = get(drag.remove("a"))
  const missing = one.remove("a")
  assert.ok(Result.isFailure(missing) && missing.failure instanceof C.Unstable)
  assert.equal(missing.failure.code, "InvalidInput")
  const conflict = one.replace("c", rule("ignored", ">=", 9))
  assert.ok(Result.isFailure(conflict) && conflict.failure instanceof C.Conflict)
  assert.deepEqual(conflict.failure.ids, ["b", "c"])
  const free = get(one.remove("b"))
  assert.deepEqual(free.values, { x: 8 })
  assert.deepEqual(get(free.remove("c")).values, { x: 12 })
  assert.deepEqual(get(one.suggestValues({ x: 2 })).values, { x: 4 })
  assert.equal(drag.endEdit(), base)
})

test("a soft marker pivot respects a zero budget and leaves the old target usable", () => {
  const base = get(C.compile([{ ...rule("soft", "=", 3), weight: 2 }], { maxPivots: 0 }))
  const edit = get(base.beginEdit({ variables: [target("y", 5)] }))
  const failure = edit.remove("soft")
  assert.ok(Result.isFailure(failure) && failure.failure instanceof C.Unstable)
  assert.equal(failure.failure.code, "PivotLimit")
  assert.deepEqual(get(edit.suggestValues({ y: 4 })).values, { x: 3, y: 4 })
})

test("rule changes capture the last successful tracking position and carry it through release", () => {
  const gap = { ...rule("gap", ">=", 10), coefficients: { y: 1, x: -1 } }
  const edge = { ...rule("edge", "<=", 60), coefficients: { y: 1 } }
  const base = get(C.compile([gap, edge]))
  const start = get(base.beginEdit({
    variables: [{ ...target("x", 10), strength: "strong" }],
    trackingStays: [target("y", 30)],
  }))
  const pushed = get(start.suggestValues({ x: 80 }))
  assert.deepEqual(pushed.values, { x: 50, y: 60 })
  const relaxed = get(pushed.remove("gap"))
  assert.deepEqual(relaxed.values, { x: 80, y: 60 })
  const moved = get(pushed.replace("edge", { ...edge, rhs: 100 }))
  assert.deepEqual(moved.values, { x: 80, y: 90 })
  const failed = moved.replace("edge", { ...edge, rhs: Infinity })
  assert.ok(Result.isFailure(failed) && failed.failure instanceof C.Unstable)
  assert.equal(failed.failure.code, "InvalidInput")
  const reversed = get(moved.suggestValues({ x: 15 }))
  assert.deepEqual(reversed.values, { x: 15, y: 90 })
  const next = { variables: [target("x", 5)] }
  assert.deepEqual(get(reversed.endEdit().beginEdit(next)).values, { x: 5, y: 90 })
  assert.deepEqual(get(relaxed.endEdit().beginEdit(next)).values, { x: 5, y: 60 })
  assert.deepEqual(get(start.suggestValues({ x: 15 })).values, { x: 15, y: 30 })
})

test("removing a soft duplicate changes the optimum without losing a tiny surviving weight", () => {
  const soft = { ...rule("a", "=", 2), weight: 2e-12 }
  const base = get(C.compile([soft, { ...soft, id: "b" }]))
  const edit = get(base.beginEdit({ variables: [{ ...target("x", 7), weight: 3e-12 }] }))
  const one = get(edit.remove("a"))
  assert.equal(edit.values.x, 2)
  assert.equal(one.values.x, 7)
  const dominant = get(one.replace("b", { ...soft, weight: 1e12 }))
  assert.equal(dominant.values.x, 2)
  const free = get(dominant.remove("b"))
  assert.equal(free.values.x, 7)
  assert.equal(get(free.suggestValues({ x: -4 })).values.x, -4)
})

test("wide linked rows survive pivots, independent forks and a mid-edit revision", () => {
  const rows: C.Constraint[] = []
  const stays: C.Preference[] = []
  for (let i = 0; i < 96; i++) {
    const w = "w" + i, edge = "x" + i
    const coefficients: Record<string, number> = { [edge]: 1, [w]: -1 }
    if (i) coefficients["x" + (i - 1)] = -1
    rows.push(
      { ...rule(edge, "=", 0), coefficients },
      { ...rule("min" + i, ">=", 0), coefficients: { [w]: 1 } },
      { ...rule("cap" + i, "<=", 10), coefficients: { [w]: 1 } },
    )
    if (i) stays.push(target(w, 2))
  }
  const base = get(C.compile(rows))
  const start = get(base.beginEdit({ variables: [target("w0", 5)], stays }))
  const high = get(start.suggestValues({ w0: 17 }))
  const low = get(high.suggestValues({ w0: -3 }))
  const relaxed = get(high.remove("cap0"))
  const changed = get(high.replace("cap0", { ...rows[2], rhs: 12 }))
  const pin = get(base.pin("w0", 6))
  assert.equal(get(pin.suggest(stays)).x95, 196)
  assert.equal(get(get(pin.release("w0")).suggest([...stays, target("w0", 4)])).x95, 194)
  for (const [session, width] of [[start, 5], [high, 10], [low, 0], [relaxed, 17], [changed, 12]] as const) {
    assert.equal(session.values.w0, width)
    assert.equal(session.values.x95, width + 190)
    const next = get(session.suggestValues({ w0: 7 }))
    for (let i = 0; i < 96; i++) assert.equal(next.values["x" + i], 7 + i * 2)
    assert.equal(session.values.x95, width + 190)
  }
})
