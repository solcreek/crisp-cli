import { Command, CommanderError, Help, Option } from "commander"
import { assertAllowedFlags, GLOBAL_FLAGS, type Flags } from "./args.js"
import type { IO } from "./context.js"
import { UsageError } from "./errors.js"
import { COMMAND_NOTES, ROOT_NOTES, type CommandPath } from "./help.js"
import { OPTIONS, type OptionName } from "./command-options.js"

export type CommandDefinition = {
  description: string
  argument?: string
  options?: readonly OptionName[]
  run: (io: IO, argument?: string) => number | Promise<number>
}

function operation(name: keyof typeof import("./operations.js")): CommandDefinition["run"] {
  return async (io, argument) => {
    const operations = await import("./operations.js")
    return operations[name](io, argument)
  }
}

function articleOperation(name: keyof typeof import("./articles.js")): CommandDefinition["run"] {
  return async (io, argument) => {
    const run: CommandDefinition["run"] = (await import("./articles.js"))[name]
    return run(io, argument)
  }
}

function categoryOperation(name: keyof typeof import("./categories.js")): CommandDefinition["run"] {
  return async (io, argument) => {
    const run: CommandDefinition["run"] = (await import("./categories.js"))[name]
    return run(io, argument)
  }
}

function alternateOperation(
  name: keyof typeof import("./alternates.js"),
): CommandDefinition["run"] {
  return async (io, argument) => (await import("./alternates.js"))[name](io, argument)
}

function redirectionOperation(
  name: keyof typeof import("./redirections.js"),
): CommandDefinition["run"] {
  return async (io, argument) => (await import("./redirections.js"))[name](io, argument)
}

const DEFINITIONS: Readonly<Record<CommandPath, CommandDefinition>> = {
  serve: {
    description: "Run a persistent REST worker",
    options: ["stdio"],
    run: async (io) => {
      if (!io.flags.stdio) throw new UsageError("usage: crispctl serve --stdio [--read-only]")
      if (!io.serve) throw new UsageError("serve requires process-owned stdin and stdout")
      return io.serve(io.flags)
    },
  },
  "auth set": {
    description: "Save a credential profile",
    options: ["identifier", "key", "tier"],
    run: operation("authSet"),
  },
  "auth show": {
    description: "Show the profile with the key redacted",
    run: operation("authShow"),
  },
  "conversations list": {
    description: "List conversations",
    options: ["page"],
    run: operation("conversationsList"),
  },
  "conversations get": {
    description: "Get one conversation",
    argument: "<session>",
    run: operation("conversationsGet"),
  },
  "conversations search": {
    description: "Search conversations",
    argument: "<query>",
    options: ["page", "search-type"],
    run: operation("conversationsSearch"),
  },
  "conversations pages": {
    description: "List browsed pages in a session",
    argument: "<session>",
    options: ["page"],
    run: operation("conversationsPages"),
  },
  "messages list": {
    description: "List messages in a session",
    argument: "<session>",
    run: operation("messagesList"),
  },
  reply: {
    description: "Send an operator message or private note",
    argument: "<session>",
    options: ["text", "note", "text-file", "note-file", "dry-run"],
    run: operation("replyCommand"),
  },
  resolve: {
    description: "Set conversation state to resolved",
    argument: "<session>",
    run: operation("resolveCommand"),
  },
  reopen: {
    description: "Set conversation state to unresolved",
    argument: "<session>",
    run: operation("reopenCommand"),
  },
  assign: {
    description: "Assign or unassign an operator",
    argument: "<session>",
    options: ["user", "unassign"],
    run: operation("assignCommand"),
  },
  segments: {
    description: "Replace conversation segments",
    argument: "<session>",
    options: ["set"],
    run: operation("segmentsCommand"),
  },
  read: {
    description: "Mark the conversation read",
    argument: "<session>",
    run: operation("readCommand"),
  },
  "people get": {
    description: "Get a people profile by ID or email",
    argument: "<id|email>",
    run: operation("peopleGet"),
  },
  "operators list": { description: "List website operators", run: operation("operatorsList") },
  "helpdesk locales": {
    description: "List helpdesk locales",
    run: articleOperation("helpdeskLocales"),
  },
  "helpdesk upload": {
    description: "Upload an image for use in articles",
    argument: "<image>",
    options: ["dry-run"],
    run: async (io, argument) => (await import("./upload.js")).helpdeskUpload(io, argument),
  },
  "categories list": {
    description: "List categories and sections",
    options: ["locale"],
    run: categoryOperation("categoriesList"),
  },
  "categories get": {
    description: "Get one category or section",
    argument: "<path>",
    options: ["locale"],
    run: categoryOperation("categoriesGet"),
  },
  "categories create": {
    description: "Create a category or section",
    argument: "<path>",
    options: ["locale", "title", "description", "image", "dry-run"],
    run: categoryOperation("categoriesCreate"),
  },
  "categories update": {
    description: "Change a category's title, description or image",
    argument: "<path>",
    options: ["locale", "title", "description", "image", "dry-run"],
    run: categoryOperation("categoriesUpdate"),
  },
  "categories delete": {
    description: "Delete an empty category or section",
    argument: "<path>",
    options: ["locale", "dry-run"],
    run: categoryOperation("categoriesDelete"),
  },
  "articles list": {
    description: "List or search helpdesk articles",
    options: ["locale", "search", "status"],
    run: articleOperation("articlesList"),
  },
  "articles get": {
    description: "Get one article with its content",
    argument: "<path|url>",
    options: ["locale"],
    run: articleOperation("articlesGet"),
  },
  "articles create": {
    description: "Create a draft article",
    argument: "<path>",
    options: ["locale", "title", "description", "content-file", "dry-run"],
    run: articleOperation("articlesCreate"),
  },
  "articles update": {
    description: "Change an article's title, description or content",
    argument: "<path|url>",
    options: ["locale", "title", "description", "content-file", "if-revision", "dry-run"],
    run: articleOperation("articlesUpdate"),
  },
  "articles publish": {
    description: "Publish an article",
    argument: "<path|url>",
    options: ["locale", "dry-run"],
    run: articleOperation("articlesPublish"),
  },
  "articles unpublish": {
    description: "Turn an article back into a draft",
    argument: "<path|url>",
    options: ["locale", "dry-run"],
    run: articleOperation("articlesUnpublish"),
  },
  "articles move": {
    description: "Move or rename an article",
    argument: "<path|url>",
    options: ["locale", "to", "dry-run"],
    run: articleOperation("articlesMove"),
  },
  "articles delete": {
    description: "Delete a draft article",
    argument: "<path|url>",
    options: ["locale", "dry-run"],
    run: articleOperation("articlesDelete"),
  },
  "articles alternates": {
    description: "List an article's versions in other locales",
    argument: "<path|url>",
    options: ["locale"],
    run: alternateOperation("articlesAlternates"),
  },
  "articles link": {
    description: "Link an article to its version in another locale",
    argument: "<path|url>",
    options: ["locale", "to-locale", "to", "dry-run"],
    run: alternateOperation("articlesLink"),
  },
  "articles unlink": {
    description: "Remove a link to another locale",
    argument: "<path|url>",
    options: ["locale", "to-locale", "dry-run"],
    run: alternateOperation("articlesUnlink"),
  },
  "redirections list": {
    description: "List help center redirections",
    run: redirectionOperation("redirectionsList"),
  },
  "redirections create": {
    description: "Redirect an old public path",
    argument: "<path>",
    options: ["to", "dry-run"],
    run: redirectionOperation("redirectionsCreate"),
  },
  "redirections delete": {
    description: "Delete a redirection",
    argument: "<redirection_id>",
    options: ["dry-run"],
    run: redirectionOperation("redirectionsDelete"),
  },
  listen: {
    description: "Stream RTM events with automatic reconnection",
    options: ["events", "session", "count", "timeout", "list-events"],
    run: operation("listenCommand"),
  },
}

// A fresh tree per invocation: no global program, process exit, or direct diagnostics.
export function createCommandTree() {
  const create = (name: string) =>
    new Command(name)
      .exitOverride()
      .helpOption(false)
      .addHelpCommand(false)
      .allowExcessArguments(false)
      .showSuggestionAfterError(false)
      .configureHelp({ showGlobalOptions: true })
      .configureOutput({ writeOut: () => {}, writeErr: () => {} })
  const root = create("crispctl").description("Agent-friendly Crisp REST and RTM CLI")
  const optionDefinitions = OPTIONS.map(([flags, description]) => new Option(flags, description))
  const optionsByName = new Map(optionDefinitions.map((option) => [option.name(), option]))
  for (const option of optionDefinitions)
    root.addOption(option.hideHelp(!GLOBAL_FLAGS.has(option.name())))
  const leaves: Command[] = []
  let io: IO
  let result = 0
  let seen = new Set<string>()
  for (const commandPath of Object.keys(DEFINITIONS) as CommandPath[]) {
    const definition = DEFINITIONS[commandPath]
    const path = commandPath.split(" ")
    let parent = root
    for (const name of path.slice(0, -1)) {
      let group = parent.commands.find((command) => command.name() === name)
      if (!group) {
        group = create(name)
        group.action(() => {
          throw new UsageError(
            `usage: crispctl ${name} <${group!.commands.map((command) => command.name()).join("|")}>`,
          )
        })
        parent.addCommand(group)
      }
      parent = group
    }
    const command = create(path.at(-1)!).description(definition.description)
    if (definition.argument) command.argument(definition.argument)
    for (const name of definition.options ?? []) {
      const option = optionsByName.get(name)!
      command.addOption(new Option(option.flags, option.description))
    }
    command.addHelpText("after", `\n${COMMAND_NOTES[commandPath]}`)
    command.action(async () => {
      assertAllowedFlags(seen, definition.options ?? [])
      result = await definition.run(io, command.args[0])
    })
    parent.addCommand(command)
    leaves.push(command)
  }
  root.addHelpText("after", `\n${ROOT_NOTES}`)
  root.configureHelp({
    showGlobalOptions: true,
    visibleCommands(command) {
      return command === root ? leaves : Help.prototype.visibleCommands.call(this, command)
    },
    subcommandTerm(command) {
      const prefix = command.parent && command.parent !== root ? `${command.parent.name()} ` : ""
      return prefix + Help.prototype.subcommandTerm.call(this, command)
    },
  })

  const flags = (): Flags => ({
    json: false,
    help: false,
    version: false,
    readOnly: false,
    listEvents: false,
    unassign: false,
    ...root.opts<Partial<Flags>>(),
  })
  return {
    flags,
    prepare(argv: string[]) {
      // Commander permits switches as required option values. Preserve the CLI's
      // safer spelling: use --text=--literal when a value begins with two dashes.
      for (let index = 0; index < argv.length; index++) {
        if (argv[index] === "--") break
        const option = optionDefinitions.find((candidate) => candidate.long === argv[index])
        if (option?.required) {
          if (argv[index + 1]?.startsWith("--"))
            throw new UsageError(`${option.long} requires a value`)
          index++
        }
      }
      // Preflight uses Commander's own parser so help and version can short-circuit
      // validation, with all recognized options accepted before or after commands.
      const parsed = root.parseOptions(argv)
      if (parsed.unknown.length) throw new UsageError(`unknown flag: ${parsed.unknown[0]}`)
      const values = flags()
      if (
        values.website !== undefined &&
        values.websiteId !== undefined &&
        values.website !== values.websiteId
      ) {
        throw new UsageError("--website and --website-id disagree")
      }
      seen = new Set(
        optionDefinitions
          .filter((option) => root.getOptionValueSource(option.attributeName()) === "cli")
          .map((option) => option.name()),
      )
      return { flags: values, positionals: parsed.operands }
    },
    help(path: readonly string[]): string {
      let command = root
      for (const name of path) {
        const child = command.commands.find((candidate) => candidate.name() === name)
        if (!child) break
        command = child
      }
      // helpInformation excludes addHelpText, so use injected outputHelp capture.
      let text = ""
      command.configureOutput({
        writeOut: (chunk) => {
          text += chunk
        },
      })
      command.outputHelp()
      if (command === root && path.length) text += `\nUnknown command: ${path[0]}\n`
      return text
    },
    async execute(argv: string[], context: IO): Promise<number> {
      io = context
      // Route the original tokens to preserve the native -- separator semantics.
      await root.parseAsync(argv, { from: "user" })
      return result
    },
  }
}

export function commandError(error: unknown): unknown {
  if (!(error instanceof CommanderError)) return error
  const message = error.message
    .replace(/^error: /, "")
    .replace(/^unknown command '(.*)'$/, "unknown command: $1")
  return new UsageError(message)
}
