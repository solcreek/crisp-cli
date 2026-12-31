import { requireArg } from "./args.js"
import { assertSegment, type ApiRequest, type CrispClient } from "./client.js"
import type { IO } from "./context.js"
import { CrispApiError, UsageError } from "./errors.js"
import { writeOut } from "./output.js"

// Shared by the article and category commands: Crisp keeps both in one tree per locale.

export type Status = "visible" | "hidden" | "draft"
export type State = { published?: boolean; hidden?: boolean; featured?: boolean }
type Entry = {
  type: string
  slug: string
  title?: string
  state?: State
  children?: unknown
  updated_at?: number | null
}
// category holds the titles from the top folder down.
export type Folder = { path: string; category: string[] }
export type Article = Folder & {
  title: string
  status: Status
  featured: boolean
  updated_at: number | null
}

export const ROOT: Folder = { path: "", category: [] }
const LIST_CONCURRENCY = 4

type Found = { articles: Article[]; folders: Folder[] }

export async function walkTree(client: CrispClient, locale: string): Promise<Found> {
  const found: Found = { articles: [], folders: [] }
  const unlisted = [ROOT]
  while (unlisted.length > 0) {
    const batch = unlisted.splice(0, LIST_CONCURRENCY)
    const listings = await Promise.all(
      batch.map(({ path }) => client.listArticleTree(locale, path ? { sub_path: path } : {})),
    )
    for (const [index, folder] of batch.entries())
      unlisted.push(...collect(listings[index]!, folder, found))
  }
  return found
}

// Appends everything found below folder and returns subfolders still to be listed.
export function collect(entries: unknown[], folder: Folder, found: Found): Folder[] {
  const unlisted: Folder[] = []
  for (const value of entries) {
    const entry = parseEntry(value)
    const path = folder.path ? `${folder.path}/${entry.slug}` : entry.slug
    const title = entry.title ?? entry.slug
    if (entry.type === "directory") {
      const child = { path, category: [...folder.category, title] }
      found.folders.push(child)
      if (Array.isArray(entry.children)) unlisted.push(...collect(entry.children, child, found))
      else unlisted.push(child)
      continue
    }
    found.articles.push({
      path,
      title,
      category: folder.category,
      status: statusOf(entry.state),
      featured: entry.state?.featured === true,
      updated_at: entry.updated_at ?? null,
    })
  }
  return unlisted
}

function parseEntry(value: unknown): Entry {
  const entry = value as Partial<Entry> | null
  if (typeof entry?.type !== "string" || typeof entry.slug !== "string")
    throw new CrispApiError(200, "invalid_json", "helpdesk tree entry had no type or slug")
  return entry as Entry
}

// Listings give drafts that were never published an empty state.
export function statusOf(state: State | undefined): Status {
  if (!state?.published) return "draft"
  return state.hidden ? "hidden" : "visible"
}

export type Location = { locale: string; path: string }

export async function locate(
  io: IO,
  client: CrispClient,
  raw: string | undefined,
  usageLine: string,
): Promise<Location> {
  const reference = requireArg(raw, usageLine)
  const locale = requireArg(io.flags.locale, usageLine)
  return resolveReference(client, locale, reference)
}

export async function resolveReference(
  client: CrispClient,
  locale: string,
  reference: string,
): Promise<Location> {
  if (!/^https?:/i.test(reference)) return { locale, path: articlePath(reference) }
  const wanted = pageKey(reference)
  if (wanted === undefined) throw new UsageError("article URL is not valid")
  for (const value of await client.listPublicArticles(locale)) {
    const page = value as { url?: unknown; tree_path?: unknown } | null
    if (typeof page?.url !== "string" || typeof page.tree_path !== "string") continue
    if (pageKey(page.url) === wanted) return { locale, path: page.tree_path }
  }
  throw new CrispApiError(404, "not_found", `no public article in ${locale} has this URL`)
}

function pageKey(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined
  const { host, pathname } = new URL(url)
  return host + pathname.replace(/\/$/, "")
}

export function articlePath(path: string): string {
  if (!path.endsWith(".md"))
    throw new UsageError("article path must end in .md, as shown by articles list")
  // A move destination travels in the body, so building the URL does not check it.
  path.split("/").forEach(assertSegment)
  return path
}

export async function assertFolderExists(
  client: CrispClient,
  locale: string,
  path: string,
): Promise<void> {
  const folder = path.split("/").slice(0, -1).join("/")
  if (!folder) return
  try {
    const entry = parseEntry(await client.getArticle("path", locale, folder))
    if (entry.type === "directory") return
  } catch (error) {
    if (!(error instanceof CrispApiError) || error.status !== 404) throw error
  }
  throw new CrispApiError(404, "not_found", `${folder} is not a category or section in ${locale}`)
}

export type Step = [name: string, request: ApiRequest]

export async function submitAll(
  io: IO,
  client: CrispClient,
  steps: Step[],
  result: object,
  recovery?: object,
): Promise<number> {
  if (io.flags.dryRun) {
    const requests = steps.map(([, request]) => request)
    writeOut(io.stdout, io.flags.json, { dry_run: true, requests })
    return 0
  }
  const applied: string[] = []
  for (const [name, request] of steps) {
    try {
      await client.submit(request)
    } catch (error) {
      if (!(error instanceof CrispApiError)) throw error
      const progress = applied.length
        ? ` ("${name}" failed; already applied: ${applied.join(", ")})`
        : ""
      const { status, reason, message, retryAfter } = error
      // Even a failed write may have taken effect, for example when its response timed out.
      throw new CrispApiError(status, reason, message + progress, retryAfter, recovery)
    }
    applied.push(name)
  }
  writeOut(io.stdout, io.flags.json, { ...result, ...recovery })
  return 0
}
