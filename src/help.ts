export const usage = {
  authSet:
    "crispctl auth set [--profile <name>] --identifier <id> --key <key> --tier <website|plugin> --website <website_id>",
  conversationsGet: "crispctl conversations get <session>",
  conversationsPages: "crispctl conversations pages <session> [--page <n>]",
  conversationsSearch:
    "crispctl conversations search <query> [--page <n>] [--search-type text|segment]",
  messagesList: "crispctl messages list <session>",
  reply:
    "crispctl reply <session> (--text <message> | --note <note> | --text-file <path> | --note-file <path>) [--dry-run]",
  resolve: "crispctl resolve <session>",
  reopen: "crispctl reopen <session>",
  assign: "crispctl assign <session> (--user <id> | --unassign)",
  segments: "crispctl segments <session> --set <a,b>",
  read: "crispctl read <session>",
  peopleGet: "crispctl people get <id|email>",
  helpdeskUpload: "crispctl helpdesk upload <image> [--dry-run]",
  categoriesList: "crispctl categories list --locale <code>",
  categoriesGet: "crispctl categories get <path> --locale <code>",
  categoriesCreate:
    "crispctl categories create <path> --locale <code> --title <title> [--description <text>] [--image <url>] [--dry-run]",
  categoriesUpdate:
    "crispctl categories update <path> --locale <code> [--title <title>] [--description <text>] [--image <url>] [--dry-run]",
  categoriesDelete: "crispctl categories delete <path> --locale <code> [--dry-run]",
  articlesList:
    "crispctl articles list --locale <code> [--search <title>] [--status visible|hidden|draft]",
  articlesGet: "crispctl articles get <path|url> --locale <code>",
  articlesCreate:
    "crispctl articles create <path> --locale <code> --title <title> [--description <text>] [--content-file <path>] [--dry-run]",
  articlesUpdate:
    "crispctl articles update <path|url> --locale <code> [--title <title>] [--description <text>] [--content-file <path> --if-revision <revision>] [--dry-run]",
  articlesPublish: "crispctl articles publish <path|url> --locale <code> [--dry-run]",
  articlesUnpublish: "crispctl articles unpublish <path|url> --locale <code> [--dry-run]",
  articlesMove: "crispctl articles move <path|url> --locale <code> --to <path> [--dry-run]",
  articlesDelete: "crispctl articles delete <path|url> --locale <code> [--dry-run]",
  articlesAlternates: "crispctl articles alternates <path|url> --locale <code>",
  articlesLink:
    "crispctl articles link <path|url> --locale <code> --to-locale <code> --to <path|url> [--dry-run]",
  articlesUnlink:
    "crispctl articles unlink <path|url> --locale <code> --to-locale <code> [--dry-run]",
  redirectionsCreate: "crispctl redirections create <path> --to <path> [--dry-run]",
  redirectionsDelete: "crispctl redirections delete <redirection_id> [--dry-run]",
  listen:
    "crispctl listen [--list-events] [--events <a,b>] [--session <id>] [--count <n>] [--timeout <seconds>]",
} as const

export const ROOT_NOTES = `Profiles:
  Named profiles live in the config file. "default" and "sandbox" are the usual names.
  --profile and CRISPCTL_PROFILE select one. The file remembers the last profile written by auth set.

Environment (overrides the selected profile):
  CRISPCTL_PROFILE
  CRISPCTL_IDENTIFIER or CRISP_IDENTIFIER
  CRISPCTL_KEY or CRISP_KEY
  CRISPCTL_WEBSITE_ID or CRISP_WEBSITE_ID
  CRISPCTL_TIER or CRISP_TIER
  CRISPCTL_READ_ONLY       Set to 1 to reject all write operations
  CRISPCTL_CONFIG          Config file path (default: $XDG_CONFIG_HOME/crispctl/config.json)

The token key is never printed. A config file written by crispctl is mode 0600.

Development: use a dedicated test website. Production access requires explicit authorization and --read-only.
`

export const COMMAND_NOTES = {
  serve: `Version 1 NDJSON request/response transport for finite REST commands.
Requires --stdio. Starts with a ready frame describing capabilities and limits.
Use --read-only to lock out writes for the entire worker lifetime.
RTM subscriptions and local credential mutations are not supported by this transport.
EOF, SIGINT and SIGTERM abort pending work and drain output within a bounded deadline.
No automatic replay after cancellation or worker restart. See docs/stdio.md.
`,
  "auth set": `Writes the selected profile and makes it current. Flags win, then CRISPCTL_* / CRISP_* env, then the existing profile.
--website and --website-id both set website_id. Tier is website or plugin.
`,
  "auth show": `Prints profile, identifier, tier, website_id, whether the key is set, and where each value came from.
The key value is not included.
`,
  "conversations list": `GET /v1/website/{website_id}/conversations/{page}
`,
  "conversations get": `GET /v1/website/{website_id}/conversation/{session}
`,
  "conversations pages": `GET /v1/website/{website_id}/conversation/{session}/pages/{page}
Returns one page of browsing history recorded by Crisp for this session.
--page defaults to 1 and must be a positive safe integer. An empty page returns [].
Optional fields: page_title, page_url, page_referrer, and timestamp.
Requires website:conversation:pages read access.
For new visits, use listen --events session:sync:pages --session <session> --json.
`,
  "conversations search": `GET /v1/website/{website_id}/conversations/{page}?search_query&search_type
search_type is text (default) or segment.
`,
  "messages list": `GET /v1/website/{website_id}/conversation/{session}/messages
`,
  reply: `POST /v1/website/{website_id}/conversation/{session}/message
--text sends {"type":"text","from":"operator","origin":"chat","content":"..."}
--note sends {"type":"note","from":"operator","origin":"chat","content":"..."}
--text-file and --note-file read the content from a UTF-8 file, or from stdin with "-".
Trailing newlines are dropped. serve --stdio does not support them.
--dry-run prints {"dry_run":true,"method","path","body"} and makes no network request.
It needs a complete profile, does not check that the session exists, and works with --read-only.
`,
  resolve: `PATCH /v1/website/{website_id}/conversation/{session}/state
Body: {"state":"resolved"}
`,
  reopen: `PATCH /v1/website/{website_id}/conversation/{session}/state
Body: {"state":"unresolved"}
`,
  assign: `PATCH /v1/website/{website_id}/conversation/{session}/routing
--user sends {"assigned":{"user_id":"<id>"}}
--unassign sends {"assigned":null}
`,
  segments: `PATCH /v1/website/{website_id}/conversation/{session}/meta
Body: {"segments":["a","b"]}
`,
  read: `PATCH /v1/website/{website_id}/conversation/{session}/read
Body: {"from":"operator","origin":"chat"}
`,
  "people get": `A people id calls GET /v1/website/{website_id}/people/profile/{people_id}.
An email is not placed on that path. crispctl searches
GET /v1/website/{website_id}/people/profiles/1?search_text=<email>
and then fetches the people_id whose email matches exactly.
`,
  "operators list": `GET /v1/website/{website_id}/operators/list
`,
  "helpdesk locales": `GET /v1/website/{website_id}/helpdesk/locales/{page}
Lists every locale with its article counts. Use a returned locale as --locale.
`,
  "helpdesk upload": `POST /v1/bucket/url/generate, then PUT to the signed URL from the RTM event
bucket:url:helpdesk:generated. Prints {"url","markdown","name","type","size"}; paste
markdown into an article. Accepts PNG, JPEG, GIF and WebP files up to 12 MB.
The file is public to anyone with its URL, and Crisp documents no way to delete it.
--dry-run checks the file and prints the first request without connecting.
Requires bucket:url write access.
`,
  "categories list": `GET /v1/website/{website_id}/helpdesk/tree/list/{locale}/articles/{page}
Lists every category and section as {path,kind,title,articles}. A section is a folder
inside a category, with a path such as orders/delivery. articles counts the articles
directly inside, drafts included. Sends one request per category and section.
Requires website:helpdesk:articles read access.
`,
  "categories get": `GET /v1/website/{website_id}/helpdesk/tree/metadata/{locale}/articles/{path}
Returns {path,kind,title,description,image,color,icon}. Sections only have a title.
`,
  "categories create": `POST /v1/website/{website_id}/helpdesk/tree/path/{locale}/articles/{path}
PATCH .../tree/metadata/... {"format":"categories","title":"...","description":"...","image":"..."}
The path is one new name for a category, such as orders, or an existing category plus a
new name for a section, such as orders/delivery. --description and --image need a category.
A new category is public at once, even while it is empty: it showed on the help center home
page when checked on 2026-12-31. Create it when its articles are ready to publish.
These are separate requests: if one fails, the error names the steps already applied.
--dry-run prints {"dry_run":true,"requests":[...]}. It may read from Crisp, never writes,
and works with --read-only.
`,
  "categories update": `PATCH /v1/website/{website_id}/helpdesk/tree/metadata/{locale}/articles/{path}
Body: {"format":"categories","title":"...","description":"...","image":"..."}
Only the given fields change, and the public help center shows them.
Sections use the format sections and only have a title. Crisp cannot clear a description.
`,
  "categories delete": `DELETE /v1/website/{website_id}/helpdesk/tree/path/{locale}/articles/{path}
Deletes one empty category or section and prints its previous_metadata.
Crisp deletes a folder with everything inside, so one that holds any article, draft or
section is refused. Crisp has no conditional delete: an article added to the folder during
the command is deleted with it.
`,
  "articles list": `GET /v1/website/{website_id}/helpdesk/tree/list/{locale}/articles/{page}
Lists every article as {path,title,category,status,featured,updated_at}.
Crisp lists one folder at a time, so this sends one request per category and section.
category holds the folder titles. updated_at is null until an article is edited.
--search sends one request to Crisp's title search instead. Searches matching 250 or
more articles fail, because Crisp truncates them without notice.
--status filters the result: draft is unpublished, hidden is published but unlisted.
Requires website:helpdesk:articles read access.
`,
  "articles get": `GET /v1/website/{website_id}/helpdesk/tree/{content,metadata,page}/{locale}/articles/{path}
Returns the Markdown content with its title, status, public url and revision.
The article is a tree path from articles list, such as category/section/name.md, or the
public URL of a visible article, which is looked up in the locale's public pages.
Pass revision to articles update --if-revision so concurrent edits are not overwritten.
`,
  "articles create": `POST /v1/website/{website_id}/helpdesk/tree/path/{locale}/articles/{path}
PATCH .../tree/metadata/... {"format":"articles","title":"...","description":"..."}
PUT .../tree/content/... {"content":"..."}
Creates an unpublished draft. The path is an existing category or section path plus a new
file name, such as orders/shipping-policy.md. Existing articles are never replaced.
These are separate requests: if one fails, the error names the steps already applied.
--dry-run prints {"dry_run":true,"requests":[...]}. It may read from Crisp, never writes,
and works with --read-only.
`,
  "articles update": `PUT /v1/website/{website_id}/helpdesk/tree/content/{locale}/articles/{path} {"content":"..."}
PATCH .../tree/metadata/... {"format":"articles","title":"...","description":"..."}
Only the given fields change. Updating a published article changes the live page.
--content-file replaces the whole Markdown body and requires --if-revision, taken from
articles get. If the content changed since then, nothing is written.
Crisp has no conditional write, so an edit made during the command can still be lost.
Crisp keeps no public history: previous_content in the output is the replaced body.
If a write fails, the error holds it under recovery, since it may have taken effect.
--dry-run prints {"dry_run":true,"requests":[...]}. It may read from Crisp, never writes,
and works with --read-only.
`,
  "articles publish": `PATCH /v1/website/{website_id}/helpdesk/tree/metadata/{locale}/articles/{path}
Body: {"format":"articles","state":{"published":true}}
Makes the article public at once, unless it is hidden. Crisp refuses empty articles.
`,
  "articles unpublish": `PATCH /v1/website/{website_id}/helpdesk/tree/metadata/{locale}/articles/{path}
Body: {"format":"articles","state":{"published":false}}
Turns the article back into a draft and takes its public page down. Crisp lets public
pages be cached for a minute, so the page can stay reachable that long.
`,
  "articles move": `PATCH /v1/website/{website_id}/helpdesk/tree/path/{locale}/articles/{path}
Body: {"action":"move","path":{"to":"<path>"}}
--to is the complete new path, including the file name, in an existing folder.
Renaming a published article kept its public URL when checked on 2026-12-31. Moving one
to another folder was not checked: confirm the URL with articles get.
`,
  "articles delete": `DELETE /v1/website/{website_id}/helpdesk/tree/path/{locale}/articles/{path}
Deletes one draft and prints its previous_title and previous_content. This cannot be undone.
If the request fails, the error holds both under recovery, since it may have taken effect.
Published articles are refused: run articles unpublish first. Folders are always refused,
because Crisp deletes them with everything inside.
`,
  "articles alternates": `GET /v1/website/{website_id}/helpdesk/tree/alternates/{locale}/articles/{path}
Returns {path,locale,alternates}. alternates maps each linked locale to its article path.
`,
  "articles link": `PATCH /v1/website/{website_id}/helpdesk/tree/alternates/{locale}/articles/{path}
Body: {"<to-locale>":"<path>"}
Links two existing articles as versions of each other, with one request per article.
--to is the other article's tree path, or its public URL.
If either article is already linked to a different one, nothing is written.
If the second request fails, run the same command again: it only adds what is missing.
`,
  "articles unlink": `PATCH /v1/website/{website_id}/helpdesk/tree/alternates/{locale}/articles/{path}
Body: {"<to-locale>":null}
Removes the link from both articles, which stay as they are. Also removes a link to an
article that no longer exists.
If the second request fails, run the same command again.
`,
  "redirections list": `GET /v1/website/{website_id}/helpdesk/redirections/{page}
Lists every redirection as {redirection_id,path,target,created_at,updated_at}.
Requires website:helpdesk:redirections read access.
`,
  "redirections create": `POST /v1/website/{website_id}/helpdesk/redirection {"path":"...","target":"..."}
Both are public paths without the host, such as /en/article/old-name/, not tree paths.
Requires website:helpdesk:redirections write access.
`,
  "redirections delete": `DELETE /v1/website/{website_id}/helpdesk/redirection/{redirection_id}
Prints previous_path and previous_target, so the redirection can be created again.
`,
  listen: `Streams message:send, message:received and session:set_state by default.
--list-events lists the official event catalog, token tiers and scopes without connecting.
It cannot be combined with --events, --session, --count or --timeout.
--events selects comma-separated RTM event names; known tier mismatches fail before connecting.
--session filters locally, including email:track:view session identifiers.
Bucket URL events match resource.type=website and resource.id to the selected website.
--json writes one {event,data,received_at} JSON object per line to stdout.
Connection status goes to stderr. Ctrl-C stops cleanly; reconnects rediscover endpoints.
--count stops after N matching events. --timeout sets a total deadline (exit 1).
Only the selected website is subscribed. Events missed while disconnected are not replayed.
--read-only (or CRISPCTL_READ_ONLY=1) rejects writes, including auth set.
listen itself is always read-only.
`,
}

export type CommandPath = keyof typeof COMMAND_NOTES
