import { Effect, Result, Schema as S } from "effect"
import { Command, UiSchema } from "effect/ui"
import type { EditSession, Unstable, Conflict } from "@manzanita/effect-cassowary"
import { beginDrag, fit, Frame, initial, Example, Layout, refresh, replayStays, toggle } from "./examples.ts"

const pointer = { x: S.Number, y: S.Number, pointerId: S.Number }
const Session = S.declare((u): u is EditSession =>
  typeof u === "object" && u !== null && "suggestValues" in u && "endEdit" in u && "values" in u,
)
const Drag = S.Struct({ ...pointer, row: S.String, before: Frame, session: Session })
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

function reject(model: Model, failure: Conflict | Unstable): Model {
  const error =
    failure._tag === "Conflict" ? "Conflict — " + failure.conflicts.join(" · ") : failure.reason
  return { ...model, error, draft: null, copy: "" }
}

function apply(model: Model, result: ReturnType<typeof fit>): Model {
  if (Result.isFailure(result)) return reject(model, result.failure)
  return { ...model, frame: result.success, drag: null, draft: null, error: "", copy: "" }
}

function targets(base: Frame, row: string, dx: number, dy: number) {
  const v = base.values
  const target: Record<string, number> = {}
  if (base.example === "split") {
    const key = row + "width"
    target[key] = Math.round(v[key] + (row === "A" ? dx : -dx))
  } else {
    target[row + "x"] = Math.round(v[row + "x"] + dx)
    if (base.example === "quad") target[row + "y"] = Math.round(v[row + "y"] + dy)
  }
  return target
}

function release(model: Model): Model {
  const { drag, frame } = model
  if (!drag) return model
  const layout = new Layout(frame.layout.required, drag.session.endEdit())
  return { ...model, frame: { ...frame, layout }, drag: null }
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
    case "Start": {
      if (drag || frame.locks.includes(msg.row)) return m
      const edit = beginDrag(frame, msg.row)
      if (Result.isFailure(edit)) return reject(m, edit.failure)
      return { ...m, drag: { ...msg, before: frame, session: edit.success }, error: "", draft: null }
    }
    case "Move": {
      if (!drag || drag.pointerId !== msg.pointerId) return m
      const target = targets(drag.before, drag.row, msg.x - drag.x, msg.y - drag.y)
      const edit = drag.session.suggestValues(target)
      if (Result.isFailure(edit)) return reject(m, edit.failure)
      const stays = replayStays(frame.example, drag.session.values, target)
      const problem = { required: frame.layout.required, stays }
      return {
        ...m,
        frame: { ...frame, values: edit.success.values, problem },
        drag: { ...drag, session: edit.success },
        error: "",
        copy: "",
      }
    }
    case "End":
      return drag?.pointerId === msg.pointerId ? release(m) : m
    case "Nudge":
      return drag || frame.locks.includes(msg.row)
        ? m
        : apply(m, fit(frame, targets(frame, msg.row, msg.dx, msg.dy)))
    case "Cancel":
      return { ...m, frame: drag?.before ?? frame, draft: null, drag: null, error: "" }
    case "Dismiss":
      return { ...m, error: "" }
    case "Code":
      return { ...release(m), code: !m.code, copy: "" }
    case "Copy":
      return m
    case "Copied":
      return { ...m, copy: msg.message }
  }
}
