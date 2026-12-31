import { createHash } from "node:crypto"
import { requireArg } from "./args.js"
import { assertSegment, type ApiRequest, type CrispClient } from "./client.js"
import type { IO } from "./context.js"
import { CrispApiError, UsageError } from "./errors.js"
import { usage } from "./help.js"
import { assertWritable, clientFrom } from "./invocation.js"
import { readTextFile } from "./message-input.js"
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

export async function articlesCreate(io: IO, rawPath?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const path = articlePath(requireArg(rawPath, usage.articlesCreate))
  const locale = requireArg(io.flags.locale, usage.articlesCreate)
  const title = requireArg(io.flags.title, usage.articlesCreate)
  const content = await contentFlag(io)
  const client = clientFrom(io)
  await assertFolderExists(client, locale, path)
  const steps: Step[] = [
    ["create", client.articleRequest("POST", "path", locale, path, {})],
    ["set metadata", metadataRequest(client, locale, path, title, io.flags.description)],
  ]
  if (content !== undefined)
    steps.push(["save content", client.articleRequest("PUT", "content", locale, path, { content })])
  return submitAll(io, client, steps, { path, locale, title, status: "draft" })
}

export async function articlesUpdate(io: IO, reference?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const { description, ifRevision } = io.flags
  const title =
    io.flags.title === undefined ? undefined : requireArg(io.flags.title, usage.articlesUpdate)
  const content = await contentFlag(io)
  if ((content === undefined) !== (ifRevision === undefined))
    throw new UsageError("--content-file and --if-revision must be used together")
  const hasMetadata = title !== undefined || description !== undefined
  if (content === undefined && !hasMetadata) throw new UsageError(`usage: ${usage.articlesUpdate}`)
  const client = clientFrom(io)
  const { locale, path } = await locate(io, client, reference, usage.articlesUpdate)
  const steps: Step[] = []
  let recovery: object | undefined
  if (content !== undefined) {
    const current = await readContent(client, locale, path)
    if (revisionOf(current) !== ifRevision)
      throw new CrispApiError(
        409,
        "revision_mismatch",
        `content changed since that revision; it is now ${revisionOf(current)}. Nothing was written`,
      )
    steps.push(["save content", client.articleRequest("PUT", "content", locale, path, { content })])
    recovery = { previous_content: current }
  }
  if (hasMetadata)
    steps.push(["set metadata", metadataRequest(client, locale, path, title, description)])
  return submitAll(io, client, steps, { path, locale }, recovery)
}

export function articlesPublish(io: IO, reference?: string): Promise<number> {
  return setPublished(io, true, reference)
}

export function articlesUnpublish(io: IO, reference?: string): Promise<number> {
  return setPublished(io, false, reference)
}

async function setPublished(io: IO, published: boolean, reference?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const client = clientFrom(io)
  const usageLine = published ? usage.articlesPublish : usage.articlesUnpublish
  const { locale, path } = await locate(io, client, reference, usageLine)
  const body = { format: "articles", state: { published } }
  const request = client.articleRequest("PATCH", "metadata", locale, path, body)
  return submitAll(io, client, [["set state", request]], { path, locale, published })
}

export async function articlesMove(io: IO, reference?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const to = articlePath(requireArg(io.flags.to, usage.articlesMove))
  const client = clientFrom(io)
  const { locale, path } = await locate(io, client, reference, usage.articlesMove)
  await assertFolderExists(client, locale, to)
  const body = { action: "move", path: { to } }
  const request = client.articleRequest("PATCH", "path", locale, path, body)
  return submitAll(io, client, [["move", request]], { path: to, locale, previous_path: path })
}

export async function articlesDelete(io: IO, reference?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const client = clientFrom(io)
  const { locale, path } = await locate(io, client, reference, usage.articlesDelete)
  // Crisp deletes folders recursively. Reading content first fails for anything but a file.
  const previous_content = await readContent(client, locale, path)
  const { title: previous_title, state } = await readMetadata(client, locale, path)
  if (typeof state?.published !== "boolean")
    throw new CrispApiError(
      200,
      "invalid_json",
      "article metadata had no publication state, so nothing was deleted",
    )
  if (state.published)
    throw new CrispApiError(
      409,
      "article_published",
      "article is published; run articles unpublish before deleting it",
    )
  const request = client.articleRequest("DELETE", "path", locale, path)
  const recovery = { previous_title, previous_content }
  return submitAll(io, client, [["delete", request]], { path, locale, deleted: true }, recovery)
}

type Step = [name: string, request: ApiRequest]

async function submitAll(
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

function metadataRequest(
  client: CrispClient,
  locale: string,
  path: string,
  title: string | undefined,
  description: string | undefined,
): ApiRequest {
  // Crisp requires format on every metadata change and keeps omitted fields.
  const body = { format: "articles", title, description }
  return client.articleRequest("PATCH", "metadata", locale, path, body)
}

async function contentFlag(io: IO): Promise<string | undefined> {
  if (io.flags.contentFile === undefined) return undefined
  const content = await readTextFile(io, io.flags.contentFile, "--content-file")
  if (!content.trim()) throw new UsageError("--content-file is empty, which Crisp rejects")
  return content
}

async function assertFolderExists(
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
  // A move destination travels in the body, so building the URL does not check it.
  path.split("/").forEach(assertSegment)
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
