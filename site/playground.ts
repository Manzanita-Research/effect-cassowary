import { Effect, Result, Schema as S } from "effect"
import { Command, UiSchema } from "effect/ui"
import { fit, Frame, initial, Example, refresh, toggle } from "./examples.ts"

const pointer = { x: S.Number, y: S.Number, pointerId: S.Number }
const Drag = S.Struct({ ...pointer, row: S.String, before: Frame })
const Draft = S.Struct({ variable: S.String, text: S.String })
export const Model = S.Struct({
  frame: Frame,
  drag: S.NullOr(Drag),
  draft: S.NullOr(Draft),
  error: S.String,
  code: S.Boolean,
  copy: S.String,
})
export type Model = typeof Model.Type
export const M = UiSchema.TaggedEnum({
  Select: { example: Example },
  Toggle: { rule: S.String },
  Lock: { row: S.String },
  Start: { ...pointer, row: S.String },
  Move: pointer,
  End: { pointerId: S.Number },
  Nudge: { row: S.String, dx: S.Number, dy: S.Number },
  Draft: Draft.fields,
  Commit: {},
  Cancel: {},
  Dismiss: {},
  Code: {},
  Copy: { text: S.String },
  Copied: { message: S.String },
})
export type Msg = typeof M.Type
export const copyCode = Command.make("CopyCode", { args: { text: S.String } }, ({ text }) =>
  Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
    Effect.match({
      onSuccess: () => M.Copied({ message: "Copied" }),
      onFailure: () => M.Copied({ message: "Select code to copy" }),
    }),
  ),
)
export function start(example: Example): Model {
  return { frame: initial(example), drag: null, draft: null, error: "", code: false, copy: "" }
}

function apply(model: Model, result: ReturnType<typeof fit>, drag: Model["drag"] = null): Model {
  if (Result.isFailure(result)) {
    const failure = result.failure
    const error =
      failure._tag === "Conflict" ? "Conflict — " + failure.conflicts.join(" · ") : failure.reason
    return { ...model, error, draft: null, copy: "" }
  }
  return { ...model, frame: result.success, drag, draft: null, error: "", copy: "" }
}

function move(model: Model, base: Frame, row: string, dx: number, dy: number): Model {
  if (base.locks.includes(row)) return model
  const v = base.values
  const target: Record<string, number> = {}
  if (base.example === "split") {
    const key = row + "width"
    target[key] = Math.round(v[key] + (row === "A" ? dx : -dx))
  } else {
    target[row + "x"] = Math.round(v[row + "x"] + dx)
    if (base.example === "quad") target[row + "y"] = Math.round(v[row + "y"] + dy)
  }
  // Deltas start at pointerdown, while stays follow each successful move.
  return apply(model, fit(model.frame, target), model.drag)
}

export function update(m: Model, msg: Msg): Model {
  const { frame, drag, draft } = m
  switch (msg._tag) {
    case "Select":
      return start(msg.example)
    case "Lock":
      return apply(m, refresh({ ...frame, locks: toggle(frame.locks, msg.row) }))
    case "Toggle":
      return apply(m, refresh({ ...frame, rules: toggle(frame.rules, msg.rule) }))
    case "Draft":
      return { ...m, draft: msg, error: "" }
    case "Commit": {
      if (!draft) return m
      const value = Number(draft.text)
      if (!draft.text.trim() || !Number.isFinite(value))
        return { ...m, draft: null, error: "Enter a finite number." }
      return apply(
        m,
        fit(
          frame,
          {},
          {
            label: draft.variable + " = " + value,
            coefficients: { [draft.variable]: 1 },
            relation: "=",
            rhs: value,
          },
        ),
      )
    }
    case "Start":
      return drag ? m : { ...m, drag: { ...msg, before: frame }, error: "", draft: null }
    case "Move":
      return drag?.pointerId === msg.pointerId
        ? move(m, drag.before, drag.row, msg.x - drag.x, msg.y - drag.y)
        : m
    case "End":
      return drag?.pointerId === msg.pointerId ? { ...m, drag: null } : m
    case "Nudge":
      return move(m, frame, msg.row, msg.dx, msg.dy)
    case "Cancel":
      return { ...m, frame: drag?.before ?? frame, draft: null, drag: null, error: "" }
    case "Dismiss":
      return { ...m, error: "" }
    case "Code":
      return { ...m, code: !m.code, copy: "", drag: null }
    case "Copy":
      return m
    case "Copied":
      return { ...m, copy: msg.message }
  }
}
