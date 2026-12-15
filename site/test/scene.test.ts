import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Playground } from "../component.ts"
import { copyCode, M } from "../playground.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const rule = (name: string) => HtmlLocator.role("switch", { name })
const field = (name: string) => HtmlLocator.role("spinbutton", { name })
const status = HtmlLocator.role("status")

function scene(name: string, run: (s: HtmlScene.Steps<typeof Playground>) => void, version = "1.2.3") {
  test(name, () =>
    HtmlScene.make(Playground, { version }).pipe(Effect.map(run), Effect.scoped, Effect.runSync),
  )
}

scene("the release link follows the package version and newer builds omit the v0.2.1 warning", (s) => {
  s.expect(HtmlLocator.role("link", { name: "Release v1.2.3" })).toHaveAttribute(
    "href",
    /\/releases\/tag\/v1\.2\.3$/,
  )
  s.click(button("View code"))
  assert.doesNotMatch(Locator.textOf(s.get(Locator.tag("code"))), /v0\.2\.1/)
  s.expect(status).toHaveText(/reproduces the current solution/)
})

scene("v0.2.1 explains how to run strength-aware code in the repository and copies the instructions", (s) => {
  s.click(button("View code"))
  s.expect(status).toHaveText(/v0\.2\.1 lacks strength support.*main branch/)
  const text = Locator.textOf(s.get(Locator.tag("code")))
  assert.match(text, /v0\.2\.1 lacks strength support.*main branch/)
  assert.match(text, /github\.com\/Manzanita-Research\/effect-cassowary/)
  assert.match(text, /npm ci && npm run build && node replay\.ts/)
  assert.match(text, /strength: "weak"/)
  s.click(button("Copy code"))
    .expectExact(copyCode.make({ text }))
    .resolve(copyCode, M.Copied({ message: "Copied" }))
}, "0.2.1")

scene("locks disable movement and a conflicting rule can be retried", (s) => {
  const align = rule("Horizontal edges")
  s.click(button("Lock A"))
  s.expect(field("A x")).toBeDisabled()
  s.expect(button("A locked")).toBeDisabled()

  s.click(button("Lock B")).click(align)
  s.expect(status).toHaveText(/Conflict.*Locked/)
  s.expect(align).toHaveAttribute("aria-checked", "false")
  s.expect(field("B y")).toHaveValue("130")

  s.click(button("Unlock B")).click(align)
  s.expect(align).toHaveAttribute("aria-checked", "true")
  s.expect(field("B y")).toHaveValue("64")

  s.type(field("B y"), "300").keydown(field("B y"), "Enter")
  s.expect(field("B y")).toHaveValue("64")
  s.expect(status).toHaveText(/Conflict/)

  s.click(button("Dismiss conflict"))
  s.expect(status).toHaveText(/four midpoints/)
})

scene("keyboard movement updates coordinates and resetting restores the drawing", (s) => {
  const handle = button("Move point A with arrow keys")
  s.keydown(handle, "ArrowRight", { shift: true }).expectDefaultPrevented()
  s.expect(field("A x")).toHaveValue("212")

  s.keydown(handle, "ArrowUp")
  s.expect(field("A y")).toHaveValue("63")

  s.click(button("Reset"))
  s.expect(field("A x")).toHaveValue("202")
  s.expect(field("A y")).toHaveValue("64")
})

scene("split columns commit on blur and Escape discards the next draft", (s) => {
  const width = field("A width")
  s.click(button("Split layout")).click(rule("Match outer widths")).type(width, "180").blur(width)
  s.expect(width).toHaveValue("180")
  s.expect(field("C width")).toHaveValue("180")

  s.type(width, "199").keydown(width, "Escape")
  s.expect(width).toHaveValue("180")
})

scene("a centered edit changes the opposite endpoint and the copied source", (s) => {
  s.click(button("Spacing"))
    .click(rule("Center group"))
    .type(field("A x"), "130")
    .keydown(field("A x"), "Enter")
  s.expect(field("D x")).toHaveValue("670")

  s.click(button("View code"))
  s.expect(Locator.tag("code")).toHaveText(/Ax = 130/)

  const text = Locator.textOf(s.get(Locator.tag("code")))
  s.click(button("Copy code"))
    .expectExact(copyCode.make({ text }))
    .resolve(copyCode, M.Copied({ message: "Copied" }))
  s.expect(button("Copied")).toExist()

  s.click(button("Close code"))
  s.expect(field("A x")).toHaveValue("130")
})
