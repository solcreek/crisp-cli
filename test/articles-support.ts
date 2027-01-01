import { PassThrough, Readable } from "node:stream"
import { run } from "../src/cli.js"
import { fakeHelpdesk, helpdeskPath, type HelpdeskSeed } from "./helpdesk-fake.js"
import {
  buffers,
  credentialEnv,
  removeHome,
  withCrispMock,
  type Captured,
  type MockResponse,
} from "./support.js"

export const SEED: HelpdeskSeed = {
  folders: { orders: "Orders & billing", "orders/delivery": "Delivery", empty: "Empty" },
  articles: {
    "welcome.md": { title: "Welcome", content: "Hi", state: { published: true, featured: true } },
    "orders/refunds.md": {
      title: "Refunds",
      content: "# Refunds\n\nOld",
      state: { published: true },
    },
    "orders/internal.md": {
      title: "Internal refunds",
      content: "x",
      state: { published: true, hidden: true },
    },
    "orders/delivery/shipping.md": { title: "Shipping", content: "Draft body", updated_at: 1000 },
  },
  translations: [
    {
      locale: "ja",
      articles: {
        "yokoso.md": { title: "Yokoso", state: { published: true } },
        "henkin.md": { title: "Henkin", state: { published: true } },
      },
    },
  ],
  links: { "en/welcome.md": { ja: "yokoso.md" }, "ja/yokoso.md": { en: "welcome.md" } },
  redirections: { redirection_1: { path: "/en/article/old/", target: "/en/article/new-1abc/" } },
}

export type Result = {
  code: number
  out: any
  err: any
  calls: Captured[]
  writes: Captured[]
  helpdesk: ReturnType<typeof fakeHelpdesk>
}

export async function helpdeskRun(
  argv: string[],
  options: {
    seed?: HelpdeskSeed
    stdin?: string
    env?: Record<string, string>
    intercept?: (call: Captured) => MockResponse | undefined
  } = {},
): Promise<Result> {
  const helpdesk = fakeHelpdesk(options.seed ?? SEED)
  const env = credentialEnv(options.env)
  const io = buffers()
  let code = -1
  try {
    const calls = await withCrispMock(
      (call) => options.intercept?.(call) ?? helpdesk.respond(call),
      async (dispatcher) => {
        code = await run([...argv, "--json"], {
          ...io,
          env,
          dispatcher,
          openStdin: () =>
            options.stdin === undefined ? new PassThrough() : Readable.from([options.stdin]),
        })
      },
    )
    const parse = (text: string) => (text ? JSON.parse(text) : undefined)
    return {
      code,
      out: parse(io.out()),
      err: parse(io.err()),
      calls,
      writes: calls.filter((call) => call.method !== "GET"),
      helpdesk,
    }
  } finally {
    removeHome(env)
  }
}

export const paths = (calls: Captured[]): string[] =>
  calls.map((call) => call.path.replace(helpdeskPath(""), ""))
