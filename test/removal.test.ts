import assert from "node:assert/strict"
import { test } from "node:test"
import { Result } from "effect"
import * as C from "@manzanita/effect-cassowary"

const rule = (
  id: string,
  coefficients: Record<string, number>,
  relation: C.Constraint["relation"],
  rhs: number,
): C.Constraint => ({ id, label: "shared", coefficients, relation, rhs })

const targets = (x: number, y: number): C.Preference[] => [
  { variable: "x", target: x, weight: 1 },
  { variable: "y", target: y, weight: 1 },
]

function compare(system: C.System, required: C.Constraint[], soft: C.SoftConstraint[] = []) {
  for (const stays of [targets(0, 0), targets(12, 12), targets(7, 2)]) {
    const fresh = Result.getOrThrow(C.solveResult({ required, soft, stays }))
    assert.deepEqual(Result.getOrThrow(system.suggest(stays)), fresh)
  }
}

test("remove and replace active bounds across branches, preserving later rules and ties", () => {
  const span = rule("span", { x: 1, y: 1 }, "=", 10)
  const floor = rule("floor", { x: 1 }, ">=", 2)
  const cap = rule("cap", { x: 1 }, "<=", 8)
  const left = rule("left", { x: 1 }, ">=", 4)
  const right = rule("right", { y: 1 }, ">=", 3)
  const base = Result.getOrThrow(C.compile([span, left, right]))
  const full = Result.getOrThrow(base.add(floor).pipe(Result.flatMap(C.add(cap))))
  const relaxed = Result.getOrThrow(full.remove("left"))
  const moved = Result.getOrThrow(full.replace("left", { ...left, rhs: 6 }))
  compare(relaxed, [span, right, floor, cap])
  compare(moved, [span, { ...left, rhs: 6 }, right, floor, cap])
  compare(Result.getOrThrow(relaxed.remove("right")), [span, floor, cap])
  compare(Result.getOrThrow(moved.remove("span")), [{ ...left, rhs: 6 }, right, floor, cap])
  compare(full, [span, left, right, floor, cap])
  compare(base, [span, left, right])
})

test("either copy of a duplicate can survive and explain a later conflict by itself", () => {
  for (const relation of ["=", ">=", "<="] as const) {
    const first = rule("first", { x: 1 }, relation, 4)
    const second = { ...first, id: "second" }
    const base = Result.getOrThrow(C.compile([first, second]))
    for (const [drop, keep] of [["first", "second"], ["second", "first"]]) {
      const one = Result.getOrThrow(base.remove(drop))
      const conflict = one.add(rule("new", { x: 1 }, "=", relation === "<=" ? 5 : 3))
      assert.ok(Result.isFailure(conflict) && conflict.failure instanceof C.Conflict)
      assert.deepEqual(conflict.failure.ids, [keep, "new"])
      for (const retry of [one.remove(drop), one.replace(drop, first)]) {
        assert.ok(Result.isFailure(retry) && retry.failure instanceof C.Unstable)
        assert.equal(retry.failure.code, "InvalidInput")
      }
      compare(one, [first])
      compare(Result.getOrThrow(one.remove(keep)), [])
    }
    compare(base, [first, second])
  }
})

test("a redundant equation survives removal of a rule that implied it", () => {
  const x = rule("x", { x: 1 }, "=", 4)
  const y = rule("y", { y: 1 }, "=", 6)
  const sum = rule("sum", { x: 1, y: 1 }, "=", 10)
  const base = Result.getOrThrow(C.compile([x, y, sum]))
  compare(Result.getOrThrow(base.remove("sum")), [x, y])
  const reduced = Result.getOrThrow(base.remove("x"))
  compare(reduced, [y, sum])
  compare(Result.getOrThrow(reduced.remove("y")), [sum])
  const conflict = reduced.replace("y", rule("ignored", { x: 1, y: 1 }, "=", 11))
  assert.ok(Result.isFailure(conflict) && conflict.failure instanceof C.Conflict)
  assert.deepEqual(conflict.failure.ids, ["y", "sum"])
  compare(reduced, [y, sum])
})

test("replacement forgets orphaned variables and keeps the old ID available for removal", () => {
  const original = rule("old", { x: 1 }, "=", 1)
  const later = rule("later", { y: 1 }, "=", 2)
  const base = Result.getOrThrow(C.compile([original, later]))
  const moved = Result.getOrThrow(base.replace("old", rule("later", { z: 1 }, "=", 3)))
  assert.deepEqual(Result.getOrThrow(moved.suggest([])), { y: 2, z: 3 })
  const one = Result.getOrThrow(moved.remove("old"))
  assert.deepEqual(Result.getOrThrow(one.suggest([])), { y: 2 })
  assert.deepEqual(Result.getOrThrow(one.add(original).pipe(Result.flatMap(C.suggest([])))), { x: 1, y: 2 })
  assert.deepEqual(Result.getOrThrow(base.suggest([])), { x: 1, y: 2 })
})

test("remove, release and replace retain a basis that cannot be rebuilt within budget", () => {
  const rules = [
    rule("xmin", { x: 1 }, ">=", 0),
    rule("xmax", { x: 1 }, "<=", 5),
    rule("ymin", { y: 1 }, ">=", 0),
    rule("ymax", { y: 1 }, "<=", 5),
    rule("sum", { x: 1, y: 1 }, ">=", 8),
  ]
  const budget = { maxPivots: 1 }
  // From (0, 0), meeting the sum needs two pivots. With x pinned at 5 it takes one.
  const replay = C.compile(rules, budget)
  assert.ok(Result.isFailure(replay) && replay.failure instanceof C.Unstable)
  assert.equal(replay.failure.code, "PivotLimit")
  const empty = Result.getOrThrow(C.compile([], budget))
  const pinned = rules.reduce((s, c) => Result.getOrThrow(s.add(c)), Result.getOrThrow(empty.pin("x", 5)))
  const z = rule("z", { z: 1 }, "=", 2)
  for (const change of [pinned.remove("pin:x"), pinned.release("x"), pinned.replace("pin:x", z)]) {
    const values = Result.getOrThrow(change.pipe(Result.flatMap(C.suggest([]))))
    assert.ok(values.x <= 5 && values.y <= 5 && values.x + values.y >= 8)
  }
  const soft = Result.getOrThrow(pinned.replace("pin:x", { ...z, weight: 1 }))
  assert.equal(Result.getOrThrow(soft.suggest([])).z, 2)
  assert.equal(Result.getOrThrow(soft.remove("pin:x").pipe(Result.flatMap(C.suggest([])))).z, undefined)
  assert.deepEqual(Result.getOrThrow(pinned.suggest([])), { x: 5, y: 3 })
})

test("soft penalties disappear independently across changes of relation and strength", () => {
  const span = rule("span", { x: 1, y: 1 }, "=", 10)
  const hard = rule("limit", { x: 1 }, "<=", 5)
  const other = { ...rule("other", { y: 1 }, "=", 6), weight: 3 }
  const base = Result.getOrThrow(C.compile([hard, span, other]))
  for (const relation of ["=", "<=", ">="] as const) {
    const rhs = relation === "<=" ? -4 : 4
    const penalty: C.SoftConstraint = {
      ...rule("limit", { x: 1, y: -1 }, relation, rhs), weight: 1, strength: "strong",
    }
    const soft = Result.getOrThrow(base.replace("limit", penalty))
    const weaker = { ...penalty, weight: 1, strength: "weak" as const }
    const moved = Result.getOrThrow(soft.replace("limit", weaker))
    compare(soft, [span], [penalty, other])
    compare(moved, [span], [weaker, other])
    compare(Result.getOrThrow(soft.remove("limit")), [span], [other])
    compare(Result.getOrThrow(moved.replace("limit", hard)), [hard, span], [other])
    compare(Result.getOrThrow(soft.remove("other")), [span], [penalty])
  }
  compare(base, [hard, span], [other])
})

test("a zero pivot budget allows dropping a basic marker and rejects a required pivot atomically", () => {
  const bound = rule("active", { x: 1 }, ">=", 4)
  const loose = rule("loose", { x: 1 }, ">=", 2)
  const base = Result.getOrThrow(C.compile([bound, loose], { maxPivots: 0 }))
  const failure = base.remove("active")
  assert.ok(Result.isFailure(failure) && failure.failure instanceof C.Unstable)
  assert.equal(failure.failure.code, "PivotLimit")
  assert.deepEqual(Result.getOrThrow(base.remove("loose").pipe(Result.flatMap(C.suggest([])))), { x: 4 })
  assert.deepEqual(Result.getOrThrow(base.suggest([])), { x: 4 })
})

test("reusing a reference count slot never aliases a name on a sibling snapshot", () => {
  const get = Result.getOrThrow
  const original = get(C.compile([
    rule("anchor", { anchor: 1 }, "=", 2),
    rule("move", { x: 1, anchor: -1 }, "=", 3),
  ]))
  const bare = get(original.remove("move"))
  let branch = get(bare.add(rule("move", { y: 1 }, "=", 9)))
  const sibling = get(bare.add(rule("move", { z: 1 }, "=", 10)))
  for (let i = 0; i < 64; i++) {
    const name = "v" + i
    branch = get(branch.replace("move", rule("other", { [name]: 1, anchor: -1 }, "=", i)))
    assert.deepEqual(get(branch.suggest([])), { anchor: 2, [name]: i + 2 })
  }
  assert.deepEqual(get(get(branch.remove("move")).suggest([])), { anchor: 2 })
  assert.deepEqual(get(sibling.suggest([])), { anchor: 2, z: 10 })
  assert.deepEqual(get(bare.suggest([])), { anchor: 2 })
  assert.deepEqual(get(original.suggest([])), { anchor: 2, x: 5 })
})

test("a temporary feasibility variable can leave after several pivots without affecting a fork", () => {
  const get = Result.getOrThrow
  const names = ["x", "y", "z"]
  const bounds = names.flatMap((name) => [
    rule(name + "min", { [name]: 1 }, ">=", 0),
    rule(name + "max", { [name]: 1 }, "<=", 4),
  ])
  const sum = rule("sum", { x: 1, y: 1, z: 1 }, ">=", 11)
  const base = get(C.compile(bounds))
  const tight = get(base.add(sum))
  const weak = names.map((variable) => ({ variable, target: 0, weight: 1 }))
  const zero = { x: 0, y: 0, z: 0 }
  const moved = get(tight.beginEdit({ variables: weak }))
  assert.deepEqual(moved.values, { x: 3, y: 4, z: 4 })
  assert.deepEqual(get(moved.remove("sum")).values, zero)
  assert.deepEqual(get(get(tight.remove("sum")).suggest(weak)), zero)
  assert.deepEqual(get(base.suggest(weak)), zero)
  assert.deepEqual(get(tight.suggest(weak)), moved.values)
})
