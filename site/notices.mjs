import { readFileSync, writeFileSync } from "node:fs"
writeFileSync(
  "site/dist/NOTICE.txt",
  [
    readFileSync("LICENSE", "utf8"),
    "Effect\n" + readFileSync("node_modules/effect/LICENSE", "utf8"),
    "Basel Optical\n" + readFileSync("site/fonts/OFL.txt", "utf8"),
  ].join("\n\n"),
)
