import { requireArg } from "./args.js"
import type { IO } from "./context.js"
import { CrispApiError, UsageError } from "./errors.js"
import { usage } from "./help.js"
import { submitAll } from "./helpdesk-tree.js"
import { assertWritable, clientFrom } from "./invocation.js"
import { writeOut } from "./output.js"

export async function redirectionsList(io: IO): Promise<number> {
  writeOut(io.stdout, io.flags.json, await clientFrom(io).listRedirections())
  return 0
}

export async function redirectionsCreate(io: IO, rawPath?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const path = publicPath(requireArg(rawPath, usage.redirectionsCreate), "path")
  const target = publicPath(requireArg(io.flags.to, usage.redirectionsCreate), "--to")
  if (pathnameOf(path) === pathnameOf(target))
    throw new UsageError("a redirection cannot point to itself")
  const client = clientFrom(io)
  const request = client.redirectionRequest("POST", undefined, { path, target })
  return submitAll(io, client, [["create", request]], { path, target })
}

export async function redirectionsDelete(io: IO, rawId?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const redirection_id = requireArg(rawId, usage.redirectionsDelete)
  const client = clientFrom(io)
  const current = (await client.getRedirection(redirection_id)) as {
    path?: unknown
    target?: unknown
  } | null
  if (typeof current?.path !== "string" || typeof current.target !== "string")
    throw new CrispApiError(200, "invalid_json", "redirection had no path or target")
  const request = client.redirectionRequest("DELETE", redirection_id)
  const recovery = { previous_path: current.path, previous_target: current.target }
  return submitAll(io, client, [["delete", request]], { redirection_id, deleted: true }, recovery)
}

// What a browser requests, with dot segments resolved and characters escaped. The query is
// left out because a redirected path also redirected with a query on 2026-12-31.
function pathnameOf(path: string): string {
  return new URL(path, "https://help.example.invalid").pathname
}

// A path on the help center itself, such as /en/article/old-name/. Two leading slashes
// would make a browser leave the site.
function publicPath(path: string, name: string): string {
  if (!/^\/(?![/\\])\S*$/.test(path))
    throw new UsageError(
      `${name} must be a public path such as /en/article/name-1abc/, without the host`,
    )
  return path
}
