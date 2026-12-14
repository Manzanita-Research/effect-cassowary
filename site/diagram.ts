import type { Html } from "effect/ui/html"
import { M, type Model, type Msg } from "./playground.ts"
import type { Solution } from "@manzanita/effect-cassowary"

type H = Html.H<Msg>
export const format = (n: number) => String(Number(n.toFixed(2)))
const rows = ["A", "B", "C", "D"]

function coords({ x, y, pointerId }: Html.PointerPayload) {
  const area = document.getElementById("drawing")?.getBoundingClientRect()
  return { x: (x * 800) / (area?.width || 800), y: (y * 440) / (area?.height || 440), pointerId }
}

function handle(h: H, m: Model, row: string, x: number, y: number, direction: string) {
  const { locks, example } = m.frame
  const locked = locks.includes(row)
  const vertical = example === "quad"
  const name = example === "split" ? "Resize column " + row : "Move point " + row
  const label = locked ? row + " locked" : name + " with arrow keys"
  return h.button
    .key(row)
    .class("handle", direction, locked && "locked", m.drag?.row === row && "dragging")
    .attrs({ "aria-label": label, title: label, "data-handle": row })
    .style({ left: x / 8 + "%", top: y / 4.4 + "%" })
    .disabled(locked)
    .on("pointerdown", (p) => (p.button === 0 ? M.Start({ row, ...coords(p) }) : undefined), {
      capturePointer: true,
    })
    .on("pointermove", (p) => (m.drag?.row === row ? M.Move(coords(p)) : undefined))
    .on("pointerup", (p) => M.End({ pointerId: p.pointerId }))
    .on("pointercancel", M.Cancel())
    .on(
      "keydown",
      ({ key, shift }) => {
        const step = shift ? 10 : 1
        if (key === "Escape") return M.Cancel()
        const dx = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0
        const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0
        return dx || (vertical && dy) ? M.Nudge({ row, dx, dy }) : undefined
      },
      { preventDefault: true },
    )
    .children(
      h.span.class("knob").children(locked ? "×" : ""),
      direction !== "divider" && h.span.class("letter").children(row),
    )
}

function quad(h: H, v: Solution, midpoints: boolean) {
  const path = (keys: string[]) => "M" + keys.map((k) => v[k + "x"] + " " + v[k + "y"]).join("L") + "Z"
  const edges = ["AB", "BC", "CD", "DA"]
  return [
    h.path.class("outer").attr("d", path(rows)),
    midpoints && h.path.class("corners").attr("d", path(["AB", "B", "BC"]) + path(["CD", "D", "DA"])),
    midpoints && h.path.class("inner").attr("d", path(edges)),
    ...edges.map(
      (k) =>
        midpoints &&
        h.rect.class("mid").attrs({
          x: String(v[k + "x"] - 5),
          y: String(v[k + "y"] - 5),
          width: "10",
          height: "10",
        }),
    ),
  ]
}

function split(h: H, v: Solution) {
  const xs = [80, 92 + v.Awidth, 720 - v.Cwidth]
  return ["A", "B", "C"].map((row, i) => {
    const width = v[row + "width"],
      x = xs[i],
      center = String(x + width / 2)
    return h.g
      .class("column", "col-" + row)
      .children(
        h.rect.attrs({ x: String(x), y: "96", width: String(width), height: "248", rx: "5" }),
        h.svgText.attrs({ x: center, y: "217" }).children(row),
        h.svgText.class("measure").attrs({ x: center, y: "253" }).children(format(width)),
      )
  })
}

function spacing(h: H, v: Solution) {
  return [
    h.path.class("ruler").attr("d", "M34 220H766"),
    ...rows.map((row, i) => {
      const x = v[row + "x"],
        gap = v[rows[i + 1] + "x"] - x
      return h.g.children(
        h.circle.class("disc", "disc-" + row).attrs({ cx: String(x), cy: "220", r: "30" }),
        h.path.class("guide").attr("d", "M" + x + " 261v64"),
        i < 3 && h.path.class("ruler").attr("d", "M" + x + " 311h" + gap),
        i < 3 &&
          h.svgText
            .class("measure")
            .attrs({ x: String(x + gap / 2), y: "345" })
            .children(format(gap)),
      )
    }),
  ]
}

export function diagram(h: H, m: Model) {
  const { example, values: v, rules } = m.frame
  return h.div
    .class("paper")
    .children(
      h.div
        .attr("id", "drawing")
        .children(
          h.svg
            .attrs({ viewBox: "0 0 800 440", "aria-hidden": "true" })
            .children(
              example === "quad"
                ? quad(h, v, rules.includes("Connect midpoints"))
                : example === "space"
                  ? spacing(h, v)
                  : split(h, v),
            ),
          example === "split"
            ? [
                handle(h, m, "A", 86 + v.Awidth, 220, "divider"),
                handle(h, m, "C", 714 - v.Cwidth, 220, "divider"),
              ]
            : rows.map((row, i) =>
                handle(
                  h,
                  m,
                  row,
                  v[row + "x"],
                  example === "quad" ? v[row + "y"] : 220,
                  example === "quad" ? ["nw", "ne", "se", "sw"][i] : "up",
                ),
              ),
        ),
    )
}
