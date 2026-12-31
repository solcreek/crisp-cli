import { requireArg } from "./args.js"
import type { CrispClient } from "./client.js"
import type { IO } from "./context.js"
import { CrispApiError, UsageError } from "./errors.js"
import { usage } from "./help.js"
import { locate, resolveReference, submitAll, type Location } from "./helpdesk-tree.js"
import { assertWritable, clientFrom } from "./invocation.js"
import { writeOut } from "./output.js"

// Article paths by locale. Crisp keeps each link in both directions.
type Alternates = Record<string, string>

export async function articlesAlternates(io: IO, reference?: string): Promise<number> {
  const client = clientFrom(io)
  const { locale, path } = await locate(io, client, reference, usage.articlesAlternates)
  const alternates = await readAlternates(client, { locale, path })
  writeOut(io.stdout, io.flags.json, { path, locale, alternates })
  return 0
}

export async function articlesLink(io: IO, reference?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const toLocale = otherLocale(io, usage.articlesLink)
  const to = requireArg(io.flags.to, usage.articlesLink)
  const client = clientFrom(io)
  const source = await locate(io, client, reference, usage.articlesLink)
  const target = await resolveReference(client, toLocale, to)
  const [fromSource, fromTarget] = await Promise.all([
    readAlternates(client, source),
    readAlternates(client, target),
  ])
  // A new link would silently replace the current one on either side.
  assertFree(source, fromSource, target)
  assertFree(target, fromTarget, source)
  const body = { [toLocale]: target.path }
  const request = client.articleRequest("PATCH", "alternates", source.locale, source.path, body)
  return submitAll(io, client, [["link", request]], { ...source, linked: target })
}

export async function articlesUnlink(io: IO, reference?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const toLocale = otherLocale(io, usage.articlesUnlink)
  const client = clientFrom(io)
  const source = await locate(io, client, reference, usage.articlesUnlink)
  const path = (await readAlternates(client, source))[toLocale]
  if (path === undefined)
    throw new CrispApiError(404, "not_linked", `${source.path} has no link to ${toLocale}`)
  const body = { [toLocale]: null }
  const request = client.articleRequest("PATCH", "alternates", source.locale, source.path, body)
  const result = { ...source, unlinked: { locale: toLocale, path } }
  return submitAll(io, client, [["unlink", request]], result)
}

function otherLocale(io: IO, usageLine: string): string {
  const locale = requireArg(io.flags.locale, usageLine)
  const toLocale = requireArg(io.flags.toLocale, usageLine)
  if (toLocale === locale) throw new UsageError("--to-locale must differ from --locale")
  return toLocale
}

function assertFree(from: Location, alternates: Alternates, to: Location): void {
  const current = alternates[to.locale]
  if (current === undefined || current === to.path) return
  throw new CrispApiError(
    409,
    "already_linked",
    `${from.path} (${from.locale}) is linked to ${current} (${to.locale}); run articles unlink first`,
  )
}

async function readAlternates(
  client: CrispClient,
  { locale, path }: Location,
): Promise<Alternates> {
  let alternates: unknown
  try {
    alternates = await client.getArticle("alternates", locale, path)
  } catch (error) {
    if (!(error instanceof CrispApiError) || error.status !== 404) throw error
    // Linking reads two articles, so say which one is missing.
    throw new CrispApiError(404, error.reason, `${path} does not exist in ${locale}`)
  }
  if (
    alternates === null ||
    typeof alternates !== "object" ||
    Array.isArray(alternates) ||
    Object.values(alternates).some((value) => typeof value !== "string")
  )
    throw new CrispApiError(200, "invalid_json", "article alternates were not paths by locale")
  return alternates as Alternates
}
