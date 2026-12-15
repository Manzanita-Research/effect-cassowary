import { Result } from "effect"
import { type Rule, type Solution, Unstable } from "./model.js"

export function write(values: Record<string, number>, name: string, value: number) {
  // Computed assignment to this key would invoke the legacy Object setter.
  if (name === "__proto__")
    Object.defineProperty(values, name, { value, enumerable: true, writable: true, configurable: true })
  else values[name] = value
}

function violation(rule: Rule, lhs: number) {
  const delta = lhs - rule.rhs
  if (!Number.isFinite(delta))
    return new Unstable({ code: "NonFinite", reason: "Non-finite residual" })
  if ("weight" in rule) return
  if ((rule.relation !== "<=" && delta < -1e-7) || (rule.relation !== ">=" && delta > 1e-7))
    return new Unstable({ code: "PrecisionLoss", reason: "Required constraint lost precision" })
}

export function checkSolution(values: Solution, rules: readonly Rule[]): Result.Result<Solution, Unstable> {
  for (const rule of rules) {
    let lhs = 0
    for (const [name, n] of Object.entries(rule.coefficients)) lhs += n * values[name]
    const error = violation(rule, lhs)
    if (error) return Result.fail(error)
  }
  return Result.succeed(values)
}

// External variables never enter or leave during a dual pivot. Resolve
// names once per set of equations and check every residual in input order.
export function reader(
  ids: ReadonlyMap<string, { readonly id: number }>, slots: ReadonlyMap<number, number>, rules: readonly Rule[],
) {
  const names = Array.from(ids.keys())
  // Clones inherit the same property layout. All keys, including
  // "__proto__", start as own writable data properties.
  const template = Object.fromEntries(names.map((name) => [name, 0]))
  const outputs = Array.from(ids.values(), ({ id }) => slots.get(id) ?? -1)
  const terms: number[] = [], factors: number[] = [], ends: number[] = []
  for (const rule of rules) {
    for (const [name, n] of Object.entries(rule.coefficients)) {
      const id = ids.get(name)?.id
      const slot = id === undefined ? undefined : slots.get(id)
      if (slot === undefined) continue // Nonbasic variables are zero.
      terms.push(slot)
      factors.push(n)
    }
    ends.push(terms.length)
  }
  return (constants: readonly number[]): Result.Result<Solution, Unstable> => {
    for (let i = 0, j = 0; i < rules.length; i++) {
      let lhs = 0
      for (; j < ends[i]; j++) lhs += constants[terms[j]] * factors[j]
      const error = violation(rules[i], lhs)
      if (error) return Result.fail(error)
    }
    const values = { ...template }
    for (let i = 0; i < names.length; i++)
      values[names[i]] = outputs[i] < 0 ? 0 : constants[outputs[i]]
    return Result.succeed(values)
  }
}
