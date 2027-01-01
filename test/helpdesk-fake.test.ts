import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fakeHelpdesk } from "./helpdesk-fake.js"

type Exchange = {
  label: string
  request: { method: string; path: string; body?: unknown }
  response: { status: number; body: unknown }
}
const load = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as Exchange[]

// Keep whether a timestamp exists, not when the recording happened.
const undated = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (key, entry) =>
      /^(created|updated)_at$/.test(key) && typeof entry === "number" ? "timestamp" : entry,
    ),
  )

for (const [name, count] of [
  ["helpdesk-exchanges.json", 40],
  ["helpdesk-publish-exchanges.json", 33],
  ["helpdesk-category-exchanges.json", 45],
  ["helpdesk-link-exchanges.json", 53],
  ["helpdesk-two-way-link-exchanges.json", 53],
] as const) {
  test(`the fake helpdesk answers every recorded exchange in ${name} identically`, () => {
    const exchanges = load(name)
    const helpdesk = fakeHelpdesk({
      locale: "ja",
      translations: [{ locale: "zh" }, { locale: "zh-hk" }],
    })
    assert.equal(exchanges.length, count)
    for (const { label, request, response } of exchanges) {
      const actual = helpdesk.handle(request.method, request.path, request.body)
      const step = `${label}: ${request.method} ${request.path}`
      assert.equal(actual.status, response.status, step)
      assert.deepEqual(undated(actual.json), undated(response.body), step)
    }
    assert.deepEqual([helpdesk.articles.size, helpdesk.folders.size], [0, 0])
  })
}
