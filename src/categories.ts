import { requireArg } from "./args.js"
import { assertSegment, type CrispClient } from "./client.js"
import type { IO } from "./context.js"
import { CrispApiError, UsageError } from "./errors.js"
import { usage } from "./help.js"
import { assertFolderExists, submitAll, walkTree, type Step } from "./helpdesk-tree.js"
import { assertWritable, clientFrom } from "./invocation.js"
import { writeOut } from "./output.js"

// Crisp keeps two levels of folders: a category, and a section inside one.
type Kind = "category" | "section"
const FORMATS: Record<Kind, string> = { category: "categories", section: "sections" }
type Target = { locale: string; path: string; kind: Kind }

export async function categoriesList(io: IO): Promise<number> {
  const locale = requireArg(io.flags.locale, usage.categoriesList)
  const { articles, folders } = await walkTree(clientFrom(io), locale)
  const counts = new Map<string, number>()
  for (const { path } of articles) {
    const folder = path.split("/").slice(0, -1).join("/")
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  writeOut(
    io.stdout,
    io.flags.json,
    folders.map(({ path, category }) => ({
      path,
      kind: kindOf(path),
      title: category.at(-1),
      articles: counts.get(path) ?? 0,
    })),
  )
  return 0
}

export async function categoriesGet(io: IO, rawPath?: string): Promise<number> {
  const target = targetFrom(io, rawPath, usage.categoriesGet)
  const metadata = await readMetadata(clientFrom(io), target)
  writeOut(io.stdout, io.flags.json, { path: target.path, kind: target.kind, ...metadata })
  return 0
}

export async function categoriesCreate(io: IO, rawPath?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const target = targetFrom(io, rawPath, usage.categoriesCreate)
  const title = requireArg(io.flags.title, usage.categoriesCreate)
  const client = clientFrom(io)
  const { locale, path, kind } = target
  const metadata = metadataStep(io, client, target, title)
  await assertFolderExists(client, locale, path)
  const create = client.articleRequest("POST", "path", locale, path, {})
  return submitAll(io, client, [["create", create], metadata], { path, kind, locale, title })
}

export async function categoriesUpdate(io: IO, rawPath?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const target = targetFrom(io, rawPath, usage.categoriesUpdate)
  const { title, description, image } = io.flags
  if (title === undefined && description === undefined && image === undefined)
    throw new UsageError(`usage: ${usage.categoriesUpdate}`)
  const client = clientFrom(io)
  const name = title === undefined ? undefined : requireArg(title, usage.categoriesUpdate)
  const { locale, path, kind } = target
  return submitAll(io, client, [metadataStep(io, client, target, name)], { path, kind, locale })
}

export async function categoriesDelete(io: IO, rawPath?: string): Promise<number> {
  if (!io.flags.dryRun) assertWritable(io)
  const target = targetFrom(io, rawPath, usage.categoriesDelete)
  const { locale, path, kind } = target
  const client = clientFrom(io)
  // Crisp lists a missing folder as empty, so this must confirm that it exists.
  const previous_metadata = await readMetadata(client, target)
  // Crisp deletes a folder with everything inside, drafts included.
  const { length } = await client.listArticleTree(locale, { sub_path: path })
  if (length > 0)
    throw new CrispApiError(
      409,
      "category_not_empty",
      `${path} is not empty (articles or sections inside: ${length}); move or delete them first`,
    )
  const request = client.articleRequest("DELETE", "path", locale, path)
  const result = { path, kind, locale, deleted: true }
  return submitAll(io, client, [["delete", request]], result, { previous_metadata })
}

function targetFrom(io: IO, rawPath: string | undefined, usageLine: string): Target {
  const path = requireArg(rawPath, usageLine)
  const locale = requireArg(io.flags.locale, usageLine)
  const segments = path.split("/")
  segments.forEach(assertSegment)
  if (segments.length > 2)
    throw new UsageError("category path must be category or category/section")
  // Crisp treats a path with this suffix as an article.
  if (path.endsWith(".md")) throw new UsageError("category path must not end in .md")
  return { locale, path, kind: kindOf(path) }
}

function metadataStep(io: IO, client: CrispClient, target: Target, title?: string): Step {
  const { description, image } = io.flags
  const { locale, path, kind } = target
  if (kind === "section" && (description !== undefined || image !== undefined))
    throw new UsageError("a section only has a title; --description and --image need a category")
  if (description !== undefined && !description.trim())
    throw new UsageError("--description cannot be empty: Crisp can replace it but not clear it")
  if (image !== undefined && !(URL.canParse(image) && /^https?:\/\//i.test(image)))
    throw new UsageError("--image must be an http:// or https:// URL")
  const body = { format: FORMATS[kind], title, description, image }
  return ["set metadata", client.articleRequest("PATCH", "metadata", locale, path, body)]
}

async function readMetadata(client: CrispClient, { locale, path, kind }: Target): Promise<object> {
  const metadata = (await client.getArticle("metadata", locale, path)) as Record<
    string,
    unknown
  > | null
  if (metadata?.format !== FORMATS[kind] || typeof metadata.title !== "string")
    throw new CrispApiError(200, "invalid_json", `${path} did not have ${kind} metadata`)
  const { title, description, image, color, icon } = metadata
  return {
    title,
    description: description ?? null,
    image: image ?? null,
    color: color ?? null,
    icon: icon ?? null,
  }
}

function kindOf(path: string): Kind {
  return path.includes("/") ? "section" : "category"
}
