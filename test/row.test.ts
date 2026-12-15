import assert from "node:assert/strict"
import { test } from "node:test"
import { Row } from "../dist/row.js"

test("merging a long expression handles cancellations in the original prefix", () => {
  const base = new Row(2)
  base.append(7, -2)
  base.append(3, 1)
  base.append(1, -2)
  const child = new Row(base.value, base)
  const source = new Row(3)
  for (let id = 0; id < 12; id++) source.append(id, id === 5 ? 1e-12 : 1)
  child.add(source, 2)
  assert.equal(child.value, 8)
  assert.deepEqual(child.ids, [3, 0, 2, 4, 6, 8, 9, 10, 11])
  assert.equal(child.get(3), 3)
  assert.deepEqual(base.ids, [7, 3, 1])
  assert.deepEqual(base.coefficients, [-2, 1, -2])
})

test("one-term substitutions preserve order, invalidate old positions and detach shared terms", () => {
  const base = new Row(3)
  for (let id = 0; id < 100; id++) base.append(id, id + 1)
  const child = new Row(base.value, base)
  for (const id of base.ids) assert.equal(child.get(id), id + 1)
  const replacement = new Row(2)
  replacement.append(101, -1)
  child.substitute(1, replacement)
  assert.equal(child.value, 7)
  assert.equal(child.get(1), undefined)
  assert.equal(child.get(2), 3)
  assert.equal(child.get(101), -2)
  assert.equal(child.ids.at(-1), 101)
  assert.equal(base.get(1), 2)
  assert.equal(base.get(101), undefined)
  child.substitute(0, replacement)
  assert.equal(child.get(101), -3)
  assert.equal(child.ids.length, 99)
})
