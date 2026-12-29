import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { PassThrough, Readable, Writable } from "node:stream"
import { test } from "node:test"
import type { Dispatcher } from "undici"
import { run } from "../src/cli.js"
import { runProcess } from "../src/process-cli.js"
import {
  buffers,
  credentialEnv,
  FIXTURE,
  okEnvelope,
  removeHome,
  withCrispMock,
  type Captured,
} from "./support.js"

const CONTENT = "Hello\n\n哈囉"

function sink(): { stream: Writable; text: () => string } {
  const chunks: Buffer[] = []
  const stream = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk))
      done()
    },
  })
  return { stream, text: () => Buffer.concat(chunks).toString("utf8") }
}

async function reply(
  extra: string[],
  options: { stdin?: Readable; signal?: AbortSignal; file?: string | Buffer } = {},
): Promise<{ code: number; out: string; err: string; calls: Captured[] }> {
  const env = credentialEnv()
  const path = join(env.HOME!, "message.txt")
  if (options.file !== undefined) writeFileSync(path, options.file)
  const out = sink()
  const err = sink()
  let code = -1
  try {
    const calls = await withCrispMock(
      { status: 200, json: okEnvelope({}) },
      async (dispatcher: Dispatcher) => {
        const argv = extra.map((arg) => (arg === "FILE" ? path : arg))
        code = await runProcess(
          ["reply", FIXTURE.session, ...argv, "--json"],
          out.stream,
          err.stream,
          {
            env,
            dispatcher,
            stdin: options.stdin ?? Readable.from([]),
            signal: options.signal,
          },
        )
      },
    )
    return { code, out: out.text(), err: err.text(), calls }
  } finally {
    removeHome(env)
  }
}

for (const kind of ["text", "note"]) {
  test(`--${kind}-file sends the file as a ${kind} without its trailing newlines`, async () => {
    const result = await reply([`--${kind}-file`, "FILE"], { file: `${CONTENT}\r\n\n` })
    assert.equal(result.code, 0, result.err)
    assert.equal(result.calls.length, 1)
    assert.deepEqual(result.calls[0]!.body, {
      type: kind,
      from: "operator",
      origin: "chat",
      content: CONTENT,
    })
  })

  test(`--${kind}-file - reads stdin, across a split multibyte character`, async () => {
    const bytes = Buffer.from(`${CONTENT}\n`)
    const stdin = Readable.from([bytes.subarray(0, 8), bytes.subarray(8)])
    const result = await reply([`--${kind}-file`, "-", "--dry-run"], { stdin })
    assert.equal(result.code, 0, result.err)
    assert.equal(result.calls.length, 0)
    const { body } = JSON.parse(result.out)
    assert.deepEqual([body.type, body.content], [kind, CONTENT])
  })
}

test("file input is validated before any request", async () => {
  const cases: [string[], (string | Buffer)?][] = [
    [["--text-file", "FILE", "--text", "x"], CONTENT],
    [["--text-file", "FILE", "--note-file", "FILE"], CONTENT],
    [["--text-file", "FILE"], " \n"],
    [["--text-file", "FILE"], Buffer.from([0xff, 0xfe])],
    [["--text-file", "FILE"]],
  ]
  for (const [argv, file] of cases) {
    const result = await reply(argv, { file })
    assert.equal(result.code, 2, argv.join(" "))
    assert.equal(result.calls.length, 0)
    assert.equal(result.out, "")
    assert.equal(JSON.parse(result.err).error, "usage")
  }
})

test("read-only mode refuses before reading stdin", async () => {
  let opened = false
  const env = credentialEnv()
  const io = buffers()
  try {
    const code = await run(["reply", FIXTURE.session, "--text-file", "-", "--read-only"], {
      ...io,
      env,
      openStdin: () => {
        opened = true
        return Readable.from([CONTENT])
      },
    })
    assert.equal(code, 2)
    assert.equal(opened, false)
  } finally {
    removeHome(env)
  }
})

test("without process-owned stdin, as in the worker, file input is refused", async () => {
  const env = credentialEnv()
  try {
    for (const path of ["-", import.meta.filename]) {
      const io = buffers()
      const argv = ["reply", FIXTURE.session, "--text-file", path, "--dry-run"]
      assert.equal(await run(argv, { ...io, env }), 2)
      assert.match(io.err(), /not supported by serve --stdio/)
    }
  } finally {
    removeHome(env)
  }
})

test("cancelling while stdin is open sends nothing", { timeout: 5_000 }, async () => {
  const controller = new AbortController()
  const pending = reply(["--text-file", "-"], {
    stdin: new PassThrough(),
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 20)
  const result = await pending
  assert.notEqual(result.code, 0)
  assert.equal(result.calls.length, 0)
})

test("a long run of newlines inside a message does not block", { timeout: 5_000 }, async () => {
  const content = `a${"\n".repeat(200_000)}b\r`
  const result = await reply(["--text-file", "FILE", "--dry-run"], { file: `${content}\n\r\n` })
  assert.equal(result.code, 0, result.err)
  assert.equal(JSON.parse(result.out).body.content, content.slice(0, -1))
})
