import assert from "node:assert/strict"
import { test } from "node:test"
import { helpdeskRun, paths, SEED } from "./articles-support.js"
import { okEnvelope, type Captured, type MockResponse } from "./support.js"

const EN = ["--locale", "en"]
const IMAGE = "https://storage.example.invalid/orders.png"
const FAILURE = { status: 500, json: { error: true, reason: "server_error", data: {} } }
const failOn =
  (method: string, part: string) =>
  (call: Captured): MockResponse | undefined =>
    call.method === method && call.path.includes(`/tree/${part}/`) ? FAILURE : undefined
const folderPaths = ({ helpdesk }: Awaited<ReturnType<typeof helpdeskRun>>) => [
  ...helpdesk.folders.keys(),
]

test("categories list shows every category and section with its direct articles", async () => {
  const result = await helpdeskRun(["categories", "list", ...EN])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, [
    { path: "orders", kind: "category", title: "Orders & billing", articles: 2 },
    { path: "empty", kind: "category", title: "Empty", articles: 0 },
    { path: "orders/delivery", kind: "section", title: "Delivery", articles: 1 },
  ])
})

test("categories list keeps folders whose children Crisp lists inline", async () => {
  const section = {
    type: "directory",
    slug: "b",
    title: "B",
    children: [{ type: "file", slug: "c.md" }],
  }
  const result = await helpdeskRun(["categories", "list", ...EN], {
    intercept: () => ({
      status: 200,
      json: okEnvelope([{ type: "directory", slug: "a", title: "A", children: [section] }]),
    }),
  })
  assert.deepEqual(result.out, [
    { path: "a", kind: "category", title: "A", articles: 0 },
    { path: "a/b", kind: "section", title: "B", articles: 1 },
  ])
  assert.equal(result.calls.length, 1)
})

test("categories get returns the same fields for categories and sections", async () => {
  const none = { description: null, image: null, color: null, icon: null }
  const category = await helpdeskRun(["categories", "get", "orders", ...EN])
  assert.deepEqual(category.out, {
    path: "orders",
    kind: "category",
    title: "Orders & billing",
    ...none,
  })
  const section = await helpdeskRun(["categories", "get", "orders/delivery", ...EN])
  assert.deepEqual(section.out, {
    path: "orders/delivery",
    kind: "section",
    title: "Delivery",
    ...none,
  })
  const missing = await helpdeskRun(["categories", "get", "nope", ...EN])
  assert.deepEqual([missing.code, missing.err.status], [1, 404])
})

test("categories get rejects metadata of another kind or without a title", async () => {
  for (const metadata of [
    null,
    { title: "A" },
    { format: "sections", title: "A" },
    { format: "categories" },
  ]) {
    const result = await helpdeskRun(["categories", "get", "orders", ...EN], {
      intercept: () => ({ status: 200, json: okEnvelope(metadata) }),
    })
    assert.deepEqual([result.code, result.err.error], [1, "invalid_json"], JSON.stringify(metadata))
  }
})

test("categories create makes a category with its metadata", async () => {
  const details = ["--title", "Returns", "--description", "How to return", "--image", IMAGE]
  const result = await helpdeskRun(["categories", "create", "returns", ...EN, ...details])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, {
    path: "returns",
    kind: "category",
    locale: "en",
    title: "Returns",
  })
  assert.deepEqual(
    result.writes.map(({ method, body }) => [method, body]),
    [
      ["POST", {}],
      [
        "PATCH",
        { format: "categories", title: "Returns", description: "How to return", image: IMAGE },
      ],
    ],
  )
  const { updated_at, ...folder } = result.helpdesk.folders.get("returns")!
  assert.equal(typeof updated_at, "number")
  assert.deepEqual(folder, { title: "Returns", description: "How to return", image: IMAGE })
})

test("categories create makes a section inside an existing category", async () => {
  const result = await helpdeskRun(["categories", "create", "empty/new", ...EN, "--title", "New"])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.equal(result.out.kind, "section")
  assert.deepEqual(result.writes.at(-1)!.body, { format: "sections", title: "New" })
  assert.equal(result.helpdesk.folders.get("empty/new")!.title, "New")

  const orphan = await helpdeskRun(["categories", "create", "nope/new", ...EN, "--title", "New"])
  assert.deepEqual([orphan.code, orphan.err.status, orphan.writes.length], [1, 404, 0])
})

test("categories create never changes an existing category", async () => {
  const result = await helpdeskRun(["categories", "create", "orders", ...EN, "--title", "New"])
  assert.deepEqual([result.code, result.err.error], [1, "tree_path_exists"])
  assert.equal(result.writes.length, 1)
  assert.equal(result.helpdesk.folders.get("orders")!.title, "Orders & billing")
})

test("categories create names the applied step when the metadata fails", async () => {
  const result = await helpdeskRun(["categories", "create", "returns", ...EN, "--title", "R"], {
    intercept: failOn("PATCH", "metadata"),
  })
  assert.equal(result.code, 1)
  assert.match(result.err.message, /"set metadata" failed; already applied: create/)
})

test("categories update changes only the given fields", async () => {
  const title = await helpdeskRun(["categories", "update", "orders", ...EN, "--title", "Orders"])
  assert.deepEqual(title.out, { path: "orders", kind: "category", locale: "en" })
  assert.deepEqual(title.writes[0]!.body, { format: "categories", title: "Orders" })

  const image = await helpdeskRun(["categories", "update", "orders", ...EN, "--image", IMAGE])
  assert.deepEqual(image.writes[0]!.body, { format: "categories", image: IMAGE })
  assert.equal(image.helpdesk.folders.get("orders")!.title, "Orders & billing")

  const cleared = await helpdeskRun(["categories", "update", "orders", ...EN, "--description", ""])
  assert.deepEqual(cleared.writes[0]!.body, { format: "categories", description: "" })

  const section = await helpdeskRun([
    "categories",
    "update",
    "orders/delivery",
    ...EN,
    "--title",
    "Shipping",
  ])
  assert.deepEqual(section.writes[0]!.body, { format: "sections", title: "Shipping" })

  const missing = await helpdeskRun(["categories", "update", "nope", ...EN, "--title", "T"])
  assert.deepEqual([missing.code, missing.err.status], [1, 404])
})

test("categories delete removes one empty folder and returns its metadata", async () => {
  const result = await helpdeskRun(["categories", "delete", "empty", ...EN])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, {
    path: "empty",
    kind: "category",
    locale: "en",
    deleted: true,
    previous_metadata: { title: "Empty", description: null, image: null, color: null, icon: null },
  })
  assert.deepEqual(folderPaths(result), ["orders", "orders/delivery"])
  assert.equal(result.helpdesk.articles.size, Object.keys(SEED.articles!).length)
})

test("categories delete refuses a folder that holds anything", async () => {
  for (const [path, seed] of [
    ["orders", SEED],
    // One draft.
    ["orders/delivery", SEED],
    ["parent", { folders: { parent: "Parent", "parent/child": "Child" } }],
  ] as const) {
    const result = await helpdeskRun(["categories", "delete", path, ...EN], { seed })
    assert.deepEqual([result.code, result.err.error], [1, "category_not_empty"], path)
    assert.equal(result.writes.length, 0, path)
    assert.equal(result.helpdesk.folders.has(path), true)
  }
})

test("categories delete confirms that the folder exists, since Crisp lists a missing one as empty", async () => {
  const result = await helpdeskRun(["categories", "delete", "nope", ...EN])
  assert.deepEqual([result.code, result.err.status, result.writes.length], [1, 404, 0])
  const listing = result.helpdesk.handle(
    "GET",
    "/v1/website/x/helpdesk/tree/list/en/articles/1?sub_path=nope",
  )
  assert.deepEqual(listing.json, { error: false, reason: "listed", data: [] })
})

test("categories delete stops when the folder cannot be listed", async () => {
  const result = await helpdeskRun(["categories", "delete", "empty", ...EN], {
    intercept: failOn("GET", "list"),
  })
  assert.deepEqual([result.code, result.err.status, result.writes.length], [1, 500, 0])
})

test("a failed delete still returns the metadata, since it may have taken effect", async () => {
  const result = await helpdeskRun(["categories", "delete", "empty", ...EN], {
    intercept: failOn("DELETE", "path"),
  })
  assert.equal(result.code, 1)
  assert.equal(result.err.recovery.previous_metadata.title, "Empty")
})

test("category paths and flags are validated before any request", async () => {
  const title = ["--title", "T"]
  for (const [argv, message] of [
    [["list"], /usage: crispctl categories list/],
    [["get", "orders"], /usage: crispctl categories get/],
    [["create", "new", ...EN], /usage: crispctl categories create/],
    [["create", "new", ...EN, "--title", " "], /usage: crispctl categories create/],
    [["create", "a/b/c", ...EN, ...title], /category or category\/section/],
    [["create", "a.md", ...EN, ...title], /must not end in \.md/],
    [["delete", "orders/refunds.md", ...EN], /must not end in \.md/],
    [["delete", "..", ...EN], /cannot be empty, \. or \.\./],
    [["delete", "orders/", ...EN], /cannot be empty/],
    [["create", "a/b", ...EN, ...title, "--description", "D"], /a section only has a title/],
    [["update", "a/b", ...EN, "--image", IMAGE], /a section only has a title/],
    [["update", "orders", ...EN], /usage: crispctl categories update/],
    [["update", "orders", ...EN, "--title", ""], /usage: crispctl categories update/],
    [["update", "orders", ...EN, "--image", "orders.png"], /must be an http/],
    [["update", "orders", ...EN, "--image", "https://"], /must be an http/],
    [["update", "orders", ...EN, "--image", "file:///etc/passwd"], /must be an http/],
  ] as [string[], RegExp][]) {
    const result = await helpdeskRun(["categories", ...argv])
    assert.equal(result.code, 2, argv.join(" "))
    assert.match(result.err.message, message, argv.join(" "))
    assert.deepEqual(paths(result.calls), [], argv.join(" "))
  }
})
