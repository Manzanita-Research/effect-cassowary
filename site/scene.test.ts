import { test } from "node:test"
import assert from "node:assert/strict"
import { Result, Schema } from "effect"
import { solveResult } from "@manzanita/effect-cassowary"
import { M, Model, start, update } from "./playground.ts"
import { Scene, scenes, type Frame } from "./scene.ts"

function replay(frame: Frame) {
  const values = Result.getOrThrow(solveResult(frame.problem))
  for (const [key, n] of Object.entries(frame.values)) assert.ok(Math.abs(n - values[key]) < 1e-7, key)
}
const nudge = (model: Model, row: string, dx: number, dy = 0) => update(model, M.Nudge({ row, dx, dy }))
const set = (model: Model, variable: string, text: string) =>
  update(update(model, M.Draft({ variable, text })), M.Commit())

test("quadrilateral midpoints remain a parallelogram after edits and alignment", () => {
  let m = start("quad")
  for (const row of scenes.quad.rows) {
    m = nudge(m, row, -120, 110)
    const v = m.frame.values
    for (const axis of ["x", "y"]) {
      const [e, f, g, h] = ["AB", "BC", "CD", "DA"].map((edge) => v[edge + axis])
      assert.equal(e + g, f + h)
      assert.equal(2 * e, v["A" + axis] + v["B" + axis])
    }
    replay(m.frame)
  }
  m = update(m, M.Toggle({ rule: "Horizontal edges" }))
  m = update(m, M.Toggle({ rule: "Vertical edges" }))
  assert.equal(m.frame.values.Ay, m.frame.values.By)
  assert.equal(m.frame.values.Ax, m.frame.values.Dx)
  m = update(m, M.Toggle({ rule: "Connect midpoints" }))
  assert.equal(Object.keys(m.frame.values).length, 8)
})

test("locked points survive a conflict and the next valid edit", () => {
  const locked = update(update(start("quad"), M.Lock({ row: "A" })), M.Lock({ row: "B" }))
  const rejected = update(locked, M.Toggle({ rule: "Horizontal edges" }))
  assert.equal(rejected.frame, locked.frame)
  assert.match(rejected.error, /Locked A/)
  assert.match(rejected.error, /Locked B/)
  const retry = update(update(rejected, M.Lock({ row: "B" })), M.Toggle({ rule: "Horizontal edges" }))
  assert.equal(retry.error, "")
  assert.equal(retry.frame.values.By, locked.frame.values.Ay)
  assert.equal(nudge(retry, "A", 8).frame, retry.frame)
  replay(retry.frame)
})

test("drag projects at a bound, exact requests fail and cancel restores the start", () => {
  const m = start("split")
  const drag = update(m, M.Start({ row: "A", pointerId: 1, x: 0, y: 0 }))
  const other = update(drag, M.Move({ pointerId: 2, x: 900, y: 0 }))
  assert.equal(other, drag)
  const moved = update(drag, M.Move({ pointerId: 1, x: 900, y: 0 }))
  const v = moved.frame.values
  assert.equal(v.Awidth, 296)
  assert.equal(v.Awidth + v.Bwidth + v.Cwidth, 616)
  assert.equal(update(moved, M.Cancel()).frame, m.frame)
  const rejected = set(m, "Awidth", "400")
  assert.equal(rejected.frame, m.frame)
  assert.match(rejected.error, /Center minimum/)
  const accepted = set(rejected, "Awidth", "225.5")
  assert.equal(accepted.error, "")
  assert.equal(accepted.frame.values.Awidth, 225.5)
  replay(accepted.frame)
})

test("equal gaps, centering and the minimum distance can apply together", () => {
  let m = start("space")
  m = update(m, M.Toggle({ rule: "Center group" }))
  m = update(m, M.Toggle({ rule: "At least 144 apart" }))
  m = nudge(m, "D", -400)
  const { Ax, Bx, Cx, Dx } = m.frame.values
  assert.ok(Math.abs(Ax + Dx - 800) < 1e-7)
  for (const gap of [Bx - Ax, Cx - Bx, Dx - Cx]) assert.ok(Math.abs(gap - 144) < 1e-7)
  replay(m.frame)
})

test("all rule combinations replay from the exported problem", () => {
  for (const scene of Scene.literals) {
    for (let mask = 0; mask < 8; mask++) {
      let m = start(scene)
      scenes[scene].rules.forEach((rule, i) => {
        if (mask & (1 << i)) m = update(m, M.Toggle({ rule }))
      })
      assert.equal(m.error, "")
      for (const row of scenes[scene].rows) {
        if (scene === "split" && row === "B") continue
        m = nudge(m, row, 73, -42)
        assert.equal(m.error, "")
        assert.ok(Schema.is(Model)(m))
        replay(m.frame)
      }
    }
  }
})
