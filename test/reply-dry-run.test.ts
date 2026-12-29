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

for (const kind of ["text", "note"]) {
  test(`reply --dry-run previews the exact ${kind} request without sending`, async () => {
    const env = credentialEnv()
    const argv = ["reply", FIXTURE.session, `--${kind}`, "Hello\n哈囉", "--json"]
    try {
      const calls = await withCrispMock(
        { status: 200, json: okEnvelope({}) },
        async (dispatcher) => {
          const previews: unknown[] = []
          for (const extra of [["--dry-run"], ["--dry-run", "--read-only"]]) {
            const io = buffers()
            assert.equal(await run([...argv, ...extra], { ...io, env, dispatcher }), 0)
            assert.equal(io.err(), "")
            assert.equal(io.out().includes(FIXTURE.key), false)
            previews.push(JSON.parse(io.out()))
          }
          const expected = {
            dry_run: true,
            method: "POST",
            path: `/v1/website/${FIXTURE.websiteId}/conversation/${FIXTURE.session}/message`,
            body: { type: kind, from: "operator", origin: "chat", content: "Hello\n哈囉" },
          }
          assert.deepEqual(previews, [expected, expected])
          assert.equal(await run(argv, { ...buffers(), env, dispatcher }), 0)
        },
      )
      // Only the final invocation, without --dry-run, reaches the API.
      assert.equal(calls.length, 1)
    } finally {
      removeHome(env)
    }
  })
}

test("--dry-run keeps reply validation and is rejected by other writes", async () => {
  const env = credentialEnv()
  try {
    const calls = await withCrispMock({ status: 200, json: okEnvelope({}) }, async (dispatcher) => {
      for (const argv of [
        ["reply", FIXTURE.session, "--dry-run"],
        ["reply", FIXTURE.session, "--text", " ", "--dry-run"],
        ["reply", FIXTURE.session, "--text", "a", "--note", "b", "--dry-run"],
        ["resolve", FIXTURE.session, "--dry-run"],
      ]) {
        const io = buffers()
        assert.equal(await run(argv, { ...io, env, dispatcher }), 2)
        assert.equal(io.out(), "")
      }
    })
    assert.equal(calls.length, 0)
  } finally {
    removeHome(env)
  }
})
