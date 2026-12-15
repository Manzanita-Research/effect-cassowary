import { execFileSync } from "node:child_process"
import { appendFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs"
import { Option, Result } from "effect"
import kiwi from "kiwi.js"

export const releases = {
  "v0.2.0": "34d7936937e469ca92de12f9f7395151a213a8df",
  "v0.2.1": "4b3a74296a9a4d684a3f191337b025076fc4c75c",
}

function build(name) {
  const dir = `bench/dist/${name}`
  if (name === "current") {
    cpSync("dist", `${dir}/dist`, { recursive: true })
  } else {
    mkdirSync(`${dir}/src`, { recursive: true })
    for (const file of ["package.json", "tsconfig.json", "src/index.ts", "src/model.ts", "src/tableau.ts"]) {
      writeFileSync(`${dir}/${file}`, execFileSync("git", ["show", `${releases[name]}:${file}`]))
    }
    execFileSync("tsc", ["-p", dir], { stdio: "inherit" })
  }
  // Expose the actual deletion pass only in the ignored benchmark copy.
  appendFileSync(`${dir}/dist/index.js`, "\nexport { conflict }\n")
}

function unwrap(result) {
  if (Result.isFailure(result)) throw result.failure
  return result.success
}

function freshDrag(state, initial) {
  return {
    initialValues: unwrap(state.suggest(initial)),
    prepare: (stays) => () => unwrap(state.suggest(stays)),
  }
}

function retainedDrag(state, initial) {
  // All preferences use the default weak priority. Only width0 changes.
  const [edit, ...stays] = initial
  let session = unwrap(state.beginEdit({ variables: [edit], stays }))
  return {
    initialValues: session.values,
    prepare([{ variable, target }]) {
      const targets = { [variable]: target }
      return () => {
        session = unwrap(session.suggestValues(targets))
        return session.values
      }
    },
  }
}

export async function cassowary(name) {
  build(name)
  const { compile, tryEdit, conflict } = await import(`./dist/${name}/dist/index.js`)
  const tableau = await import(`./dist/${name}/dist/tableau.js`)
  const { pivotLimit } = await import(`./dist/${name}/dist/model.js`)
  return ({ required, pin, invalid }) => {
    const system = () => unwrap(compile(required))
    const infeasible = [...required, invalid]
    return {
      name,
      compile: system,
      read: (state) => unwrap(state.suggest([])),
      add: (state) => unwrap(state.add(pin)),
      remove: name === "v0.2.0" ? system : (state) => unwrap(state.remove(pin.id)),
      drag: name === "current" ? retainedDrag : freshDrag,
      control: name === "current" ? freshDrag : undefined,
      detect() {
        const base = Option.getOrThrow(unwrap(tableau.build(required, pivotLimit)))
        return () => unwrap(tableau.constrain(tableau.copy(base), invalid))
      },
      reject(state) {
        return unwrap(tryEdit(state, invalid, []))
      },
      explain() {
        const result = conflict(infeasible, pivotLimit)
        if (Result.isSuccess(result)) throw new Error("Expected conflict")
        if (result.failure._tag !== "Conflict") throw result.failure
        return result.failure.conflicts
      },
    }
  }
}

export function kiwiSolver({ required, pin, invalid }) {
  const variables = new Map()
  function variable(name) {
    if (!variables.has(name)) variables.set(name, new kiwi.Variable(name))
    return variables.get(name)
  }
  function translate({ coefficients, relation, rhs }) {
    const terms = Object.entries(coefficients).map(([k, n]) => [n, variable(k)])
    const op = { "=": kiwi.Operator.Eq, ">=": kiwi.Operator.Ge, "<=": kiwi.Operator.Le }
    return new kiwi.Constraint(new kiwi.Expression(...terms), op[relation], rhs)
  }
  const rules = required.map(translate)
  const added = translate(pin)
  const impossible = translate(invalid)
  function compile() {
    const solver = new kiwi.Solver()
    for (const rule of rules) solver.addConstraint(rule)
    return solver
  }
  function read(solver) {
    solver.updateVariables()
    // Both engines return a new record of the layout's width, gap and
    // edge values. Avoid charging Kiwi for temporary key/value arrays.
    const values = {}
    for (const [name, v] of variables) values[name] = v.value()
    return values
  }
  return {
    name: "Kiwi",
    compile,
    read,
    add(solver) {
      solver.addConstraint(added)
      return solver
    },
    remove(solver) {
      solver.removeConstraint(added)
      return solver
    },
    drag(solver, [edit, ...stays]) {
      const width = variable(edit.variable)
      solver.addEditVariable(width, edit.weight * kiwi.Strength.weak)
      for (const p of stays) {
        solver.addConstraint(new kiwi.Constraint(
          variable(p.variable), kiwi.Operator.Eq, p.target, p.weight * kiwi.Strength.weak,
        ))
      }
      solver.suggestValue(width, edit.target)
      return {
        initialValues: read(solver),
        prepare: ([{ target }]) => () => {
          solver.suggestValue(width, target)
          return read(solver)
        },
      }
    },
    detect() {
      // Discard the solver after a failed insertion.
      const solver = compile()
      return () => {
        try {
          solver.addConstraint(impossible)
          return true
        } catch (error) {
          if (error.message !== "unsatisfiable constraint") throw error
          return false
        }
      }
    },
  }
}
