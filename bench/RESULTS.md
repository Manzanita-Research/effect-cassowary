# Interactive benchmark results

**Use a retained edit session for repeated pointer updates.** At 48 panels,
the median inside the bounds was 59 µs, down from 655 µs on v0.2.0 and
918 µs with fresh `suggest` calls on the same build. Across bounds it was
301 µs, down from 626 µs and 891 µs respectively. The same-build speedups
were 15.5× and 3.0×. These numbers exclude session setup.

## Trade-offs

- **Drag latency varies by path.** Changing the target can leave the basis
  feasible. Crossing a bound can require dual simplex pivots and rebuilding
  the edit column index. Even inside the bounds, the 48-panel p95 was 283 µs,
  well above the 59 µs median. At four panels the inside p95 was slightly
  higher than v0.2.0 despite a lower median.
- **Use named removal for revisions.** At 48 panels, removing a pin took
  171 µs at the median versus 234 µs for the v0.2.0 rebuild, 240 µs for
  v0.2.1 removal and 491 µs to compile the remaining rules on the current
  build. The incremental path still copies the tableau and can pivot. At
  four panels it was slower than either release's rebuild.
- **Compilation, addition and fresh suggestions regressed.** At 48 panels,
  median compile and add times were 2.0× and 1.7× v0.2.0. The current solver
  validates and owns input rows, maintains removal markers and preserves
  independent snapshots. A fresh fit also handles ordered priorities and
  deterministic ties. This run does not isolate the cost of each feature.
  Kiwi was faster at the median on every comparable operation. It mutates
  its solver in place and uses scalar priorities.
- **Keep hard rejection off the pointer path when possible.** At 48 panels,
  detection took 0.17 ms, explanation took 28.95 ms and public rejection
  took 30.28 ms at the median, up from 20.23 ms on v0.2.0. Explanation
  tests subsets of the 193 rules by repeatedly building feasible bases.
  Profile that work first for applications that frequently reject edits.
  The public call includes explanation. The separate measurements overlap.

## Reproduction

The [method and commands](README.md) use the actual v0.2.0 and v0.2.1 Git
releases, Effect 4.2.1, TypeScript 7.0.2 and kiwi.js 1.1.3. The [tested
harness](https://github.com/Manzanita-Research/effect-cassowary/commit/d08d5d20c5a7f5718c2496be25fd69192276d9fd)
used the unchanged solver from [25f093e](https://github.com/Manzanita-Research/effect-cassowary/commit/25f093e781a461b06721a53d42228fd1c79eadef).
Run `npm ci` and `npm run --silent bench` in a clean checkout with Git history.

All engines passed the feasibility and objective checks before timing.
This is one serial run on a single machine with a fixed engine order.
Each drag cell pools 800 individual pointer updates, and other cells have
100 samples. Small differences can reflect runtime and scheduling noise.
The traces cover a single editable width at one priority.

## Measurements

Current commit `d08d5d20c5a7f5718c2496be25fd69192276d9fd`, Node v26.12.0, V8 14.6.202.34-node.39.
darwin 27.2.0 arm64, Apple M1, 8 logical CPUs, 8 GiB RAM.

Median / p95 in µs per operation. 20 warmup and 100 measured repetitions, eight updates per drag trace.

| Panels | Operation | v0.2.0 | v0.2.1 | Current | kiwi.js 1.1.3 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | compile | 5.98 / 8.42 | 19.81 / 22.79 | 23.44 / 30.46 | 5.88 / 6.75 |
| 4 | inside | 13.33 / 14.83 | 19.21 / 28.63 | 6.40 / 15.33 | 2.38 / 3.08 |
| 4 | crossing | 15.29 / 18.29 | 17.40 / 19.63 | 11.69 / 14.13 | 1.88 / 2.46 |
| 4 | add | 6.96 / 7.92 | 7.98 / 10.13 | 10.90 / 11.92 | 2.63 / 3.25 |
| 4 | remove | 7.08 / 8.71 (recompile) | 6.77 / 9.04 (internal rebuild) | 8.79 / 11.29 (incremental) | 1.12 / 1.50 |
| 4 | detect | 5.38 / 6.00 | 5.04 / 5.50 | 7.54 / 8.42 | 4.04 / 4.63 |
| 4 | reject | 96.88 / 122.00 | 95.19 / 111.96 | 127.50 / 146.08 | unsupported |
| 4 | explain | 87.52 / 99.58 | 85.23 / 95.96 | 112.21 / 151.17 | unsupported |
| 16 | compile | 35.25 / 41.13 | 85.92 / 92.46 | 99.23 / 110.29 | 32.94 / 43.54 |
| 16 | inside | 79.67 / 88.58 | 92.58 / 132.13 | 15.33 / 38.71 | 5.21 / 6.17 |
| 16 | crossing | 78.96 / 88.38 | 88.31 / 97.38 | 50.19 / 65.96 | 5.63 / 9.71 |
| 16 | add | 23.42 / 26.33 | 27.56 / 33.71 | 37.46 / 40.21 | 4.21 / 4.79 |
| 16 | remove | 40.04 / 44.54 (recompile) | 41.92 / 46.58 (internal rebuild) | 30.17 / 35.17 (incremental) | 1.58 / 1.67 |
| 16 | detect | 20.75 / 24.67 | 21.73 / 24.67 | 31.04 / 31.96 | 7.23 / 8.21 |
| 16 | reject | 1513.10 / 1871.71 | 1512.37 / 1851.29 | 2107.10 / 2428.46 | unsupported |
| 16 | explain | 1459.81 / 1819.88 | 1462.77 / 1815.13 | 2047.58 / 2381.50 | unsupported |
| 48 | compile | 242.69 / 249.88 | 401.44 / 438.00 | 490.52 / 557.71 | 189.50 / 216.63 |
| 48 | inside | 655.06 / 1001.25 | 723.58 / 1127.29 | 59.29 / 283.17 | 14.83 / 17.00 |
| 48 | crossing | 626.29 / 886.75 | 674.00 / 968.17 | 300.58 / 376.67 | 16.58 / 20.04 |
| 48 | add | 97.96 / 105.63 | 101.13 / 127.21 | 170.10 / 263.50 | 15.88 / 19.04 |
| 48 | remove | 234.02 / 249.58 (recompile) | 239.69 / 265.71 (internal rebuild) | 170.62 / 226.17 (incremental) | 5.71 / 11.17 |
| 48 | detect | 99.15 / 166.83 | 99.38 / 107.33 | 168.33 / 233.17 | 26.38 / 35.67 |
| 48 | reject | 20229.15 / 21203.71 | 20144.13 / 21401.00 | 30284.10 / 33793.83 | unsupported |
| 48 | explain | 20357.25 / 23852.42 | 21150.25 / 31344.04 | 28946.27 / 29682.63 | unsupported |

Same revision using fresh `suggest` calls on a compiled snapshot

| Panels | Current fresh inside | Current fresh crossing |
| ---: | ---: | ---: |
| 4 | 25.71 / 32.33 | 22.67 / 26.25 |
| 16 | 121.83 / 147.21 | 117.81 / 130.17 |
| 48 | 917.92 / 1332.63 | 890.77 / 1138.58 |
