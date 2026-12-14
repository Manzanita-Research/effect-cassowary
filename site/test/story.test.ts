import { test } from "node:test"
import assert from "node:assert/strict"
import { Effect, Result, Schema } from "effect"
import { Story } from "effect/ui/testing"
import { solveResult } from "@manzanita/effect-cassowary"
import { Playground } from "../component.ts"
import { Example, examples, source, type Frame } from "../examples.ts"
import { copyCode, M, Model } from "../playground.ts"

function story(name: string, run: (s: Story.Steps<typeof Playground>) => void) {
  test(name, () =>
    Story.make(Playground, { version: "1.2.3" }).pipe(Effect.map(run), Effect.scoped, Effect.runSync),
  )
}

function replay(frame: Frame) {
  const values = Result.getOrThrow(solveResult(frame.problem))
  for (const [key, n] of Object.entries(frame.values)) assert.ok(Math.abs(n - values[key]) < 1e-7, key)
}

story("quadrilateral midpoints remain a parallelogram after edits and alignment", (s) => {
  for (const row of examples.quad.rows) {
    s.send(M.Nudge({ row, dx: -120, dy: 110 }))
    const v = s.model.frame.values
    for (const axis of ["x", "y"]) {
      const [e, f, g, h] = ["AB", "BC", "CD", "DA"].map((edge) => v[edge + axis])
      assert.equal(e + g, f + h)
      assert.equal(2 * e, v["A" + axis] + v["B" + axis])
    }
    replay(s.model.frame)
  }
  s.send(M.Toggle({ rule: "Horizontal edges" })).send(M.Toggle({ rule: "Vertical edges" }))
  const { Ax, Ay, By, Dx } = s.model.frame.values
  assert.equal(Ay, By)
  assert.equal(Ax, Dx)
  s.send(M.Toggle({ rule: "Connect midpoints" }))
  assert.equal(Object.keys(s.model.frame.values).length, 8)
})

story("a rejected rule preserves the last feasible frame and both conflict labels", (s) => {
  s.send(M.Lock({ row: "A" })).send(M.Lock({ row: "B" }))
  const locked = s.model.frame
  s.send(M.Toggle({ rule: "Horizontal edges" }))
  assert.equal(s.model.frame, locked)
  assert.match(s.model.error, /Locked A/)
  assert.match(s.model.error, /Locked B/)
  s.send(M.Lock({ row: "B" })).send(M.Toggle({ rule: "Horizontal edges" }))
  const retry = s.model.frame
  assert.equal(s.model.error, "")
  assert.equal(retry.values.By, locked.values.Ay)
  s.send(M.Nudge({ row: "A", dx: 8, dy: 0 }))
  assert.equal(s.model.frame, retry)
  replay(retry)
})

story("only the active pointer moves a divider and cancel restores the starting frame", (s) => {
  s.send(M.Select({ example: "split" }))
  const before = s.model.frame
  s.send(M.Start({ row: "A", pointerId: 1, x: 0, y: 0 }))
    .send(M.Move({ pointerId: 2, x: 900, y: 0 }))
    .send(M.End({ pointerId: 2 }))
  assert.equal(s.model.frame, before)
  s.send(M.Move({ pointerId: 1, x: 900, y: 0 }))
  const v = s.model.frame.values
  assert.equal(v.Awidth, 296)
  assert.equal(v.Awidth + v.Bwidth + v.Cwidth, 616)
  s.send(M.Cancel())
  assert.equal(s.model.drag, null)
  assert.equal(s.model.frame, before)
})

story("an exact edit can fail and be retried with a fractional value", (s) => {
  s.send(M.Select({ example: "split" }))
  const before = s.model.frame
  s.send(M.Draft({ variable: "Awidth", text: "400" })).send(M.Commit())
  assert.equal(s.model.frame, before)
  assert.match(s.model.error, /Center minimum/)
  s.send(M.Draft({ variable: "Awidth", text: "225.5" })).send(M.Commit())
  assert.equal(s.model.error, "")
  assert.equal(s.model.frame.values.Awidth, 225.5)
  replay(s.model.frame)
})

story("equal gaps, centering and the minimum distance can apply together", (s) => {
  s.send(M.Select({ example: "space" }))
    .send(M.Toggle({ rule: "Center group" }))
    .send(M.Toggle({ rule: "At least 144 apart" }))
    .send(M.Nudge({ row: "D", dx: -400, dy: 0 }))
  const { Ax, Bx, Cx, Dx } = s.model.frame.values
  assert.ok(Math.abs(Ax + Dx - 800) < 1e-7)
  for (const gap of [Bx - Ax, Cx - Bx, Dx - Cx]) assert.ok(Math.abs(gap - 144) < 1e-7)
  replay(s.model.frame)
})

story("a denied copy keeps the code available and the next edit clears the fallback", (s) => {
  const text = source(s.model.frame.problem)
  s.send(M.Code())
    .send(M.Copy({ text }))
    .expectExact(copyCode.make({ text }))
    .resolve(copyCode, M.Copied({ message: "Select code to copy" }))
  assert.equal(s.model.code, true)
  assert.equal(s.model.copy, "Select code to copy")
  s.send(M.Toggle({ rule: "Horizontal edges" }))
  assert.equal(s.model.copy, "")
})

for (const example of Example.literals) {
  story(example + " replays the exported problem for every rule combination", (s) => {
    const { rows, rules } = examples[example]
    for (let mask = 0; mask < 2 ** rules.length; mask++) {
      s.send(M.Select({ example }))
      rules.forEach((rule, i) => {
        if (mask & (1 << i)) s.send(M.Toggle({ rule }))
      })
      assert.equal(s.model.error, "")
      for (const row of rows) {
        if (example === "split" && row === "B") continue
        s.send(M.Nudge({ row, dx: 73, dy: -42 }))
        assert.equal(s.model.error, "")
        assert.ok(Schema.is(Model)(s.model))
        replay(s.model.frame)
      }
    }
  })
}
