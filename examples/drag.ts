import { Result } from "effect"
import * as C from "@manzanita/effect-cassowary"

const drag = Result.gen(function* () {
  const layout = yield* C.compile([
    { label: "span", coefficients: { width: 1, gap: 1 }, relation: "=", rhs: 24 },
    { label: "minimum gap", coefficients: { gap: 1 }, relation: ">=", rhs: 6 },
  ])
  const start = yield* layout.beginEdit({
    variables: [{ variable: "width", target: 14, strength: "strong", weight: 1 }],
  })

  // Use the last successful session for the next pointer event.
  const edge = yield* start.suggestValues({ width: 19 })
  console.log(edge.values) // { width: 18, gap: 6 }
  const back = yield* edge.suggestValues({ width: 16 })
  console.log(back.values) // { width: 16, gap: 8 }

  const released = back.endEdit()
  return yield* C.tryEdit(released, {
    label: "exact width", coefficients: { width: 1 }, relation: "=", rhs: 19,
  }, [])
})

const exact = Result.getOrThrow(drag)
if (exact._tag === "Rejected") console.log(exact.conflicts) // ["span", "minimum gap", "exact width"]
