import { Function, Pipeable, Result, Schema } from "effect"
import type { System } from "./index.js"
import { invalid, own, type Conflict, Preference, Solution, type Rule, type Unstable } from "./model.js"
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
})
export interface EditOptions extends Schema.Schema.Type<typeof EditOptions> {}

type Update = Result.Result<EditSession, Unstable>

export interface EditSession extends Pipeable.Pipeable {
  /** Fitted values, which may differ from the requested targets. */
  readonly values: Solution
  /** Change one or more registered targets together, leaving this snapshot usable. */
  readonly suggestValues: (targets: Solution) => Update
  /** Revise a named rule without releasing any edit targets. */
  readonly remove: (id: string) => Result.Result<EditSession, Conflict | Unstable>
  readonly replace: (id: string, rule: Rule) => Result.Result<EditSession, Conflict | Unstable>
  /** Return the system with all successful rule revisions. */
  readonly endEdit: () => System
}

const validOptions = Schema.is(EditOptions)
const validTargets = Schema.is(Solution)

export function createSession(
  system: System,
  state: State,
  rules: readonly Rule[],
  options: EditOptions,
): Update {
  if (!validOptions(options)) return invalid("Invalid edit preferences or duplicate edit variable")
  const { variables, stays = [] } = options
  // Only the first group is addressable by name. A fixed stay may refer
  // to the same variable, and the optimizer may reorder its rows.
  const indices = new Map(variables.map(({ variable }, i) => [variable, i]))
  return Result.map(startEdit(state, [...variables, ...stays], rules), (handle) =>
    session(system, indices, handle))
}

function session(system: System, indices: ReadonlyMap<string, number>, handle: EditHandle): EditSession {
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
      return Result.map(handle.update(changes), (next) => session(system, indices, next))
    },
    remove: (id) => Result.gen(function* () {
      const revised = yield* system.remove(id)
      const next = yield* handle.revise(id)
      return session(revised, indices, next)
    }),
    replace: (id, input) => Result.gen(function* () {
      const revised = yield* system.replace(id, input)
      const next = yield* handle.revise(id, { ...own(input), id })
      return session(revised, indices, next)
    }),
    endEdit: () => system,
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

/** Release the edit variables and return the source system. */
export const endEdit = (self: EditSession): System => self.endEdit()
