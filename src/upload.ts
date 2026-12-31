import { randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { basename } from "node:path"
import { requireArg } from "./args.js"
import type { ApiRequest } from "./client.js"
import { assertComplete } from "./config.js"
import type { IO } from "./context.js"
import { CrispApiError, UsageError } from "./errors.js"
import { usage } from "./help.js"
import { assertWritable, clientFrom, credentialsFrom } from "./invocation.js"
import { RunLifecycle } from "./lifecycle.js"
import { writeOut } from "./output.js"
import { listen } from "./rtm.js"

const UPLOAD_EVENT = "bucket:url:helpdesk:generated"
const UPLOAD_URL_TIMEOUT_SECONDS = 30
// The size limit in Crisp's documented event. The event of each upload is checked too.
const MAX_BYTES = 12_000_000

type Image = { name: string; type: string; bytes: Buffer }
type Target = { url: string; signedUrl: string; sizeLimit: number }

export async function helpdeskUpload(io: IO, rawPath?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const { name, type, bytes } = await readImage(requireArg(rawPath, usage.helpdeskUpload))
  const size = bytes.length
  const client = clientFrom(io)
  const id = randomUUID()
  const request = client.uploadUrlRequest(id, { name, type, size })
  if (io.flags.dryRun) {
    writeOut(io.stdout, io.flags.json, { dry_run: true, requests: [request] })
    return 0
  }
  const { url, signedUrl, sizeLimit } = await requestTarget(io, request, id)
  if (size > sizeLimit)
    throw new CrispApiError(413, "file_too_large", `Crisp accepts at most ${sizeLimit} bytes`)
  await client.putFile(signedUrl, bytes, type)
  writeOut(io.stdout, io.flags.json, { url, markdown: `![](${url})`, name, type, size })
  return 0
}

async function readImage(path: string): Promise<Image> {
  const chunks: Buffer[] = []
  try {
    // Opening a pipe can block, and a device may never end.
    if (!(await stat(path)).isFile()) throw new UsageError("image must be a regular file")
    // Stops one byte past the limit, since the file may still be growing.
    for await (const chunk of createReadStream(path, { end: MAX_BYTES })) chunks.push(chunk)
  } catch (error) {
    if (error instanceof UsageError) throw error
    throw new UsageError(`cannot read image: ${(error as NodeJS.ErrnoException).code}`)
  }
  const bytes = Buffer.concat(chunks)
  if (bytes.length > MAX_BYTES) throw new UsageError(`image must be at most ${MAX_BYTES} bytes`)
  const type = imageType(bytes)
  if (!type) throw new UsageError("image must be a PNG, JPEG, GIF or WebP file")
  return { name: basename(path), type, bytes }
}

// Read the type from the content, since a wrong extension would be stored for good.
function imageType(bytes: Buffer): string | undefined {
  const head = bytes.toString("latin1", 0, 12)
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png"
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg"
  if (/^GIF8[79]a/.test(head)) return "image/gif"
  if (/^RIFF.{4}WEBP/s.test(head)) return "image/webp"
  return undefined
}

async function requestTarget(io: IO, request: ApiRequest, id: string): Promise<Target> {
  const creds = credentialsFrom(io)
  assertComplete(creds)
  const client = clientFrom(io)
  const lifecycle = new RunLifecycle(io.signal)
  lifecycle.setDeadline(UPLOAD_URL_TIMEOUT_SECONDS)
  let target: Target | undefined
  let failure: unknown
  let pending: AbortController | undefined
  try {
    await listen(client, creds, {
      events: [UPLOAD_EVENT],
      signal: lifecycle.signal,
      socketFactory: io.socketFactory,
      // Ask only once subscribed, or the answer could be missed. A reconnect asks again.
      onStatus: ({ status }) => {
        pending?.abort()
        if (status !== "authenticated") return
        const current = new AbortController()
        pending = current
        client.submit(request, current.signal).catch((error: unknown) => {
          // Cancelled because a reconnect, the URL or the deadline came first.
          if (current.signal.aborted) return
          failure = error
          lifecycle.cancel()
        })
      },
      onEvent: ({ data }) => {
        if ((data as { id?: unknown }).id !== id) return
        target = parseTarget(data)
        lifecycle.cancel()
      },
    })
  } finally {
    pending?.abort()
    lifecycle.dispose()
  }
  if (target) return target
  if (failure) throw failure
  if (lifecycle.timedOut)
    throw new CrispApiError(0, "timeout", "Crisp sent no upload URL within the deadline")
  throw new CrispApiError(0, "network_error", "upload cancelled")
}

function parseTarget(data: unknown): Target {
  const { url, policy } = data as {
    url?: { resource?: unknown; signed?: unknown }
    policy?: { size_limit?: unknown }
  }
  if (!isHttps(url?.resource) || !isHttps(url.signed))
    throw new CrispApiError(200, "invalid_upload_url", "Crisp sent no valid upload URL")
  const limit = policy?.size_limit
  return {
    url: url.resource,
    signedUrl: url.signed,
    sizeLimit: typeof limit === "number" ? limit : MAX_BYTES,
  }
}

function isHttps(value: unknown): value is string {
  return typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:"
}
