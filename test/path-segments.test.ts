import assert from "node:assert/strict"
import { test } from "node:test"
import { run } from "../src/cli.js"
import {
  buffers,
  credentialEnv,
  FIXTURE,
  okEnvelope,
  removeHome,
  withCrispMock,
} from "./support.js"

test("dot segments are refused before any request instead of reaching another route", async () => {
  const env = credentialEnv()
  try {
    const calls = await withCrispMock({ status: 200, json: okEnvelope({}) }, async (dispatcher) => {
      for (const id of [".", ".."])
        for (const argv of [
          ["conversations", "get", id],
          ["conversations", "pages", id],
          ["messages", "list", id],
          ["reply", id, "--text", "hello"],
          ["reply", id, "--text", "hello", "--dry-run"],
          ["resolve", id],
          ["reopen", id],
          ["assign", id, "--unassign"],
          ["segments", id, "--set", "a"],
          ["read", id],
          ["people", "get", id],
          ["operators", "list", "--website", id],
        ]) {
          const io = buffers()
          assert.equal(
            await run([...argv, "--json"], { ...io, env, dispatcher }),
            2,
            argv.join(" "),
          )
          assert.equal(JSON.parse(io.err()).error, "usage")
          assert.equal(io.out(), "")
        }
    })
    assert.equal(calls.length, 0)
  } finally {
    removeHome(env)
  }
})

test("identifiers that merely contain dots or slashes stay inside one encoded segment", async () => {
  const env = credentialEnv()
  try {
    const calls = await withCrispMock({ status: 200, json: okEnvelope({}) }, async (dispatcher) => {
      for (const id of ["../state", "..a", "%2e%2e"])
        assert.equal(await run(["conversations", "get", id], { ...buffers(), env, dispatcher }), 0)
    })
    const base = `/v1/website/${FIXTURE.websiteId}/conversation`
    assert.deepEqual(
      calls.map((call) => call.path),
      [`${base}/..%2Fstate`, `${base}/..a`, `${base}/%252e%252e`],
    )
  } finally {
    removeHome(env)
  }
})
