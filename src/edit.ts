import { Function, Pipeable, Result, Schema } from "effect"
import type { System } from "./index.js"
import { invalid, Preference, Solution, type Rule, type Unstable } from "./model.js"
import { startEdit, type EditHandle, type State } from "./tableau.js"

export const EditOptions = Schema.Struct({
  /** Initial targets. Each variable can be registered once per session. */
  variables: Schema.Array(Preference).check(Schema.makeFilter((variables) => {
    const names = new Set<string>()
    for (const { variable } of variables) {
      if (names.has(variable)) return "Duplicate edit variable " + variable
      names.add(variable)
    }
    return true
  })),
  /** Fixed preferences, independent of the editable targets. */
  stays: Schema.optionalKey(Schema.Array(Preference)),
  /** Seed once, then follow each successful solution. Omit to inherit, or pass [] to clear. */
  trackingStays: Schema.optionalKey(Schema.Array(Preference)),
})
export interface EditOptions extends Schema.Schema.Type<typeof EditOptions> {}

type Update = Result.Result<EditSession, Unstable>

export interface EditSession extends Pipeable.Pipeable {
  /** Fitted values, which may differ from the requested targets. */
  readonly values: Solution
  /** Change one or more registered targets together, leaving this snapshot usable. */
  readonly suggestValues: (targets: Solution) => Update
  /** Release edit variables and keep tracking stays for the next session. */
  readonly endEdit: () => System
}

const validOptions = Schema.is(EditOptions)
const validTargets = Schema.is(Solution)

export function createSession(
  state: State,
  rules: readonly Rule[],
  options: EditOptions,
  inherited: readonly Preference[],
  release: (stays: readonly Preference[]) => System,
): Update {
  if (!validOptions(options)) return invalid("Invalid edit preferences or duplicate edit variable")
  const { variables, stays = [], trackingStays = inherited } = options
  // Only the first group is addressable by name. A fixed stay may refer
  // to the same variable, and the optimizer may reorder its rows.
  const indices = new Map(variables.map(({ variable }, i) => [variable, i]))
  const tracking = trackingStays.map((stay) => ({ ...stay }))
  const offset = variables.length + stays.length
  return Result.map(startEdit(state, [...variables, ...stays, ...tracking], rules), (handle) =>
    session({ indices, tracking, offset, release }, handle))
}

interface Registration {
  readonly indices: ReadonlyMap<string, number>
  readonly tracking: readonly Preference[]
  readonly offset: number
  readonly release: (stays: readonly Preference[]) => System
}

function session(registration: Registration, handle: EditHandle): EditSession {
  const { indices, tracking, offset, release } = registration
  return Object.freeze<EditSession>({
    pipe: Pipeable.Prototype.pipe,
    values: handle.values,
    suggestValues(targets) {
      if (!validTargets(targets)) return invalid("Invalid edit targets")
      const changes = new Map<number, number>()
      for (const [name, target] of Object.entries(targets)) {
        const index = indices.get(name)
        if (index === undefined) return invalid("Unknown edit variable " + name)
        changes.set(index, target)
      }
      // The immutable solution is this session's stay targets. Apply them
      // alongside the next edit so the whole move shares one pivot budget.
      for (const [i, stay] of tracking.entries())
        changes.set(offset + i, handle.values[stay.variable])
      return Result.map(handle.update(changes), (next) => session(registration, next))
    },
    endEdit: () => release(tracking.map((stay) => ({ ...stay, target: handle.values[stay.variable] }))),
  })
}

/** Register a set of editable targets and solve their initial positions. */
export const beginEdit: {
  (options: EditOptions): (self: System) => Update
  (self: System, options: EditOptions): Update
} = Function.dual(2, (self: System, options: EditOptions) => self.beginEdit(options))

/** Update a session atomically. Omitted variables keep their requested targets. */
export const suggestValues: {
  (targets: Solution): (self: EditSession) => Update
  (self: EditSession, targets: Solution): Update
} = Function.dual(2, (self: EditSession, targets: Solution) => self.suggestValues(targets))

/** Release edit variables, retaining the last solved positions of tracking stays. */
export const endEdit = (self: EditSession): System => self.endEdit()
