import * as Alchemy from "alchemy"
import * as Cloudflare from "@alchemy.run/cloudflare"
import { Effect } from "effect"

export default Alchemy.Stack(
  "EffectCassowary",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const site = yield* Cloudflare.Worker("Playground", {
      name: "effect-cassowary",
      assets: { directory: "../site/dist" },
      domain: { name: "cassowary.manzanita.dev", zoneName: "manzanita.dev" },
      workersDev: { enabled: false, previewsEnabled: false },
    })
    return { url: site.url }
  }),
)
