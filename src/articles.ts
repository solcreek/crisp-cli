import { createHash } from "node:crypto"
import { requireArg } from "./args.js"
import type { CrispClient } from "./client.js"
import type { IO } from "./context.js"
import { CrispApiError, UsageError } from "./errors.js"
import { usage } from "./help.js"
import { clientFrom } from "./invocation.js"
import { writeOut } from "./output.js"

const STATUSES = ["visible", "hidden", "draft"] as const
type Status = (typeof STATUSES)[number]
type State = { published?: boolean; hidden?: boolean; featured?: boolean }
type Entry = {
  type: string
  slug: string
  title?: string
  state?: State
  children?: unknown
  updated_at?: number | null
}
type Folder = { path: string; category: string[] }
type Article = Folder & {
  title: string
  status: Status
  featured: boolean
  updated_at: number | null
}

const ROOT: Folder = { path: "", category: [] }
const LIST_CONCURRENCY = 4
// Crisp cut a 253-article result to exactly 250 without reporting more pages.
const SEARCH_LIMIT = 250

export async function helpdeskLocales(io: IO): Promise<number> {
  writeOut(io.stdout, io.flags.json, await clientFrom(io).listHelpdeskLocales())
  return 0
}

export async function articlesList(io: IO): Promise<number> {
  const locale = requireArg(io.flags.locale, usage.articlesList)
  const { search, status } = io.flags
  if (status !== undefined && !STATUSES.some((known) => known === status))
    throw new UsageError("--status must be visible, hidden or draft")
  const title = search === undefined ? undefined : requireArg(search, usage.articlesList)
  const client = clientFrom(io)
  const articles =
    title === undefined
      ? await walkArticles(client, locale)
      : await searchArticles(client, locale, title)
  writeOut(
    io.stdout,
    io.flags.json,
    articles.filter((article) => status === undefined || article.status === status),
  )
  return 0
}

export async function articlesGet(io: IO, reference?: string): Promise<number> {
  const client = clientFrom(io)
  const { locale, path } = await locate(io, client, reference, usage.articlesGet)
  const [content, metadata, page] = await Promise.all([
    readContent(client, locale, path),
    readMetadata(client, locale, path),
    client.getArticle("page", locale, path),
  ])
  writeOut(io.stdout, io.flags.json, {
    path,
    title: metadata.title,
    description: metadata.description ?? null,
    status: statusOf(metadata.state),
    featured: metadata.state?.featured === true,
    image: metadata.image ?? null,
    url: (page as { url?: string | null } | null)?.url ?? null,
    updated_at: metadata.updated_at ?? null,
    revision: revisionOf(content),
    content,
  })
  return 0
}

type Location = { locale: string; path: string }

async function locate(
  io: IO,
  client: CrispClient,
  raw: string | undefined,
  usageLine: string,
): Promise<Location> {
  const reference = requireArg(raw, usageLine)
  const locale = requireArg(io.flags.locale, usageLine)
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

function articlePath(path: string): string {
  if (!path.endsWith(".md"))
    throw new UsageError("article path must end in .md, as shown by articles list")
  return path
}

type Metadata = {
  title: string
  description?: string | null
  image?: string | null
  state?: State
  updated_at?: number | null
}

async function readMetadata(client: CrispClient, locale: string, path: string): Promise<Metadata> {
  const metadata = (await client.getArticle("metadata", locale, path)) as Metadata | null
  if (typeof metadata?.title !== "string")
    throw new CrispApiError(200, "invalid_json", "article metadata had no title")
  return metadata
}

async function readContent(client: CrispClient, locale: string, path: string): Promise<string> {
  const body = (await client.getArticle("content", locale, path)) as { content?: unknown } | null
  if (typeof body?.content !== "string")
    throw new CrispApiError(200, "invalid_json", "article content was not text")
  return body.content
}

// Crisp keeps no usable edit marker: updated_at is null on migrated articles, has
// one-second precision, and If-Match is ignored. The content itself is the version.
function revisionOf(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16)
}

async function walkArticles(client: CrispClient, locale: string): Promise<Article[]> {
  const articles: Article[] = []
  const folders = [ROOT]
  while (folders.length > 0) {
    const batch = folders.splice(0, LIST_CONCURRENCY)
    const listings = await Promise.all(
      batch.map(({ path }) => client.listArticleTree(locale, path ? { sub_path: path } : {})),
    )
    for (const [index, folder] of batch.entries())
      folders.push(...collect(listings[index]!, folder, articles))
  }
  return articles
}

async function searchArticles(
  client: CrispClient,
  locale: string,
  title: string,
): Promise<Article[]> {
  const articles: Article[] = []
  collect(await client.listArticleTree(locale, { search_title: title }), ROOT, articles)
  if (articles.length >= SEARCH_LIMIT)
    throw new UsageError(
      `--search matched ${SEARCH_LIMIT} or more articles and Crisp truncates such results; use a more specific title`,
    )
  return articles
}

// Appends the articles found below folder and returns subfolders still to be listed.
function collect(entries: unknown[], folder: Folder, articles: Article[]): Folder[] {
  const unlisted: Folder[] = []
  for (const value of entries) {
    const entry = parseEntry(value)
    const path = folder.path ? `${folder.path}/${entry.slug}` : entry.slug
    const title = entry.title ?? entry.slug
    if (entry.type === "directory") {
      const child = { path, category: [...folder.category, title] }
      if (Array.isArray(entry.children)) unlisted.push(...collect(entry.children, child, articles))
      else unlisted.push(child)
      continue
    }
    articles.push({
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
function statusOf(state: State | undefined): Status {
  if (!state?.published) return "draft"
  return state.hidden ? "hidden" : "visible"
}
