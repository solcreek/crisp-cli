import assert from "node:assert/strict"
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import type { Socket } from "socket.io-client"
import type { Dispatcher, MockAgent } from "undici"
import { run } from "../src/cli.js"
import {
  buffers,
  credentialEnv,
  FIXTURE,
  okEnvelope,
  removeHome,
  withCrispMock,
  type Captured,
  type MockResponse,
} from "./support.js"
import { TestSocket } from "./test-socket.js"

const EVENT = "bucket:url:helpdesk:generated"
const GENERATE = "/v1/bucket/url/generate"
const STORED = "https://storage.crisp.chat/users/helpdesk/website/abc/image_1x2y3z.png"
const SIGNED = `${STORED}?X-Amz-Signature=secret-signature`
const PNG = Buffer.from("\x89PNG\r\n\x1a\n\x00\xff binary", "latin1")

const dir = mkdtempSync(join(tmpdir(), "crispctl-upload-"))
after(() => rmSync(dir, { recursive: true, force: true }))
function file(name: string, bytes: Buffer | string = PNG): string {
  const path = join(dir, name)
  writeFileSync(path, bytes)
  return path
}

type Put = { path: string; headers: Record<string, string>; body: Buffer }
type Held = { id: string; socket: TestSocket; aborted: boolean; fail: () => void }
type Options = {
  // Called for the first URL request, which then stays unanswered unless the test fails it.
  holdFirst?: (request: Held) => void
  // The events that Crisp sends once it accepted the request with this id.
  events?: (id: string, attempt: number) => unknown[]
  generate?: MockResponse
  storage?: number | Error
  authenticate?: (socket: TestSocket) => void
  env?: Record<string, string>
  signal?: AbortSignal
}

// The shape Crisp sent on 2026-12-31. Its reference shows another type and identifier.
function event(id: string, extra: object = {}): object {
  return {
    from: "website",
    id,
    identifier: FIXTURE.websiteId,
    resource: { type: "website", id: FIXTURE.websiteId },
    policy: { size_limit: 12_000_000 },
    type: "helpdesk",
    url: { resource: STORED, signed: SIGNED },
    ...extra,
  }
}

async function upload(argv: string[], options: Options = {}) {
  const env = credentialEnv(options.env)
  const io = buffers()
  const sockets: TestSocket[] = []
  const subscriptions: any[] = []
  const puts: Put[] = []
  let code = -1
  let generated = 0
  const respond = (call: Captured): MockResponse => {
    if (call.path !== GENERATE)
      return {
        status: 200,
        json: okEnvelope({ socket: { app: "wss://relay.crisp.chat/socket.io/" } }),
      }
    if (options.generate) return options.generate
    const { id } = call.body as { id: string }
    const events = (options.events ?? ((value) => [event(value)]))(id, ++generated)
    const socket = sockets.at(-1)!
    setImmediate(() => events.forEach((data) => socket.receive(EVENT, data)))
    return { status: 202, json: okEnvelope({}) }
  }
  try {
    const calls = await withCrispMock(respond, async (dispatcher) => {
      const storage = (dispatcher as MockAgent)
        .get("https://storage.crisp.chat")
        .intercept({ path: () => true, method: "PUT" })
      if (options.storage instanceof Error) storage.replyWithError(options.storage)
      else
        storage.reply((opts) => {
          puts.push({
            path: opts.path,
            headers: Object.fromEntries(new Headers(opts.headers as Record<string, string>)),
            body: Buffer.from(opts.body as unknown as Uint8Array),
          })
          return { statusCode: (options.storage as number | undefined) ?? 200, data: "" }
        })
      code = await run(["helpdesk", "upload", ...argv, "--json"], {
        ...io,
        env,
        dispatcher: options.holdFirst
          ? holdFirst(dispatcher, () => sockets.at(-1)!, options.holdFirst)
          : dispatcher,
        signal: options.signal,
        socketFactory: () => {
          const socket = new TestSocket((payload, self) => {
            subscriptions.push(payload)
            if (options.authenticate) options.authenticate(self)
            else self.receive("authenticated")
          })
          sockets.push(socket)
          return socket as unknown as Socket
        },
      })
    })
    const parse = (text: string) => (text ? JSON.parse(text) : undefined)
    return {
      code,
      out: parse(io.out()),
      err: parse(io.err()),
      raw: io.out() + io.err(),
      calls,
      requests: calls.filter((call) => call.path === GENERATE),
      puts,
      sockets,
      subscriptions,
    }
  } finally {
    removeHome(env)
  }
}

function holdFirst(
  dispatcher: Dispatcher,
  socket: () => TestSocket,
  onHeld: (request: Held) => void,
): Dispatcher {
  let done = false
  const dispatch: Dispatcher["dispatch"] = (opts, handler) => {
    if (done || opts.path !== GENERATE) return dispatcher.dispatch(opts, handler)
    done = true
    const held: Held = {
      id: JSON.parse(String(opts.body)).id,
      socket: socket(),
      aborted: false,
      fail: () => {
        if (!held.aborted) handler.onError!(new Error("late failure"))
      },
    }
    handler.onConnect!((error) => {
      held.aborted = true
      handler.onError!(error ?? new Error("aborted"))
    })
    onHeld(held)
    return true
  }
  return new Proxy(dispatcher, {
    get: (target, key) => (key === "dispatch" ? dispatch : Reflect.get(target, key, target)),
  })
}

test("helpdesk upload stores the file and prints its public URL", async () => {
  const result = await upload([file("Refund steps.png")])
  assert.equal(result.code, 0, result.raw)
  assert.deepEqual(result.out, {
    url: STORED,
    markdown: `![](${STORED})`,
    name: "Refund steps.png",
    type: "image/png",
    size: PNG.length,
  })
  assert.equal(result.requests.length, 1)
  const { id, ...body } = result.requests[0]!.body as Record<string, unknown>
  assert.match(String(id), /^[0-9a-f-]{36}$/)
  assert.deepEqual(body, {
    namespace: "helpdesk",
    file: { name: "Refund steps.png", type: "image/png", size: PNG.length },
    resource: { type: "website", id: FIXTURE.websiteId },
  })
  assert.equal(result.puts.length, 1)
  assert.deepEqual(result.puts[0]!.body, PNG)
  assert.equal(result.puts[0]!.headers["content-type"], "image/png")
  assert.deepEqual(result.subscriptions[0].events, [EVENT])
  assert.equal(
    result.sockets.every((socket) => socket.closed),
    true,
  )
})

test("the Crisp token never reaches the storage host", async () => {
  const { puts } = await upload([file("a.png")])
  assert.equal(puts[0]!.path, SIGNED.replace("https://storage.crisp.chat", ""))
  assert.equal("authorization" in puts[0]!.headers, false)
  assert.equal("x-crisp-tier" in puts[0]!.headers, false)
  assert.equal(JSON.stringify(puts[0]!.headers).includes(FIXTURE.key), false)
})

test("the upload URL is requested only after the subscription is confirmed", async () => {
  const order: string[] = []
  const result = await upload([file("a.png")], {
    authenticate: (socket) => {
      setTimeout(() => {
        order.push("authenticated")
        socket.receive("authenticated")
      }, 20)
    },
    events: (id) => {
      order.push("requested")
      return [event(id)]
    },
  })
  assert.equal(result.code, 0, result.raw)
  assert.deepEqual(order, ["authenticated", "requested"])
})

test("the image type comes from the content, not the file name", async () => {
  for (const [name, bytes, type] of [
    ["wrong.txt", PNG, "image/png"],
    ["b.png", Buffer.from("\xff\xd8\xff\xe0 jpeg", "latin1"), "image/jpeg"],
    ["c", "GIF87a....", "image/gif"],
    ["d.gif", "GIF89a....", "image/gif"],
    ["e.webp", Buffer.from("RIFF\n\x00\x00\x00WEBPVP8 ", "latin1"), "image/webp"],
  ] as const) {
    const result = await upload([file(name, bytes as Buffer)])
    assert.equal(result.code, 0, result.raw)
    assert.equal(result.out.type, type)
    assert.equal(result.puts[0]!.headers["content-type"], type)
  }
})

test("a file that cannot be uploaded is refused before any request", async () => {
  const large = file("large.png")
  truncateSync(large, 12_000_001)
  for (const [argv, message] of [
    [[], /missing required argument 'image'/],
    [[join(dir, "missing.png")], /cannot read image: ENOENT/],
    [[dir], /image must be a regular file/],
    // Reads as empty; /dev/zero or a FIFO would never end.
    [["/dev/null"], /image must be a regular file/],
    [[file("empty.png", "")], /must be a PNG, JPEG, GIF or WebP/],
    [[file("page.png", "<svg onload=alert(1)>")], /must be a PNG, JPEG, GIF or WebP/],
    [[file("sound.webp", "RIFF1234WAVEfmt ")], /must be a PNG, JPEG, GIF or WebP/],
    [[large], /at most 12000000 bytes/],
  ] as [string[], RegExp][]) {
    const result = await upload(argv)
    assert.equal(result.code, 2, result.raw)
    assert.match(result.err.message, message)
    assert.deepEqual([result.calls.length, result.sockets.length], [0, 0])
  }
})

test("the size limit applies to the bytes read, even if the file was still growing", async (t) => {
  const path = file("growing.png")
  truncateSync(path, 12_000_000)
  const largest = await upload([path, "--dry-run"])
  assert.equal(largest.code, 0, largest.raw)
  assert.equal(largest.out.requests[0].body.file.size, 12_000_000)

  truncateSync(path, 12_000_001)
  const stale = { isFile: () => true, size: PNG.length }
  const stat = t.mock.method(fs, "stat", async () => stale as never)
  syncBuiltinESMExports()
  try {
    for (const extra of [[], ["--dry-run"]]) {
      const result = await upload([path, ...extra])
      assert.equal(result.code, 2, result.raw)
      assert.match(result.err.message, /at most 12000000 bytes/)
      assert.deepEqual([result.calls.length, result.sockets.length], [0, 0])
    }
    assert.equal(stat.mock.callCount(), 2)
  } finally {
    stat.mock.restore()
    syncBuiltinESMExports()
  }
})

test("events for other uploads and other websites are ignored", async () => {
  const other = { url: { resource: "https://other.example/x", signed: "https://other.example/x" } }
  const result = await upload([file("a.png")], {
    events: (id) => [
      event("someone-else", other),
      event(id, { ...other, resource: { type: "website", id: "another-website" } }),
      event(id),
    ],
  })
  assert.equal(result.code, 0, result.raw)
  assert.equal(result.out.url, STORED)
})

test("the size limit in the event is enforced, and may be absent", async () => {
  const small = await upload([file("a.png")], {
    events: (id) => [event(id, { policy: { size_limit: 5 } })],
  })
  assert.deepEqual([small.code, small.err.status, small.err.error], [1, 413, "file_too_large"])
  assert.equal(small.puts.length, 0)
  const none = await upload([file("a.png")], {
    events: (id) => [event(id, { policy: undefined })],
  })
  assert.equal(none.code, 0, none.raw)
})

test("an event without two HTTPS URLs fails without sending the file", async () => {
  for (const url of [
    undefined,
    {},
    { resource: STORED },
    { resource: STORED, signed: "http://storage.crisp.chat/a" },
    { resource: "nope", signed: SIGNED },
  ]) {
    const result = await upload([file("a.png")], { events: (id) => [event(id, { url })] })
    assert.deepEqual([result.code, result.err.error], [1, "invalid_upload_url"])
    assert.equal(result.puts.length, 0)
  }
})

test("a refused upload request ends the command with Crisp's error", async () => {
  const result = await upload([file("a.png")], {
    generate: { status: 403, json: { error: true, reason: "not_allowed", data: {} } },
  })
  assert.deepEqual([result.code, result.err.status, result.err.error], [1, 403, "not_allowed"])
  assert.equal(result.puts.length, 0)
  assert.equal(result.sockets[0]!.closed, true)
})

test("a rejected RTM login ends the command before asking for a URL", async () => {
  const result = await upload([file("a.png")], {
    authenticate: (socket) => socket.receive("unauthorized"),
  })
  assert.deepEqual([result.code, result.err.status], [1, 401])
  assert.equal(result.requests.length, 0)
})

test("storage failures are reported without the signed URL", async () => {
  const refused = await upload([file("a.png")], { storage: 403 })
  assert.deepEqual([refused.code, refused.err.status, refused.err.error], [1, 403, "upload_failed"])
  assert.equal(refused.out, undefined)
  const broken = await upload([file("a.png")], { storage: new Error(`cannot reach ${SIGNED}`) })
  // fetch refuses a URL with userinfo, and names the whole URL in its error.
  const userinfo = await upload([file("a.png")], {
    events: (id) => [
      event(id, { url: { resource: STORED, signed: SIGNED.replace("//", "//user:pass@") } }),
    ],
  })
  for (const { code, err } of [broken, userinfo]) {
    assert.deepEqual([code, err.status, err.error], [1, 0, "network_error"])
    assert.match(err.message, /could not be sent to storage/)
  }
  for (const { raw } of [refused, broken, userinfo])
    assert.equal(raw.includes("secret-signature"), false)
})

test("a lost connection asks again with the same id", async () => {
  let logins = 0
  const result = await upload([file("a.png")], {
    authenticate: (socket) => {
      logins++
      socket.receive("authenticated")
      if (logins === 1) setTimeout(() => socket.receive("disconnect"), 20)
    },
    events: (id, attempt) => (attempt === 1 ? [] : [event(id)]),
  })
  assert.equal(result.code, 0, result.raw)
  assert.equal(result.sockets.length, 2)
  const ids = result.requests.map((call) => (call.body as { id: string }).id)
  assert.equal(ids.length, 2)
  assert.equal(ids[0], ids[1])
  assert.equal(result.puts.length, 1)
})

test("a late failure from before a reconnect does not end the upload", async () => {
  let first: Held | undefined
  const result = await upload([file("a.png")], {
    holdFirst: (request) => {
      first = request
      setImmediate(() => request.socket.receive("disconnect"))
    },
    events: (id) => {
      first!.fail()
      return [event(id)]
    },
  })
  assert.equal(result.code, 0, result.raw)
  assert.equal(result.sockets.length, 2)
  assert.equal((result.requests[0]!.body as { id: string }).id, first!.id)
  assert.equal(first!.aborted, true)
})

test("an unanswered URL request is cancelled at the deadline and once the URL arrives", async (t) => {
  let request: Held | undefined
  const early = await upload([file("a.png")], {
    holdFirst: (held) => {
      request = held
      setImmediate(() => held.socket.receive(EVENT, event(held.id)))
    },
  })
  assert.equal(early.code, 0, early.raw)
  assert.equal(request!.aborted, true)

  t.mock.timers.enable({ apis: ["setTimeout"] })
  const late = await upload([file("a.png")], {
    holdFirst: (held) => {
      request = held
      setImmediate(() => t.mock.timers.tick(30_000))
    },
  })
  assert.deepEqual([late.code, late.err.error], [1, "timeout"])
  assert.equal(request!.aborted, true)
})

test("the command stops when Crisp sends no URL in time", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const result = await upload([file("a.png")], {
    events: () => {
      setImmediate(() => t.mock.timers.tick(30_000))
      return []
    },
  })
  assert.deepEqual([result.code, result.err.error], [1, "timeout"])
  assert.match(result.err.message, /no upload URL/)
  assert.equal(result.sockets[0]!.closed, true)
})

test("cancelling stops the upload and closes the connection", async () => {
  const controller = new AbortController()
  const result = await upload([file("a.png")], {
    signal: controller.signal,
    events: () => {
      setImmediate(() => controller.abort())
      return []
    },
  })
  assert.deepEqual([result.code, result.err.message], [1, "upload cancelled"])
  assert.equal(result.puts.length, 0)
  assert.equal(result.sockets[0]!.closed, true)
})

test("--dry-run checks the file and prints the request without connecting", async () => {
  for (const extra of [[], ["--read-only"]]) {
    const result = await upload([file("a.png"), "--dry-run", ...extra])
    assert.equal(result.code, 0, result.raw)
    assert.equal(result.out.dry_run, true)
    const [request] = result.out.requests
    assert.deepEqual([request.method, request.path], ["POST", GENERATE])
    assert.deepEqual(request.body.file, { name: "a.png", type: "image/png", size: PNG.length })
    assert.deepEqual([result.calls.length, result.sockets.length], [0, 0])
  }
  const invalid = await upload([file("a.png", "text"), "--dry-run"])
  assert.equal(invalid.code, 2)
})

test("read-only mode refuses an upload before any request", async () => {
  for (const [extra, env] of [
    [["--read-only"], {}],
    [[], { CRISPCTL_READ_ONLY: "1" }],
  ] as [string[], Record<string, string>][]) {
    const result = await upload([file("a.png"), ...extra], { env })
    assert.equal(result.code, 2)
    assert.match(result.err.message, /read-only mode/)
    assert.deepEqual([result.calls.length, result.sockets.length], [0, 0])
  }
})

test("the request layer refuses to send a file from a read-only client", async () => {
  const { CrispClient } = await import("../src/client.js")
  const calls = await withCrispMock({ status: 200, json: {} }, async (dispatcher) => {
    const client = new CrispClient({ ...FIXTURE, tier: "website" }, dispatcher, true)
    await assert.rejects(client.putFile(SIGNED, PNG, "image/png"), /read-only mode/)
  })
  assert.equal(calls.length, 0)
})
