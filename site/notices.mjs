import { readFileSync, writeFileSync } from "node:fs"
const packages = ["effect", "@fontsource-variable/geist", "@fontsource-variable/geist-mono"]
writeFileSync(
  "site/dist/NOTICE.txt",
  [
    readFileSync("LICENSE", "utf8"),
    ...packages.map((name) => name + "\n" + readFileSync("node_modules/" + name + "/LICENSE", "utf8")),
  ].join("\n\n"),
)
