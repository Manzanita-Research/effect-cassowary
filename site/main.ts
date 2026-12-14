import { Effect, Layer } from "effect"
import { BrowserHost } from "effect/ui/html"
import { version } from "../package.json"
import { Playground } from "./component.ts"
import "./style.css"

const app = document.getElementById("app")
if (app) BrowserHost.mount(Playground, { version }, app).pipe(Layer.launch, Effect.runFork)
