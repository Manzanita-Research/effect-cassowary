# Interactive solver benchmark

[Measured results and recommendation](RESULTS.md)

Use a clean checkout with Git history and Node 24 or 26. For a shallow
checkout, first fetch the release commits with `git fetch origin --tags`.

```sh
npm ci
node --test bench/layout.test.mjs
npm run bench -- --smoke
npm run --silent bench > results.md
```

Smoke runs four panels, one warmup and two measured repetitions without
printing timings. Run the full command on an idle machine. It emits a Markdown
table with the checkout SHA, runtime, OS, CPU and memory.

## Comparison

| Engine | Source | Repeated targets | Remove |
| --- | --- | --- | --- |
| v0.2.0 | [34d7936](https://github.com/Manzanita-Research/effect-cassowary/commit/34d7936937e469ca92de12f9f7395151a213a8df) | fresh `suggest` from compiled snapshot | explicitly recompile remaining rules |
| v0.2.1 | [4b3a742](https://github.com/Manzanita-Research/effect-cassowary/commit/4b3a74296a9a4d684a3f191337b025076fc4c75c) | fresh `suggest` | named `remove` rebuilds internally |
| Current | local build | `beginEdit` once, then `suggestValues` on each returned session | incremental named `remove` |
| kiwi.js 1.1.3 | locked dev dependency | one edit variable with `suggestValue` | `removeConstraint` |

The harness builds the two releases from Git objects in ignored `bench/dist`
with the same locked TypeScript and Effect as the checkout. Building requires
no branch changes. The npm package includes only the normal library build,
license, README and manifest.

## Workload and oracle

Each of 4, 16 or 48 panels has three variables and four required rules.
Width plus gap equals 24, width is at least 4, gap is at least 6 and each
right edge is the previous edge plus width, starting at zero. Drag the first
width from 12 through eight targets per trace.

| Trace | Targets |
| --- | --- |
| inside | 13, 14, 15, 16, 17, 16, 14, 12 |
| crossing | 18, 19, 16, 8, 4, 2, 6, 12 |

Only the first width is editable. Current uses the default weak priority
for both the edit and the fixed stays. Kiwi uses a weak edit and fixed
soft equalities. The releases receive the entire preference list on each
move. All four minimize the same weighted absolute error. The current
solver orders priorities strictly. Kiwi encodes them as finite scalar
multipliers, so mixed levels need not agree with strict lexicographic
priorities. Multiplying only its weak strength by each weight gives the same
objective here.

The first width has weight 3 and its gap prefers 12 with weight 1. The best
width is therefore the target clamped to [4, 18], or 10 when pinned.
Other widths prefer 8 + (panel index modulo 8) with unit weight. The last
gap also prefers 6 at unit weight. Every last width between its target and
18 gives the same total error. The oracle adds that unavoidable difference
to the first panel's minimum cost, allowing any coordinates with optimal cost.

Before timing anything, the harness checks each engine and size. It verifies
finite required residuals, weighted error at every target and the pinned and
released optima with absolute tolerance 1e-7. A rejected width of 19 must
conflict with the span and minimum gap. The original snapshot must survive.
A failed check stops the run.

## Timing boundaries

- **compile** starts with prepared native constraints and builds a feasible
  required system. Translation, variable construction and solution reads are
  outside this timer.
- **setup** starts with a compiled system and prepares the first solution
  at width 12. It includes registering the edit variable and fixed stays in
  the current build and Kiwi. The two releases use a fresh suggestion.
- **inside** and **crossing** time individual pointer updates including a
  solution record for every variable. Registration, the initial solve and
  preparation of all eight native inputs precede each trace. The preflight
  checks that initial solution and runs the same updates as the timer.
  Kiwi includes `updateVariables` and a loop writing values directly to a
  fresh record. Earlier results used `Array.from` and `Object.fromEntries`
  for this conversion, adding an allocation per variable.
- **add** inserts the feasible hard equality width = 10. **remove** deletes
  it from a prepared pinned system. Both time just the hard change, without
  a preference pass or solution read.
- **detect** times an impossible hard insertion alone. Cassowary uses
  internal tableau copy and insertion. Kiwi throws on insertion and the
  harness discards that solver. This measures detection only.
- **reject** times public `tryEdit`, including explanation and recovery.
  **explain** separately times the actual conflict reduction on the already
  infeasible list, exposed through an extra export in benchmark copies only.
  These timings overlap. Kiwi lacks equivalent explanation and recoverable
  rejection APIs, so both entries are unsupported.

The second table repeats both traces on the same current build with fresh
`suggest` calls. This controls for other changes since the releases. For
removal, the current compile row gives the cost of rebuilding the same set
of remaining rules. The harness measures `System.remove` on a hard pin.
It does not measure removal during an active edit session.

The full run uses 20 warmup and 100 measured repetitions per cell, yielding
800 measured pointer updates per drag cell and 100 samples elsewhere. The
clock is `process.hrtime.bigint()`. The median averages the middle pair for
even counts and p95 uses nearest rank. Garbage collection is left enabled.
