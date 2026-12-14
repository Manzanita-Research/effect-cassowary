import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { copyCode, M, Model, start, update } from "./playground.ts"
import { view } from "./view.ts"

export const Playground = Html.component({
  name: "Playground",
  props: Schema.Struct({ version: Schema.String }),
  model: Model,
  message: M,
}).make({
  init: () => start("quad"),
  update: ($, message) =>
    message._tag === "Copy" ? $.run(copyCode.make({ text: message.text })) : update($.model, message),
  view: (h, model) => view(h, model, h.props.version),
})
