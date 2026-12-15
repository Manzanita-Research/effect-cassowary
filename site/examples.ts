import { Result, Schema as S } from "effect"
import * as C from "@manzanita/effect-cassowary"

export const Example = S.Literals(["quad", "split", "space"])
export type Example = typeof Example.Type
export const examples = {
  quad: {
    name: "Quadrilateral",
    rows: ["A", "B", "C", "D"],
    fields: ["x", "y"],
    rules: ["Connect midpoints", "Horizontal edges", "Vertical edges"],
    defaults: ["Connect midpoints"],
    start: { Ax: 202, Ay: 64, Bx: 678, By: 130, Cx: 542, Cy: 378, Dx: 94, Dy: 300 },
    hint: "The pink shape joins the four midpoints. It stays a parallelogram as you drag.",
  },
  split: {
    name: "Split layout",
    rows: ["A", "B", "C"],
    fields: ["width"],
    rules: ["Match outer widths", "Center at least 240", "Left at least 180"],
    defaults: ["Center at least 240"],
    start: { Awidth: 170, Bwidth: 298, Cwidth: 148 },
    hint: "Drag a divider. The three widths always add up to 616 units.",
  },
  space: {
    name: "Spacing",
    rows: ["A", "B", "C", "D"],
    fields: ["x"],
    rules: ["Equal spacing", "Center group", "At least 144 apart"],
    defaults: ["Equal spacing"],
    start: { Ax: 115, Bx: 305, Cx: 495, Dx: 685 },
    hint: "Drag a point to redistribute the gaps. Lock a point to hold it still.",
  },
} as const

// Keep the reusable rules separate from the one-off equality in a numeric replay.
export class Layout {
  readonly required: readonly C.Constraint[]
  readonly system: C.System

  constructor(required: readonly C.Constraint[], system: C.System) {
    this.required = required
    this.system = system
  }
}

export const Frame = S.Struct({
  example: Example,
  rules: S.Array(S.String),
  locks: S.Array(S.String),
  values: C.Solution,
  layout: S.instanceOf(Layout),
  problem: C.Problem,
})
export type Frame = typeof Frame.Type
type Settings = Pick<Frame, "example" | "rules" | "locks" | "values">
export const toggle = (keys: readonly string[], key: string) =>
  keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]

function constraints({ example, rules, locks, values }: Settings) {
  const required: C.Constraint[] = []
  function rule(label: string, coefficients: C.Solution, relation: C.Constraint["relation"], rhs: number) {
    required.push({ label, coefficients, relation, rhs })
  }
  const bounds = (key: string, min: number, max: number) => {
    rule(key + " ≥ " + min, { [key]: 1 }, ">=", min)
    rule(key + " ≤ " + max, { [key]: 1 }, "<=", max)
  }
  const { rows, fields } = examples[example]
  for (const row of rows)
    for (const field of fields) {
      const key = row + field
      if (field === "width") rule(key + " ≥ 80", { [key]: 1 }, ">=", 80)
      else bounds(key, 48, field === "x" ? 752 : 392)
      if (locks.includes(row)) rule("Locked " + row, { [key]: 1 }, "=", values[key])
    }
  if (example === "quad") {
    for (const [axis, first, last] of [
      ["x", "AD", "BC"],
      ["y", "AB", "DC"],
    ]) {
      for (const a of first)
        for (const b of last)
          rule(a + " before " + b + " on " + axis, { [b + axis]: 1, [a + axis]: -1 }, ">=", 72)
      for (const edge of ["AB", "BC", "CD", "DA"]) {
        const a = edge[0] + axis,
          b = edge[1] + axis
        if (rules.includes("Connect midpoints"))
          rule(edge + " midpoint " + axis, { [edge + axis]: 2, [a]: -1, [b]: -1 }, "=", 0)
        const align = axis === "x" ? "Vertical edges" : "Horizontal edges"
        if (rules.includes(align) && (axis === "x" ? ["BC", "DA"] : ["AB", "CD"]).includes(edge))
          rule(align + " " + edge, { [a]: 1, [b]: -1 }, "=", 0)
      }
    }
  } else if (example === "split") {
    rule("Total width", { Awidth: 1, Bwidth: 1, Cwidth: 1 }, "=", 616)
    if (rules.includes("Match outer widths")) rule("Matching sides", { Awidth: 1, Cwidth: -1 }, "=", 0)
    if (rules.includes("Center at least 240")) rule("Center minimum", { Bwidth: 1 }, ">=", 240)
    if (rules.includes("Left at least 180")) rule("Left minimum", { Awidth: 1 }, ">=", 180)
  } else {
    for (const edge of ["AB", "BC", "CD"]) {
      rule(
        edge + " gap",
        { [edge[1] + "x"]: 1, [edge[0] + "x"]: -1 },
        ">=",
        rules.includes("At least 144 apart") ? 144 : 64,
      )
    }
    if (rules.includes("Equal spacing")) {
      rule("AB = BC", { Ax: 1, Bx: -2, Cx: 1 }, "=", 0)
      rule("BC = CD", { Bx: 1, Cx: -2, Dx: 1 }, "=", 0)
    }
    if (rules.includes("Center group")) rule("Centered", { Ax: 1, Dx: 1 }, "=", 800)
  }
  return required
}

export function refresh(settings: Settings) {
  const required = constraints(settings)
  return Result.flatMap(C.compile(required), (system) =>
    fit({ ...settings, layout: new Layout(required, system) }),
  )
}

function preferences(example: Example, values: C.Solution, targets: C.Solution) {
  const { rows, fields } = examples[example]
  const variables: C.Preference[] = []
  const trackingStays: C.Preference[] = []
  for (const row of rows) {
    for (const field of fields) {
      const variable = row + field
      const target = targets[variable]
      if (target !== undefined) variables.push({ variable, target, strength: "strong", weight: 1 })
      else trackingStays.push({
        variable,
        target: values[variable],
        strength: "weak",
        weight: field === "width" && row !== "B" ? 2 : 1,
      })
    }
  }
  return { variables, trackingStays }
}

export function beginDrag(frame: Frame, row: string) {
  const targets = Object.fromEntries(examples[frame.example].fields.map((field) => {
    const variable = row + field
    return [variable, frame.values[variable]]
  }))
  return frame.layout.system.beginEdit(preferences(frame.example, frame.values, targets))
}

// Replay the targets used for this solve, before tracking advances to the new values.
export function replayStays(example: Example, previous: C.Solution, targets: C.Solution) {
  const { variables, trackingStays } = preferences(example, previous, targets)
  return [...variables, ...trackingStays]
}

// Keyboard and numeric edits are one-shot. A numeric equality belongs only to its replay.
export function fit(model: Settings & { layout: Layout }, targets: C.Solution = {}, exact?: C.Constraint) {
  const stays = replayStays(model.example, model.values, targets)
  const { required, system } = model.layout
  return Result.gen(function* () {
    if (exact) {
      const edit = yield* system.pipe(C.tryEdit(exact, stays))
      if (edit._tag === "Rejected")
        return yield* Result.fail(new C.Conflict({ conflicts: edit.conflicts, ids: edit.ids ?? edit.conflicts }))
      return { ...model, values: edit.values, problem: { required: [...required, exact], stays } }
    }
    const values = yield* system.pipe(C.suggest(stays))
    return { ...model, values, problem: { required, stays } }
  })
}

export function initial(example: Example): Frame {
  const { start, defaults } = examples[example]
  return Result.getOrThrow(refresh({ example, locks: [], rules: defaults, values: start }))
}

export function replayNote(version: string) {
  if (version === "0.2.1") return "v0.2.1 lacks strength support. Run this example from the main branch."
}

export function source(problem: C.Problem, version: string) {
  const note = replayNote(version)
  const instructions = note ? [
    "// " + note,
    "// Clone https://github.com/Manzanita-Research/effect-cassowary",
    "// Save as replay.ts in the repository root and run with Node 24 or 26",
    "// npm ci && npm run build && node replay.ts",
    "",
  ] : []
  const rows = problem.required.map(({ label, coefficients, relation, rhs }) => {
    const terms = Object.entries(coefficients)
      .map(([key, n]) => key + ": " + n)
      .join(", ")
    return `    rule(${JSON.stringify(label)}, { ${terms} }, "${relation}", ${rhs}),`
  })
  const stays = problem.stays.map(
    ({ variable, target, strength = "weak", weight }) =>
      `    { variable: "${variable}", target: ${target}, strength: "${strength}", weight: ${weight} },`,
  )
  return [
    ...instructions,
    'import { Result } from "effect"',
    'import { solveResult, type Constraint } from "@manzanita/effect-cassowary"',
    "",
    "const rule = (label: string, coefficients: Record<string, number>,",
    '  relation: Constraint["relation"], rhs: number): Constraint =>',
    "  ({ label, coefficients, relation, rhs })",
    "",
    "const result = solveResult({",
    "  required: [",
    ...rows,
    "  ],",
    "  stays: [",
    ...stays,
    "  ],",
    "})",
    "",
    "console.log(Result.getOrThrow(result))",
  ].join("\n")
}
