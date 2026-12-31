import assert from "node:assert/strict"
import { test } from "node:test"
import { helpdeskRun, paths, SEED } from "./articles-support.js"
import { publicUrl } from "./helpdesk-fake.js"
import { okEnvelope } from "./support.js"

const get = (reference: string, options = {}) =>
  helpdeskRun(["articles", "get", reference, "--locale", "en"], options)

test("articles get combines content, metadata, public URL and a revision", async () => {
  const { code, out, calls } = await get("orders/refunds.md")
  assert.equal(code, 0)
  const { revision, ...article } = out
  assert.match(revision, /^[0-9a-f]{16}$/)
  assert.deepEqual(article, {
    path: "orders/refunds.md",
    title: "Refunds",
    description: null,
    status: "visible",
    featured: false,
    image: null,
    url: publicUrl("en", "orders/refunds.md"),
    updated_at: null,
    content: "# Refunds\n\nOld",
  })
  assert.deepEqual(paths(calls).sort(), [
    "tree/content/en/articles/orders/refunds.md",
    "tree/metadata/en/articles/orders/refunds.md",
    "tree/page/en/articles/orders/refunds.md",
  ])
})

test("the revision follows the content and nothing else", async () => {
  const revision = async (article: object) =>
    (await get("a.md", { seed: { articles: { "a.md": article } } })).out.revision
  const base = await revision({ title: "A", content: "same" })
  assert.equal(await revision({ title: "B", content: "same", updated_at: 5 }), base)
  assert.notEqual(await revision({ title: "A", content: "same " }), base)
})

test("a draft and a hidden article have no public URL", async () => {
  const draft = await get("orders/delivery/shipping.md")
  assert.deepEqual([draft.out.status, draft.out.url], ["draft", null])
  const hidden = await get("orders/internal.md")
  assert.deepEqual([hidden.out.status, hidden.out.url], ["hidden", null])
})

test("a public URL resolves to its tree path across pages, with or without decoration", async () => {
  const url = publicUrl("en", "orders/refunds.md")
  for (const reference of [url, url.slice(0, -1), `${url}?from=chat#top`]) {
    const result = await get(reference, { seed: { ...SEED, pageSize: 1 } })
    assert.equal(result.code, 0, reference)
    assert.equal(result.out.path, "orders/refunds.md")
    assert.ok(paths(result.calls).includes("page/list/en/articles/2"))
  }
})

test("a URL with no public article is not found and fetches nothing else", async () => {
  for (const reference of [
    publicUrl("en", "orders/internal.md"),
    "https://elsewhere.example.invalid/en/article/refunds-1abc/",
  ]) {
    const result = await get(reference)
    assert.deepEqual([result.code, result.err.error], [1, "not_found"])
    assert.deepEqual(paths(result.calls), ["page/list/en/articles/1"])
  }
})

test("incomplete public page records are skipped", async () => {
  const result = await get("https://help.example.invalid/x", {
    intercept: () => ({
      status: 200,
      json: okEnvelope([
        null,
        {},
        { url: "https://help.example.invalid/x" },
        { url: "bad", tree_path: "a.md" },
      ]),
    }),
  })
  assert.deepEqual([result.code, result.err.error], [1, "not_found"])
})

test("articles get validates the reference before any request", async () => {
  for (const argv of [
    ["articles", "get"],
    ["articles", "get", "orders/refunds.md"],
    ["articles", "get", "orders", "--locale", "en"],
    ["articles", "get", "orders/../refunds.md", "--locale", "en"],
    ["articles", "get", "../../../../locale/en.md", "--locale", "en"],
    ["articles", "get", "/refunds.md", "--locale", "en"],
    ["articles", "get", "https://", "--locale", "en"],
  ]) {
    const result = await helpdeskRun(argv)
    assert.equal(result.code, 2, argv.join(" "))
    assert.equal(result.calls.length, 0, argv.join(" "))
  }
})

test("a missing article and malformed bodies fail", async () => {
  const missing = await get("orders/none.md")
  assert.deepEqual([missing.code, missing.err.reason], [1, "tree_path_not_found"])
  for (const part of ["content", "metadata"]) {
    const result = await get("orders/refunds.md", {
      intercept: ({ path }: { path: string }) =>
        path.includes(`/tree/${part}/`) ? { status: 200, json: okEnvelope({}) } : undefined,
    })
    assert.deepEqual([result.code, result.err.error], [1, "invalid_json"], part)
  }
})

test("absent optional metadata is reported as null", async () => {
  const result = await get("orders/refunds.md", {
    intercept: ({ path }: { path: string }) =>
      path.includes("/tree/metadata/")
        ? { status: 200, json: okEnvelope({ title: "Bare" }) }
        : path.includes("/tree/page/")
          ? { status: 200, json: okEnvelope(null) }
          : undefined,
  })
  const { description, image, url, updated_at, status } = result.out
  assert.deepEqual(
    { description, image, url, updated_at, status },
    { description: null, image: null, url: null, updated_at: null, status: "draft" },
  )
})
