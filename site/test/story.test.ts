import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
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

story("reversing a divider leaves the displaced column in place through release and the next drag", (s) => {
  s.send(M.Select({ example: "split" }))
    .send(M.Start({ row: "A", pointerId: 1, x: 100, y: 0 }))
    .send(M.Move({ pointerId: 1, x: 300, y: 0 }))
  assert.deepEqual(s.model.frame.values, { Awidth: 296, Bwidth: 240, Cwidth: 80 })
  assert.deepEqual(s.model.frame.problem.stays, [
    { variable: "Awidth", target: 370, strength: "strong", weight: 1 },
    { variable: "Bwidth", target: 298, strength: "weak", weight: 1 },
    { variable: "Cwidth", target: 148, strength: "weak", weight: 2 },
  ])
  replay(s.model.frame)

  s.send(M.Move({ pointerId: 1, x: 130, y: 0 })).send(M.End({ pointerId: 1 }))
  const released = s.model.frame
  assert.deepEqual(released.values, { Awidth: 200, Bwidth: 336, Cwidth: 80 })
  assert.equal(s.model.drag, null)
  replay(released)

  // Execute the actual View code snippet, including its imports and priority levels.
  const code = source(released.problem, "0.2.1")
  assert.match(code, /variable: "Awidth", target: 200, strength: "strong", weight: 1/)
  assert.match(code, /variable: "Bwidth", target: 240, strength: "weak", weight: 1/)
  assert.match(code, /variable: "Cwidth", target: 80, strength: "weak", weight: 2/)
  const output = execFileSync(process.execPath, ["--input-type=module-typescript"], {
    input: "console.log = value => process.stdout.write(JSON.stringify(value))\n" + code,
    encoding: "utf8",
  })
  assert.deepEqual(JSON.parse(output), released.values)

  s.send(M.Start({ row: "C", pointerId: 2, x: 100, y: 0 }))
    .send(M.Move({ pointerId: 2, x: 80, y: 0 }))
    .send(M.End({ pointerId: 2 }))
  assert.deepEqual(s.model.frame.values, { Awidth: 200, Bwidth: 316, Cwidth: 100 })
  replay(s.model.frame)
})

story("a failed pointer update keeps the session and drawing available for retry", (s) => {
  const x = -Number.MAX_VALUE
  s.send(M.Start({ row: "A", pointerId: 1, x, y: 0 }))
  const { frame, drag } = s.model
  // The two finite pointer positions overflow when subtracted.
  s.send(M.Move({ pointerId: 1, x: Number.MAX_VALUE, y: 12 }))
  assert.ok(s.model.error)
  assert.equal(s.model.frame, frame)
  assert.equal(s.model.drag, drag)
  s.send(M.Move({ pointerId: 1, x, y: 12 }))
  assert.equal(s.model.error, "")
  assert.equal(s.model.frame.values.Ay, 76)
  replay(s.model.frame)
})

story("changing locks or rules during a drag invalidates the old pointer", (s) => {
  s.send(M.Start({ row: "A", pointerId: 1, x: 10, y: 20 }))
    .send(M.Move({ pointerId: 1, x: 20, y: 40 }))
    .send(M.Lock({ row: "A" }))
  const locked = s.model.frame
  assert.equal(locked.values.Ax, 212)
  assert.equal(locked.values.Ay, 84)
  s.send(M.Move({ pointerId: 1, x: 0, y: 0 })).send(M.Cancel())
  assert.equal(s.model.frame, locked)

  s.send(M.Lock({ row: "A" }))
    .send(M.Start({ row: "A", pointerId: 2, x: 0, y: 0 }))
    .send(M.Toggle({ rule: "Horizontal edges" }))
  const aligned = s.model.frame
  assert.equal(aligned.values.Ay, aligned.values.By)
  s.send(M.Move({ pointerId: 2, x: 20, y: 10 }))
  assert.equal(s.model.frame, aligned)
  replay(aligned)
})

story("spacing respects the endpoint bound and tracks its neighbors on reversal", (s) => {
  s.send(M.Select({ example: "space" }))
    .send(M.Toggle({ rule: "Equal spacing" }))
    .send(M.Start({ row: "A", pointerId: 1, x: 0, y: 0 }))
    .send(M.Move({ pointerId: 1, x: 900, y: 0 }))
  assert.deepEqual(s.model.frame.values, { Ax: 560, Bx: 624, Cx: 688, Dx: 752 })
  s.send(M.Move({ pointerId: 1, x: 20, y: 0 })).send(M.End({ pointerId: 1 }))
  assert.deepEqual(s.model.frame.values, { Ax: 135, Bx: 624, Cx: 688, Dx: 752 })
  replay(s.model.frame)
})

story("an exact edit can fail and be retried with a fractional value", (s) => {
  s.send(M.Select({ example: "split" }))
  const before = s.model.frame
  s.send(M.Draft({ variable: "Awidth", text: "400" })).send(M.Commit())
  assert.equal(s.model.frame, before)
  assert.match(s.model.error, /Center minimum/)
  assert.match(s.model.error, /Awidth = 400/)
  replay(s.model.frame)
  s.send(M.Draft({ variable: "Awidth", text: "225.5" })).send(M.Commit())
  assert.equal(s.model.error, "")
  assert.equal(s.model.frame.values.Awidth, 225.5)
  replay(s.model.frame)
  s.send(M.Nudge({ row: "A", dx: 10, dy: 0 }))
  assert.equal(s.model.frame.values.Awidth, 236)
  assert.ok(!s.model.frame.problem.required.some((rule) => rule.label === "Awidth = 225.5"))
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
  const text = source(s.model.frame.problem, "1.2.3")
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
  story(example + " reuses the compiled rules until a lock, rule change or reset", (s) => {
    s.send(M.Select({ example }))
    const layout = s.model.frame.layout
    s.send(M.Start({ row: "A", x: 0, y: 0, pointerId: 1 }))
    for (const x of [10, 900, 20]) {
      const previous = s.model.drag!.session
      s.send(M.Move({ x, y: 10, pointerId: 1 }))
      assert.equal(s.model.error, "")
      assert.equal(s.model.frame.layout, layout)
      assert.notEqual(s.model.drag!.session, previous)
      assert.equal(s.model.frame.values, s.model.drag!.session.values)
      assert.ok(Schema.is(Model)(s.model))
      const strong = s.model.frame.problem.stays.filter((stay) => stay.strength === "strong")
      assert.deepEqual(strong.map((stay) => stay.variable), examples[example].fields.map((f) => "A" + f))
      replay(s.model.frame)
    }
    s.send(M.End({ pointerId: 1 }))
    const released = s.model.frame.layout
    s.send(M.Lock({ row: "A" }))
    const locked = s.model.frame.layout
    assert.notEqual(locked.system, released.system)
    s.send(M.Toggle({ rule: examples[example].defaults[0] }))
    const changed = s.model.frame.layout
    assert.notEqual(changed.system, locked.system)
    s.send(M.Select({ example }))
    assert.notEqual(s.model.frame.layout.system, changed.system)
  })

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
