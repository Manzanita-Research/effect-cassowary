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

  await t.test("social crawlers get a large image without JavaScript", async () => {
    const crawler = await browser.newPage({ javaScriptEnabled: false, userAgent: "Twitterbot/1.0" })
    await crawler.goto(url)
    const meta = await crawler.evaluate(() => {
      const tags = document.head.querySelectorAll<HTMLMetaElement>(
        'meta[property^="og:"], meta[name^="twitter:"]',
      )
      return Object.fromEntries(Array.from(tags, (m) => [m.getAttribute("property") || m.name, m.content]))
    })
    assert.equal(meta["og:url"], "https://cassowary.manzanita.dev/")
    assert.equal(meta["og:type"], "website")
    assert.equal(meta["twitter:card"], "summary_large_image")
    for (const key of ["title", "description", "image", "image:alt"]) {
      assert.ok(meta["og:" + key]?.trim(), "Missing og:" + key)
      assert.equal(meta["twitter:" + key], meta["og:" + key])
    }
    assert.ok(meta["og:description"].length <= 125)

    // Fetch the asset from the build under test, even before the public site updates.
    const image = new URL(meta["og:image"])
    assert.equal(image.origin, new URL(meta["og:url"]).origin)
    const response = await crawler.goto(new URL(image.pathname, url).href)
    assert.equal(response?.status(), 200)
    assert.equal(meta["og:image:type"], "image/png")
    assert.equal(response?.headers()["content-type"], meta["og:image:type"])
    const size = await crawler.evaluate(() => {
      const [img] = document.images
      return [img.naturalWidth, img.naturalHeight]
    })
    assert.deepEqual(size, [Number(meta["og:image:width"]), Number(meta["og:image:height"])])
    await crawler.close()
  })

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
  await page.setViewportSize({ width: 1440, height: 1000 })

  const drag = async (handle: string, dx: number, reverse?: number) => {
    const box = await page.getByRole("button", { name: handle + " with arrow keys" }).boundingBox()
    const drawing = await page.locator("#drawing").boundingBox()
    assert.ok(box && drawing)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const move = (offset: number) => page.mouse.move(x + offset * drawing.width / 800, y, { steps: 6 })
    await page.mouse.move(x, y)
    await page.mouse.down()
    await move(dx)
    if (reverse !== undefined) await move(reverse)
    await page.mouse.up()
  }
  await page.getByRole("button", { name: "Split layout" }).click()
  await drag("Resize column A", 200, 30)
  assert.equal(await page.getByLabel("C width").inputValue(), "80")
  const width = await page.getByLabel("A width").inputValue()
  assert.ok(Math.abs(Number(width) - 200) <= 1)
  await drag("Resize column C", -20)
  assert.equal(await page.getByLabel("A width").inputValue(), width)
  assert.ok(Math.abs(Number(await page.getByLabel("C width").inputValue()) - 100) <= 1)

  await page.getByRole("button", { name: "Spacing" }).click()
  await page.getByRole("switch", { name: "Equal spacing" }).click()
  await drag("Move point A", 500, 20)
  assert.ok(Math.abs(Number(await page.getByLabel("A x").inputValue()) - 135) <= 1)
  assert.equal(await page.getByLabel("D x").inputValue(), "752")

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
