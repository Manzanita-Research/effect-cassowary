import { Effect, Layer } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { copyCode, M, Model, start, update } from "./playground.ts"
import { view } from "./view.ts"
import "./style.css"

const Playground = Html.component({ name: "Playground", model: Model, message: M }).make({
  init: () => start("quad"),
  update: ($, message) =>
    message._tag === "Copy" ? $.run(copyCode.make({ text: message.text })) : update($.model, message),
  view,
})
const app = document.getElementById("app")
if (app) BrowserHost.mount(Playground, {}, app).pipe(Layer.launch, Effect.runFork)
