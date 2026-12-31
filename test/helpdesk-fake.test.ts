import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fakeHelpdesk } from "./helpdesk-fake.js"

type Exchange = {
  label: string
  request: { method: string; path: string; body?: unknown }
  response: { status: number; body: unknown }
}
const exchanges = JSON.parse(
  readFileSync(new URL("./fixtures/helpdesk-exchanges.json", import.meta.url), "utf8"),
) as Exchange[]

// Keep whether a timestamp exists, not when the recording happened.
const undated = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (key, entry) =>
      key === "updated_at" && typeof entry === "number" ? "timestamp" : entry,
    ),
  )

test("the fake helpdesk answers every recorded Crisp exchange identically", () => {
  const helpdesk = fakeHelpdesk({ locale: "ja" })
  assert.equal(exchanges.length, 40)
  for (const { label, request, response } of exchanges) {
    const actual = helpdesk.handle(request.method, request.path, request.body)
    assert.equal(actual.status, response.status, label)
    assert.deepEqual(undated(actual.json), undated(response.body), label)
  }
  assert.equal(helpdesk.articles.size, 0)
})
