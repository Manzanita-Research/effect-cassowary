import assert from "node:assert/strict"

export const paths = {
  inside: [13, 14, 15, 16, 17, 16, 14, 12],
  crossing: [18, 19, 16, 8, 4, 2, 6, 12],
}

function rule(id, coefficients, relation, rhs) {
  // Keep standalone diagnostics in the same coefficient order as compile.
  const keys = Object.keys(coefficients).sort().reverse()
  const ordered = Object.fromEntries(keys.map((k) => [k, coefficients[k]]))
  return { id, label: id, coefficients: ordered, relation, rhs }
}

export function layout(size) {
  const required = []
  const fixed = [{ variable: "gap0", weight: 1, target: 12 }]
  for (let i = 0; i < size; i++) {
    const width = `width${i}`, gap = `gap${i}`
    const edge = { [`x${i}`]: 1, [width]: -1 }
    if (i > 0) edge[`x${i - 1}`] = -1
    required.push(
      rule(`span${i}`, { [width]: 1, [gap]: 1 }, "=", 24),
      rule(`min${i}`, { [width]: 1 }, ">=", 4),
      rule(`inset${i}`, { [gap]: 1 }, ">=", 6),
      rule(`edge${i}`, edge, "=", 0),
    )
    if (i > 0) fixed.push({ variable: width, weight: 1, target: 8 + i % 8 })
  }
  // The final panel has a flat optimum between two equally weighted targets.
  fixed.push({ variable: `gap${size - 1}`, weight: 1, target: 6 })
  const stays = (target) => [{ variable: "width0", weight: 3, target }, ...fixed]
  return {
    required, stays,
    pin: rule("pin", { width0: 1 }, "=", 10),
    invalid: rule("impossible", { width0: 1 }, "=", 19),
  }
}

export function validate(layout, values, stays = [], pinned = false) {
  const rules = pinned ? [...layout.required, layout.pin] : layout.required
  for (const { label, coefficients, relation, rhs } of rules) {
    const lhs = Object.entries(coefficients).reduce((sum, [k, n]) => sum + n * values[k], 0)
    const violation = relation === "=" ? Math.abs(lhs - rhs) : Math.max(0, rhs - lhs)
    assert.ok(Number.isFinite(lhs) && violation <= 1e-7, `${label} residual ${violation}`)
  }
  if (!stays.length) return
  // Width0's weight dominates gap0. All other targets can be met except
  // the last pair, whose combined absolute error equals their separation.
  const target = stays[0].target
  const width = pinned ? 10 : Math.min(18, Math.max(4, target))
  const optimum = 3 * Math.abs(width - target) + Math.abs(width - 12) + (18 - stays.at(-2).target)
  const cost = stays.reduce((sum, p) => sum + p.weight * Math.abs(values[p.variable] - p.target), 0)
  assert.ok(Math.abs(cost - optimum) <= 1e-7, `weighted error ${cost}, expected ${optimum}`)
}
