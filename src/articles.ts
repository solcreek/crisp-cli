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
