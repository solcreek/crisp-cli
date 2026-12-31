import assert from "node:assert/strict"
import { test } from "node:test"
import { helpdeskRun } from "./articles-support.js"
import { publicUrl } from "./helpdesk-fake.js"
import { okEnvelope } from "./support.js"

const EN = ["--locale", "en"]
const DRAFT = "orders/delivery/shipping.md"
const LIVE = "orders/refunds.md"

test("articles publish and unpublish send only the published state", async () => {
  for (const [command, path, published] of [
    ["publish", DRAFT, true],
    ["unpublish", LIVE, false],
    ["unpublish", publicUrl("en", LIVE), false],
  ] as const) {
    const result = await helpdeskRun(["articles", command, path, ...EN])
    assert.equal(result.code, 0, JSON.stringify(result.err))
    const treePath = path.startsWith("https") ? LIVE : path
    assert.deepEqual(result.out, { path: treePath, locale: "en", published })
    assert.deepEqual(
      result.writes.map((call) => call.body),
      [{ format: "articles", state: { published } }],
    )
    assert.equal(result.helpdesk.articles.get(treePath)!.state.published, published)
  }
})

test("publishing an empty article reports the refusal", async () => {
  const result = await helpdeskRun(["articles", "publish", "a.md", ...EN], {
    seed: { articles: { "a.md": { title: "A" } } },
  })
  assert.deepEqual([result.code, result.err.status, result.out], [1, 412, undefined])
  assert.equal(result.err.reason, "content_not_complete")
})

test("articles move renames within a folder, to another folder and to the root", async () => {
  for (const to of ["orders/renamed.md", "orders/delivery/refunds.md", "refunds.md"]) {
    const result = await helpdeskRun(["articles", "move", LIVE, ...EN, "--to", to])
    assert.equal(result.code, 0, JSON.stringify(result.err))
    assert.deepEqual(result.out, { path: to, locale: "en", previous_path: LIVE })
    assert.deepEqual(
      result.writes.map((call) => call.body),
      [{ action: "move", path: { to } }],
    )
    assert.equal(result.helpdesk.articles.has(LIVE), false)
    assert.equal(result.helpdesk.articles.get(to)!.content, "# Refunds\n\nOld")
  }
})

test("articles move refuses missing folders and occupied paths", async () => {
  const missing = await helpdeskRun(["articles", "move", LIVE, ...EN, "--to", "nowhere/a.md"])
  assert.deepEqual([missing.code, missing.err.error, missing.writes.length], [1, "not_found", 0])
  const taken = await helpdeskRun(["articles", "move", LIVE, ...EN, "--to", "welcome.md"])
  assert.deepEqual([taken.code, taken.err.reason], [1, "tree_path_exists"])
  assert.equal(taken.helpdesk.articles.get("welcome.md")!.content, "Hi")
})

test("articles delete removes a draft and returns what it held", async () => {
  const result = await helpdeskRun(["articles", "delete", DRAFT, ...EN])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, {
    path: DRAFT,
    locale: "en",
    deleted: true,
    previous_title: "Shipping",
    previous_content: "Draft body",
  })
  assert.equal(result.helpdesk.articles.size, 3)
})

test("articles delete refuses published and hidden articles, also as a preview", async () => {
  for (const path of [LIVE, "orders/internal.md"])
    for (const extra of [[], ["--dry-run"]]) {
      const result = await helpdeskRun(["articles", "delete", path, ...EN, ...extra])
      assert.deepEqual([result.code, result.err.error], [1, "article_published"])
      assert.equal(result.writes.length, 0)
    }
})

test("articles delete never sends a request for a folder", async () => {
  const seed = { folders: { "folder.md": "Folder" }, articles: { "folder.md/a.md": {} } }
  for (const [path, code] of [
    ["folder.md", 1],
    ["orders", 2],
    ["orders/", 2],
  ] as const) {
    const result = await helpdeskRun(["articles", "delete", path, ...EN], { seed })
    assert.equal(result.code, code, path)
    assert.equal(result.writes.length, 0)
  }
})

test("a delete aimed at another route by dot segments is refused before any request", async () => {
  const result = await helpdeskRun(["articles", "delete", "../../../../locale/en/../en.md", ...EN])
  assert.deepEqual([result.code, result.calls.length], [2, 0])
})

test("articles delete requires an explicit unpublished state", async () => {
  for (const metadata of [
    null,
    { title: "A" },
    { title: "A", state: null },
    { title: "A", state: {} },
    { title: "A", state: { published: null } },
    { title: "A", state: { published: "false" } },
  ]) {
    const result = await helpdeskRun(["articles", "delete", DRAFT, ...EN], {
      intercept: ({ path }) =>
        path.includes("/tree/metadata/") ? { status: 200, json: okEnvelope(metadata) } : undefined,
    })
    const label = JSON.stringify(metadata)
    assert.deepEqual([result.code, result.err.error], [1, "invalid_json"], label)
    assert.equal(result.writes.length, 0, label)
  }
})

test("a failed delete still returns the content, since it may have taken effect", async () => {
  const result = await helpdeskRun(["articles", "delete", DRAFT, ...EN], {
    intercept: ({ method }) =>
      method === "DELETE" ? { status: 502, json: "bad gateway" } : undefined,
  })
  assert.deepEqual([result.code, result.err.status, result.out], [1, 502, undefined])
  assert.deepEqual(result.err.recovery, {
    previous_title: "Shipping",
    previous_content: "Draft body",
  })
})

test("lifecycle commands require a reference, a locale and a valid destination", async () => {
  for (const argv of [
    ...["publish", "unpublish", "move", "delete"].flatMap((command) => [
      ["articles", command],
      ["articles", command, LIVE, ...(command === "move" ? ["--to", "a.md"] : [])],
    ]),
    ["articles", "move", LIVE, ...EN],
    ["articles", "move", LIVE, ...EN, "--to", "orders"],
    ["articles", "move", LIVE, ...EN, "--to", "orders/../a.md"],
    ["articles", "move", LIVE, ...EN, "--to", "/a.md"],
    ["articles", "move", LIVE, ...EN, "--to", "orders//a.md"],
  ]) {
    const result = await helpdeskRun(argv)
    assert.equal(result.code, 2, argv.join(" "))
    assert.equal(result.calls.length, 0, argv.join(" "))
  }
})
