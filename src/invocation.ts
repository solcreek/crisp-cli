import { websiteOverride } from "./args.js"
import { CrispClient } from "./client.js"
import { assertComplete, resolveCredentials, type ResolvedCredentials } from "./config.js"
import type { IO } from "./context.js"
import { UsageError } from "./errors.js"

function isReadOnly(io: IO): boolean {
  return io.flags.readOnly || io.env.CRISPCTL_READ_ONLY === "1"
}

export function clientFrom(io: IO): CrispClient {
  const creds = credentialsFrom(io)
  assertComplete(creds)
  return new CrispClient(
    {
      identifier: creds.identifier,
      key: creds.key,
      tier: creds.tier,
      websiteId: creds.websiteId,
    },
    io.dispatcher,
    isReadOnly(io),
    io.signal,
  )
}

export function assertWritable(io: IO): void {
  if (isReadOnly(io)) throw new UsageError("read-only mode: write operations are disabled")
  io.signal?.throwIfAborted()
}

export function credentialsFrom(io: IO): ResolvedCredentials {
  return (
    io.credentials?.resolve(io.flags) ??
    resolveCredentials(io.env, {
      profile: io.flags.profile,
      website: websiteOverride(io.flags),
    })
  )
}
