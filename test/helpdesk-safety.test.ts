import assert from "node:assert/strict"
import { test } from "node:test"
import { COMMAND_NOTES } from "../src/help.js"
import { helpdeskRun } from "./articles-support.js"

const EN = ["--locale", "en"]
const READS = [
  "articles list",
  "articles get",
  "articles alternates",
  "categories list",
  "categories get",
  "redirections list",
]
// Every article, category and redirection command that writes. The first test fails when one is missing here.
const WRITES: Record<string, { argv: string[]; stdin?: string }> = {
  "articles create": {
    argv: ["orders/new.md", ...EN, "--title", "New", "--content-file", "-"],
    stdin: "body",
  },
  "articles update": {
    argv: ["orders/refunds.md", ...EN, "--title", "New", "--content-file", "-"],
    stdin: "body",
  },
  "articles publish": { argv: ["orders/delivery/shipping.md", ...EN] },
  "articles unpublish": { argv: ["orders/refunds.md", ...EN] },
  "articles move": { argv: ["orders/refunds.md", ...EN, "--to", "orders/delivery/moved.md"] },
  "articles delete": { argv: ["orders/delivery/shipping.md", ...EN] },
  "articles link": {
    argv: ["orders/refunds.md", ...EN, "--to-locale", "ja", "--to", "henkin.md"],
  },
  "articles unlink": { argv: ["welcome.md", ...EN, "--to-locale", "ja"] },
  "redirections create": { argv: ["/en/article/a/", "--to", "/en/article/b-1abc/"] },
  "redirections delete": { argv: ["redirection_1"] },
  "categories create": { argv: ["orders/returns", ...EN, "--title", "Returns"] },
  "categories update": { argv: ["orders", ...EN, "--title", "Orders", "--description", "New"] },
  "categories delete": { argv: ["empty", ...EN] },
}

async function argvFor(command: string): Promise<string[]> {
  const argv = [...command.split(" "), ...WRITES[command]!.argv]
  if (command !== "articles update") return argv
  const { out } = await helpdeskRun(["articles", "get", "orders/refunds.md", ...EN])
  return [...argv, "--if-revision", out.revision]
}

test("the safety tests cover every article, category and redirection command", () => {
  const documented = Object.keys(COMMAND_NOTES).filter((path) =>
    /^(articles|categories|redirections) /.test(path),
  )
  assert.deepEqual([...READS, ...Object.keys(WRITES)].sort(), documented.sort())
})

for (const [command, { stdin }] of Object.entries(WRITES)) {
  test(`${command} --dry-run prints exactly what a real run sends, and sends nothing`, async () => {
    const argv = await argvFor(command)
    const real = await helpdeskRun(argv, { stdin })
    assert.equal(real.code, 0, JSON.stringify(real.err))
    assert.ok(real.writes.length > 0)
    const sent = real.writes.map(({ method, path, body }) => ({
      method,
      path,
      ...(body === null ? {} : { body }),
    }))
    for (const extra of [["--dry-run"], ["--dry-run", "--read-only"]]) {
      const preview = await helpdeskRun([...argv, ...extra], { stdin })
      assert.equal(preview.code, 0, JSON.stringify(preview.err))
      assert.deepEqual(preview.out, { dry_run: true, requests: sent })
      assert.equal(preview.writes.length, 0)
    }
  })

  test(`${command} is refused in read-only mode before any request`, async () => {
    const argv = await argvFor(command)
    for (const [extra, env] of [
      [["--read-only"], {}],
      [[], { CRISPCTL_READ_ONLY: "1" }],
    ] as [string[], Record<string, string>][]) {
      const result = await helpdeskRun([...argv, ...extra], { stdin, env })
      assert.equal(result.code, 2)
      assert.match(result.err.message, /read-only mode/)
      assert.equal(result.calls.length, 0)
    }
  })
}

test("the request layer refuses helpdesk writes from a read-only client", async () => {
  const { CrispClient } = await import("../src/client.js")
  const { FIXTURE, withCrispMock } = await import("./support.js")
  const calls = await withCrispMock({ status: 200, json: {} }, async (dispatcher) => {
    const client = new CrispClient({ ...FIXTURE, tier: "website" }, dispatcher, true)
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const)
      await assert.rejects(
        client.submit(client.articleRequest(method, "path", "en", "a.md")),
        /read-only mode/,
      )
  })
  assert.equal(calls.length, 0)
})
