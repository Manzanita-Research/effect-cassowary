import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { preview } from "vite"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

const output = process.env.SCREENSHOTS
if (output) await mkdir(output, { recursive: true })
const base = process.env.SITE_URL
const server = base
  ? undefined
  : await preview({ root: "site", preview: { host: "127.0.0.1", port: 5362, strictPort: true } })
const errors = []
let browser
try {
  browser = await chromium.launch({ channel: "chrome", headless: true })
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    permissions: ["clipboard-read", "clipboard-write"],
  })
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 200))
  })
  page.setDefaultTimeout(5000)
  const goto = async (p) => {
    await p.goto(base || "http://127.0.0.1:5362/")
    await p.getByRole("heading", { name: "Constraint playground" }).waitFor()
    const hasBasel = await p.evaluate(async () => {
      await document.fonts.ready
      return [...document.fonts].some((face) => face.family === "Basel" && face.status === "loaded")
    })
    assert.ok(hasBasel, "Basel webfont failed to load")
  }
  const shot = async (name) => {
    if (output) await page.screenshot({ path: join(output, name + ".png"), fullPage: true })
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth))
  }
  const click = (name, role = "button") => page.getByRole(role, { name, exact: true }).click()
  const number = (name) => page.getByRole("spinbutton", { name, exact: true })
  const value = async (name) => Number(await number(name).inputValue())
  const change = async (name, text) => {
    await number(name).fill(text)
    await number(name).press("Enter")
  }
  const handle = (row) => page.locator('[data-handle="' + row + '"]')
  const drag = async (row, x, y) => {
    const box = await handle(row).boundingBox()
    const start = [box.x + box.width / 2, box.y + box.height / 2]
    await page.mouse.move(...start)
    await page.mouse.down()
    await page.mouse.move(start[0] + x, start[1] + y, { steps: 6 })
    await page.mouse.up()
  }
  await goto(page)
  await shot("desktop")
  await drag("A", 84, 42)
  assert.ok((await value("A x")) > 270)
  assert.ok((await value("A y")) > 95)
  await click("Reset")
  await handle("A").press("Shift+ArrowRight")
  assert.equal(await value("A x"), 212)
  await handle("A").press("Tab")
  assert.ok(await handle("B").evaluate((el) => document.activeElement === el))
  await click("Lock A")
  assert.ok(await number("A x").isDisabled())
  await click("Lock B")
  await click("Horizontal edges", "switch")
  assert.match(await page.getByRole("status").innerText(), /Conflict.*Locked/)
  await shot("conflict")
  await click("Unlock B")
  await click("Horizontal edges", "switch")
  assert.equal(await value("B y"), 64)
  await change("B y", "300")
  assert.equal(await value("B y"), 64)
  await click("Dismiss conflict")
  await click("Split layout")
  await shot("split")
  await drag("C", -30, 0)
  assert.ok((await value("C width")) > 160)
  await click("Match outer widths", "switch")
  assert.equal(await value("C width"), await value("A width"))
  await click("Spacing")
  await click("Center group", "switch")
  await change("A x", "130")
  assert.equal(await value("D x"), 670)
  await shot("spacing")
  await click("View code")
  await click("Copy code")
  await page.getByText("Copied", { exact: true }).waitFor()
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    await page.locator("pre").textContent(),
  )
  await shot("code")
  await click("Close code")
  await click("Quadrilateral")
  for (const width of [1024, 768, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await shot("width-" + width)
  }
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  await goto(phone)
  const corner = phone.locator('[data-handle="D"]')
  const box = await corner.boundingBox()
  const cdp = await phone.context().newCDPSession(phone)
  for (const [type, offset] of [
    ["touchStart", 0],
    ["touchMove", 55],
    ["touchEnd", 0],
  ]) {
    const touchPoints =
      type === "touchEnd" ? [] : [{ x: box.x + box.width / 2 + offset, y: box.y + box.height / 2 }]
    await cdp.send("Input.dispatchTouchEvent", { type, touchPoints })
  }
  assert.ok(Number(await phone.getByLabel("D x").inputValue()) > 200)
  assert.deepEqual(errors, [])
  console.log(
    "Chrome passed desktop and touch drags, keyboard, locks, conflicts, exact edits, all examples, copy and responsive layouts.",
  )
} finally {
  await browser?.close()
  await server?.close()
}
