import type { fetch as undiciFetch, Dispatcher } from "undici"
import { decodeResponse, readResponseText, statusReason } from "./response.js"
import { CrispApiError, UsageError } from "./errors.js"
import type { Tier } from "./config.js"
import { version } from "./version.js"

export const CRISP_ORIGIN = "https://api.crisp.chat"
const UPLOAD_TIMEOUT_MS = 120_000

export type ClientCredentials = {
  identifier: string
  key: string
  tier: Tier
  websiteId: string
}

export type ArticlePart = "path" | "content" | "metadata" | "page" | "alternates"
export type ApiRequest = {
  method: "POST" | "PUT" | "PATCH" | "DELETE"
  path: string
  body?: object
}
type Query = Record<string, string | undefined>
type RequestOptions = { query?: Query; body?: unknown; signal?: AbortSignal }

export class CrispClient {
  constructor(
    private readonly creds: ClientCredentials,
    private readonly dispatcher?: Dispatcher,
    private readonly readOnly = false,
    private readonly signal?: AbortSignal,
  ) {}

  getConnectEndpoints(signal?: AbortSignal): Promise<unknown> {
    const path =
      this.creds.tier === "website"
        ? this.site("/connect/endpoints")
        : "/v1/plugin/connect/endpoints"
    return this.request("GET", path, { signal })
  }

  listConversations(page = 1): Promise<unknown> {
    return this.request("GET", this.site(`/conversations/${page}`))
  }

  getConversation(sessionId: string): Promise<unknown> {
    return this.request("GET", this.site(`/conversation/${segment(sessionId)}`))
  }

  listConversationPages(sessionId: string, page = 1): Promise<unknown> {
    return this.request("GET", this.site(`/conversation/${segment(sessionId)}/pages/${page}`))
  }

  searchConversations(searchQuery: string, page = 1, searchType = "text"): Promise<unknown> {
    return this.request("GET", this.site(`/conversations/${page}`), {
      query: {
        search_query: searchQuery,
        search_type: searchType,
      },
    })
  }

  listMessages(sessionId: string): Promise<unknown> {
    return this.request("GET", this.site(`/conversation/${segment(sessionId)}/messages`))
  }

  sendOperatorMessage(sessionId: string, kind: "text" | "note", content: string): Promise<unknown> {
    const { method, path, body } = this.operatorMessageRequest(sessionId, kind, content)
    return this.request(method, path, { body })
  }

  // Shared by sending and --dry-run, so a preview cannot drift from the real request.
  operatorMessageRequest(sessionId: string, kind: "text" | "note", content: string) {
    return {
      method: "POST",
      path: this.site(`/conversation/${segment(sessionId)}/message`),
      body: { type: kind, from: "operator", origin: "chat", content },
    }
  }

  setState(sessionId: string, state: "resolved" | "unresolved"): Promise<unknown> {
    return this.request("PATCH", this.site(`/conversation/${segment(sessionId)}/state`), {
      body: { state },
    })
  }

  assign(sessionId: string, userId: string | null): Promise<unknown> {
    return this.request("PATCH", this.site(`/conversation/${segment(sessionId)}/routing`), {
      body: {
        assigned: userId === null ? null : { user_id: userId },
      },
    })
  }

  setSegments(sessionId: string, segments: string[]): Promise<unknown> {
    return this.request("PATCH", this.site(`/conversation/${segment(sessionId)}/meta`), {
      body: { segments },
    })
  }

  markRead(sessionId: string): Promise<unknown> {
    return this.request("PATCH", this.site(`/conversation/${segment(sessionId)}/read`), {
      body: {
        from: "operator",
        origin: "chat",
      },
    })
  }

  async getPerson(idOrEmail: string): Promise<unknown> {
    const peopleId = isEmail(idOrEmail) ? await this.peopleIdForEmail(idOrEmail) : idOrEmail
    return this.request("GET", this.site(`/people/profile/${segment(peopleId)}`))
  }

  private async peopleIdForEmail(email: string): Promise<string> {
    const listed = await this.request("GET", this.site("/people/profiles/1"), {
      query: { search_text: email },
    })
    if (!Array.isArray(listed)) {
      throw new CrispApiError(200, "invalid_json", "people search did not return a list")
    }
    const needle = email.toLowerCase()
    for (const item of listed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue
      const profile = item as { email?: unknown; people_id?: unknown }
      if (typeof profile.email !== "string" || profile.email.toLowerCase() !== needle) continue
      if (typeof profile.people_id !== "string" || profile.people_id.length === 0) continue
      return profile.people_id
    }
    throw new CrispApiError(404, "not_found", "people profile not found")
  }

  listOperators(): Promise<unknown> {
    return this.request("GET", this.site("/operators/list"))
  }

  listHelpdeskLocales(): Promise<unknown[]> {
    return this.listAll(this.site("/helpdesk/locales"))
  }

  // Without a search, Crisp lists one folder level: subfolders need their own call.
  listArticleTree(
    locale: string,
    query: { sub_path?: string; search_title?: string } = {},
  ): Promise<unknown[]> {
    return this.listAll(this.site(`/helpdesk/tree/list/${segment(locale)}/articles`), query)
  }

  // Only published articles that are not hidden have a public page.
  listPublicArticles(locale: string): Promise<unknown[]> {
    return this.listAll(this.site(`/helpdesk/page/list/${segment(locale)}/articles`))
  }

  // async, so an invalid path rejects: a synchronous throw while other parts are being
  // fetched in parallel would leave their rejections unhandled.
  async getArticle(part: ArticlePart, locale: string, path: string): Promise<unknown> {
    return this.request("GET", this.articlePath(part, locale, path))
  }

  // Built separately from submit() so --dry-run prints exactly what would be sent.
  articleRequest(
    method: ApiRequest["method"],
    part: ArticlePart,
    locale: string,
    path: string,
    body?: object,
  ): ApiRequest {
    return { method, path: this.articlePath(part, locale, path), body }
  }

  listRedirections(): Promise<unknown[]> {
    return this.listAll(this.site("/helpdesk/redirections"))
  }

  getRedirection(id: string): Promise<unknown> {
    return this.request("GET", this.site(`/helpdesk/redirection/${segment(id)}`))
  }

  redirectionRequest(method: "POST" | "DELETE", id?: string, body?: object): ApiRequest {
    const suffix = id === undefined ? "" : `/${segment(id)}`
    return { method, path: this.site(`/helpdesk/redirection${suffix}`), body }
  }

  submit(request: ApiRequest, signal?: AbortSignal): Promise<unknown> {
    return this.request(request.method, request.path, { body: request.body, signal })
  }

  // Crisp answers with 202 and delivers the signed URL as an RTM event with the same id.
  uploadUrlRequest(id: string, file: { name: string; type: string; size: number }): ApiRequest {
    const resource = { type: "website", id: this.creds.websiteId }
    return {
      method: "POST",
      path: "/v1/bucket/url/generate",
      body: { namespace: "helpdesk", id, file, resource },
    }
  }

  // The signed URL is its own authorization: the Crisp token must not reach the storage
  // host, and errors must not contain the URL. Transport errors can quote it.
  async putFile(signedUrl: string, bytes: Uint8Array, type: string): Promise<void> {
    const init = { method: "PUT", headers: { "Content-Type": type }, body: bytes }
    const { status } = await this.exchange(new URL(signedUrl), init, UPLOAD_TIMEOUT_MS).catch(
      (error: unknown) => {
        if (!(error instanceof CrispApiError) || error.status !== 0) throw error
        throw new CrispApiError(0, "network_error", "the file could not be sent to storage")
      },
    )
    if (status >= 400)
      throw new CrispApiError(status, "upload_failed", `storage refused the file: HTTP ${status}`)
  }

  private articlePath(part: ArticlePart, locale: string, path: string): string {
    const segments = path.split("/").map(segment).join("/")
    return this.site(`/helpdesk/tree/${part}/${segment(locale)}/articles/${segments}`)
  }

  private site(suffix: string): string {
    return `/v1/website/${segment(this.creds.websiteId)}${suffix}`
  }

  private async listAll(path: string, query?: Query): Promise<unknown[]> {
    const items: unknown[] = []
    for (let page = 1; ; page++) {
      const { status, data } = await this.send("GET", `${path}/${page}`, { query })
      if (!Array.isArray(data))
        throw new CrispApiError(status, "invalid_json", "helpdesk response was not a list")
      items.push(...data)
      // Crisp answers 206 while more pages remain.
      if (status !== 206 || data.length === 0) return items
    }
  }

  private async request(method: string, path: string, opts?: RequestOptions): Promise<unknown> {
    return (await this.send(method, path, opts)).data
  }

  private async send(
    method: string,
    path: string,
    opts?: RequestOptions,
  ): Promise<{ status: number; data: unknown }> {
    const url = new URL(path, CRISP_ORIGIN)
    for (const [key, value] of Object.entries(opts?.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.append(key, value)
      }
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${this.creds.identifier}:${this.creds.key}`).toString("base64")}`,
      "X-Crisp-Tier": this.creds.tier,
      "User-Agent": `crispctl/${version}`,
    }
    let body: string | undefined
    if (opts?.body !== undefined) {
      headers["Content-Type"] = "application/json"
      body = JSON.stringify(opts.body)
    }
    const { status, text, retryAfter } = await this.exchange(
      url,
      { method, headers, body },
      20_000,
      opts?.signal,
    )
    return { status, data: decodeResponse(text, status, retryAfter) }
  }

  // Every request passes through here, so read-only mode has a single gate.
  private async exchange(
    url: URL,
    init: { method: string; headers: Record<string, string>; body?: string | Uint8Array },
    timeoutMs: number,
    extraSignal?: AbortSignal,
  ): Promise<{ status: number; text: string; retryAfter?: string }> {
    if (this.readOnly && init.method !== "GET" && init.method !== "HEAD") {
      throw new UsageError("read-only mode: write operations are disabled")
    }
    let response: Awaited<ReturnType<typeof undiciFetch>> | undefined
    let text: string
    const signals = [this.signal, extraSignal, AbortSignal.timeout(timeoutMs)].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    )
    const retainTimeout = () => {}
    for (const source of signals) source.addEventListener("abort", retainTimeout)
    try {
      const signal = AbortSignal.any(signals)
      signal.throwIfAborted()
      const { fetch } = await import("undici")
      signal.throwIfAborted()
      response = await fetch(url, {
        ...init,
        redirect: "error",
        dispatcher: this.dispatcher,
        signal,
      })
      text = await readResponseText(response, signal)
    } catch (err) {
      if (err instanceof CrispApiError) throw err
      if (response && response.status >= 400) {
        throw new CrispApiError(
          response.status,
          statusReason(response.status),
          `HTTP ${response.status}`,
          response.headers.get("retry-after") ?? undefined,
        )
      }
      const message = err instanceof Error ? err.message : "request failed"
      throw new CrispApiError(0, "network_error", message)
    } finally {
      // Observing source signals keeps timeouts alive through body consumption on
      // Node 22.12, where AbortSignal.any() alone may lose them to garbage collection.
      // https://github.com/nodejs/node/issues/57736
      for (const source of signals) source.removeEventListener("abort", retainTimeout)
    }
    const retryAfter = response.headers.get("retry-after") ?? undefined
    return { status: response.status, text, retryAfter }
  }
}

// encodeURIComponent leaves dot segments intact and URL parsing then collapses them,
// so an identifier such as ".." would silently address a different API route.
function segment(value: string): string {
  assertSegment(value)
  return encodeURIComponent(value)
}

export function assertSegment(value: string): void {
  if (value === "" || value === "." || value === "..")
    throw new UsageError("identifiers and path segments cannot be empty, . or ..")
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+$/.test(value)
}
