# Interactive benchmark results

**Open one edit session per drag.** On a compiled 48-panel layout, opening
the session and solving the initial position took 284 µs at the median.
Each subsequent move took 8 µs inside the bounds or 11 µs crossing them.
A fresh suggestion per move took about 250 µs on either path.

## What changed at 48 panels

Median / p95 in µs per operation. The same harness measured the
[previous solver](https://github.com/Manzanita-Research/effect-cassowary/commit/016468a43691a7964871b132ee3ef0b090e0e501)
and the [optimized solver](https://github.com/Manzanita-Research/effect-cassowary/commit/6ba0424a7c91bbaa7d206fe292bbbc7b5d71070f)
on the same machine.

| Operation | Before | After | Median speedup |
| --- | ---: | ---: | ---: |
| compile | 324.81 / 358.25 | 270.83 / 283.13 | 1.2× |
| setup | 851.77 / 913.21 | 283.79 / 401.29 | 3.0× |
| inside | 9.54 / 16.38 | 8.10 / 15.42 | 1.2× |
| crossing | 13.54 / 22.04 | 10.54 / 13.63 | 1.3× |
| fresh inside | 709.04 / 1027.63 | 251.08 / 281.29 | 2.8× |
| fresh crossing | 676.96 / 759.00 | 247.25 / 266.25 | 2.7× |
| add | 74.42 / 105.46 | 23.33 / 38.96 | 3.2× |
| remove | 51.60 / 80.79 | 28.88 / 44.08 | 1.8× |
| detect | 51.25 / 54.63 | 22.46 / 25.92 | 2.3× |
| reject | 1789.02 / 2088.79 | 1259.33 / 1572.63 | 1.4× |
| explain | 1660.73 / 1962.04 | 1225.50 / 1515.29 | 1.4× |

- **Session setup.** The solver now indexes columns before the initial fit.
  Each primal pivot can find candidate rows directly in its entering column.
  Later edits reuse the same index. A template gives every returned solution
  the same property layout. The solver still checks every residual.
- **One-off suggestions.** Building the index can outweigh its savings on
  a wide tableau with few preferences. The solver uses the existing rows
  for small requests. The fresh traces here include all fixed preferences.
- **Rule changes.** Snapshots share unchanged coefficient arrays and the
  variable registry. A write copies the affected data first. Removing a
  rule during an active session still requires reconstructing the rows
  and updating the column index. The removal benchmark measures a hard
  pin outside a session.
- **Failed edits.** This conflict involves three of the 193 rules. Public
  rejection includes explanation, so those measurements overlap.

## Comparison with Kiwi

At 48 panels, median setup took 284 µs here and 369 µs in Kiwi. Inside
the bounds, medians were 8.10 and 9.25 µs, with a lower p95 in Kiwi.
The crossing medians were essentially tied at 10.54 and 10.71 µs.

Kiwi was faster at compilation, addition and removal. It mutates a single
solver in place. It also had lower drag medians at four and sixteen panels.
Our 16-panel inside median rose from 3.54 to 3.79 µs in this pair of runs.
The traces cover a single editable width at one priority and exclude
browser rendering.

## Reproduction

Run `npm ci` and `npm run --silent bench` in a clean checkout with Git
history. See the [benchmark method](README.md) for the timing boundaries.
The before run used a local merge with the same tree as the linked previous
solver. All four engines passed the feasibility and objective checks before
timing. Each run used a fixed engine order on one machine. Drag cells pool
800 individual updates per path. Small differences can reflect runtime
and scheduling noise.

## Measurements

Current commit `6ba0424a7c91bbaa7d206fe292bbbc7b5d71070f`, Node v26.12.0, V8 14.6.202.34-node.39.
darwin 27.2.0 arm64, Apple M1, 8 logical CPUs, 8 GiB RAM.

Median / p95 in µs per operation. 20 warmup and 100 measured repetitions, eight updates per drag trace.

| Panels | Operation | v0.2.0 | v0.2.1 | Current | kiwi.js 1.1.3 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | compile | 6.17 / 8.13 | 20.65 / 22.08 | 22.75 / 28.92 | 5.96 / 6.46 |
| 4 | setup | 13.67 / 14.33 | 18.67 / 21.50 | 23.54 / 37.04 | 9.73 / 16.38 |
| 4 | inside | 13.29 / 15.42 | 18.38 / 20.17 | 1.67 / 4.29 | 0.75 / 1.17 |
| 4 | crossing | 14.42 / 20.71 | 18.58 / 21.21 | 4.17 / 5.46 | 1.08 / 1.54 |
| 4 | add | 8.33 / 9.08 | 8.25 / 9.38 | 4.79 / 5.71 | 2.63 / 3.13 |
| 4 | remove | 6.17 / 7.04 (recompile) | 8.27 / 8.88 (internal rebuild) | 4.92 / 7.42 (incremental) | 0.77 / 1.46 |
| 4 | detect | 6.50 / 7.04 | 5.29 / 6.00 | 2.79 / 3.29 | 4.04 / 4.88 |
| 4 | reject | 93.02 / 109.38 | 95.56 / 112.83 | 58.19 / 64.63 | unsupported |
| 4 | explain | 84.63 / 89.75 | 87.06 / 96.83 | 51.90 / 65.67 | unsupported |
| 16 | compile | 35.04 / 36.46 | 85.75 / 92.46 | 76.54 / 82.25 | 31.48 / 33.42 |
| 16 | setup | 81.67 / 91.46 | 95.98 / 110.50 | 67.13 / 71.21 | 46.63 / 50.92 |
| 16 | inside | 79.21 / 85.42 | 92.50 / 131.04 | 3.79 / 6.75 | 2.33 / 3.08 |
| 16 | crossing | 78.08 / 84.54 | 87.98 / 96.17 | 4.63 / 6.04 | 2.67 / 3.67 |
| 16 | add | 21.71 / 23.92 | 26.13 / 31.96 | 10.35 / 13.46 | 7.42 / 13.88 |
| 16 | remove | 40.50 / 43.54 (recompile) | 43.44 / 49.79 (internal rebuild) | 10.54 / 12.79 (incremental) | 1.58 / 1.67 |
| 16 | detect | 23.85 / 25.67 | 21.44 / 23.54 | 8.21 / 9.25 | 7.58 / 9.67 |
| 16 | reject | 1583.29 / 1935.63 | 1522.50 / 1847.25 | 295.31 / 335.21 | unsupported |
| 16 | explain | 1469.19 / 1809.17 | 1474.25 / 1811.46 | 277.29 / 288.25 | unsupported |
| 48 | compile | 230.15 / 237.63 | 377.35 / 388.58 | 270.83 / 283.13 | 189.23 / 207.50 |
| 48 | setup | 666.27 / 1230.54 | 683.06 / 1307.21 | 283.79 / 401.29 | 369.10 / 386.50 |
| 48 | inside | 614.67 / 838.04 | 683.17 / 930.13 | 8.10 / 15.42 | 9.25 / 11.75 |
| 48 | crossing | 614.38 / 872.58 | 649.63 / 885.17 | 10.54 / 13.63 | 10.71 / 14.00 |
| 48 | add | 100.54 / 111.08 | 103.81 / 126.08 | 23.33 / 38.96 | 15.81 / 18.71 |
| 48 | remove | 233.54 / 263.04 (recompile) | 234.83 / 261.46 (internal rebuild) | 28.88 / 44.08 (incremental) | 6.56 / 10.42 |
| 48 | detect | 90.31 / 96.71 | 89.19 / 93.92 | 22.46 / 25.92 | 26.88 / 28.92 |
| 48 | reject | 20316.92 / 20952.33 | 20197.71 / 21055.83 | 1259.33 / 1572.63 | unsupported |
| 48 | explain | 19966.40 / 20271.71 | 19851.25 / 20129.96 | 1225.50 / 1515.29 | unsupported |

Same revision using fresh `suggest` calls on a compiled snapshot

| Panels | Current fresh inside | Current fresh crossing |
| ---: | ---: | ---: |
| 4 | 16.25 / 22.92 | 13.96 / 16.04 |
| 16 | 52.00 / 56.04 | 49.25 / 53.13 |
| 48 | 251.08 / 281.29 | 247.25 / 266.25 |
