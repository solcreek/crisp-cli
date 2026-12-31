export const OPTIONS = [
  ["--json", "Write machine-readable JSON"],
  ["-h, --help", "Show help"],
  ["--version", "Show version"],
  ["--read-only", "Refuse all write operations"],
  ["--profile <name>", "Select a credential profile"],
  ["--website <id>", "Override website ID"],
  ["--website-id <id>", "Alias for --website"],
  ["--identifier <id>", "API identifier"],
  ["--key <key>", "API token key"],
  ["--tier <tier>", "Token tier: website or plugin"],
  ["--page <n>", "Page number (default: 1)"],
  ["--search-type <type>", "Search type: text or segment"],
  ["--text <message>", "Send an operator message"],
  ["--note <note>", "Send a private note"],
  ["--text-file <path>", "Read the operator message from a file (- for stdin)"],
  ["--note-file <path>", "Read the private note from a file (- for stdin)"],
  ["--dry-run", "Print the write requests without sending them"],
  ["--user <id>", "Operator ID"],
  ["--unassign", "Remove the assigned operator"],
  ["--set <a,b>", "Replace segments (empty value clears them)"],
  ["--locale <code>", "Helpdesk locale, as shown by helpdesk locales"],
  ["--search <title>", "Search article titles"],
  ["--status <status>", "Article status: visible, hidden or draft"],
  ["--title <title>", "Article or category title"],
  ["--description <text>", "Article or category description"],
  ["--image <url>", "Category image URL, such as one from helpdesk upload"],
  ["--content-file <path>", "Read Markdown content from a file (- for stdin)"],
  ["--if-revision <revision>", "Replace content only if it still has this revision"],
  ["--to <path>", "Destination path"],
  ["--to-locale <code>", "Locale of the other article"],
  ["--events <a,b>", "RTM event names"],
  ["--session <id>", "Filter RTM events by session"],
  ["--count <n>", "Stop after N matching events"],
  ["--timeout <seconds>", "Listen deadline including stdout drain"],
  ["--list-events", "List RTM events without connecting"],
  ["--stdio", "Use the versioned NDJSON worker transport"],
] as const

type LongOptionName<Spec extends string> = Spec extends `${string}--${infer Name} ${string}`
  ? Name
  : Spec extends `${string}--${infer Name}`
    ? Name
    : never

export type OptionName = LongOptionName<(typeof OPTIONS)[number][0]>
