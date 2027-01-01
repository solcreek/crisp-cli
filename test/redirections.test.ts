import assert from "node:assert/strict"
import { test } from "node:test"
import { helpdeskRun, paths, SEED } from "./articles-support.js"
import { okEnvelope } from "./support.js"

const OLD = "/en/article/old/"
const NEW = "/en/article/new-1abc/"

test("redirections list follows every page", async () => {
  const redirections = Object.fromEntries(
    ["a", "b", "c"].map((name) => [name, { path: `/${name}/`, target: NEW }]),
  )
  const result = await helpdeskRun(["redirections", "list"], {
    seed: { ...SEED, redirections, pageSize: 2 },
  })
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(
    result.out.map((entry: { redirection_id: string }) => entry.redirection_id),
    ["a", "b", "c"],
  )
  assert.deepEqual(paths(result.calls), ["redirections/1", "redirections/2"])
})

test("redirections create sends both public paths", async () => {
  const result = await helpdeskRun(["redirections", "create", "/en/article/older/", "--to", NEW])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, { path: "/en/article/older/", target: NEW })
  assert.deepEqual(result.writes[0]!.body, { path: "/en/article/older/", target: NEW })

  const taken = await helpdeskRun(["redirections", "create", OLD, "--to", "/en/"])
  assert.deepEqual([taken.code, taken.err.status], [1, 409])
  assert.equal(taken.helpdesk.redirections.get("redirection_1")!.target, NEW)
})

test("redirections create only accepts paths on the help center", async () => {
  for (const [path, to, message] of [
    ["orders/refunds.md", NEW, /^path must be a public path/],
    [`https://help.example.invalid${OLD}`, NEW, /^path must be a public path/],
    [OLD, "https://evil.example/", /^--to must be a public path/],
    [OLD, "//evil.example/", /^--to must be a public path/],
    [OLD, "/\\evil.example/", /^--to must be a public path/],
    [OLD, "/en/a b/", /^--to must be a public path/],
    [OLD, OLD, /cannot point to itself/],
    [OLD, undefined, /usage: crispctl redirections create/],
  ] as const) {
    const flags = to === undefined ? [] : ["--to", to]
    const result = await helpdeskRun(["redirections", "create", path, ...flags])
    assert.equal(result.code, 2, `${path} ${to}`)
    assert.match(result.err.message, message)
    assert.equal(result.calls.length, 0)
  }
})

test("redirections create refuses targets that lead back to the same page", async () => {
  for (const [path, to] of [
    [OLD, "/en/article/./old/"],
    [OLD, "/en/article/new/../old/"],
    [OLD, "/en/article/%2E/old/"],
    [OLD, `${OLD}#top`],
    [OLD, `${OLD}?from=old`],
    ["/ja/article/返品/", "/ja/article/%E8%BF%94%E5%93%81/"],
  ] as const) {
    const result = await helpdeskRun(["redirections", "create", path, "--to", to])
    assert.equal(result.code, 2, to)
    assert.match(result.err.message, /cannot point to itself/)
    assert.equal(result.calls.length, 0)
  }
  const target = `${NEW}?from=old#top`
  const other = await helpdeskRun(["redirections", "create", "/en/article/older/", "--to", target])
  assert.equal(other.code, 0, JSON.stringify(other.err))
  assert.deepEqual(other.writes[0]!.body, { path: "/en/article/older/", target })
})

test("redirections delete returns what it deleted", async () => {
  const result = await helpdeskRun(["redirections", "delete", "redirection_1"])
  assert.equal(result.code, 0, JSON.stringify(result.err))
  assert.deepEqual(result.out, {
    redirection_id: "redirection_1",
    deleted: true,
    previous_path: OLD,
    previous_target: NEW,
  })
  assert.equal(result.helpdesk.redirections.size, 0)

  const missing = await helpdeskRun(["redirections", "delete", "nope"])
  assert.deepEqual([missing.code, missing.err.status, missing.writes.length], [1, 404, 0])
  const dots = await helpdeskRun(["redirections", "delete", ".."])
  assert.deepEqual([dots.code, dots.calls.length], [2, 0])
})

test("redirections delete stops when the redirection is unreadable", async () => {
  for (const data of [null, {}, { path: OLD }]) {
    const result = await helpdeskRun(["redirections", "delete", "redirection_1"], {
      intercept: () => ({ status: 200, json: okEnvelope(data) }),
    })
    assert.deepEqual([result.code, result.err.error, result.writes.length], [1, "invalid_json", 0])
  }
})

test("a failed delete still returns the redirection, since it may have taken effect", async () => {
  const result = await helpdeskRun(["redirections", "delete", "redirection_1"], {
    intercept: ({ method }) =>
      method === "DELETE" ? { status: 502, json: "bad gateway" } : undefined,
  })
  assert.equal(result.code, 1)
  assert.deepEqual(result.err.recovery, { previous_path: OLD, previous_target: NEW })
})
