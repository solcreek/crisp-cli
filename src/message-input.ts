import { createReadStream } from "node:fs"
import type { IO } from "./context.js"
import { UsageError } from "./errors.js"
import { usage } from "./help.js"

export type Message = { kind: "text" | "note"; content: string }

export async function readMessage(io: IO): Promise<Message> {
  const { text, note, textFile, noteFile } = io.flags
  const given = [text, note, textFile, noteFile].filter((value) => value !== undefined)
  if (given.length !== 1) throw new UsageError(`usage: ${usage.reply}`)
  const kind = text !== undefined || textFile !== undefined ? "text" : "note"
  const path = textFile ?? noteFile
  const content = path === undefined ? given[0]! : await readTextFile(io, path, `--${kind}-file`)
  if (!content.trim()) throw new UsageError(`usage: ${usage.reply}`)
  return { kind, content }
}

export async function readTextFile(io: IO, path: string, flag: string): Promise<string> {
  // The worker's stdin carries protocol frames, so it supplies no opener.
  if (!io.openStdin) throw new UsageError(`${flag} is not supported by serve --stdio`)
  const chunks: Buffer[] = []
  try {
    const input = path === "-" ? io.openStdin() : createReadStream(path)
    const stop = () => input.destroy(new Error("cancelled"))
    io.signal?.addEventListener("abort", stop, { once: true })
    if (io.signal?.aborted) stop()
    try {
      for await (const chunk of input) chunks.push(Buffer.from(chunk as Buffer))
    } finally {
      io.signal?.removeEventListener("abort", stop)
    }
  } catch (error) {
    if (io.signal?.aborted) throw error
    const code = (error as NodeJS.ErrnoException).code ?? "read failed"
    throw new UsageError(`cannot read ${flag}: ${code}`)
  }
  let content: string
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
  } catch {
    throw new UsageError(`${flag} must be valid UTF-8`)
  }
  return dropTrailingNewlines(content)
}

function dropTrailingNewlines(content: string): string {
  let end = content.length
  while (content[end - 1] === "\n") end -= content[end - 2] === "\r" ? 2 : 1
  return content.slice(0, end)
}
