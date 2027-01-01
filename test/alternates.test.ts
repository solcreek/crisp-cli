import assert from "node:assert/strict"
import { test } from "node:test"
import { helpdeskRun, SEED } from "./articles-support.js"
import { publicUrl } from "./helpdesk-fake.js"
import { okEnvelope } from "./support.js"

const EN = ["--locale", "en"]
const JA = ["--to-locale", "ja"]
const REFUNDS = "orders/refunds.md"
const LINK = ["articles", "link", REFUNDS, ...EN, ...JA]

test("articles alternates lists linked paths by locale", async () => {
  const linked = await helpdeskRun(["articles", "alternates", "welcome.md", ...EN])
  assert.equal(linked.code, 0, JSON.stringify(linked.err))
  assert.deepEqual(linked.out, {
    path: "welcome.md",
    locale: "en",
    alternates: { ja: "yokoso.md" },
  })
  const back = await helpdeskRun(["articles", "alternates", "yokoso.md", "--locale", "ja"])
  assert.deepEqual(back.out.alternates, { en: "welcome.md" })
  const none = await helpdeskRun(["articles", "alternates", REFUNDS, ...EN])
  assert.deepEqual(none.out.alternates, {})
})

test("articles alternates rejects malformed answers", async () => {
  for (const data of [null, [], "ja", { ja: null }, { ja: { path: "a.md" } }]) {
    const result = await helpdeskRun(["articles", "alternates", REFUNDS, ...EN], {
      intercept: () => ({ status: 200, json: okEnvelope(data) }),
    })
    assert.deepEqual([result.code, result.err.error], [1, "invalid_json"], JSON.stringify(data))
  }
})

test("articles link connects two articles in both directions", async () => {
  const result = await helpdeskRun([...LINK, "--to", "henkin.md"])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, {
    locale: "en",
    path: REFUNDS,
    linked: { locale: "ja", path: "henkin.md" },
  })
  assert.deepEqual(
    result.writes.map(({ method, body }) => [method, body]),
    [
      ["PATCH", { ja: "henkin.md" }],
      ["PATCH", { en: REFUNDS }],
    ],
  )
  assert.deepEqual(result.helpdesk.links.get(`en/${REFUNDS}`), { ja: "henkin.md" })
  assert.deepEqual(result.helpdesk.links.get("ja/henkin.md"), { en: REFUNDS })
})

test("articles link accepts public URLs on both sides", async () => {
  const result = await helpdeskRun([
    "articles",
    "link",
    publicUrl("en", REFUNDS),
    ...EN,
    ...JA,
    "--to",
    publicUrl("ja", "henkin.md"),
  ])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.writes[0]!.body, { ja: "henkin.md" })
})

test("articles link never replaces an existing link on either side", async () => {
  for (const [source, target, message] of [
    ["welcome.md", "henkin.md", /welcome\.md \(en\) is linked to yokoso\.md \(ja\)/],
    [REFUNDS, "yokoso.md", /yokoso\.md \(ja\) is linked to welcome\.md \(en\)/],
  ] as const) {
    const result = await helpdeskRun(["articles", "link", source, ...EN, ...JA, "--to", target])
    assert.deepEqual([result.code, result.err.error], [1, "already_linked"])
    assert.match(result.err.message, message)
    assert.equal(result.writes.length, 0)
  }
  const same = await helpdeskRun([
    "articles",
    "link",
    "welcome.md",
    ...EN,
    ...JA,
    "--to",
    "yokoso.md",
  ])
  assert.equal(same.code, 0, JSON.stringify(same.err))
  assert.equal(same.writes.length, 0)
})

test("articles link names the article that is missing", async () => {
  for (const [source, target, message] of [
    ["nope.md", "henkin.md", /nope\.md does not exist in en/],
    [REFUNDS, "nope.md", /nope\.md does not exist in ja/],
  ] as const) {
    const result = await helpdeskRun(["articles", "link", source, ...EN, ...JA, "--to", target])
    assert.deepEqual([result.code, result.err.status, result.writes.length], [1, 404, 0])
    assert.match(result.err.message, message)
  }
})

test("articles link stops when the current links cannot be read", async () => {
  const result = await helpdeskRun([...LINK, "--to", "henkin.md"], {
    intercept: ({ method }) =>
      method === "GET"
        ? { status: 500, json: { error: true, reason: "server_error", data: {} } }
        : undefined,
  })
  assert.deepEqual([result.code, result.err.status, result.writes.length], [1, 500, 0])
})

test("articles unlink removes the link from both sides and prints it", async () => {
  const result = await helpdeskRun(["articles", "unlink", "welcome.md", ...EN, ...JA])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, {
    locale: "en",
    path: "welcome.md",
    unlinked: { locale: "ja", path: "yokoso.md" },
  })
  assert.deepEqual(
    result.writes.map(({ body }) => body),
    [{ en: null }, { ja: null }],
  )
  assert.deepEqual(result.helpdesk.links.get("en/welcome.md"), {})
  assert.deepEqual(result.helpdesk.links.get("ja/yokoso.md"), {})

  const none = await helpdeskRun(["articles", "unlink", REFUNDS, ...EN, ...JA])
  assert.deepEqual([none.code, none.err.error, none.writes.length], [1, "not_linked", 0])
})

test("a link that failed halfway is completed by the same command", async () => {
  const failed = await helpdeskRun([...LINK, "--to", "henkin.md"], {
    intercept: ({ method, path }) =>
      method === "PATCH" && path.includes("/alternates/ja/")
        ? { status: 500, json: { error: true, reason: "server_error", data: {} } }
        : undefined,
  })
  assert.equal(failed.code, 1)
  assert.match(failed.err.message, /link en/)
  const links = Object.fromEntries(failed.helpdesk.links)
  assert.deepEqual(links[`en/${REFUNDS}`], { ja: "henkin.md" })
  assert.equal(links["ja/henkin.md"], undefined)

  const retried = await helpdeskRun([...LINK, "--to", "henkin.md"], { seed: { ...SEED, links } })
  assert.equal(retried.code, 0, JSON.stringify(retried.err))
  assert.deepEqual(
    retried.writes.map(({ body }) => body),
    [{ en: REFUNDS }],
  )
})

test("an unlink that failed halfway is completed by the same command", async () => {
  const unlink = ["articles", "unlink", "welcome.md", ...EN, ...JA]
  const failed = await helpdeskRun(unlink, {
    intercept: ({ method, path }) =>
      method === "PATCH" && path.includes("/alternates/en/")
        ? { status: 500, json: { error: true, reason: "server_error", data: {} } }
        : undefined,
  })
  assert.equal(failed.code, 1)
  const links = Object.fromEntries(failed.helpdesk.links)
  assert.deepEqual(links["ja/yokoso.md"], {})

  const retried = await helpdeskRun(unlink, { seed: { ...SEED, links } })
  assert.equal(retried.code, 0, JSON.stringify(retried.err))
  assert.deepEqual(
    retried.writes.map(({ body }) => body),
    [{ ja: null }],
  )
})

test("articles unlink leaves the other article's link to a third one alone", async () => {
  const links = { "en/welcome.md": { ja: "yokoso.md" }, "ja/yokoso.md": { en: REFUNDS } }
  const result = await helpdeskRun(["articles", "unlink", "welcome.md", ...EN, ...JA], {
    seed: { ...SEED, links },
  })
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.helpdesk.links.get("ja/yokoso.md"), { en: REFUNDS })
})

test("articles unlink removes a link to a deleted article", async () => {
  const links = { "en/welcome.md": { ja: "deleted.md" } }
  const argv = ["articles", "unlink", "welcome.md", ...EN, ...JA]
  const result = await helpdeskRun(argv, { seed: { ...SEED, links } })
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out.unlinked, { locale: "ja", path: "deleted.md" })
  assert.equal(result.writes.length, 1)

  // Any other failure could hide a link back, so nothing is written.
  const unreadable = await helpdeskRun(argv, {
    intercept: ({ path }) =>
      path.includes("/alternates/ja/")
        ? { status: 500, json: { error: true, reason: "server_error", data: {} } }
        : undefined,
  })
  assert.deepEqual([unreadable.code, unreadable.err.status, unreadable.writes.length], [1, 500, 0])
})

test("link flags are validated before any request", async () => {
  for (const [argv, message] of [
    [["link", REFUNDS, ...EN, ...JA], /usage: crispctl articles link/],
    [["link", REFUNDS, ...EN, "--to", "henkin.md"], /usage: crispctl articles link/],
    [["link", REFUNDS, ...JA, "--to", "henkin.md"], /usage: crispctl articles link/],
    [["link", REFUNDS, ...EN, "--to-locale", "en", "--to", "a.md"], /must differ/],
    [["link", REFUNDS, ...EN, ...JA, "--to", "henkin"], /must end in \.md/],
    [["link", REFUNDS, ...EN, ...JA, "--to", "../henkin.md"], /cannot be empty/],
    [["unlink", REFUNDS, ...EN], /usage: crispctl articles unlink/],
    [["unlink", REFUNDS, ...EN, "--to-locale", "en"], /must differ/],
    [["alternates", REFUNDS], /usage: crispctl articles alternates/],
  ] as [string[], RegExp][]) {
    const result = await helpdeskRun(["articles", ...argv])
    assert.equal(result.code, 2, argv.join(" "))
    assert.match(result.err.message, message, argv.join(" "))
    assert.equal(result.calls.length, 0, argv.join(" "))
  }
})
