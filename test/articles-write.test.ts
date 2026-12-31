import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { helpdeskRun, paths } from "./articles-support.js"
import { publicUrl } from "./helpdesk-fake.js"
import type { Captured, MockResponse } from "./support.js"

const EN = ["--locale", "en"]
const bodies = (calls: Captured[]) => calls.map((call) => [call.method, call.body])
const failOn =
  (method: string, part: string, response: MockResponse) =>
  (call: Captured): MockResponse | undefined =>
    call.method === method && call.path.includes(`/tree/${part}/`) ? response : undefined

async function revisionOf(path: string): Promise<string> {
  return (await helpdeskRun(["articles", "get", path, ...EN])).out.revision
}

test("articles create makes a draft with title, description and content", async () => {
  const create = ["articles", "create", "orders/delivery/new.md", ...EN, "--title", "New 文章"]
  const result = await helpdeskRun([...create, "--description", "About", "--content-file", "-"], {
    stdin: "# Heading\n\n|| info\n\n",
  })
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, {
    path: "orders/delivery/new.md",
    locale: "en",
    title: "New 文章",
    status: "draft",
  })
  assert.deepEqual(bodies(result.writes), [
    ["POST", {}],
    ["PATCH", { format: "articles", title: "New 文章", description: "About" }],
    ["PUT", { content: "# Heading\n\n|| info" }],
  ])
  const saved = result.helpdesk.articles.get("orders/delivery/new.md")!
  assert.deepEqual([saved.title, saved.content], ["New 文章", "# Heading\n\n|| info"])
  assert.notEqual(saved.state.published, true)
})

test("articles create works at the root without content and never sends a state", async () => {
  const result = await helpdeskRun(["articles", "create", "new.md", ...EN, "--title", "New"])
  assert.equal(result.code, 0)
  assert.deepEqual(paths(result.calls), [
    "tree/path/en/articles/new.md",
    "tree/metadata/en/articles/new.md",
  ])
  assert.deepEqual(bodies(result.writes), [
    ["POST", {}],
    ["PATCH", { format: "articles", title: "New" }],
  ])
})

test("articles create refuses a missing folder or an article as folder without writing", async () => {
  for (const path of ["nowhere/new.md", "welcome.md/new.md"]) {
    const result = await helpdeskRun(["articles", "create", path, ...EN, "--title", "New"])
    assert.deepEqual([result.code, result.err.error, result.writes.length], [1, "not_found", 0])
    assert.match(result.err.message, /not a category or section/)
  }
  const denied = await helpdeskRun(["articles", "create", "orders/a.md", ...EN, "--title", "A"], {
    intercept: failOn("GET", "path", { status: 403, json: { error: true, reason: "not_allowed" } }),
  })
  assert.deepEqual([denied.err.reason, denied.writes.length], ["not_allowed", 0])
})

test("articles create never touches an existing article", async () => {
  const result = await helpdeskRun(
    ["articles", "create", "orders/refunds.md", ...EN, "--title", "New", "--content-file", "-"],
    { stdin: "overwrite" },
  )
  assert.deepEqual([result.code, result.err.reason], [1, "tree_path_exists"])
  assert.doesNotMatch(result.err.message, /already applied/)
  assert.equal(result.writes.length, 1)
  assert.equal(result.helpdesk.articles.get("orders/refunds.md")!.content, "# Refunds\n\nOld")
})

test("a failure midway names the applied steps and keeps the API error", async () => {
  const result = await helpdeskRun(
    ["articles", "create", "new.md", ...EN, "--title", "New", "--content-file", "-"],
    {
      stdin: "body",
      intercept: failOn("PUT", "content", {
        status: 429,
        json: { error: true, reason: "rate_limited", data: {} },
        headers: { "retry-after": "3" },
      }),
    },
  )
  assert.equal(result.code, 1)
  assert.deepEqual(
    [result.err.status, result.err.reason, result.err.retry_after],
    [429, "rate_limited", "3"],
  )
  assert.match(result.err.message, /"save content" failed; already applied: create, set metadata/)
})

test("articles update changes only the given metadata", async () => {
  for (const [flags, body] of [
    [["--title", "Renamed"], { format: "articles", title: "Renamed" }],
    [["--description", "Text"], { format: "articles", description: "Text" }],
    [["--description="], { format: "articles", description: "" }],
  ] as const) {
    const result = await helpdeskRun(["articles", "update", "orders/refunds.md", ...EN, ...flags])
    assert.equal(result.code, 0, JSON.stringify(result.err))
    assert.deepEqual(result.out, { path: "orders/refunds.md", locale: "en" })
    assert.deepEqual(bodies(result.calls), [["PATCH", body]])
    assert.equal(result.helpdesk.articles.get("orders/refunds.md")!.state.published, true)
  }
})

test("articles update replaces content at the expected revision and returns the old body", async () => {
  const revision = await revisionOf("orders/refunds.md")
  const home = mkdtempSync(join(tmpdir(), "crispctl-article-"))
  try {
    const file = join(home, "article.md")
    writeFileSync(file, "# Refunds\n\nNew 內容\n")
    const flags = ["--content-file", file, "--if-revision", revision, "--title", "Refunds 2"]
    const result = await helpdeskRun([
      "articles",
      "update",
      publicUrl("en", "orders/refunds.md"),
      ...EN,
      ...flags,
    ])
    assert.equal(result.code, 0, JSON.stringify(result.err))
    assert.deepEqual(result.out, {
      path: "orders/refunds.md",
      locale: "en",
      previous_content: "# Refunds\n\nOld",
    })
    assert.deepEqual(bodies(result.writes), [
      ["PUT", { content: "# Refunds\n\nNew 內容" }],
      ["PATCH", { format: "articles", title: "Refunds 2" }],
    ])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("articles update writes nothing, including metadata, when the content has changed", async () => {
  const flags = ["--title", "T", "--content-file", "-", "--if-revision", "0000000000000000"]
  const result = await helpdeskRun(["articles", "update", "orders/refunds.md", ...EN, ...flags], {
    stdin: "mine",
  })
  assert.deepEqual([result.code, result.err.error], [1, "revision_mismatch"])
  assert.ok(result.err.message.includes(await revisionOf("orders/refunds.md")))
  assert.equal(result.writes.length, 0)
})

test("a failed update returns the replaced body, whichever write failed", async () => {
  const revision = await revisionOf("orders/refunds.md")
  const update = ["articles", "update", "orders/refunds.md", ...EN, "--title", "T"]
  const content = ["--content-file", "-", "--if-revision", revision]
  const failure = { status: 500, json: { error: true, reason: "server_error", data: {} } }
  const metadata = await helpdeskRun([...update, ...content], {
    stdin: "new body",
    intercept: failOn("PATCH", "metadata", failure),
  })
  assert.deepEqual([metadata.code, metadata.err.status, metadata.out], [1, 500, undefined])
  assert.match(metadata.err.message, /"set metadata" failed; already applied: save content/)
  assert.equal(metadata.helpdesk.articles.get("orders/refunds.md")!.content, "new body")
  assert.deepEqual(metadata.err.recovery, { previous_content: "# Refunds\n\nOld" })

  const put = await helpdeskRun([...update, ...content], {
    stdin: "new body",
    intercept: failOn("PUT", "content", failure),
  })
  assert.deepEqual(put.err.recovery, { previous_content: "# Refunds\n\nOld" })
  assert.equal(put.writes.length, 1)
})

test("a failure with nothing to recover has no recovery field", async () => {
  const failure = { status: 500, json: { error: true, reason: "server_error", data: {} } }
  const result = await helpdeskRun(
    ["articles", "update", "orders/refunds.md", ...EN, "--title", "T"],
    { intercept: failOn("PATCH", "metadata", failure) },
  )
  assert.equal(result.code, 1)
  assert.equal("recovery" in result.err, false)
})

test("article write flags are validated before any request", async () => {
  const create = ["articles", "create", "new.md", ...EN]
  const update = ["articles", "update", "orders/refunds.md", ...EN]
  for (const [argv, stdin] of [
    [["articles", "create"]],
    [["articles", "create", "new.md", "--title", "T"]],
    [["articles", "create", "new", ...EN, "--title", "T"]],
    [["articles", "create", publicUrl("en", "new.md"), ...EN, "--title", "T"]],
    [["articles", "create", "../new.md", ...EN, "--title", "T"]],
    [create],
    [[...create, "--title", " "]],
    [[...create, "--title", "T", "--content-file", "-"], " \n"],
    [[...create, "--title", "T", "--content-file", "/nonexistent/article.md"]],
    [[...create, "--title", "T", "--if-revision", "a"]],
    [update],
    [[...update, "--title", " "]],
    [[...update, "--content-file", "-"], "body"],
    [[...update, "--if-revision", "a"]],
    [[...update, "--title", "T", "--if-revision", "a"]],
    [[...update, "--content-file", "-", "--if-revision", "a"], "\n"],
  ] as [string[], string?][]) {
    const result = await helpdeskRun(argv, { stdin })
    assert.equal(result.code, 2, argv.join(" "))
    assert.equal(result.calls.length, 0, argv.join(" "))
    assert.equal(result.out, undefined)
  }
})
