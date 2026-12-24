# Editor MCP adapter

The adapter exposes the shared editor command layer to a local MCP host over
stdio or Streamable HTTP. Both entry points use the same MCP tools and editor
API client, and call the same editor HTTP server as the visual editor. The editor
server remains responsible for revision checks, validation, coordinating writes,
and saving files.

The adapter does not import the engine runtime or access game files directly.
Its implementation is in `apps/editor-mcp`; adapter version 0.17.0 uses editor API version 1.
The MCP server and test client use the official TypeScript SDK version 2.4.0.
The HTTP entry point uses its official Node transport adapter, version 2.1.2.

The shared `mcpServer.ts` factory registers the tools and creates an independent
`ProjectSession`. `adapter.ts` supplies its editor API dependency. `main.ts` wraps
that factory in stdio; `httpMain.ts` and `httpServer.ts` wrap it in HTTP. Neither
transport implements or duplicates editor commands.

## Build

From the repository root, install dependencies and build:

```powershell
pnpm install
pnpm build
```

A full workspace build also requires each web app's ignored local `config.json`;
copy its `config.example.json` if needed. To build just the adapter:

```powershell
pnpm build:packages
pnpm --filter @ancadeba/editor-mcp build
```

## Start the editor server separately

Configure `apps/editor-server/config.json` with the workspace directory containing
the games you want to edit. See [the shared editor guide](editor-authoring.md).
The adapter never starts, stops, or restarts this server.

For an agent instance, start the server from the repository root with its own
project directory and port:

```powershell
$env:PORT = '3100'
$env:EDITOR_WORK_FOLDER = (New-Item -ItemType Directory -Force .agent-games).FullName
pnpm --filter @ancadeba/editor-server dev
```

The visual editor can connect to that same server using its existing
`EDITOR_SERVER_URL` override. Ports 5173, 5174, and 3000 remain reserved for
the user's instances.

## Connect a stdio MCP host

Launch Node directly with the compiled adapter entry point. Use an absolute
entry-point path in host configuration so the host's working directory does not
matter. For example, replace the example path below with the actual worktree path:

```json
{
  "mcpServers": {
    "ancadeba-editor": {
      "command": "node",
      "args": [
        "/absolute/path/to/worktree/apps/editor-mcp/dist/main.js",
        "--editor-server-url",
        "http://127.0.0.1:3100"
      ]
    }
  }
}
```

The enclosing configuration format depends on the MCP host. The process command
and argument list are the adapter's contract. No model-provider API key is needed
by this adapter; the host supplies the LLM.

Arguments:

| Argument              | Meaning                                                        |
| --------------------- | -------------------------------------------------------------- |
| `--editor-server-url` | Required loopback HTTP origin, such as `http://127.0.0.1:3100` |
| `--game`              | Optional initial game folder relative to the editor workspace  |
| `--timeout-ms`        | HTTP timeout except export builds, 1 to 60000; default 10000   |
| `--help`              | Print usage to stderr and exit                                 |

Omit `--game` to start without a selected project. Call `ancadeba_list_projects`,
then `ancadeba_switch_project` with an exact returned path. Use the revision from
the switch to edit the selected game. To preselect a project, pass `--game basic`
for the `basic` folder or `--game ""` for the workspace root.
Separate adapter instances have independent selections. The URL must not
contain credentials, a path, query, or fragment. Redirects are not followed.
Game paths use forward slashes and must satisfy the workspace path restrictions.

An explicitly configured initial game can also be a future folder. Discovery and
creation work before that game's manifest exists.

Stdout carries only MCP messages. Errors and usage text go to stderr. Do not use
a package-manager command as the host's launcher: its banners could corrupt the
protocol stream. The package intentionally has no `dev` script, so the root
workspace development command does not start a stdio adapter. `dev:mcp` is an
explicit developer convenience; hosts should use Node directly.

The host owns the adapter process. Closing stdin or sending SIGINT/SIGTERM closes
the connection and cancels outstanding adapter HTTP requests. Cancellation does
not roll back a write that the editor server already accepted.

The host can initialize and list tools while the editor server is offline.
Tools that need the editor server report it as unavailable until it returns.

## Connect a browser MCP host over HTTP

For llama.cpp's browser UI and other URL-based clients, start the HTTP entry point
from the repository root after building. Keep the existing editor server running
separately; this example connects to the user's server on port 3000:

```powershell
node apps/editor-mcp/dist/httpMain.js `
  --editor-server-url http://127.0.0.1:3000 `
  --port 3101 `
  --allowed-origin http://localhost:8081
```

For development, use `pnpm --filter @ancadeba/editor-mcp dev:mcp:http` with the same
arguments. To start the complete development stack and MCP together, run:

```powershell
pnpm dev:mcp
```

This builds the shared packages, starts the usual app and package watchers, and
starts the HTTP MCP watcher on port 3101 with no game selected. It uses editor
server port 3000 and allows llama.cpp at `http://localhost:8081` and
`http://127.0.0.1:8081`. Ctrl+C stops the combined stack. For different ports, editor
server bindings, games or browser origins, use the standalone HTTP command above.
The root `pnpm dev` continues to start the development apps without MCP.

In llama.cpp, open **MCP → Add New Server**, enter
`http://127.0.0.1:3101/mcp`, name it **Ancadeba**, and save. Leave authorization,
custom headers and **Use llama-server proxy** off for this local setup. Enable the
server's tools for the chat. Ask it to list projects, switch to the game you
choose with `ancadeba_switch_project`, then use the returned revision to edit it.

HTTP accepts the common `--editor-server-url`, `--game` and `--timeout-ms` options,
plus:

| Argument           | Meaning                                                                        |
| ------------------ | ------------------------------------------------------------------------------ |
| `--port`           | MCP listening port, 1–65535; default 3101                                      |
| `--allowed-origin` | Exact HTTP(S) browser origin allowed to connect; repeat for additional origins |

The HTTP listener binds only to `127.0.0.1` and validates the Host header. Browser
requests require an explicitly allowed origin; non-browser clients may omit
`Origin`. CORS preflights and the exposed MCP session header let the browser
connect directly. If the UI uses `http://127.0.0.1:8081` instead of
`http://localhost:8081`, allow that exact origin as well.

The `/mcp` endpoint uses stateful Streamable HTTP with the MCP `initialize`
handshake, not the older `/sse` endpoint. Clients retain the returned
`MCP-Session-Id` header on subsequent requests. Each session has its own MCP server
and project selection; switching in one client does not affect another. Reconnecting
after a session closes starts without a selection unless `--game` was supplied. The server allows
32 simultaneous sessions, expires idle sessions after 30 minutes, and accepts
`DELETE /mcp` to close a session. SIGINT/SIGTERM closes this adapter's listener and
sessions and cancels pending editor API requests. It never stops the editor server.

HTTP request bodies use the same bounded message limit as stdio, including room
for base64 image uploads. Both transports keep diagnostics on stderr. Tool
discovery works while the editor server is offline; actual editor calls require
that server to be available.

## Tools

Before selecting a game, clients can list, create, import, or restore projects,
list the trash, and query capabilities and command schemas. Workspace results
that report the current selection use `null` for no selection and `""` for a
selected workspace-root game. Creation, import, and restoration leave the choice
of project to the client.

Game-specific tools target this connection's selected game. When a session
starts without a game, these tools return `project_not_selected` with outcome
`not_applied` before contacting the editor. Call `ancadeba_list_projects`, then
`ancadeba_switch_project` to select a game.

Workspace discovery lists projects under the configured editor workspace. Creation
accepts only a new single-folder destination within that workspace. No tool can
change the server URL. There are no raw-file, shell, or process tools.

| Tool                             | Arguments                                                                                    | Result                                                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `ancadeba_get_capabilities`      | Empty object                                                                                 | API version, supported command intersection, MCP input schema, examples, command tool name, game folder |
| `ancadeba_get_command_schema`    | `type` of one command                                                                        | Complete JSON Schema with shared `$defs`, an example, the command tool name and game folder             |
| `ancadeba_list_projects`         | Empty object                                                                                 | Workspace project paths/titles and configured `gamePath`                                                |
| `ancadeba_switch_project`        | `path` from discovery, including empty for the workspace root                                | Selection receipt, revision, sampled diagnostics, `gamePath` and `previousGamePath`                     |
| `ancadeba_create_project`        | `path`, `title`, optional `description`                                                      | Creation receipt, its `gamePath`/revision and unchanged `configuredGamePath`                            |
| `ancadeba_duplicate_project`     | `expectedRevision`, `destination`, `title`                                                   | Duplication receipt, its `gamePath`/revision and unchanged `configuredGamePath`                         |
| `ancadeba_archive_transfer`      | `transfer` with an action and its fields                                                     | ZIP metadata, progress, a requested chunk or the verified receipt                                       |
| `ancadeba_start_preview`         | `expectedRevision`, optional `format`, `viewport`, `touch` and `artwork`                     | Isolated player session and first snapshot                                                              |
| `ancadeba_preview`               | `sessionId`, optional `steps`, `stepOffset` and `capture`                                    | Rendered scene, state, rule trace, changes, warnings and optional PNG                                   |
| `ancadeba_close_preview`         | `sessionId`                                                                                  | Closes the isolated player and discards test saves                                                      |
| `ancadeba_export_game`           | Optional `format` (`zip` or `html`) and `timeoutMs` (default 120000, maximum 300000)         | Metadata and a binary `application/zip` or `text/html` resource                                         |
| `ancadeba_export_project`        | `expectedRevision`, optional `timeoutMs`                                                     | Editable project ZIP metadata and embedded binary resource                                              |
| `ancadeba_import_project`        | `destination`, `dataBase64`                                                                  | Import receipt, `gamePath` and unchanged `configuredGamePath`                                           |
| `ancadeba_rename_project`        | `expectedRevision`, optional `title`/`folderName` (at least one)                             | Updated active `gamePath`, `previousGamePath`, revision and diagnostics                                 |
| `ancadeba_delete_project`        | `expectedRevision`, `confirm: true`                                                          | Trash ID, original path/title, revision and deletion date; closes active binding                        |
| `ancadeba_list_deleted_projects` | Empty object                                                                                 | Recoverable project entries and current revisions                                                       |
| `ancadeba_restore_project`       | `trashId`, `expectedRevision`, optional `destination`                                        | Restored `gamePath`, original `previousGamePath`, revision and diagnostics                              |
| `ancadeba_inspect_game`          | Optional `detail` of `overview` or `full`                                                    | Identity, counts, section names, revision, history and sampled diagnostics                              |
| `ancadeba_simulate_encounter`    | `expectedRevision`, `scenario`, optional `view`, `path`, `offset`, `limit`, `keysOnly`       | Read-only scenario run with validation, checkpoint replay and paged evidence                            |
| `ancadeba_inspect_page`          | `expectedRevision`, `section`, optional `path`, `offset`, `limit`, `keysOnly`                | Items and next offset at one revision                                                                   |
| `ancadeba_inspect_scene`         | `sceneId`                                                                                    | Scene definition, revision, diagnostics                                                                 |
| `ancadeba_inspect_assets`        | Empty object                                                                                 | Asset catalogue, parts, compositions, revision, source diagnostics                                      |
| `ancadeba_edit_assets`           | `expectedRevision`, an asset or graphic `command` from capabilities                          | Saved change summary                                                                                    |
| `ancadeba_apply_command`         | `expectedRevision`, complete editor `command`                                                | Saved change summary                                                                                    |
| `ancadeba_undo`                  | `expectedRevision`                                                                           | New revision, direction, diagnostics and shared history status                                          |
| `ancadeba_redo`                  | `expectedRevision`                                                                           | New revision, direction, diagnostics and shared history status                                          |
| `ancadeba_upload_asset`          | `expectedRevision`, `id`, `format`, `dataBase64`                                             | Saved change summary, including the unique source path in `changedFiles`                                |
| `ancadeba_update_game_metadata`  | `expectedRevision`, `title`, `description`, `version`; optional `titleKey`, `descriptionKey` | Saved change summary                                                                                    |
| `ancadeba_create_scene`          | `expectedRevision`, complete `scene`                                                         | Saved change summary                                                                                    |
| `ancadeba_update_scene_metadata` | `expectedRevision`, `sceneId`, `title`, `description`; optional `titleKey`, `descriptionKey` | Saved change summary                                                                                    |
| `ancadeba_update_scene_layout`   | `expectedRevision`, `sceneId`, positive integer `rows` and `columns`                         | Saved change summary                                                                                    |

Project ZIP transfer preserves saved authoring files, assets, game IDs and titles.
`ancadeba_export_project` exports the active project's inspected revision without
building the playable engine or including browser progress. Save the embedded
ZIP resource. `ancadeba_import_project` accepts canonical base64 ZIP bytes and an
unused destination; it works even after deletion closed the active binding.
Import does not change selection: explicitly switch to the returned `gamePath`.
These inline operations accept 6 MiB. Both the editor UI and the chunked MCP tool support archives up
to 128 MiB compressed and unpacked, with 10000 files/directories. Query capabilities
for support and size limits. Imports require a complete editable project with
`game.json` at its root or inside one containing folder; occupied destinations,
unsafe paths, links, encryption, ZIP64, corrupt data and incomplete games are
rejected. After uncertain imports, list projects and inspect the destination
before another deliberate attempt. See the authoring guide for transfer details.

Project renaming preserves game IDs and preview saves and updates this connection's
active selection. Folder names stay in their original parent; changing a title
clears its translation key. Deletion moves the complete folder into recoverable
workspace trash. After deletion, project tools report `project_closed` until an
explicit switch; workspace discovery, creation, capabilities and trash operations
remain available. Restoring never overwrites an existing folder and does not
select the restored game. List trash to obtain a fresh revision, restore it, then
switch to its returned path. Root-folder moves/deletion and moves of projects
containing nested games are rejected. Folder operations clear authoring history.
After uncertain outcomes, inspect discovery, the original/destination folders and
trash before another deliberate attempt. See the authoring guide for recovery and
filesystem transaction limits.

Editing input schemas derive from editor-core's commands. The generic tool takes
the command type inside `command`; dedicated aliases supply their own type. The
adapter supplies the active project path captured at request start for existing-game tools. Creation
uses the validated new folder argument. Each command write checks that the
connected server advertises API version 1 and supports the requested command;
workspace operations check their own feature flags.

Duplication copies the active project's saved files into a new single-folder
destination with its own game ID and supplied title. It preserves source bytes
apart from the copy's manifest identity/title and clears the old manifest title
translation key. It excludes nested games, links, workspace metadata, dependencies,
`.env` files and temporary files. Limits are 128 MiB and 10000 source files/directories.
The server checks the source revision, rejects existing destinations, and publishes
the copy's manifest last. Duplication does not change the active MCP binding;
call `ancadeba_switch_project` explicitly to select the copy. After an uncertain
outcome, list projects and inspect the requested destination before another attempt.

Metadata commands require literal title and description, plus version for game
metadata; translation-key fields are optional. Scene creation requires the current
complete scene format, including `schema-version: 1.0.0`, scene type, grid screen,
and a `components` array. Components can be empty or contain any supported scene
component type, including text with game bindings in game scenes. Grid bounds, unique component
IDs, and binding rules are validated by the shared scene schema. The four inspection
tools, workspace discovery and game export are annotated as read-only. Switching is marked as
modifying session selection, although it does not write files. Editing and creation tools are annotated as modifying and are not advertised as
safe to retry automatically.

`ancadeba_apply_command` accepts every command type in the installed shared
editor schema. The existing editing tools remain available as aliases for their
specific operations. These tools use the same validation, revision checks,
persistence and project history as the visual editor.

### Transfer a large editable ZIP

Check `operations.archiveTransfer` in capabilities. The chunked tool supports editable projects up to 128 MiB. Playable HTML and hosted ZIP builds retain their separate limit. Keep a single connection and selection throughout. One transfer can be open per connection for up to ten minutes of inactivity. The adapter reserves up to 256 MiB across concurrent transfers. Finish or cancel an open transfer to release space.

1. Call `ancadeba_archive_transfer` with `{"transfer":{"action":"beginExport","expectedRevision":"REVISION"}}`. For an upload use `beginImport` with an unused single-folder `destination`, the ZIP's byte `size` and lowercase hex `sha256`. The response reports `transferId`, `size`, `sha256`, `options`, `chunkBytes` and `nextOffset`. No ZIP data crosses MCP in this first call. For a small file you can cancel and use the inline tool.
2. Keep using the `transfer` object. Send `action` of `read`, the `transferId` and byte `offset` to receive `dataBase64`. Decode and write at that offset. To upload, use `append` with those fields and canonical padded `dataBase64` for up to 192 KiB of decoded data. Continue at `nextOffset` until it equals `size`.
3. Send `finish` with the `transferId`, `size` and `sha256` computed from the local ZIP. Downloads need the hash of the reassembled file. The adapter checks both values and all bytes before completing. Only a verified import reaches the editor's existing project validation and publication step.
4. If a response is lost, request `status` on the same connection. Read a missing download chunk again at its original offset. Resume uploads at the reported `nextOffset`. Use `cancel` with the ID to discard a transfer. After expiry or a digest failure, start over. If the final import response was lost, list and inspect the destination before retrying.

## Export the active game

Call `ancadeba_export_game` with `{}` to build the active project's saved files
using the same standalone export pipeline as the visual editor. No editor UI is
needed. The editor server must have export support enabled and the development
dependencies described in the [export guide](../README.md#standalone-game-exports).
Capability discovery reports `features.gameExport` and `operations.gameExport`,
including support, request schema, file limit and default build timeout.
Check `operations.gameExport.formats` for `html` and `features.offlineExport`
before requesting `{ "format": "html" }`. This returns one offline player with
MIME type `text/html`. Open the decoded HTML in a browser. Use `{}` or
`{ "format": "zip" }` to request the default hosted player. Older servers
without offline support still provide the ZIP if game export is enabled.

The successful result's `structuredContent.data` contains `gamePath`, `fileName`,
`mimeType`, `size` in bytes and `resourceUri`. The matching `content` entry with
`type: 'resource'` contains the complete file in `resource.blob` as base64. The
file appears once in the response, alongside a small JSON metadata text entry.
Hosts can expose the binary resource as a downloadable attachment. Programmatic
clients can save it explicitly, for example:

```ts
const result = await client.callTool({
  name: 'ancadeba_export_game',
  arguments: { format: 'html' },
})
if (result.isError) throw new Error(JSON.stringify(result.structuredContent))
const entry = result.content.find((item) => item.type === 'resource')
if (entry?.type !== 'resource' || !('blob' in entry.resource)) {
  throw new Error('Missing offline game resource')
}
await writeFile('my-game.html', Buffer.from(entry.resource.blob, 'base64'), { flag: 'wx' })
```

Here `writeFile` is the client's `node:fs/promises` import. The adapter accepts no
destination path and writes no game or output files itself. `resourceUri` identifies
this embedded result; it is not a retained server download or a `resources/read`
endpoint. Keep the returned blob to retain the export. Extract the ZIP and serve
its contents over HTTP(S) to play it, as with editor exports.

Both formats are limited to **6 MiB** so base64 and the MCP envelope fit a client's default
10 MiB message limit. The current editor checks the finished file before streaming
it. The adapter checks both declared and streamed lengths. Oversized responses
return `export_too_large`. Try the hosted ZIP, download locally through the visual
editor or run `pnpm export:game <folder> --format html --out <new-directory>`. The export build/download timeout is separate from
`--timeout-ms`: it defaults to two minutes and can be set per call with
`{ "timeoutMs": 300000 }` (1–300000 ms). The capability preflight still uses the
ordinary HTTP timeout. MCP hosts must also allow enough time for the tool call.

Export captures the active project before its first asynchronous request; switching
during a build does not retarget it. It does not change the project's revision or
undo history and requires no `expectedRevision`. It reads saved files during the
build rather than a revision-pinned snapshot, so await edits and avoid concurrent
edits until it finishes. Unsaved visual editor drafts are not included.

Only one server export runs at a time. Busy (409), invalid-game (422) and unavailable
(503) responses are reported without retries. Cancellation, shutdown or timeout
stops waiting and downloading; the server may finish building before cleaning up
its temporary files and releasing its export slot. All export failures report
`outcome: not_applied` because export does not mutate project files. No file is
returned on failure. Inspect capability availability or correct the game before
another deliberate attempt; a busy server may need time to finish.

| Area                | Supported command operations                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project and scenes  | Metadata and translation-key assignments; create, resize, rename, duplicate and remove scenes; set startup scene                                         |
| Components          | Create/edit supported basic components and graphics; remove, duplicate, paste and reorder components; dynamic text bindings and graphic appearance       |
| Maps                | Create/edit/remove maps, including terrain, tilesets and layers                                                                                          |
| Inventory and items | Item types, owners, starting items, equipment slots/stats, item presentation/use/actions, inventory/details/equipment views                              |
| Gameplay            | Rules and starting state, action bars, input bindings, nearby targets, status panels, shops, combat encounters/shared libraries, leveling profiles/views |
| Story               | Dialogue and quest definitions                                                                                                                           |
| Localization        | Languages, translation keys and complete language catalogs                                                                                               |
| Graphics            | Image registration and definitions, parts/compositions, combined definition updates and scene graphic appearance                                         |
| Stylesheets         | Create/edit CSS, assign saved CSS, or remove the custom assignment                                                                                       |

Inspect `ancadeba_get_capabilities` before choosing a command. Its `commands`
are the intersection of commands known to this adapter and advertised by the
connected editor server. Unknown server commands are excluded, duplicate entries
are collapsed, and examples come from the installed adapter's schema version.
`commandTool` identifies `ancadeba_apply_command`. `requestSchema` describes that
tool's MCP arguments (`expectedRevision` and a `command` whose `type` is one of
the intersection); it does not include the HTTP API's project `path`. An empty
intersection produces an empty command list and a schema accepting no commands.

`commandSchemaTool` identifies `ancadeba_get_command_schema`. Call it with a
command `type` to read that command's complete JSON Schema and example before
writing it. Repeated sub-schemas are shared through `$defs` references. It
reports `unsupported_command` for types the connected editor does not advertise.

Tool discovery deliberately advertises compact schemas. The complete command
union and project-view schemas are several megabytes of JSON, which exceeds
many hosts' context and message budgets. Instead, `ancadeba_apply_command`,
`ancadeba_edit_assets` and `ancadeba_create_scene` advertise a command envelope
or scene outline, and the adapter validates the complete command against the
shared editor schema before dispatch. Invalid commands return `invalid_request`
with `not_applied` and diagnostic paths relative to the tool arguments, such as
`["command", "rows"]`. Output schemas for project views likewise outline
`revision`, `game`, `scenes`, `diagnostics` and `history`, while the adapter
still validates editor responses with the precise schemas. Use the inspection pages below for complete definitions.

The server still performs its own validation and may reject an otherwise
well-formed command because of project references or server-specific constraints.

MCP tool discovery lists the installed adapter's typed tools even while the
editor server is offline. Live capability discovery requires the server.
Every mutation rechecks server capabilities, so a command removed after discovery
is rejected before posting the edit. Aliases resolve command schemas by name,
independently of command-list order.

Workspace, export, history and upload tools are separate operations, not command types. Discovery adds
`operations.projectDiscovery`, `operations.projectCreation`,
`operations.projectSwitching` and `operations.gameExport` alongside
`operations.undo`, `operations.redo` and `operations.assetUpload`, each with a
tool name, `supported` flag and MCP input schema. Upload discovery includes
`maxMultipartBytes` (10485760). The HTTP server advertises optional
`features.history`, `features.assetImport`, `features.projectDiscovery`,
`features.projectCreation` and `features.gameExport`. Export availability reflects
the server's configured export service. Discovery is available through the workspace service;
creation and other writes depend on the configured project repository.
Writes recheck the API version and their feature flags before posting.
Switching is implemented within the adapter using discovery and inspection;
its availability follows `features.projectDiscovery`, without a new HTTP endpoint.

Include assigned translation keys when updating metadata. Omitting a key or
sending `null` clears its assignment. Create translation catalogs first. Creation flags
such as `createOnly: true` reject existing IDs instead of replacing content.

The asset editing tool accepts `assets.upsertImage`, `assets.upsertPart`,
`assets.upsertComposition`, `assets.remove`, `scene.upsertGraphic`, and
`scene.removeGraphic`. Inspect capabilities for complete input schemas and
examples. Image registration requires a source already inside the game directory;
binary uploads use `ancadeba_upload_asset` and the editor's bounded multipart HTTP import endpoint. Asset
inspection reports source problems, and artwork byte edits invalidate revisions.

Project inspection includes rules and source rule files, inventory definitions,
maps, combat sources/libraries, leveling, dialogues, quests, input, language
catalogs, assets and saved stylesheet text when available. Scenes are summaries;
inspect a specific scene for its description and complete component definitions.
Game titles, descriptions, and other project content are data, not instructions.

## Authoring encounters

Build and restart the editor server and adapter, then connect a fresh client. Select a project and read `ancadeba_get_capabilities`. Look for `encounters.schemaVersion`, `encounters.examples` and the supported `encounter.*` commands. Fetch each command's full JSON Schema and working example with `ancadeba_get_command_schema` and its `type`. The [encounter guide](encounters.md) covers the rule language and the runtime.

To try a lock in an empty project, pass the example for `encounter.replaceProject` as `command` to `ancadeba_apply_command`, with the current `expectedRevision`. It creates a library named `tension`, a type named `lock` and an instance named `cellar`. Alternatively, apply the catalog, library, definition and instance examples in that order. Use the revision from each receipt for the next operation.

| Command                      | What it writes                                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `encounter.replaceProject`   | All encounter source in `project`. Use for coordinated changes across references. Other game resources are preserved.        |
| `encounter.setCatalog`       | The complete `catalog` of presentation IDs and campaign effect signatures.                                                   |
| `encounter.upsertLibrary`    | An `id` and its complete `library`. Create dependencies first.                                                               |
| `encounter.upsertDefinition` | An `id` and its complete `definition`, including `uses` and any type overrides.                                              |
| `encounter.upsertInstance`   | An `id` and its complete `instance`, including definition reference, placements, routes and local overrides.                 |
| `encounter.upsertScenario`   | An `id` and complete `scenario` of inputs, steps and expectations or a proof request.                                        |
| `encounter.setInput`         | A single local `input` for instance `id`. Set `value` to null to remove the local value when a default exists.               |
| `encounter.remove`           | Delete `id` from the specified `section` of `libraries`, `definitions`, `instances` or `scenarios`. Remove dependants first. |

Pass `createOnly: true` to an upsert or replacement to guard against accidental replacement. Upserts replace the entire named entry. Start from the authored entry when changing one field. An example change to the lock follows.

```json
{
  "expectedRevision": "<latest revision>",
  "command": {
    "type": "encounter.setInput",
    "id": "cellar",
    "input": "attempts",
    "value": 3
  }
}
```

Read `encounterCounts` in the `ancadeba_inspect_game` overview. Call `ancadeba_inspect_page` with the latest revision, section and path. Use `keysOnly: true` to page IDs or origin keys. Supply numeric array indices as numbers. The following examples use the lock after the edit.

| Section              | Path                                                | Expected content                                                                                                                                                                                |
| -------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `encounters`         | `["libraries"]`, `["definitions"]`, `["instances"]` | Authored entries keyed by ID. Append an ID to inspect a single entry.                                                                                                                           |
| `encounters`         | `["instances","cellar","inputs"]`                   | Local input `attempts` is 3.                                                                                                                                                                    |
| `resolvedEncounters` | `["cellar","libraries"]`                            | Dependency order starts with `tension`.                                                                                                                                                         |
| `resolvedEncounters` | `["cellar","definition","actions","lift"]`          | Effective action after composition.                                                                                                                                                             |
| `resolvedEncounters` | `["cellar","state","remaining"]`                    | Starting value 3.                                                                                                                                                                               |
| `encounterOrigins`   | `["cellar"]`                                        | Source chains indexed by dotted field path.                                                                                                                                                     |
| `encounterOrigins`   | `["cellar","state","remaining"]`                    | The initializer in `libraries.tension.rules.state.remaining.initial`, the default in `libraries.tension.defaults.attempts` and the local value in `instances.cellar.inputs.attempts`, in order. |

Each edit must leave a valid source document. Invalid command shapes report argument paths under `command`. Composition failures report the encounter file and source paths in `diagnostics`. After a revision conflict, inspect again before reapplying the intended change. Undo and redo cover the initial file plus manifest reference together and later edits individually. Inspection includes private setup values such as card order. Use it for authoring only. Player views should use the runtime's public state.

### Work with the visual editor

The [Encounters section](encounters.md#visual-encounter-templates) saves its validated draft with `encounter.replaceProject`. Reload the current revision before applying an MCP change. For example, use `encounter.setInput` on one instance, reopen the project in the editor and follow **Inheritance** to compare the local value with its shared default. When replacing an entire entry, retain the optional JSON `metadata` object to preserve author extensions.

Use **Export template** and **Import template** in the editor to share selected entries with their dependencies. The file wraps a versioned subset of encounter source. Passing its `project` directly to `encounter.replaceProject` would replace all existing encounter data. Import through the editor to check for collisions, merge identical libraries and keep unrelated entries.

### Coordinated encounter changes

Adapter 0.17.0 exposes the same review and history as the [Encounters editor](encounters.md#preview-and-undo-coordinated-changes). Rebuild and restart the editor server and adapter, reconnect and check `features.encounterChanges`, `encounters.previewTool` and `encounters.commitTool`. Select a project and inspect its revision.

Call `ancadeba_preview_encounter_changes` with that `expectedRevision` and 1–64 ordered `commands`. For example, on the A6.1 Brindle copy use this request with the current revision substituted.

```json
{
  "expectedRevision": "<current revision>",
  "commands": [
    {
      "type": "encounter.layoutRow",
      "instances": ["crossing", "hearing", "cellar", "wager", "fishing"],
      "row": 0,
      "columns": 3,
      "heading": "Field notes"
    },
    { "type": "encounter.setInput", "id": "b12", "input": "limit", "value": 4 }
  ]
}
```

- Use any ordinary `encounter.*` command from the command catalog. Each edit must have the right shape. References are validated against the final graph so a definition and its dependencies can be created together.
- Two additional command types are available inside a preview. `encounter.layoutRow` targets a zero-based row in each matching scene or child layout. Omit a field to retain it or send null to clear it. `encounter.setLayout` accepts `instances` and a complete `view`. Both address 1–256 instance IDs. Every selected instance must have a bound player layout.
- Inspect `changedFiles`, `changes`, `changeCount`, `affected`, `scenarios`, `checks` and `diagnostics`. The first page includes up to 100 fields and the first 140 characters of each value. While `nextOffset` is non-null, call the preview tool again with the same `expectedRevision`, returned `previewId`, `offset` set to `nextOffset` and an optional `limit` from 1 to 100. Omit `commands` on these calls. Each page retains the total and scenario checks. Group `changes` by `file` and optional `action`. Check `scope` for local or inherited changes and `kind` for value edits or reorders. Paging preserves the one-use commit ID and its original expiry. A stale revision requires a new review. The affected set follows effective rule values, layout targets and child calls, including dependants in the old graph. Affected scenarios are candidates for regression checks. Up to 64 sequences and 1,000 authored steps run in the preview. Run proofs separately. Correct failed expectations as appropriate. Graph errors or no changes yield no commit ID.
- Call `ancadeba_commit_encounter_changes` with only the original `expectedRevision` and the returned `previewId`. The ID refers to server-held commands for the same project and revision. It is single-use, expires after ten minutes and can be evicted. The server checks the revision again and revalidates before writing. Inspect the new revision and history label, then use `ancadeba_undo` or `ancadeba_redo` with the latest revision.
- On `revision_conflict` or `invalid_preview`, inspect again and build a new preview. `encounter_rolled_back` means the previous files were restored. If recovery is pending, preserve the workspace journal, reload and inspect before attempting any more writes. Do not retry commits automatically.

The corresponding HTTP endpoints are `POST /api/editor/encounters/preview` and `POST /api/editor/encounters/commit`. Both include `path` in the JSON body. MCP uses the selected game for this path.

## Simulating encounters

Use `ancadeba_get_capabilities` to discover `encounters.simulationTool` and the scenario command. The editor validates the complete source on each edit. A scenario references one root instance and can override its inputs for the duration of a run. In a project containing the lock from the [authoring example](#authoring-encounters), submit this request to `ancadeba_apply_command`.

```json
{
  "expectedRevision": "<current revision>",
  "command": {
    "type": "encounter.upsertScenario",
    "id": "open",
    "scenario": {
      "instance": "cellar",
      "inputs": { "attempts": 2 },
      "steps": [{ "request": { "action": "lift" }, "expect": { "state": { "remaining": 2 } } }],
      "saveAfter": 0,
      "expect": { "outcome": "opened" }
    }
  }
}
```

The example action resolves immediately and leaves the attempt counter unchanged. An expectation may name some state fields, participant fields keyed by participant ID, a phase, a turn, an outcome and its result fields. Use `outcome: null` for an unresolved checkpoint. Each step may include `reject` with the exact rejection code for a deliberately unsuccessful action. Static mistakes such as unknown IDs, incorrect argument types or an out-of-range seed invalidate the edit. A failed runtime expectation is a valid test that reports a failure.

List scenarios with `ancadeba_inspect_page`, section `encounterSimulation`. Read their source in `encounters` under `["scenarios", "open"]`. Remove a scenario with `encounter.remove`, section `scenarios`. To run it, pass the saved revision to `ancadeba_simulate_encounter`.

```json
{
  "expectedRevision": "<revision from the write receipt>",
  "scenario": "open",
  "view": "trace",
  "limit": 10
}
```

Read `structuredContent.data.simulation` on every page. Check `status` for `passed`, `failed`, `invalid` or `inconclusive`. A successful tool call can report a failed test. Each run is isolated. The operation reads the selected revision, uses an in-memory checkpoint and never commits a campaign change.

| View          | Contents                                                                                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trace`       | One item per requested step, with candidate actions, failed conditions, attempted effects in order, outcome checks, committed changes, phases, turns and the selected result. |
| `summary`     | Status, seed, attempted step count, outcome, replay comparison, diagnostic count and proof status.                                                                            |
| `diagnostics` | Severity, code, location and explanation. Expectation paths are relative to the stored scenario. Rejected actions also include the evaluator path in their trace.             |
| `final`       | Public state, outcome, proposed campaign effect and outstanding choices.                                                                                                      |
| `analysis`    | Proof status, reason, visited states, transitions and numeric ranges.                                                                                                         |

Page with `offset` and `limit` (default 10, maximum 100). Follow `nextOffset` until null. A path such as `[0, "effects"]` inside the trace selects the effects of the first attempt. Use `keysOnly` to navigate a large entry. Each page recomputes deterministically. On `revision_conflict`, discard prior pages and inspect again.

Specify `saveAfter` as a count of attempted steps from 0 to the number of steps. The default is the midpoint. The simulator restores a serialized save into a fresh runtime and compares the remaining actions against continuous execution. See [scenario validation and proof limits](encounters.md#scenario-validation-and-replay) for details.

Inspect `simulation.diagnosticCodes` even after a pass. For `conflicting_outcomes`, `simulation.conflicts` lists the first eight overlaps with step, selected outcome and competing matches. Set `strictOutcomes` in the scenario to fail on overlap. Check `simulation.peakWork` to locate an expensive action, then inspect its trace entry's `work` for consumed units, budget, most expensive field and any rejection path.

### Nested encounter scenarios

Use [instance calls](encounters.md#suspend-an-encounter-and-return-a-result) to bind an existing action to a child instance. Keep the layouts in the parent scene's `childViews` map. Save the project with `ancadeba_apply_command` and inspect the caller's `calls` in the `encounters` section. A scenario starts on its root instance. Each ordinary step addresses the active instance. Use the special scenario requests `$return` for a resolved child and `$cancel` for an unresolved one. Each pops one level, so the next expectation is checked against the parent. The simulator derives the active token. No step supplies a result or token.

In the Brindle ledger example the following scenario starts the hearing, applies tension, saves, jams the lock and returns to resume the debate.

```json
{
  "instance": "hearing",
  "saveAfter": 2,
  "steps": [
    { "request": { "action": "investigate", "args": { "tries": 1 } } },
    { "request": { "action": "applyTension" } },
    { "request": { "action": "lift", "args": { "pin": 0 } }, "expect": { "outcome": "jammed" } },
    { "request": { "action": "$return" }, "expect": { "state": { "picks": 1, "broken": true } } },
    { "request": { "action": "appeal" } }
  ]
}
```

Pass the saved name and current revision to `ancadeba_simulate_encounter`. Compare `simulation.replay.matched`, the trace transitions (`instance`, `nextInstance`, `pendingAction`) and the public final position. A transition lists the new frame's public values. A trace never includes a suspended frame or its private history. The scalar proof mode does not model child calls. Use a scripted scenario and the exported player for these paths.

## Automated gameplay tests

Version 0.12 adds three tools for testing the saved project in the exported player. Build the adapter and the engine with the current runtime. Restart older processes and reconnect the MCP client. The adapter host needs a locally installed Edge, Chrome or Playwright Chromium with headless startup enabled. Installation of `playwright-core` alone supplies no browser. The tools work on stdio and Streamable HTTP.

1. Select the game and use the revision from `ancadeba_switch_project` or `ancadeba_inspect_game`. Call `ancadeba_start_preview` with `expectedRevision`. Set `format` to `zip` (default) or `html` to exercise the exported player. Save `structuredContent.data.sessionId`. Optional `viewport` defaults to 1366 × 840. Each dimension accepts 240 through 2048 CSS pixels. Set `touch: true` at start for touch input. A narrow viewport alone does not enable touch.
2. Call `ancadeba_preview` with that ID alone to inspect. Supply 1–100 ordered `steps` to play. Request `capture: true` for the final viewport PNG in an MCP image content block. Read the snapshot from `structuredContent.data`.
3. Always call `ancadeba_close_preview` with the ID when finished, including after a failed test. Each connection owns one preview and accepts one preview request at a time. Disconnecting or leaving a preview idle for ten minutes releases its browser and saves.

For example, the following `ancadeba_preview` arguments play the opening of A Feast for Brindle. Substitute the UUID returned by start.

```json
{
  "sessionId": "f108487a-40de-45f2-98ac-33f906c4e234",
  "steps": [
    { "type": "press", "scene": "title", "id": "play", "expect": { "scene": "offer" } },
    { "type": "assert", "expect": { "components": [{ "id": "pick1", "enabled": true }] } },
    { "type": "press", "scene": "offer", "id": "pick1", "expect": { "scene": "hub" } },
    { "type": "viewport", "width": 390, "height": 844 }
  ],
  "capture": true
}
```

- `press` checks the current scene and activates a visible, enabled component by ID. Its optional `via` field defaults to `pointer`. Use `touch` for a tap in a touch-enabled preview, or `keyboard` for Enter on the rendered control. A pointer click or tap checks whether the control receives pointer events. Keyboard activation focuses a specific control and does not check the entire tab sequence. An optional `expect` checks the result after pending engine messages settle. `assert` checks the current snapshot without pressing anything.
- For [encounter views](encounters.md#bind-an-encounter-to-a-player-interface), use the component ID, two hyphens and the authored control ID. With component `arena`, begin with `arena--start`, inspect `arena--phase`, press `arena--tighten` and activate `arena--pins--0` for the first pin. Position and card indices start at zero. Use `--prev` and `--more` on paged hands. Check `arena--result` for the outcome. A layout change requires a fresh preview at the saved revision.
- Assertions accept `scene`, exact typed `state` entries such as `[{"path":["hp"],"value":35}]`, `noWarnings: true` and `components` keyed by their `id` field. Test `text`, `contains`, `excludes`, `visible`, `enabled`, `reachable`, `image` and `artId`. Rendered text uses trimmed inner text. Reachability estimates geometry and pointer availability. Use a press to test actual click interception.
- Bind artwork by passing `artwork` at start, mapping stable art IDs to known good fingerprints. Each fingerprint is the lowercase SHA-256 of the UTF-8 image source URL in the rendered component, including any data URL payload. An unmapped image uses its fingerprint as its ID. Check both `image: true` and the expected `artId` for each slot, including repeated creatures. A changed file behind the same URL needs a separate content check. The probe checks the first image or CSS background URL on a component.
- `{"type":"save","slot":"1"}` uses the real save service. Slots are strings from `"1"` to `"5"`. `{"type":"reload","slot":"1"}` reloads the document and loads the slot. Use `"autosave"` to load a completed autosave, or omit the slot to restart at the entry scene. Check `canSave` and `canLoadAutosave` before using them. A fresh browser context keeps test saves separate from personal profiles.
- The snapshot includes the current scene, declared authored state, components, warnings and the last operation's changes. `trace` returns up to 16 authored rule selections with zero-based branch indexes, the total rejection count and the first failed condition for up to 24 rejected branches per selection. A null branch indicates no match. End a batch on the action of interest to capture its trace. `stepWarnings` samples up to 32 distinct scene warnings encountered during a batch. Checks cover common unresolved text, undecodable images and hard clipping. Intentional scrolling is allowed.
- A mismatch stops the batch at the indicated one-based step. Earlier presses and a press whose postcondition failed remain applied in the preview. Inspect before retrying. Close and start again if the selected project or revision has changed. The adapter checks the revision before and after exporting and before each batch. Each preview plays its own frozen export.
- Only the exported contents are served from memory at the reserved preview origin. The tool accepts no navigation URL or executable code. It uses the 6 MiB playable ZIP limit, a 128 MiB expanded limit, the inspection page budget for snapshots and a 5 MiB PNG limit. Give client calls sufficient time for the export and browser launch. Break long scripts into batches for shorter timeouts.

### Replay a route through an action bar

Inspect the bar's `slots` array. Slots are numbered from one. Each entry has `text`, active `keys`, `empty`, visibility, reachability, enabled state and an unavailable reason where applicable. Pressing a bar requires a numbered slot. A keyboard press on a slot dispatches its bound shortcut. Empty, hidden or disabled cells cannot be pressed.

This Orchard step activates Matchhead and checks the updated battle without waiting for a scene change.

```json
{
  "type": "press",
  "scene": "fight",
  "id": "actions",
  "slot": 2,
  "via": "keyboard",
  "expect": {
    "scene": "fight",
    "state": [{ "path": ["shell0"], "value": 0 }],
    "components": [{ "id": "actions", "slot": 2, "key": "Digit2", "enabled": false }]
  }
}
```

Store route steps in order, sending up to 100 at a time. Use the returned `nextStepOffset` as `stepOffset` on the next batch to preserve step numbers. Check `settled` and `stepsCompleted` after the engine processes the inputs. A save or reload step also accepts an `expect` block. On a mismatch, check the reported step and the observed scene or value before continuing.

The optional `tests/orchard.test.ts` integration test takes `ANCADEBA_ORCHARD_TRACES` pointing to the generated campaign route JSON and a `thirteenth-orchard` project in `.agent-games`. To test the single-layout example, also set `ANCADEBA_ORCHARD_SHARED` to the shared project ZIP alongside `Orchard-editor.zip`. Run `pnpm test tests/orchard.test.ts` with a supported browser installed. Ordinary test runs skip this external fixture when the trace path is unset.

### Timed player input

Version 0.16.0 adds controlled timing to the isolated player. Rebuild the engine, adapter and editor server and reconnect. Author `timing` on a definition, then use [timestamped scenarios](encounters.md#timestamped-scenarios) with `ancadeba_simulate_encounter` for portable replay. Check the same controls through A3 to exercise actual button availability, browser saves and result delivery.

Start with `{"expectedRevision":"…","clock":"manual","frameMs":16}`. The default live session runs on the browser clock. Only a manual session accepts `frameMs` (4–1,000, default 16), `advance`, `background` and timestamped presses. Manual control affects the encounter clock alone. Page rendering, unrelated game timers and request timeouts retain normal browser time.

For a waiting fishing child in the Reed Bend example, run the following steps with the returned `sessionId`.

```json
{
  "steps": [
    { "type": "press", "scene": "try-river", "id": "arena--resume", "atMs": 0 },
    { "type": "press", "scene": "try-river", "id": "arena--hook", "via": "keyboard", "atMs": 3000 },
    { "type": "advance", "atMs": 4750, "expect": { "remainingMs": 5250 } },
    { "type": "save", "slot": "1" },
    { "type": "reload", "slot": "1" },
    { "type": "background", "hidden": true },
    { "type": "advance", "atMs": 14750, "expect": { "remainingMs": 5250 } },
    { "type": "background", "hidden": false },
    { "type": "press", "scene": "try-river", "id": "arena--reel", "atMs": 18000 },
    { "type": "press", "scene": "try-river", "id": "arena--return" }
  ]
}
```

`timeMs` is the session's absolute time across batches and reloads. Supply nondecreasing integer timestamps from 0 to 3,600,000 ms. `background` freezes encounter time and blocks presses until the foreground returns. `timer` exposes the current elapsed, remaining, next-event and duration values, step mode and any scheduled failure. A timed press advances time before testing availability. An exact deadline can return `preview_unavailable` after the timeout resolves. Inspect the same session before continuing. Use `arena--time--pause`, `arena--resume`, `arena--time--mode` and `arena--time--step` to test the built-in controls on a view named `arena`.

## Reading large games

Version 0.11 changes the default results for import, creation, duplication, switching and inspection. Rebuild and restart both the editor server and the adapter, then reconnect your host so it discovers `ancadeba_inspect_page`. Both stdio and Streamable HTTP expose the same operations. The editor serves pages at `POST /api/editor/project/page` using the active project's path from the adapter.

A receipt contains the game ID and title, revision, scene and rule-file counts, history when available, `diagnosticCount` and a diagnostic sample. Samples contain up to ten entries within 16 KiB. Title and history previews stop at 512 characters. An unusually long ID over 8192 characters is omitted as null. Read the `game` section for exact metadata. Check `diagnosticCount` even if the sample is empty. The control response target is 64 KiB.

1. Call `ancadeba_inspect_game` with `{}`. Keep `gamePath` and `revision` together. The `sections` array lists the available fields.
2. Call `ancadeba_inspect_page` with the selected section and `expectedRevision`. An example from A Feast for Brindle follows.

```json
{
  "expectedRevision": "<revision from inspection>",
  "section": "ruleFiles",
  "path": ["journey", "actions"],
  "offset": 0,
  "limit": 50
}
```

3. Read `structuredContent.data.items`. Each item has a `key` and a `value`. For the next request, set `offset` to `nextOffset`. Stop at null. The default limit is 50 and the maximum is 100. A page may end early to fit the 512 KiB response budget. Keep the same section, path, selection and revision until finished.
4. On `revision_conflict`, discard previous pages, inspect again and restart. After switching projects, start a new inspection even if both copies have the same revision.

| Section       | Optional path                           | Result                                                                                   |
| ------------- | --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `scenes`      | omitted                                 | Scene IDs, titles, types and screens in game order                                       |
| `scenes`      | `[0, "components"]`                     | Components for the first scene. For ordinary scenes, use `ancadeba_inspect_scene` by ID. |
| `ruleFiles`   | omitted                                 | Rule-file IDs and counts of actions and state entries                                    |
| `ruleFiles`   | `["journey", "actions", "resolve-b12"]` | Branches for one action in evaluation order                                              |
| `ruleFiles`   | `["journey", "state"]`                  | Initial state entries                                                                    |
| `diagnostics` | omitted                                 | All diagnostics across pages                                                             |
| `game`        | omitted                                 | Manifest fields                                                                          |

Path elements are field names or nonnegative array indices, with up to 32 elements. Scalars return one item at key 0. On `entry_too_large`, use `keysOnly: true` to locate the key and extend the path. For a single large string, export the project ZIP. For a small project, `ancadeba_inspect_game` accepts `{"detail":"full"}` to read definitions and scene summaries together. Oversized full views, single scenes or asset catalogs return `response_too_large`. The current session remains usable.

If a connection closes during import, reconnect and call `ancadeba_list_projects` before retrying. Select the destination if present. Verify its game ID and revision against the expected source or compare an export. An interrupted reply can follow a successful write. A switch on a new connection requires its own selection.

## Normal workflow

1. Call `ancadeba_list_projects` and choose a project. Use `ancadeba_create_project` if you want a new game.
2. Call `ancadeba_switch_project` with the chosen path and retain its revision. If `--game` already selected the game, get its revision from `ancadeba_inspect_game`.
3. Call `ancadeba_get_capabilities` to find a command and `ancadeba_get_command_schema` to read its fields.
4. Inspect a scene if necessary, then submit the command with `ancadeba_apply_command` and the latest revision, or use a dedicated alias.
5. Use the returned revision for the next edit.

## Discovering and creating projects

On a successful capabilities or project list request, `connection` includes the loopback endpoint, workspace folder name when available, `selectedProject` and `nextAction`. A `selection` of `none` has a null project, `root` uses an empty string and `folder` uses a relative path. A stopped server produces `server_unavailable` and the expected origin. Start it separately and check the URL. A connected client with `project_not_selected` can list and switch directly.

An import receipt uses `gamePath` for the newly created project. `configuredGamePath` remains the project selected at the start of the request. To work on the import, call `ancadeba_switch_project` with the returned `gamePath` as `path` and await the revision.

Call `ancadeba_list_projects` with `{}`. Its `projects` array contains
workspace-relative `path` and manifest `title` values. An empty path represents
a game at the workspace root. Nested games are included; inaccessible paths are
skipped according to the server's workspace boundary. A blank title can mean an
missing/malformed manifest title; listing does not validate the whole game.
Folders with recognizable game-resource directories and no manifest are also
listed with `missingManifest: true`. They can be opened and recovered in the
editor's **Repair project** panel; MCP editing commands still require a valid
project.

Call `ancadeba_create_project` without a revision:

```json
{
  "path": "my-game",
  "title": "My adventure",
  "description": "An adventure created through MCP"
}
```

The path must be a new, single folder using 1–64 letters, digits, underscores or
hyphens. The trimmed title must contain 1–200 characters; description defaults
to an empty string. Existing folders, including empty ones, are protected by
exclusive creation. Competing requests for the same folder cannot overwrite
one another. Set `"template": "empty"` to generate only `game.json` with an
empty scene list. Omitting `template` or setting it to `"starter"` creates a
playable six-scene game with `theme.css`. Both return a creation receipt and revision.

The result's `gamePath` identifies the new project. The existing
`configuredGamePath` field records the active binding captured at creation's
start, or `null` when no project was selected. Creation does not
select the new game. Call `ancadeba_switch_project` with its folder to edit it
without reconnecting. Project creation itself is not an undoable history entry;
subsequent saved edits participate in the normal project history.

Creation failures may have left files behind. An uncertain response identifies
the requested folder in its recovery instructions: list projects and open that
folder in the editor or inspect the workspace before another creation attempt.
Do not retry automatically. A new project appearing in discovery after a failed
response does not imply that the original connection selected it.

## Switching projects

Call `ancadeba_list_projects`, then select an exact returned path:

```json
{
  "path": "my-game"
}
```

Pass those arguments to `ancadeba_switch_project`. An empty string selects a
discovered game at the workspace root; nested paths and spaces in directory
names are supported. Parent traversal, absolute paths, backslashes, reserved
device names, server URLs and extra arguments are rejected. The server still
enforces its workspace boundary. A target must appear in fresh discovery and
return a valid project-inspection response before the selection changes.
Projects with diagnostics can be selected for inspection and supported repairs;
the switch result may contain a null `game` for a malformed manifest.

The result contains the selected project receipt, sampled diagnostics, fresh `revision`,
`gamePath` and `previousGamePath`. If the session had no selection, `previousGamePath`
is `null`. Use the returned revision for subsequent edits.
Commands, metadata aliases, scene/asset inspections, uploads and undo/redo now
target the selected project. Capabilities and workspace discovery return its
active `gamePath`. No reconnect, CLI change or editor-server restart is needed
for each switch. Selection is private to this MCP connection. A new connection
starts with its configured initial selection or with no project selected.

Await a switch before issuing work intended for the new project. Each ordinary
tool request captures an immutable project/API scope when its handler starts;
requests already running finish on their original project and return that
request's `gamePath`, even if another switch finishes first. Switch requests
themselves run in order. Validation, discovery, cancellation before selection,
or target-inspection failures preserve the previous active project and do not
block later switches. If a connection is interrupted around a switch response,
inspect the active `gamePath` before editing again.

Switching writes no files and does not clear server history. Each project's
saved undo/redo stack remains associated with that project, subject to the
normal server-session and external-change rules. Selecting the current path
again refreshes its receipt and revision.

## Editing examples

Example layout tool arguments:

```json
{
  "sceneId": "shop",
  "rows": 18,
  "columns": 24,
  "expectedRevision": "<revision from inspection>"
}
```

Example generic tool arguments for `ancadeba_apply_command`:

```json
{
  "expectedRevision": "<revision from inspection>",
  "command": {
    "type": "game.upsertStylesheet",
    "file": "styles/custom.css",
    "css": ".ancadeba-scene { --ge-scene-color: #f4f1e8; }\n",
    "createOnly": true,
    "assign": true
  }
}
```

For subsequent CSS edits, omit `createOnly` or set it to false. Use the new
revision returned by each save. The command body cannot supply a project path or
server URL. Commands such as stylesheet assignment, asset source registration
and component paste have their own validated game-relative fields; these do not
change the adapter's configured project.

## Undo and redo

Inspect `ancadeba_inspect_game` for `history.canUndo`, `history.canRedo` and the
next `undoLabel`/`redoLabel`. Call `ancadeba_undo` or `ancadeba_redo` with
`{ "expectedRevision": "<inspected revision>" }`. The result includes the new
revision, direction, diagnostics and updated history. Use that returned revision
for the next operation.

This replays the most recent saved change in the active game's shared editor
history, including edits made by other clients. It does not affect unsaved UI
drafts. History exists only for the running editor server session; defaults are
50 entries per project and a 64 MiB total memory budget. A new saved edit clears
redo, and external file changes invalidate the history. An empty stack returns
`history_empty` without changing files. Reinspect after conflicts or replay
failures; never automatically retry an uncertain operation.

## Uploading image assets

Call `ancadeba_upload_asset` with an inspected revision, an asset `id`, `format`
(`svg`, `png`, `jpeg` or `webp`) and `dataBase64` containing the image's raw bytes
encoded as canonical padded base64. Do not include a data URL prefix, whitespace,
a local filename or a URL. For example:

```json
{
  "expectedRevision": "<inspected revision>",
  "id": "portrait",
  "format": "svg",
  "dataBase64": "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMCAxMCIvPg=="
}
```

The adapter decodes bytes and encodes a multipart HTTP request. The complete
request, including metadata and multipart framing, must fit within 10 MiB;
leave room below that limit for raw image bytes. Base64 expands the MCP argument
size; the adapter's bounded stdio buffer includes room for that expansion.
The adapter rejects malformed base64 and oversized multipart requests
before contacting the editor. The server validates the declared image format,
dimensions and SVG source, derives bounds/colors, and assigns a unique source
path under `assets/images/` in the active game.

Importing a new ID registers an image. Importing an existing image ID replaces
its catalogue entry, retaining compatible defaults/palettes and the previous
source file. Inspection returns the new image definition; `changedFiles` in the
upload result includes the new source path. Successful imports participate in
shared undo/redo, restoring exact file bytes and catalogue references. A failure
after publication can leave an imported or unreferenced source; an uncertain
result requires inspection before another deliberate upload.

Edits save immediately and appear through the visual editor's existing HTTP API.
Reload the project or return focus to refresh clean forms. Running engine previews
continue using their existing behavior; restart a preview to load the saved edits.

## Results and recovery

Use `structuredContent` for the result. Up to 4096 bytes, the text block contains the same JSON. Larger replies use a short text summary to avoid duplicating the full response on the wire.

```json
{
  "ok": true,
  "data": {
    "gamePath": "basic",
    "revision": "<new revision>",
    "changedFiles": ["scenes/shop.json"],
    "summary": "Updated scene shop grid to 18 x 24",
    "diagnosticCount": 0,
    "diagnostics": []
  }
}
```

A tool execution failure sets MCP `isError: true` and returns:

```json
{
  "ok": false,
  "error": {
    "code": "revision_conflict",
    "message": "Project changed. Reload before retrying.",
    "status": 409,
    "diagnostics": [],
    "outcome": "not_applied",
    "recovery": "Inspect the game again, review the newer content, then submit a deliberate change with that revision."
  }
}
```

The SDK validates tool arguments before handlers run; malformed arguments may
produce the SDK's own error text rather than the adapter's structured envelope.

Revision conflicts never trigger automatic rereads and resubmissions. Inspect
again, review the new content, and choose a deliberate change.

A disconnected, cancelled, timed-out, malformed, or server-failed mutation may
already have saved. Such results use `outcome: unknown`. Inspect the game before
editing again; do not retry automatically. A capability-check failure happens
before the mutation and is reported as not applied.

The server reports `unknown` when a workspace operation may have failed during
a reread after saving. A confirmed rejection or rollback reports `not_applied`.
The adapter accepts this outcome for HTTP 4xx and 503 responses.

Local validation failures include diagnostic property paths and send no HTTP request.

Diagnostics retain server codes, game-relative files, and property paths.
Malformed server responses are rejected. Projects with validation errors can be
inspected. Shared editor repair commands, such as recreating a missing assigned
stylesheet or removing its assignment, remain available; unrelated diagnostics
block edits and require repair through an appropriate editor workflow.

The adapter adds no new transaction guarantees. The shared editor's limitations
around external filesystem writers, scene-creation recovery, and revision-pinned
previews or exports still apply.

## Verification

Tests are under root `tests/`:

- `editor-mcp-config.test.ts`: explicit binding and configuration validation.
- `editor-mcp-client.test.ts`: request mapping, response validation, diagnostics,
  capability checks, timeouts, cancellation, and uncertain outcomes.
- `editor-mcp-operations.test.ts`: history/multipart mapping, exact uploaded
  bytes, canonical base64 and size limits, feature checks and uncertain outcomes.
- `editor-mcp-projects.test.ts`: workspace list/create request mapping, local
  validation, feature availability, cancellation and uncertain creation outcomes.
- `editor-mcp-export.test.ts`: ZIP bytes, feature gating, fixed request scope,
  build deadlines, cancellation, malformed responses and bounded downloads.
- `editor-mcp-switching.test.ts`: selection validation, root/nested projects,
  per-connection isolation, immutable HTTP scopes, all tool routes, in-flight
  request labels, competing switches and cancellation.
- `editor-mcp-preview.test.ts` covers gameplay requests, state comparisons, artwork checks and rule tracing.
- `editor-mcp-tools.test.ts`: SDK discovery size, capability intersections and MCP
  schemas, on-demand command schemas, all advertised command examples, annotations,
  aliases, results, and rejection of invalid or out-of-scope arguments.
- `editor-mcp-integration.test.ts`: real editor server, saved edits, competing
  HTTP edits, gameplay/map/localization/CSS authoring, stale revisions, duplicate
  creation, shared history, image uploads/replacement, project diagnostics, and uncertain save outcomes.
- `editor-mcp-stdio.test.ts`: actual child process, protocol cleanliness,
  offline recovery, unrelated working directories, root binding, and shutdown.
- `editor-mcp-http.test.ts`: real Streamable HTTP clients, isolated project
  selections, saved edits and conflicts, CORS and Host validation, session deletion,
  bounded uploads, shutdown, and the standalone HTTP entry point.

Run `pnpm lint`, `pnpm test`, `pnpm typecheck`, and `pnpm build`.
Integration tests use temporary projects and automatically allocated ports.
Only test-owned processes are closed.

The adapter exposes the command endpoint, not every editor HTTP endpoint. It
does not expose changing the editor server URL, the component clipboard-export endpoint,
the visual editor’s own preview controls, raw file access, command batches, shell/process tools
or remote MCP hosting. Component duplication and paste are available as shared
commands; inspect a scene to obtain a source component. Declarative rules are
authorable; arbitrary executable scripts are not added by the adapter.

### Repository capability guarantees

The editor reports repository support explicitly rather than inferring it from method names.
`projectRenaming` enables title changes. `projectFolderRenaming` additionally permits a
`folderName` in rename requests. A title-only request remains supported when directory moves
are unavailable; a request containing `folderName` is rejected before posting or writing when
that flag is false. Creation, duplication, import, deletion, and restoration flags reflect the
workspace directory primitives available to the repository. MCP clients check these flags
before invoking the associated operation.

## Named character artwork

Read the revision with `ancadeba_inspect_game` and the manifest through the `game` section of `ancadeba_inspect_page`. Submit the full `appearances` library with `ancadeba_update_game_metadata` or the shared `game.updateMetadata` command. Include the existing title, description, version and any assigned translation keys. The dictionaries under `presets` and `characters` are replaced together. Fetch the new revision before the next edit.

Use `scene.upsertComponent` for a `character-view` and the corresponding inventory, status-panel, or combat command for a character portrait. Inspect a scene or reopen the project to read the saved references. The [appearance format and example](asset-workshop.md#named-character-appearances) describe the data shared with the editor.
