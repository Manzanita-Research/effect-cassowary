# Effect Cassowary

Solve linear constraints in TypeScript with [Effect](https://effect.website). Set hard limits, give each variable a preferred value, and try edits against the same set of rules. When rules conflict, the solver returns the labels of the ones involved.

[Open the constraint playground](https://cassowary.manzanita.dev) to drag a quadrilateral, resize three columns or space points along a line. Choose **View code** to copy the TypeScript that reproduces the current solution.

## Install

The [v0.2.0 release](https://github.com/Manzanita-Research/effect-cassowary/releases/tag/v0.2.0) includes an ESM package with TypeScript declarations. Effect is its only peer dependency.

```sh
npm install 'effect@^4.2.1' https://github.com/Manzanita-Research/effect-cassowary/releases/download/v0.2.0/manzanita-effect-cassowary-0.2.0.tgz
```

## Fit a shape into a fixed span

A shape and a gap share 24 units. The gap must be at least 6. We prefer a width of 21 and a gap of 8, and each unit of lost width costs twice as much as a unit of lost gap.

```ts
import { Effect, Result } from "effect"
import * as C from "@manzanita/effect-cassowary"

const layout = {
  required: [
    { label: "span", coefficients: { width: 1, gap: 1 }, relation: "=", rhs: 24 },
    { label: "minimum gap", coefficients: { gap: 1 }, relation: ">=", rhs: 6 },
  ],
  stays: [
    { variable: "width", target: 21, weight: 2 },
    { variable: "gap", target: 8, weight: 1 },
  ],
} satisfies C.Problem

const fit: C.Solution = await Effect.runPromise(C.solve(layout))
console.log(fit) // { width: 18, gap: 6 }

const now = C.solveResult(layout)
if (Result.isSuccess(now)) console.log(now.success) // { width: 18, gap: 6 }
```

Each required rule compares a weighted sum of variables with `rhs` using `=`, `<=` or `>=`. The first rule above means `width + gap = 24`. Among feasible solutions, the solver minimizes the sum of `weight × |value − target|` across all stays. Weights are positive and share one priority level.

Both `solve` and `solveResult` validate unknown input with the same strict decoder. Use `solve` to defer work until the Effect runs, or `solveResult` for an immediate synchronous result. `Problem`, `Constraint`, `Preference` and `Solution` each export an Effect Schema and its TypeScript type.

## Try edits without changing the original

Continue with the imports and layout above. Compile trusted constraints once, then try a width of 19. That leaves only 5 units for the gap. A rejected edit gives back the same system, so the next attempt can start from it.

```ts
const width = (rhs: number): C.Constraint => ({
  label: "width", coefficients: { width: 1 }, relation: "=", rhs,
})

const preview = Result.gen(function* () {
  const base = yield* C.compile(layout.required)
  const first = yield* base.pipe(C.tryEdit(width(19), layout.stays))
  if (first._tag === "Rejected") {
    console.log(first.conflicts) // ["span", "minimum gap", "width"]
    return yield* C.tryEdit(first.system, width(16), layout.stays)
  }
  return first
})

if (Result.isSuccess(preview) && preview.success._tag === "Accepted") {
  console.log(preview.success.values) // { width: 16, gap: 8 }
}
```

`tryEdit` returns a `Result<EditOutcome, Unstable>`. Match on `_tag` or use `EditOutcome.$match`. An accepted edit includes the new system and fitted values. A rejected edit includes the original system and conflict labels. Numerical failures stay in the error channel.

## Compose hard constraints

Use `add` when an infeasible rule should fail the computation. Each successful addition creates a new snapshot. Each `suggest` explores fresh preferences from that snapshot.

```ts
const fixed = C.compile(layout.required).pipe(
  Result.flatMap(C.add(width(16))),
  Result.flatMap(C.suggest(layout.stays)),
)

const same = Result.gen(function* () {
  const base = yield* C.compile(layout.required)
  const child = yield* C.add(base, width(16))
  return yield* child.suggest(layout.stays)
})
```

Both forms produce the same solution. The v0.1 methods `system.add(rule)` and `system.suggest(stays)` still work. Keep an earlier system to undo an addition. To change or remove an arbitrary rule, compile the revised list. Treat input constraints as immutable.

## Validation and failures

| Failure | Meaning |
| --- | --- |
| `SchemaError` | Invalid input to `solve` or `solveResult`, including non-finite numbers, extra fields or non-positive weights. An invalid pivot budget also fails validation in `compile`. |
| `Conflict` | Required rules are infeasible. Dropping any one rule from the reported subset makes that subset feasible. Use distinct labels to tell rules apart. |
| `Unstable` | The solver could not establish a reliable result. Branch on `code` and use `reason` for display. |

The solver reports `NonFinite` for arithmetic overflow or a non-finite result, `PrecisionLoss` for a violated residual tolerance, `Unbounded` when the objective can improve but no row can leave the basis, and `PivotLimit` when another pivot would exceed the budget. Legacy errors constructed or decoded with only a reason receive `Unspecified`.

Set `maxPivots` on a problem or pass `compile(required, { maxPivots: 100 })` to lower the default limit of 10,000. Each optimization pass has its own budget, including feasibility checks during conflict reporting. A budget of zero permits solutions that require no pivots. Total work can span multiple passes.

## Scope

This is a subset of Cassowary for continuous linear problems. It uses a sparse tableau and a Phase I objective to find a feasible basis. Suggestions reuse that basis. Conflict reporting re-solves smaller subsets, so failed edits can cost more than successful ones.

Keep grid snapping, integer choices and nonlinear geometry in the calling application. The solver uses floating-point arithmetic. Scale your inputs to avoid very small coefficients or extreme magnitudes.

## Development

Use Node.js 24 or 26. Run `npm ci` and `npm test` to build, check the public types and run the tests. The suite compares weighted solutions against exhaustive search on 729 small problems where a continuous optimum lies on the integer grid. Run `npm pack` to build the installable archive.

[MIT](LICENSE) © Manzanita Research
