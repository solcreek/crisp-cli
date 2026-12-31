import assert from "node:assert/strict"
import { test } from "node:test"
import { helpdeskRun, paths, SEED } from "./articles-support.js"
import { okEnvelope } from "./support.js"

const LIST = ["articles", "list", "--locale", "en"]

test("helpdesk locales lists every page", async () => {
  const result = await helpdeskRun(["helpdesk", "locales"], {
    intercept: ({ path }) => ({
      status: path.endsWith("/1") ? 206 : 200,
      json: okEnvelope([{ locale: path.endsWith("/1") ? "en" : "ja" }]),
    }),
  })
  assert.equal(result.code, 0)
  assert.deepEqual(result.out, [{ locale: "en" }, { locale: "ja" }])
  assert.deepEqual(paths(result.calls), ["locales/1", "locales/2"])
})

test("articles list walks every folder and normalizes each article", async () => {
  const result = await helpdeskRun(LIST)
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, [
    {
      path: "welcome.md",
      category: [],
      title: "Welcome",
      status: "visible",
      featured: true,
      updated_at: null,
    },
    {
      path: "orders/refunds.md",
      category: ["Orders & billing"],
      title: "Refunds",
      status: "visible",
      featured: false,
      updated_at: null,
    },
    {
      path: "orders/internal.md",
      category: ["Orders & billing"],
      title: "Internal refunds",
      status: "hidden",
      featured: false,
      updated_at: null,
    },
    {
      path: "orders/delivery/shipping.md",
      category: ["Orders & billing", "Delivery"],
      title: "Shipping",
      status: "draft",
      featured: false,
      updated_at: 1000,
    },
  ])
  assert.deepEqual(paths(result.calls).sort(), [
    "tree/list/en/articles/1",
    "tree/list/en/articles/1?sub_path=empty",
    "tree/list/en/articles/1?sub_path=orders",
    "tree/list/en/articles/1?sub_path=orders%2Fdelivery",
  ])
})

test("articles list follows partial pages inside a folder", async () => {
  const complete = await helpdeskRun(LIST)
  const paged = await helpdeskRun(LIST, { seed: { ...SEED, pageSize: 1 } })
  assert.equal(paged.code, 0)
  assert.deepEqual(paged.out, complete.out)
  assert.ok(paths(paged.calls).includes("tree/list/en/articles/2?sub_path=orders"))
})

test("an empty partial page ends the listing instead of looping", async () => {
  const result = await helpdeskRun(LIST, {
    intercept: () => ({ status: 206, json: okEnvelope([]) }),
  })
  assert.deepEqual([result.code, result.out, result.calls.length], [0, [], 1])
})

for (const [status, expected] of [
  ["visible", ["welcome.md", "orders/refunds.md"]],
  ["hidden", ["orders/internal.md"]],
  ["draft", ["orders/delivery/shipping.md"]],
] as const) {
  test(`articles list --status ${status}`, async () => {
    const result = await helpdeskRun([...LIST, "--status", status])
    assert.deepEqual(
      result.out.map((article: { path: string }) => article.path),
      expected,
    )
  })
}

test("articles list --search uses one request and keeps the full path and category", async () => {
  const result = await helpdeskRun([...LIST, "--search", "refunds", "--status", "hidden"])
  assert.equal(result.code, 0)
  assert.deepEqual(paths(result.calls), ["tree/list/en/articles/1?search_title=refunds"])
  assert.equal(result.out.length, 1)
  assert.equal(result.out[0].path, "orders/internal.md")
  assert.deepEqual(result.out[0].category, ["Orders & billing"])
})

test("a search matching only a folder title returns no articles", async () => {
  const result = await helpdeskRun([...LIST, "--search", "delivery"])
  assert.deepEqual([result.code, result.out, result.calls.length], [0, [], 1])
})

test("a search at the truncation limit fails instead of returning part of the result", async () => {
  const articles = (count: number) => ({
    articles: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`a${index}.md`, { title: `Article ${index}` }]),
    ),
  })
  const below = await helpdeskRun([...LIST, "--search", "article"], { seed: articles(249) })
  assert.deepEqual([below.code, below.out.length], [0, 249])
  const above = await helpdeskRun([...LIST, "--search", "article"], { seed: articles(253) })
  assert.equal(above.code, 2)
  assert.equal(above.out, undefined)
  assert.match(above.err.message, /250 or more/)
})

test("articles list validates its flags before any request", async () => {
  for (const argv of [
    ["articles", "list"],
    ["articles", "list", "--locale", " "],
    ["articles", "list", "--locale", ".."],
    [...LIST, "--status", "published"],
    [...LIST, "--search", " "],
  ]) {
    const result = await helpdeskRun(argv)
    assert.equal(result.code, 2, argv.join(" "))
    assert.equal(result.calls.length, 0, argv.join(" "))
  }
})

test("articles list rejects malformed listings and reports API errors", async () => {
  for (const data of [{}, [null], [{ type: "file" }], [{ slug: "a.md" }]]) {
    const result = await helpdeskRun(LIST, {
      intercept: () => ({ status: 200, json: okEnvelope(data) }),
    })
    assert.deepEqual([result.code, result.err.error], [1, "invalid_json"])
  }
  const missing = await helpdeskRun(["articles", "list", "--locale", "xx"])
  assert.deepEqual([missing.code, missing.err.status], [1, 404])
})

test("an entry without a title or state falls back to its slug and draft", async () => {
  const result = await helpdeskRun(LIST, {
    intercept: () => ({ status: 200, json: okEnvelope([{ type: "file", slug: "a.md" }]) }),
  })
  assert.equal(result.out[0].title, "a.md")
  assert.equal(result.out[0].status, "draft")
  assert.equal(result.out[0].updated_at, null)
})
