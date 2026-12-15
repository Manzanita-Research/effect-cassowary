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
