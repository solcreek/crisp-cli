import { CrispApiError, ConfigError, UsageError } from "./errors.js"
import { jsonRedactor, redactSecrets } from "./redact.js"

export type ErrorPayload = {
  ok: false
  error: string
  message: string
  status?: number
  reason?: string
  retry_after?: string
  recovery?: object
}

export function writeOut(
  stdout: (chunk: string) => void,
  json: boolean,
  value: unknown,
  secrets: readonly (string | undefined)[] = [],
): void {
  if (!json && typeof value === "string") {
    const text = redactSecrets(value, secrets)
    stdout(text.endsWith("\n") ? text : `${text}\n`)
    return
  }
  const replacer = secrets.length ? jsonRedactor(secrets) : undefined
  stdout(`${JSON.stringify(value, replacer, json ? undefined : 2)}\n`)
}

export function errorPayload(err: unknown, secrets: readonly (string | undefined)[]): ErrorPayload {
  if (err instanceof CrispApiError) {
    const reason = redactSecrets(err.reason, secrets)
    const payload: ErrorPayload = {
      ok: false,
      error: reason,
      status: err.status,
      reason,
      message: redactSecrets(err.message, secrets),
    }
    if (err.retryAfter) {
      payload.retry_after = redactSecrets(err.retryAfter, secrets)
    }
    if (err.recovery) {
      payload.recovery = JSON.parse(JSON.stringify(err.recovery, jsonRedactor(secrets)))
    }
    return payload
  }
  if (err instanceof UsageError) {
    return { ok: false, error: "usage", message: redactSecrets(err.message, secrets) }
  }
  if (err instanceof ConfigError) {
    return { ok: false, error: "config", message: redactSecrets(err.message, secrets) }
  }
  const message = err instanceof Error ? err.message : "unknown error"
  return { ok: false, error: "error", message: redactSecrets(message, secrets) }
}

export function writeErr(
  stderr: (chunk: string) => void,
  json: boolean,
  err: unknown,
  secrets: readonly (string | undefined)[],
): void {
  const payload = errorPayload(err, secrets)
  if (json) {
    stderr(`${JSON.stringify(payload)}\n`)
    return
  }
  if (payload.status === undefined) {
    stderr(`error: ${payload.message}\n`)
    return
  }
  const head = [payload.status, payload.reason || payload.error]
    .filter((part) => part !== undefined && part !== "")
    .join(" ")
  const detail =
    payload.message && payload.message !== payload.reason && payload.message !== payload.error
      ? `: ${payload.message}`
      : ""
  stderr(`error: ${head}${detail}\n`)
  if (payload.recovery) stderr(`recovery: ${JSON.stringify(payload.recovery, undefined, 2)}\n`)
}
