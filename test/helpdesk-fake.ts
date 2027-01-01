import { FIXTURE, type Captured, type MockResponse } from "./support.js"

// An in-memory helpdesk for command tests. helpdesk-fake.test.ts replays recorded
// Crisp exchanges against it, so its answers are checked against the real API.
// Behavior outside that recording is marked below with its source.

type State = { published?: boolean; hidden?: boolean; featured?: boolean }
type Article = {
  title: string
  description: string | null
  content: string
  state: State
  ordered: boolean
  updated_at: number | null
  // Assigned once: moving an article keeps its public URL.
  url: string
}
type Folder = {
  title: string
  description: string | null
  image: string | null
  updated_at: number | null
}
type Redirection = { path: string; target: string; created_at?: number; updated_at?: number }
export type HelpdeskSeed = {
  locale?: string
  // Folder titles by path.
  folders?: Record<string, string>
  articles?: Record<string, Partial<Article>>
  // The same help center in other locales.
  translations?: (HelpdeskSeed & { locale: string })[]
  // Links by "locale/path", each stored on one article only.
  links?: Record<string, Record<string, string>>
  redirections?: Record<string, Redirection>
  pageSize?: number
}

const PUBLIC = "https://help.example.invalid"
const SEARCH_LIMIT = 250
const EMPTY_FOLDER: Folder = { title: "", description: null, image: null, updated_at: null }
const EMPTY_DESCRIPTION =
  'data.format should be equal to constant, data.description should match pattern "^(.+)$", data.format should be equal to constant, data.format should be equal to constant, data should match exactly one schema in oneOf'

export function publicUrl(locale: string, path: string): string {
  return `${PUBLIC}/${locale}/article/${path.split("/").at(-1)!.replace(/\.md$/, "")}-1abc/`
}

type Fake = {
  locale: string
  articles: Map<string, Article>
  folders: Map<string, Folder>
  links: Map<string, Record<string, string>>
  redirections: Map<string, Redirection>
  handle: (method: string, url: string, body?: unknown) => MockResponse
  respond: (call: Captured) => MockResponse
}

export function fakeHelpdesk(seed: HelpdeskSeed = {}): Fake {
  const locale = seed.locale ?? "en"
  const pageSize = seed.pageSize ?? 100
  const folders = new Map<string, Folder>()
  for (const [path, title] of Object.entries(seed.folders ?? {}))
    folders.set(path, { ...EMPTY_FOLDER, title })
  const articles = new Map<string, Article>()
  for (const [path, article] of Object.entries(seed.articles ?? {}))
    articles.set(path, { ...blank(locale, path), title: path, ...article })

  const others = new Map((seed.translations ?? []).map((one) => [one.locale, fakeHelpdesk(one)]))
  const links = new Map(Object.entries(seed.links ?? {}))
  const redirections = new Map(Object.entries(seed.redirections ?? {}))

  const isPublic = ({ state }: Article) => state.published === true && !state.hidden
  const slugOf = (path: string) => path.split("/").at(-1)!
  const parentOf = (path: string) => path.split("/").slice(0, -1).join("/")

  function fileEntry(path: string, article: Article, listed: boolean) {
    return {
      type: "file",
      slug: slugOf(path),
      ordered: listed && article.ordered,
      title: article.title || slugOf(path),
      state: article.state,
      updated_at: article.updated_at,
    }
  }
  function folderEntry(path: string) {
    return {
      type: "directory",
      slug: slugOf(path),
      ordered: false,
      title: folders.get(path)!.title || slugOf(path),
      state: {},
      updated_at: folders.get(path)!.updated_at,
    }
  }
  // Source: read-only survey. Plain listings hold one level without children;
  // title searches nest matches under their folders and stop at a silent limit.
  function list(folder: string, search?: string): object[] {
    if (search === undefined)
      return [
        ...[...folders.keys()].filter((path) => parentOf(path) === folder).map(folderEntry),
        ...[...articles]
          .filter(([path]) => parentOf(path) === folder)
          .map(([path, article]) => fileEntry(path, article, true)),
      ]
    const hits = new Map(
      [...articles]
        .filter(([, article]) => article.title.toLowerCase().includes(search.toLowerCase()))
        .slice(0, SEARCH_LIMIT),
    )
    const nest = (parent: string): object[] => [
      ...[...folders.keys()]
        .filter((path) => parentOf(path) === parent)
        .flatMap((path) => {
          const children = nest(path)
          const matches = folders.get(path)!.title.toLowerCase().includes(search.toLowerCase())
          return children.length
            ? [{ ...folderEntry(path), children }]
            : matches
              ? [folderEntry(path)]
              : []
        }),
      ...[...hits]
        .filter(([path]) => parentOf(path) === parent)
        .map(([path, article]) => fileEntry(path, article, true)),
    ]
    return nest("")
  }
  // Source: read-only survey. 206 marks a page that has successors.
  function paged(items: object[], page: number): MockResponse {
    const end = page * pageSize
    return ok(items.length > end ? 206 : 200, "listed", items.slice(end - pageSize, end))
  }

  function handle(method: string, url: string, body?: unknown): MockResponse {
    const { pathname, searchParams } = new URL(url, "https://api.crisp.chat")
    const route = pathname.replace(/^\/v1\/website\/[^/]+\/helpdesk\//, "")
    const [area = "", kind = "", ...rest] = route.split("/").map(decodeURIComponent)
    if (area === "locales")
      return paged([{ locale_id: "locale-1", locale, url: `${PUBLIC}/${locale}/` }], Number(kind))
    if (area === "redirections")
      return paged(
        [...redirections].map(([redirection_id, entry]) => ({ redirection_id, ...entry })),
        Number(kind),
      )
    if (area === "redirection") return handleRedirection(method, kind, body)
    const path = rest.slice(2).join("/")
    if (kind === "alternates") return handleAlternates(method, rest[0]!, path, body)
    if (kind === "path" && method === "DELETE") dropLinks(rest[0]!, path)
    const other = others.get(rest[0] ?? "")
    if (other) return other.handle(method, url, body)
    if (rest[0] !== locale || rest[1] !== "articles") return fail(404, "locale_not_found")
    if (kind === "list" && area === "tree")
      return paged(
        list(searchParams.get("sub_path") ?? "", searchParams.get("search_title") ?? undefined),
        Number(path),
      )
    if (kind === "list" && area === "page")
      return paged(
        [...articles]
          .filter(([, article]) => isPublic(article))
          .map(([tree_path, article]) => ({
            entity_id: "entity",
            title: article.title,
            tree_path,
            url: article.url,
          })),
        Number(path),
      )

    if (method === "POST" && body === undefined)
      return invalid("type", "'content-type' should be set to 'application/json'")
    const input = (body ?? {}) as Record<string, unknown>
    if (kind === "content" && method === "PUT") {
      if (typeof input.content !== "string") return invalid("data", "data.content should be string")
      if (!input.content) return invalid("data", 'data.content should match pattern "(.+)"')
    }
    if (kind === "metadata" && method === "PATCH" && input.format === undefined)
      return invalid("data", "data should have required property '.format'")

    const article = articles.get(path)
    if (kind === "path" && method === "POST") {
      if (article || folders.has(path)) return fail(409, "tree_path_exists")
      if (!path.endsWith(".md")) folders.set(path, { ...EMPTY_FOLDER, updated_at: Date.now() })
      else articles.set(path, { ...blank(locale, path), updated_at: Date.now() })
      return ok(201, "created", {})
    }
    if (!article) {
      const folder = folders.get(path)
      if (!folder) return fail(404, "tree_path_not_found")
      return handleFolder(method, kind, path, folder, input)
    }
    if (method === "GET") return ok(200, "resolved", read(kind, path, article))
    if (method === "DELETE") {
      articles.delete(path)
      return ok(200, "deleted", {})
    }
    if (kind === "path" && input.action === "order") {
      article.ordered = true
      return ok(200, "updated", {})
    }
    if (kind === "path") {
      const { to } = input.path as { to: string }
      // Source: API reference.
      if (articles.has(to)) return fail(409, "tree_path_exists")
      articles.delete(path)
      articles.set(to, { ...article, updated_at: Date.now() })
      return ok(200, "updated", {})
    }
    article.updated_at = Date.now()
    if (kind === "content") {
      article.content = (input.content as string).replace(/\n+$/, "")
      return ok(200, "saved", {})
    }
    const state = input.state as State | undefined
    if (state?.published && !article.content) return fail(412, "content_not_complete")
    if (typeof input.title === "string") article.title = input.title
    if (typeof input.description === "string") article.description = input.description
    article.state = { ...article.state, ...state }
    return ok(200, "updated", {})
  }

  // Unlike the API reference says, a link only changes the article in the request, and
  // deleting an article only clears the links back from articles that it links to itself.
  function dropLinks(from: string, path: string): void {
    for (const [to, target] of Object.entries(links.get(`${from}/${path}`) ?? {})) {
      const { [from]: _back, ...kept } = links.get(`${to}/${target}`) ?? {}
      links.set(`${to}/${target}`, kept)
    }
    links.delete(`${from}/${path}`)
  }
  function handleAlternates(
    method: string,
    from: string,
    path: string,
    body: unknown,
  ): MockResponse {
    const known = (code: string) => (code === locale ? articles : others.get(code)?.articles)
    if (!known(from)) return fail(404, "locale_not_found")
    if (!known(from)!.has(path)) return fail(404, "tree_path_not_found")
    const entry = { ...links.get(`${from}/${path}`) }
    if (method === "GET") return ok(200, "listed", entry)
    for (const [to, target] of Object.entries(body as Record<string, string | null>)) {
      if (target === null) delete entry[to]
      // Source: API reference.
      else if (!known(to)?.has(target)) return fail(404, "tree_path_not_found")
      else entry[to] = target
    }
    links.set(`${from}/${path}`, entry)
    return ok(200, "updated", {})
  }

  function handleRedirection(method: string, id: string, body: unknown): MockResponse {
    if (method === "POST") {
      const { path, target } = body as Redirection
      if ([...redirections.values()].some((entry) => entry.path === path))
        return fail(409, "redirection_exists")
      const redirection_id = `redirection_${redirections.size + 1}`
      const now = Date.now()
      redirections.set(redirection_id, { path, target, created_at: now, updated_at: now })
      return ok(201, "added", { redirection_id })
    }
    const entry = redirections.get(id)
    if (!entry) return fail(404, "redirection_not_found")
    if (method === "GET") return ok(200, "resolved", { redirection_id: id, ...entry })
    redirections.delete(id)
    return ok(200, "deleted", {})
  }

  function handleFolder(
    method: string,
    kind: string,
    path: string,
    folder: Folder,
    input: Record<string, unknown>,
  ): MockResponse {
    if (kind === "path" && method === "GET") return ok(200, "resolved", folderEntry(path))
    // Unlike the tree entry, folder metadata never shows when it was updated.
    if (kind === "metadata" && method === "GET")
      return ok(
        200,
        "resolved",
        path.includes("/")
          ? { format: "sections", title: folder.title, updated_at: null }
          : { format: "categories", ...folder, color: null, icon: null, updated_at: null },
      )
    if (kind === "metadata") {
      if (input.description === "") return invalid("data", EMPTY_DESCRIPTION)
      if (typeof input.title === "string") folder.title = input.title
      if (typeof input.description === "string") folder.description = input.description
      if (typeof input.image === "string") folder.image = input.image
      folder.updated_at = Date.now()
      return ok(200, "updated", {})
    }
    if (kind === "path" && method === "DELETE") {
      // Source: API reference, for a folder that is not empty. Only empty ones were recorded.
      for (const entries of [folders, articles])
        for (const key of entries.keys())
          if (key === path || key.startsWith(`${path}/`)) entries.delete(key)
      return ok(200, "deleted", {})
    }
    return fail(400, "invalid_tree_path")
  }

  function read(kind: string, path: string, article: Article): object {
    if (kind === "content") return { content: article.content }
    if (kind === "path") return fileEntry(path, article, false)
    if (kind === "page")
      return { title: article.title, url: isPublic(article) ? article.url : null }
    return {
      format: "articles",
      title: article.title,
      description: article.description,
      image: null,
      state: { published: false, hidden: false, featured: false, ...article.state },
      author: { user_id: null },
      updated_at: article.updated_at,
    }
  }

  return {
    locale,
    articles,
    folders,
    links,
    redirections,
    handle,
    respond: (call: Captured) => handle(call.method, call.path, call.body ?? undefined),
  }
}

export function helpdeskPath(suffix: string): string {
  return `/v1/website/${FIXTURE.websiteId}/helpdesk/${suffix}`
}

function blank(locale: string, path: string): Article {
  return {
    title: "",
    description: null,
    content: "",
    state: {},
    ordered: false,
    updated_at: null,
    url: publicUrl(locale, path),
  }
}
function ok(status: number, reason: string, data: unknown): MockResponse {
  return { status, json: { error: false, reason, data } }
}
function fail(status: number, reason: string, data: object = {}): MockResponse {
  return { status, json: { error: true, reason, data } }
}
function invalid(namespace: string, message: string): MockResponse {
  return fail(400, "invalid_data", { namespace, message })
}
