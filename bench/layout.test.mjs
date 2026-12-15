import assert from "node:assert/strict"
import test from "node:test"
import { layout, validate } from "./layout.mjs"

const input = layout(2)
const stays = input.stays(19)
const values = {
  width0: 18, gap0: 6, x0: 18,
  width1: 9, gap1: 15, x1: 27,
}

test("accepts different feasible points along a flat optimum", () => {
  validate(input, values, stays)
  validate(input, { ...values, width1: 18, gap1: 6, x1: 36 }, stays)
})

test("rejects a feasible solution with a worse weighted error", () => {
  const worse = { ...values, width0: 17, gap0: 7, x0: 17, x1: 26 }
  validate(input, worse)
  assert.throws(() => validate(input, worse, stays), /weighted error/)
})

test("rejects missing, non-finite and infeasible values even at optimal cost", () => {
  for (const x1 of [undefined, Infinity, 26]) {
    assert.throws(() => validate(input, { ...values, x1 }, stays), /edge1 residual/)
  }
  assert.throws(() => validate(input, values, stays, true), /pin residual/)
})
