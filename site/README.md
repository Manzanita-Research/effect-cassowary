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

The browser check runs the production build in headless Chrome. It starts and stops a local preview server. Set `SCREENSHOTS` to a directory for screenshots or `SITE_URL` to verify a live deployment. The production build writes the library, Effect and font license notices to `site/dist/NOTICE.txt`.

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
