# Effect Cassowary

Solve linear constraints in TypeScript with [Effect](https://effect.website). Set hard limits, give each variable a preferred value, and try edits against the same set of rules. When rules conflict, the solver returns the labels of the ones involved.

[Open the constraint playground](https://cassowary.manzanita.dev) to drag a quadrilateral, resize three columns or space points along a line. Choose **View code** to copy the TypeScript that reproduces the current solution.

## Install

The [v0.2.1 release](https://github.com/Manzanita-Research/effect-cassowary/releases/tag/v0.2.1) includes an ESM package with TypeScript declarations. Effect is its only peer dependency.

```sh
npm install 'effect@^4.2.1' https://github.com/Manzanita-Research/effect-cassowary/releases/download/v0.2.1/manzanita-effect-cassowary-0.2.1.tgz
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

Each required rule compares a weighted sum of variables with `rhs` using `=`, `<=` or `>=`. The first rule above means `width + gap = 24`. Both stays have the default strength of `"weak"`, so their weights alone decide the trade-off.

Both `solve` and `solveResult` validate unknown input with the same strict decoder. Use `solve` to defer work until the Effect runs, or `solveResult` for an immediate synchronous result. `Problem`, `Constraint`, `Preference`, `Strength` and `Solution` each export an Effect Schema and its TypeScript type.

## Strength and weight

Required rules always hold. A stay's `strength` sets its priority. The solver minimizes the sum of `weight × |value − target|` for strong stays first, then medium, then weak. Each level can only choose among solutions tied at every stronger level. A positive `weight` sets the cost per unit of error within its level.

Run this example in the repository after `npm ci` and `npm run build`. The v0.2.1 archive above supports weight-only stays.

```sh
node --input-type=module <<'JS'
import { Result } from "effect"
import { solveResult } from "@manzanita/effect-cassowary"

const zeros = Array.from({ length: 101 }, () => ({ variable: "x", target: 0, weight: 1 }))
function drag(strength) {
  const target = { variable: "x", target: 100, weight: 100, strength }
  return Result.getOrThrow(solveResult({ required: [], stays: [target, ...zeros] })).x
}

console.log(drag("weak"))   // 0, because 101 outweighs 100
console.log(drag("strong")) // 100, regardless of the number of weak stays
JS
```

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

## Drag a variable across pointer events

Run [the TypeScript example](examples/drag.ts) with `node examples/drag.ts` after building the repository. The v0.2.1 archive predates this API.

Start with `system.beginEdit({ variables, stays })`. Each entry in `variables` is a `Preference` with an initial target, a positive weight and an optional strength (default `"weak"`). A registration can introduce a free variable. Optional `stays` are fixed preferences and can share names with the edit variables.

Read `session.values` for the fitted solution. Pass one target to `session.suggestValues({ width: 19 })` or several to `session.suggestValues({ x: 12, y: 8 })`. Omitted variables keep their last requested target even if a bound prevented the solver from reaching it.

Each update reuses the optimized tableau and returns a new session on success. Keep that session for the next pointer event or branch from any earlier one. With the layout above, the width stops at 18 and follows the pointer back to 16.

```ts
const drag = C.compile(layout.required).pipe(
  Result.flatMap(C.beginEdit({
    variables: [{ variable: "width", target: 14, strength: "strong", weight: 1 }],
  })),
  Result.flatMap(C.suggestValues({ width: 19 })),
  Result.flatMap(C.suggestValues({ width: 16 })),
)
if (Result.isSuccess(drag)) console.log(drag.success.values) // { width: 16, gap: 8 }
```

Both operations return `Result<EditSession, Unstable>`. Duplicate registrations, updates to unregistered names and invalid numbers fail with `InvalidInput`. A failed batch leaves every target unchanged, including on numerical errors or pivot exhaustion. Retry from the last successful session.

Call `session.endEdit()` to release the edit variables and fixed preferences. The returned system keeps the named rules and pins. Use `system.release(name)` to remove a hard pin separately.

### Fixed preferences and stays that follow a drag

Use `stays` for a fixed preference such as a column's preferred width. Use `trackingStays` to keep a point where the last successful edit left it. Both take the same `Preference` entries. Seed each tracking stay with its current position. After the initial fit and every successful update, its target becomes the solved position, even when a bound clips the pointer movement.

Suppose two points start at 10 and 30 and must stay at least 10 units apart. Dragging the left point to 50 pushes the right point to 60. When you drag back to 15, a fixed preference for 30 pulls the right point back to 30. A tracking stay keeps it at 60.

```ts
const positions = Result.gen(function* () {
  const points = yield* C.compile([
    { label: "minimum gap", coefficients: { right: 1, left: -1 }, relation: ">=", rhs: 10 },
  ])
  const current = { left: 10, right: 30 }
  const pointer = { variable: "left", target: current.left, strength: "strong", weight: 1 } as const
  const start = yield* points.beginEdit({
    variables: [pointer],
    trackingStays: Object.entries(current).map(([variable, target]) => ({ variable, target, weight: 1 })),
  })
  const pushed = yield* start.suggestValues({ left: 50 })
  const back = yield* pushed.suggestValues({ left: 15 })
  const next = yield* back.endEdit().beginEdit({ variables: [{ ...pointer, target: 5 }] })
  return [back.values, next.values] // [{ left: 15, right: 60 }, { left: 5, right: 60 }]
})
```

Keep the system returned by `endEdit()` to inherit tracking stays on the next drag. Pass `trackingStays: []` to clear them or supply a new list to replace them. Earlier snapshots keep their own positions. One-shot `suggest` and `tryEdit` still use only the preferences you pass in.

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

Both forms produce the same solution. The v0.1 methods `system.add(rule)` and `system.suggest(stays)` still work. Each snapshot owns its rows and coefficients. Keep an earlier snapshot to undo an edit.

## Revise named rules

Give a constraint a unique, nonempty `id` to edit it later. Labels can repeat. This example increases the minimum gap, pins the width and explores the result of releasing it.

```ts
const revisions = Result.gen(function* () {
  const [span, minimum] = layout.required
  const base = yield* C.compile([span, { ...minimum, id: "gap" }])
  const wider = yield* base.pipe(C.replace("gap", { ...minimum, rhs: 8 }))
  const fixed = yield* C.pin(wider, "width", 12)
  const free = yield* fixed.release("width")
  const relaxed = yield* C.remove(free, "gap")
  return [
    yield* fixed.suggest(layout.stays),   // { width: 12, gap: 12 }
    yield* free.suggest(layout.stays),    // { width: 16, gap: 8 }
    yield* relaxed.suggest(layout.stays), // { width: 21, gap: 3 }
  ]
})
```

`remove`, `replace`, `pin` and `release` work as methods, direct calls and pipeline steps. Replacement preserves the addressed ID and row position. You can replace a required rule with a soft rule or vice versa. An unknown or already removed ID fails with `Unstable` code `InvalidInput`.

Removal reuses the existing basis. A required rule needs at most one pivot to isolate its row. With `maxPivots: 0`, that pivot fails with `PivotLimit`. A replacement then inserts only the new rule. The next `suggest` optimizes the remaining soft rules and your preferences. Earlier snapshots keep their original rules and pivot budget.

During a drag, call `session.remove(id)` or `session.replace(id, rule)`. Both return `Result<EditSession, Conflict | Unstable>`. The new session reoptimizes immediately using the retained tableau, including targets the old rules prevented it from reaching. Removing a soft rule drops its penalty. Tracking stays use the last successful position. Call `endEdit()` on the new session to keep its rule changes.

```ts
const dragGap = Result.gen(function* () {
  const [span, minimum] = layout.required
  const base = yield* C.compile([span, { ...minimum, id: "gap", weight: 2 }])
  const held = yield* base.beginEdit({
    variables: [{ variable: "width", target: 21, weight: 1 }],
  })
  const wider = yield* held.replace("gap", { ...minimum, rhs: 8 })
  const free = yield* wider.remove("gap")
  return [held.values.width, wider.values.width, free.values.width] // [18, 16, 21]
})
```

Reserve IDs starting with `pin:` for pins. A pin adds a hard equality named `pin:<variable>`. Release removes that ID.

Conflicts and rejected edits include `ids` in the same order as `conflicts`. An unnamed rule contributes its label. Older serialized errors can omit `ids`.

When weighted costs tie at all three strengths, the solver chooses the lowest value for the first preferred variable in name order, then the next, within floating-point tolerance. For example, if both targets are zero with equal weights, `x + y = 10`, `x ≥ 3` and `y ≥ 2` give `x = 3` and `y = 7`. Only variables with stays or single-variable soft equations participate in this tie-break. All strengths and the tie-break share one pivot budget.

## Prefer a ratio or a bound

Using the repository build and imports from the first example, give two columns 30 units and aim for a 2∶1 split. The gap has room for at most 6 units, so it falls 2 short of the preferred minimum.

```ts
const columns = {
  required: [
    { label: "span", coefficients: { left: 1, right: 1 }, relation: "=", rhs: 30 },
    { label: "space", coefficients: { gap: 1 }, relation: "<=", rhs: 6 },
  ],
  soft: [
    { id: "ratio", label: "double", coefficients: { left: 1, right: -2 },
      relation: "=", rhs: 0, weight: 2, strength: "strong" },
    { id: "gap", label: "breathing room", coefficients: { gap: 1 },
      relation: ">=", rhs: 8, weight: 1 },
  ],
  stays: [],
} satisfies C.Problem

console.log(Result.getOrThrow(C.solveResult(columns))) // { left: 20, right: 10, gap: 6 }
```

Each `SoftConstraint` has a positive finite `weight` and an optional `strength` that defaults to `"weak"`. It competes with stays at the same strength. An equation costs its weight times the absolute difference between the two sides. A bound costs only the weighted excess above a maximum or shortfall below a minimum. Only required rules can conflict.

For snapshots, use `C.compile([...columns.required, ...columns.soft])`. A rule with a weight is soft. The same `add`, `tryEdit`, `replace` and `remove` operations work for both kinds of rules. IDs must be unique across both lists. Each `suggest` keeps the snapshot’s soft rules and supplies fresh stays.

## Validation and failures

| Failure | Meaning |
| --- | --- |
| `SchemaError` | Invalid input to `solve` or `solveResult`, including non-finite numbers, extra fields or non-positive weights. An invalid pivot budget also fails validation in `compile`. |
| `Conflict` | Required rules are infeasible. Dropping any one rule from the reported subset makes that subset feasible. Use distinct IDs to tell rules apart. |
| `Unstable` | The solver could not establish a reliable result. Branch on `code` and use `reason` for display. |

The solver reports `NonFinite` for arithmetic overflow or a non-finite result, `PrecisionLoss` for a violated residual tolerance, `Unbounded` when the objective can improve but no row can leave the basis, and `PivotLimit` when another pivot would exceed the budget. Legacy errors constructed or decoded with only a reason receive `Unspecified`.

The typed snapshot API returns `Unstable` with code `InvalidInput` for malformed rows or stays, duplicate IDs and edits targeting an unknown ID. Both `solve` and `solveResult` reject malformed problems, including duplicate IDs, with `SchemaError`.

Set `maxPivots` on a problem or pass `compile(required, { maxPivots: 100 })` to lower the default limit of 10,000. Each optimization pass has its own budget, including feasibility checks during conflict reporting. A budget of zero permits solutions that require no pivots. Total work can span multiple passes.

## Scope

This is a subset of Cassowary for continuous linear problems. It uses a sparse tableau and a Phase I objective to find a feasible basis. Each snapshot `suggest` starts from the required basis and fits a fresh objective. For repeated target changes, `beginEdit` and `suggestValues` retain the optimized basis and objective. Named removals and replacements update the tableau incrementally while preserving earlier snapshots.

Explaining a conflict can cost more than detecting it. The solver tests whether a conflict survives removing a group of required rules. It narrows inconclusive checks down to individual rules. The [interactive benchmark](bench/README.md) measures these costs separately alongside compilation, dragging and constraint changes.

Keep grid snapping, integer choices and nonlinear geometry in the calling application. The solver uses floating-point arithmetic. Scale your inputs to avoid very small coefficients or extreme magnitudes.

## Development

Use Node.js 24 or 26. Run `npm ci` and `npm test` to build, check the public types and run the tests. The suite compares weighted solutions against exhaustive search on 729 small problems where a continuous optimum lies on the integer grid. Run `npm pack` to build the installable archive.

[MIT](LICENSE) © Manzanita Research
