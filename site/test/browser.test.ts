import assert from "node:assert/strict"
import { test } from "node:test"
import { chromium, type Page } from "playwright-core"
import { preview } from "vite"

test("production host loads Basel, handles native input and fits the viewport", async (t) => {
  const site = process.env.SITE_URL
  const server = site ? undefined : await preview({ root: "site", preview: { host: "127.0.0.1" } })
  t.after(() => server?.close())
  const url = site ?? server?.resolvedUrls?.local[0]
  assert.ok(url)
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const errors: string[] = []
  const load = async (page: Page) => {
    page.on("pageerror", (e) => errors.push(e.message))
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text().slice(0, 200))
    })
    await page.goto(url)
    await page.getByRole("heading", { name: "Constraint playground" }).waitFor()
    assert.ok(
      await page.evaluate(async () => {
        await document.fonts.ready
        return [...document.fonts].some((face) => face.family === "Basel" && face.status === "loaded")
      }),
      "Basel webfont failed to load",
    )
  }

  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    permissions: ["clipboard-read", "clipboard-write"],
  })
  await load(page)
  const a = page.getByRole("button", { name: "Move point A with arrow keys" })
  const box = await a.boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 84, y + 42, { steps: 6 })
  await page.mouse.up()
  assert.ok(Number(await page.getByLabel("A x").inputValue()) > 270)
  assert.ok(Number(await page.getByLabel("A y").inputValue()) > 95)
  await a.press("Tab")
  assert.equal(await page.locator(":focus").getAttribute("data-handle"), "B")

  await page.getByRole("button", { name: "View code" }).click()
  await page.getByRole("button", { name: "Copy code" }).click()
  await page.getByText("Copied", { exact: true }).waitFor()
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    await page.locator("pre").textContent(),
  )
  await page.getByRole("button", { name: "Close code" }).click()
  for (const width of [1440, 1024, 768, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), String(width))
  }

  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  await load(phone)
  const corner = await phone.getByRole("button", { name: "Move point D with arrow keys" }).boundingBox()
  assert.ok(corner)
  const cdp = await phone.context().newCDPSession(phone)
  const touch = (offset: number) => [
    { x: corner.x + corner.width / 2 + offset, y: corner.y + corner.height / 2 },
  ]
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch(0) })
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touch(55) })
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  assert.ok(Number(await phone.getByLabel("D x").inputValue()) > 200)
  assert.deepEqual(errors, [])
})
