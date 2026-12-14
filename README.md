# Effect Cassowary

Solve linear constraints in TypeScript with [Effect](https://effect.website). Set hard limits, give each variable a preferred value, and try edits against the same set of rules. When rules conflict, the solver returns the labels of the ones involved.

## Install

The [v0.1.0 release](https://github.com/Manzanita-Research/effect-cassowary/releases/tag/v0.1.0) includes an ESM package with TypeScript declarations. Effect is its only peer dependency.

```sh
npm install 'effect@^4.2.1' https://github.com/Manzanita-Research/effect-cassowary/releases/download/v0.1.0/manzanita-effect-cassowary-0.1.0.tgz
```

## Fit a shape into a fixed span

A shape and a gap share 24 units. The gap must be at least 6. We prefer a width of 21 and a gap of 8, and each unit of lost width costs twice as much as a unit of lost gap.

```ts
import { Effect } from "effect"
import { solve } from "@manzanita/effect-cassowary"

const fit = solve({
  required: [
    { label: "span", coefficients: { width: 1, gap: 1 }, relation: "=", rhs: 24 },
    { label: "minimum gap", coefficients: { gap: 1 }, relation: ">=", rhs: 6 },
  ],
  stays: [
    { variable: "width", target: 21, weight: 2 },
    { variable: "gap", target: 8, weight: 1 },
  ],
})

console.log(await Effect.runPromise(fit)) // { width: 18, gap: 6 }
```

Each required rule compares a weighted sum of variables with `rhs` using `=`, `<=` or `>=`. The first rule above means `width + gap = 24`. Among feasible solutions, the solver minimizes the sum of `weight × |value − target|` across all stays. Weights are positive and share one priority level.

## Try edits without changing the original

For interactive use, call `compile` once with typed constraints. Each successful `add` returns a new system. Call `suggest` with a fresh set of stays for each edit. Both operations are synchronous and return an Effect `Result`.

```ts
import { Result } from "effect"
import { compile } from "@manzanita/effect-cassowary"

const base = Result.getOrThrow(compile([
  { label: "span", coefficients: { width: 1, gap: 1 }, relation: "=", rhs: 24 },
  { label: "minimum gap", coefficients: { gap: 1 }, relation: ">=", rhs: 6 },
]))
const fixed = Result.getOrThrow(base.add({
  label: "fixed gap", coefficients: { gap: 1 }, relation: "=", rhs: 10,
}))
const stays = [{ variable: "width", target: 15.5, weight: 1 }]

console.log(Result.getOrThrow(fixed.suggest(stays))) // { width: 14, gap: 10 }
console.log(Result.getOrThrow(base.suggest(stays)))  // { width: 15.5, gap: 8.5 }

const edit = fixed.add({
  label: "wide", coefficients: { width: 1 }, relation: ">=", rhs: 18,
})
if (Result.isFailure(edit) && edit.failure._tag === "Conflict") {
  console.log(edit.failure.conflicts) // ["span", "fixed gap", "wide"]
}
```

Keep an earlier system to undo an addition. To change or remove an arbitrary rule, compile the revised list. Treat input constraints as immutable.

## Validation and failures

Use `solve` for unknown input. It validates the full problem with Effect Schema. The package also exports the `Problem`, `Constraint` and `Preference` schemas. The synchronous API assumes valid inputs.

| Failure | Meaning |
| --- | --- |
| `SchemaError` | Invalid input to `solve`, including non-finite numbers, extra fields or non-positive weights. |
| `Conflict` | Required rules are infeasible. The `conflicts` array identifies an irreducible subset. Dropping any one rule from that subset makes the subset feasible. Use distinct labels to tell rules apart. |
| `Unstable` | The solver could not establish a reliable result. Inspect `reason` for numeric issues or the pivot limit. |

## Scope

This is a subset of Cassowary for continuous linear problems. It uses a sparse tableau and a Phase I objective to find a feasible basis. Suggestions reuse that basis. Conflict reporting re-solves smaller subsets, so failed edits can cost more than successful ones.

Keep grid snapping, integer choices and nonlinear geometry in the calling application. The solver uses floating-point arithmetic. Scale your inputs to avoid very small coefficients or extreme magnitudes.

## Development

Use Node.js 24 or 26. Run `npm ci` and `npm test` to build, check the public types and run the tests. The suite compares weighted solutions against exhaustive search on 729 small problems where a continuous optimum lies on the integer grid. Run `npm pack` to build the installable archive.

[MIT](LICENSE) © Manzanita Research
