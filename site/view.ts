import type { Html } from "effect/ui/html"
import { diagram, format } from "./diagram.ts"
import { M, type Model, type Msg } from "./playground.ts"
import { Example, examples, replayNote, source } from "./examples.ts"

type H = Html.H<Msg>
const repo = "https://github.com/Manzanita-Research/effect-cassowary"
const paths = {
  arrow: "M5 19 19 5M6 5h13v13",
  reset: "M4 11a8.5 8.5 0 1 1 2 7M4 4v7h7",
  code: "m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18",
  copy: "M8 8h13v13H8zM3 15V3h12",
  close: "m5 5 14 14M19 5 5 19",
  quad: "M6 3 22 7l-5 14L2 17ZM4 10l10-5 5.5 9L9.5 19Z",
  split: "M2 4h20v16H2zM8 4v16m8-16v16",
  space: "M2 3v18M22 3v18M6 12h12m-9-3-3 3 3 3m6-6 3 3-3 3",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  open: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0",
  check: "m4 12 5 5L20 6",
  pointer: "M5 3l14 10-7 1-4 6Z",
}
const icon = (h: H, name: keyof typeof paths) =>
  h.svg
    .class("icon")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.7",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(h.path.attr("d", paths[name]))

const pressed = (yes: boolean) => ({ "aria-pressed": yes ? "true" : "false" }) as const
function header(h: H, version: string) {
  return h.header.children(
    h.div.class("wrap", "mast").children(
      h.div.class("brand").children(
        h.img.attrs({ src: "/cassowary.svg", alt: "", width: "42", height: "42" }),
        "Effect Cassowary",
        h.a
          .class("version")
          .attr("href", repo + "/releases/tag/v" + version)
          .children("Release v" + version),
      ),
      h.nav.children(
        h.a.attr("href", repo + "#fit-a-shape-into-a-fixed-span").children("Docs", icon(h, "arrow")),
        h.a.attr("href", repo).children("GitHub", icon(h, "arrow")),
      ),
    ),
  )
}

function inspector(h: H, m: Model) {
  const { example, locks, values, rules } = m.frame
  const config = examples[example]
  const header = (name: string) => h.span.class("field-title").children(name)
  return h.aside.key(example).children(
    h.section.class("rules").children(
      h.h2("Constraints"),
      config.rules.map((rule) =>
        h.button
          .class("rule")
          .attrs({
            role: "switch",
            "aria-checked": rules.includes(rule) ? "true" : "false",
          })
          .on("click", M.Toggle({ rule }))
          .children(rule, h.span.class("switch")),
      ),
    ),
    h.section.class("values").children(
      h.h2(example === "split" ? "Columns" : "Points"),
      h.div
        .class("value-row", "titles")
        .children(header(example === "split" ? "ID" : "Point"), config.fields.map(header), header("Lock")),
      config.rows.map((row) => {
        const locked = locks.includes(row)
        const name = (locked ? "Unlock " : "Lock ") + row
        return h.div
          .key(row)
          .class("value-row", m.drag?.row === row && "active")
          .children(
            h.span.class("point").children(row),
            config.fields.map((field) => {
              const variable = row + field
              return h.input
                .key(variable)
                .attrs({ type: "number", step: "any", "aria-label": row + " " + field })
                .disabled(locked)
                .value(m.draft?.variable === variable ? m.draft.text : format(values[variable]))
                .on("input", ({ value }) => M.Draft({ variable, text: value }))
                .on("blur", M.Commit())
                .on("keydown", ({ key }) =>
                  key === "Enter" ? M.Commit() : key === "Escape" ? M.Cancel() : undefined,
                )
            }),
            h.button
              .class("lock")
              .attrs({ title: name, "aria-label": name, ...pressed(locked) })
              .on("click", M.Lock({ row }))
              .children(icon(h, locked ? "lock" : "open")),
          )
      }),
    ),
  )
}

function code(h: H, m: Model, version: string) {
  const text = source(m.frame.problem, version)
  return h.section
    .class("code")
    .children(
      h.div
        .class("code-head")
        .children(
          "TypeScript",
          h.button
            .on("click", M.Copy({ text }))
            .children(icon(h, m.copy === "Copied" ? "check" : "copy"), m.copy || "Copy code"),
        ),
      h.pre
        .attr("tabindex", "0")
        .children(
          h.code(
            text
              .split(/("[^"]*"|\b(?:import|type|const|from|number|string)\b|-?\d+(?:\.\d+)?)/g)
              .map((token, index) =>
                index % 2 === 0
                  ? token
                  : h.span.class(token.startsWith('"') ? "literal" : "keyword").children(token),
              ),
          ),
        ),
    )
}

export function view(h: H, m: Model, version: string) {
  const { example, values, problem } = m.frame
  return h.div.children(
    header(h, version),
    h.main.class("wrap").children(
      h.div
        .class("intro")
        .children(
          h.h1("Constraint playground"),
          h.p("Drag a handle to suggest a value. Type a number to set it exactly."),
        ),
      h.div.class("workbench").children(
        h.div.class("toolbar").children(
          h.div
            .class("tabs")
            .attrs({ role: "group", "aria-label": "Examples" })
            .children(
              Example.literals.map((key) =>
                h.button
                  .key(key)
                  .attrs(pressed(example === key))
                  .disabled(example === key)
                  .on("click", M.Select({ example: key }))
                  .children(icon(h, key), examples[key].name),
              ),
            ),
          h.div.class("actions").children(
            h.button.class("reset").on("click", M.Select({ example })).children(icon(h, "reset"), "Reset"),
            h.button
              .class("view-code")
              .attrs(pressed(m.code))
              .on("click", M.Code())
              .children(icon(h, m.code ? "close" : "code"), m.code ? "Close code" : "View code"),
          ),
        ),
        h.div.class("workspace").children(
          h.section
            .class("stage")
            .attrs({ "aria-label": examples[example].name + " example" })
            .children(
              m.code ? code(h, m, version) : diagram(h, m),
              h.div
                .class("hint", !!m.error && "error")
                .attr("role", "status")
                .children(
                  m.error || [
                    icon(h, m.code ? "code" : "pointer"),
                    h.span(
                      m.code
                        ? replayNote(version) ?? "This code reproduces the current solution."
                        : example === "quad" && !m.frame.rules.includes("Connect midpoints")
                          ? "Try horizontal and vertical edges together to make a rectangle."
                          : examples[example].hint,
                    ),
                  ],
                  !!m.error &&
                    h.button
                      .attr("aria-label", "Dismiss conflict")
                      .on("click", M.Dismiss())
                      .children(icon(h, "close")),
                ),
            ),
          inspector(h, m),
        ),
        h.div
          .class("stats")
          .children(
            h.span.class("status", !!m.error && "bad").children(m.error ? "Edit rejected" : "Solved"),
            h.span(Object.keys(values).length + " variables"),
            h.span(problem.required.length + " constraints"),
            h.a
              .class("engine")
              .attr("href", "https://effect.website/blog/effect-ui")
              .children("Built with Effect UI", icon(h, "arrow")),
          ),
      ),
      h.footer.children(
        h.a
          .attr("href", "https://github.com/Manzanita-Research")
          .children("Manzanita Research", icon(h, "arrow")),
        h.div(
          h.a.attr("href", "/NOTICE.txt").children("Licenses"),
          h.a.attr("href", repo + "/releases/latest").children("Latest release", icon(h, "arrow")),
        ),
      ),
    ),
  )
}
