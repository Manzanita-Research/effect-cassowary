import assert from "node:assert/strict"
import { test } from "node:test"
import { Result } from "effect"
import { compile, solveResult, type Constraint } from "@manzanita/effect-cassowary"

const rule = (
  coefficients: Record<string, number>,
  rhs: number,
  relation: Constraint["relation"] = "=",
): Constraint => ({ coefficients, rhs, relation, label: "rule" })
const stay = (variable: string, target: number, weight = 1) => ({ variable, target, weight })
const sum = rule({ x: 1, y: 1 }, 10)
const xMin = rule({ x: 1 }, 3, ">=")
const yMin = rule({ y: 1 }, 2, ">=")

test("a preferred variable can pivot through a free variable in the same row", () => {
  for (const required of [[sum], [rule({ y: 1, x: 1 }, 10)]]) {
    for (const variable of ["x", "y"]) {
      const fit = Result.getOrThrow(solveResult({ required, stays: [stay(variable, 6)] }))
      assert.equal(fit[variable], 6)
      assert.equal(fit.x + fit.y, 10)
    }
    const a = Result.getOrThrow(solveResult({ required, stays: [] }))
    assert.deepEqual(a, { x: 0, y: 10 })
  }
})

test("ties respect variable order across permutations and never override stronger stays", () => {
  for (const total of [sum, rule({ y: 1, x: 1 }, 10)]) {
    for (const required of [
      [total, xMin, yMin],
      [total, yMin, xMin],
      [xMin, total, yMin],
      [xMin, yMin, total],
      [yMin, xMin, total],
      [yMin, total, xMin],
    ]) {
      const base = Result.getOrThrow(compile(required))
      for (const weight of [1, 1e-12]) {
        const stays = [stay("x", 0, weight), stay("y", 0, weight)]
        for (const order of [stays, stays.toReversed()]) {
          assert.deepEqual(Result.getOrThrow(base.suggest(order)), { x: 3, y: 7 })
        }
        assert.deepEqual(Result.getOrThrow(base.suggest([stays[0], stay("y", 0, 2 * weight)])), {
          x: 8,
          y: 2,
        })
      }
    }
  }
  const limited = solveResult({
    required: [sum, yMin, xMin],
    stays: [stay("x", 0), stay("y", 0)],
    maxPivots: 0,
  })
  assert.ok(Result.isFailure(limited) && limited.failure._tag === "Unstable")
  assert.equal(limited.failure.code, "PivotLimit")
})

test("three-way optima agree with exhaustive search, including the second tie-break", () => {
  const points: Array<{ x: number; y: number; z: number }> = []
  for (let x = 0; x <= 6; x++) for (let y = 0; y <= 6 - x; y++) points.push({ x, y, z: 6 - x - y })
  // This bounded simplex with integral targets has integral vertices after
  // splitting at each target, so the first minimizer is an independent oracle.
  const base = Result.getOrThrow(
    compile([
      rule({ z: 1, y: 1, x: 1 }, 6),
      rule({ z: 1 }, 0, ">="),
      rule({ y: 1 }, 0, ">="),
      rule({ x: 1 }, 0, ">="),
    ]),
  )
  for (let a = 0; a <= 6; a++)
    for (let b = 0; b <= 6; b++)
      for (let c = 0; c <= 6; c++)
        for (const w of [1, 2]) {
          const cost = ({ x, y, z }: (typeof points)[number]) =>
            Math.abs(x - a) + w * Math.abs(y - b) + Math.abs(z - c)
          const best = points.reduce((p, q) => (cost(q) < cost(p) ? q : p))
          const actual = Result.getOrThrow(base.suggest([stay("z", c), stay("y", b, w), stay("x", a)]))
          assert.deepEqual(actual, best)
        }
})
