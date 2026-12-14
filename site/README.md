# Constraint playground

The Effect UI component runs entirely in the browser. It imports the compiled package through its public exports. Changing examples or resetting starts a fresh system. Drag a handle to suggest a target, or focus it and use the arrow keys. Hold Shift to move by ten units. A typed value is an exact constraint for one edit. Lock the row to retain the value across edits.

To see a conflict, lock A and B in the initial quadrilateral and enable **Horizontal edges**. The solver names the incompatible rules. Unlock B and try again.

## Run locally

The site serves [Basel Optical](https://basel.manzanita.dev) 0.103 from `site/fonts`. The original variable webfont includes weight and optical size axes and is distributed under the [SIL Open Font License](fonts/OFL.txt).

From the repository root, use Node 24 or 26 and run `npm ci` and `npm run site:dev`. Restart the command after editing the library to rebuild its exports.

```sh
npm run site:test
npm run site:build
npm run site:browser
```

`site:test` runs two scoped Effect UI suites against the same component the site mounts.

- [Scenes](test/scene.test.ts) use `HtmlScene` to interact with the rendered controls by accessible name, check the displayed values and resolve the clipboard command.
- [Stories](test/story.test.ts) use `Story` to send messages, inspect model transitions and replay each combination of constraints.

The separate [browser test](test/browser.test.ts) checks the production build in Chrome. It covers pointer capture, touch, focus, clipboard access, font loading, layout and console errors. It starts and stops a local preview server unless `SITE_URL` points to a deployment.

The build writes the library, Effect and font license notices to `site/dist/NOTICE.txt`.

## Social card

Edit [social-card.html](social-card.html) and render the PNG from the repository root with Chrome installed.

```sh
npx playwright-core screenshot --channel chrome --viewport-size 1200,630 site/social-card.html site/public/effect-cassowary.png
```

Commit the PNG with the source. After `npm run site:build`, `npm run site:browser` checks the static Open Graph and Twitter tags with JavaScript disabled and verifies the image dimensions.

## Deploy with Alchemy

The [production stack](../deploy/alchemy.run.ts) uses the existing Cloudflare zone for `manzanita.dev`. It creates a static Worker named `effect-cassowary`, binds `cassowary.manzanita.dev`, and disables workers.dev and preview URLs. Only the files in `site/dist` are served.

Use a Cloudflare profile with access to the zone and Worker. Keep the ignored local state in `deploy/.alchemy` between deployments. The CI job builds and tests the site without deployment credentials.

```sh
npm ci
npm run site:build
npm ci --prefix deploy
npm run check --prefix deploy
npm run plan --prefix deploy
npm run deploy --prefix deploy
SITE_URL=https://cassowary.manzanita.dev npm run site:browser
```

For a named Alchemy profile append `-- --profile NAME` to both the plan and deploy commands. Check the plan before confirming changes to the Worker.
