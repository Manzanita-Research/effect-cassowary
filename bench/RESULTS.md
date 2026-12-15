# Interactive benchmark results

**Reuse one edit session for a drag.** At 48 panels, a move inside the
bounds took 9.46 µs at the median, and crossing bounds took 13.92 µs.
Fresh suggestions took 685 and 691 µs respectively on the same build.
Opening the session and solving the initial position took 850 µs.

## What changed at 48 panels

Median / p95 in µs per operation. Both runs used the same workload,
timing boundaries and result conversion for Kiwi.

| Operation | Before | After | Median speedup |
| --- | ---: | ---: | ---: |
| inside | 52.96 / 199.29 | 9.46 / 15.92 | 5.6× |
| crossing | 302.08 / 382.83 | 13.92 / 25.79 | 21.7× |
| setup | 1114.79 / 1723.46 | 849.90 / 944.08 | 1.3× |
| compile | 493.33 / 551.17 | 329.79 / 352.50 | 1.5× |
| add | 169.31 / 205.17 | 70.81 / 116.50 | 2.4× |
| remove | 149.48 / 193.88 | 57.29 / 78.92 | 2.6× |
| detect | 153.02 / 172.63 | 50.73 / 54.42 | 3.0× |
| reject | 29269.98 / 31135.54 | 1775.00 / 2056.46 | 16.5× |
| explain | 29335.90 / 30354.83 | 1757.75 / 2094.88 | 16.7× |

- **Repeated edits.** The CPU profile showed that copying rows and rebuilding
  the edit index accounted for about 45% of samples on the crossing path.
  Sessions now store the tableau by column, update constants and replace
  only columns touched by a pivot. Each move still returns a frozen solution
  and checks every constraint against the original coefficients.
- **Structural changes.** Compact rows make independent snapshots cheaper to
  copy. Kiwi mutates a single solver and remains faster at compilation,
  session setup, addition and removal. The removal benchmark uses a hard
  pin outside an edit session. Revising a rule during a drag also converts
  the optimized tableau back to rows and indexes it again after the change.
- **Failed edits.** The solver can now discard a run of irrelevant rules
  with one feasibility check. This helps when the conflict involves only
  three of the 193 rules. Savings depend on the order and number of
  relevant rules. Public rejection includes explanation, so the two
  measurements overlap.

## Comparison with Kiwi

The 48-panel inside medians were close at 9.46 µs here and 9.63 µs in
Kiwi. Kiwi took 11.96 µs crossing bounds and had lower p95 latencies on
both paths. It also had lower drag medians at four and sixteen panels.
The traces use one editable width and one priority. They do not compare
mixed strengths or measure browser rendering.

This run gives Kiwi a direct loop to write its result record. The previous
adapter built temporary arrays of key/value pairs. With that adapter, the
same optimized solver measured 9.75 and 13.83 µs against Kiwi's 15.33 and
17.21 µs. The direct loop gives a more useful comparison.

## Reproduction

See the [method and commands](README.md). The [tested build](https://github.com/Manzanita-Research/effect-cassowary/commit/85e0402b70f1c2606ab70e4d429cd2944d17f087)
includes the setup timing and direct Kiwi loop. For the before run, the
same harness loaded the [previous solver](https://github.com/Manzanita-Research/effect-cassowary/commit/bb04dc71c3c0366cef69ab13825c18e2a78ba2da)
built from its Git sources with the same locked dependencies.

All four engines passed the feasibility and objective checks before timing.
Each run used a fixed engine order on one machine. The drag cells pool 800
individual updates per path. Small differences can reflect runtime and
scheduling noise.

## Measurements

Current commit `85e0402b70f1c2606ab70e4d429cd2944d17f087`, Node v26.12.0, V8 14.6.202.34-node.39.
darwin 27.2.0 arm64, Apple M1, 8 logical CPUs, 8 GiB RAM.

Median / p95 in µs per operation. 20 warmup and 100 measured repetitions, eight updates per drag trace.

| Panels | Operation | v0.2.0 | v0.2.1 | Current | kiwi.js 1.1.3 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | compile | 5.96 / 7.67 | 20.15 / 22.58 | 23.46 / 33.17 | 6.08 / 6.75 |
| 4 | setup | 13.54 / 14.33 | 18.54 / 21.71 | 27.94 / 39.79 | 9.46 / 13.25 |
| 4 | inside | 13.21 / 17.54 | 18.42 / 22.33 | 1.75 / 4.92 | 0.75 / 1.17 |
| 4 | crossing | 12.75 / 16.21 | 17.21 / 21.46 | 2.58 / 4.17 | 1.08 / 1.58 |
| 4 | add | 6.83 / 11.67 | 8.02 / 10.17 | 7.29 / 8.17 | 2.58 / 3.13 |
| 4 | remove | 6.21 / 7.54 (recompile) | 6.88 / 7.83 (internal rebuild) | 6.40 / 10.63 (incremental) | 1.33 / 1.75 |
| 4 | detect | 8.67 / 10.29 | 6.67 / 9.38 | 3.96 / 4.63 | 3.92 / 5.42 |
| 4 | reject | 100.13 / 110.92 | 101.71 / 113.58 | 69.63 / 79.83 | unsupported |
| 4 | explain | 85.54 / 93.71 | 86.69 / 94.29 | 59.23 / 70.04 | unsupported |
| 16 | compile | 35.02 / 36.42 | 86.58 / 92.79 | 81.77 / 86.42 | 31.40 / 32.83 |
| 16 | setup | 99.56 / 110.29 | 105.71 / 112.54 | 137.08 / 172.13 | 51.31 / 60.75 |
| 16 | inside | 81.33 / 95.33 | 94.21 / 131.04 | 4.63 / 10.63 | 3.17 / 4.00 |
| 16 | crossing | 77.33 / 82.25 | 88.77 / 95.21 | 5.08 / 6.71 | 2.67 / 3.58 |
| 16 | add | 23.04 / 24.92 | 27.06 / 33.04 | 20.54 / 22.54 | 4.17 / 4.83 |
| 16 | remove | 35.71 / 37.92 (recompile) | 37.69 / 39.46 (internal rebuild) | 16.27 / 19.58 (incremental) | 1.58 / 2.46 |
| 16 | detect | 20.44 / 27.42 | 24.96 / 29.00 | 14.35 / 15.38 | 7.38 / 8.46 |
| 16 | reject | 1529.42 / 1910.63 | 1525.85 / 1884.21 | 359.06 / 409.29 | unsupported |
| 16 | explain | 1458.54 / 1804.42 | 1481.67 / 1791.63 | 340.62 / 379.71 | unsupported |
| 48 | compile | 231.31 / 245.13 | 379.00 / 393.96 | 329.79 / 352.50 | 187.92 / 196.13 |
| 48 | setup | 648.50 / 1199.88 | 678.25 / 1224.13 | 849.90 / 944.08 | 368.13 / 383.83 |
| 48 | inside | 619.27 / 845.04 | 653.73 / 892.33 | 9.46 / 15.92 | 9.63 / 11.79 |
| 48 | crossing | 612.42 / 850.88 | 650.50 / 871.88 | 13.92 / 25.79 | 11.96 / 15.79 |
| 48 | add | 101.65 / 120.13 | 104.21 / 133.08 | 70.81 / 116.50 | 15.98 / 18.83 |
| 48 | remove | 244.54 / 270.46 (recompile) | 257.27 / 429.17 (internal rebuild) | 57.29 / 78.92 (incremental) | 5.50 / 9.25 |
| 48 | detect | 92.96 / 102.33 | 91.69 / 102.00 | 50.73 / 54.42 | 22.04 / 27.88 |
| 48 | reject | 20191.52 / 20693.04 | 20410.31 / 21593.46 | 1775.00 / 2056.46 | unsupported |
| 48 | explain | 20271.69 / 20685.21 | 20001.67 / 20613.79 | 1757.75 / 2094.88 | unsupported |

Same revision using fresh `suggest` calls on a compiled snapshot

| Panels | Current fresh inside | Current fresh crossing |
| ---: | ---: | ---: |
| 4 | 20.58 / 25.29 | 17.08 / 20.71 |
| 16 | 99.08 / 116.88 | 96.58 / 115.21 |
| 48 | 684.75 / 1000.21 | 690.85 / 860.79 |
