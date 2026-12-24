# Ancadeba design and reconstruction guide

**Baseline** · 12 December 2026 · Git revision `50f5041` · Game schema `1.0.0` · Save format `1` · Editor API `1`

Ancadeba lets an author build a single-player game from scenes, rules, artwork and linked data files, play it in a browser, and publish it to static hosting. A visual editor and an MCP client can edit the same saved project. A player can explore maps, talk to characters, complete quests, manage items, fight turn-based encounters and carry progress between sessions.

Use this document to rebuild that product. The examples, algorithms and acceptance checks describe the baseline even if the original implementation is unavailable. The linked source and tests provide finer details when available. The [build sequence](#build-sequence) is a recommended order. Every stage contributes to parity.

## Contents

1. [Product and architecture](#product-and-architecture)
2. [Game format and loading](#game-format-and-loading)
3. [Runtime and time](#runtime-and-time)
4. [Scenes and player interaction](#scenes-and-player-interaction)
5. [Gameplay systems](#gameplay-systems)
6. [Combat](#combat)
7. [Player saves](#player-saves)
8. [Visual editor](#visual-editor)
9. [Authoring service](#authoring-service)
10. [MCP adapter](#mcp-adapter)
11. [Distribution](#distribution)
12. [Build sequence](#build-sequence)
13. [Acceptance checks](#acceptance-checks)

## Product and architecture

### Workflows to preserve

- **Author** — Open a folder, create or import a game, build scenes, link reusable definitions, preview saved changes, run scenarios and undo edits. Recover drafts after a reload and repair damaged source files.
- **Player** — Open a game URL, choose a language, start or resume, interact by keyboard and pointer, pause, and save or transfer progress. All gameplay runs in the browser.
- **Tool author** — Discover available operations, inspect a project and submit validated changes against a known revision. A stale tool must never silently replace a newer editor save.
- **Publisher** — Download editable source for another author or build a self-contained playable site for players. Neither package includes browser progress.

```text
Authoring
  Visual editor ──────────────── HTTP ─┐
  MCP client → MCP adapter ───── HTTP ─┴─► Editor server ─► Workspace files
                                                │
                                        editor-core + schemas

Reading the saved game
  Editor preview via file API ──┐
  Browser player via URL ───────┼─► GameLoader ─► GameData
  Export builder via disk ──────┘

Playing in either browser host
  GameData → Engine → Playthrough ⇄ Shared browser view
```

The server owns editor filesystem access. The browser player can run independently from the editor server. Preview substitutes a workspace file reader and a preview host. Export validates with the loader and bundles the player. Keep one implementation of gameplay, validation rules and rendering across these paths.

| Unit                     | Responsibilities and dependencies                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/schemas`       | Zod definitions, defaults, types, path conventions, reference checks, localization, combat composition and save projections.            |
| `packages/utilities`     | Injection container, logging, cleanup, formatting, message bus, abstract clocks, schedulers and resource loading.                       |
| `packages/game-runtime`  | Uses schemas and utilities. Assembles content and owns engine sessions, game instances, simulation, actions, saves and replay.          |
| `packages/ui-components` | Shared DOM views and component renderers. Adapts keyboard, timers, storage, downloads, dialogs, styles and graphics to the runtime.     |
| `packages/editor-core`   | Uses schemas and Zod. Inspects source documents, applies pure editing commands, validates references and describes the editor protocol. |
| `apps/engine`            | Browser entry point, configuration, HTTP resources, engine host and development asset lab.                                              |
| `apps/editor-ui`         | Browser workbench, editor client, drafts, specialist editors, diagnostics, preview and downloads.                                       |
| `apps/editor-server`     | Node HTTP service, workspace boundary, project repository, write coordinator, history, repair, archives and build jobs.                 |
| `apps/editor-mcp`        | Node adapter from Model Context Protocol tools to the editor HTTP API. Maintains selection per connection.                              |
| `tooling`                | Development configuration and standalone game export.                                                                                   |

Use injected interfaces for I/O, logging, time, randomness, storage and host mounting. Keep schemas, utilities, game runtime and editor core free of DOM and Node globals. New hosts can run the same engine headlessly with a fake clock and memory-backed files. Browser components own their subscriptions and return cleanup functions.

### Data ownership

| Representation                    | Authoritative for                                                                             | Lifetime                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Project documents and image bytes | Authored files, including optional and extension fields, IDs and source boundaries            | Until deliberately edited on disk                          |
| Project view                      | Inspected definitions, raw and resolved variants, diagnostics, revision and available history | One inspection or successful edit                          |
| Editor draft                      | Unsaved user input, local validation and recovery                                             | Project, section and browser tab                           |
| `GameData`                        | Validated references, ordered scenes, localized content, resolved mechanics                   | Loaded engine session                                      |
| Game instance                     | State, progression, inventories, encounters, story, world positions, services and timers      | New game or load through replacement, end or stop          |
| Scene instance                    | Current screen context and transient presentation                                             | Entry through exit, with explicit suspension for menus     |
| Save snapshot                     | Serializable continuation of one game                                                         | Until the slot is replaced or deleted, or the file is lost |

Keep these representations separate. Serializing runtime data over source would flatten inherited combat definitions and lose author metadata. Serializing a DOM tree into a save would couple progress to layout. Previewing a half-edited draft would give a different result from exporting the saved game.

## Game format and loading

A game is a directory rooted at `game.json`. All references are relative to that root. The manifest requires `schema-version`, `id`, a nonempty `title` or `titleKey`, a nonempty `version` and `scenes`. Description defaults to empty. IDs use ASCII letters, digits, underscores and hyphens. Reject `__proto__`, `constructor` and `prototype`. Reject duplicate file IDs within a list even when they differ only by case. Preserve declaration order.

| Manifest field                                                  | Representation                                                                                                                                     |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scenes`                                                        | Ordered IDs in `scenes/<id>.json`. An empty list is valid. Optional `initial-scene` and `menu-scene` must be listed. The menu must be stand-alone. |
| `maps`, `inventory`, `rules`                                    | Each is an ID list in its matching directory, e.g. `inventory/museum.json`.                                                                        |
| `choices`, `forms`, `dialogues`, `quests`, `leveling`, `combat` | ID lists with the same directory convention.                                                                                                       |
| `combatLibraries`                                               | ID list in `combat-libraries/<id>.json`.                                                                                                           |
| `input`, `assets`                                               | Each selects one ID in `input/<id>.json` or `assets/<id>.json`. Images have their own game-relative source paths.                                  |
| `languages`                                                     | Object with `default` and `available` tags. Read `languages/<tag>/messages.json` for every tag.                                                    |
| `stylesheet`                                                    | Relative CSS path, including subdirectories.                                                                                                       |
| `appearances`, `characterProfile`, `saving`                     | Inline named looks, player configuration and save policies.                                                                                        |

### Smallest useful reconstruction exercise

Create the following three files. This is a complete game that tests the first interaction from disk to screen. It also exposes a missing state update, a duplicate event handler or a lost binding immediately.

**`game.json`**

```json
{
  "schema-version": "1.0.0",
  "id": "counter",
  "title": "Counting house",
  "version": "1.0.0",
  "initial-scene": "hall",
  "scenes": ["hall"],
  "rules": ["income"]
}
```

**`scenes/hall.json`**

```json
{
  "schema-version": "1.0.0",
  "id": "hall",
  "title": "Hall",
  "type": "game",
  "screen": { "type": "grid", "grid": { "rows": 2, "columns": 1 } },
  "components": [
    {
      "id": "balance",
      "type": "text",
      "placement": { "row": 1, "column": 1 },
      "text": "Coins {{amount}}",
      "bindings": { "amount": { "source": "game.state", "path": ["coins"] } }
    },
    {
      "id": "earn",
      "type": "button",
      "placement": { "row": 2, "column": 1 },
      "label": "Earn a coin",
      "action": { "type": "request-action", "action": "earn" }
    }
  ]
}
```

**`rules/income.json`**

```json
{
  "state": [{ "path": ["coins"], "value": 0 }],
  "actions": {
    "earn": [
      {
        "when": [],
        "worldTimeCostMs": 1000,
        "effects": [{ "type": "adjust-state", "path": ["coins"], "operation": "add", "value": 1 }]
      }
    ]
  }
}
```

Start at `Coins 0`. Activate the button twice and let messages settle. Expect `Coins 2`, `turn = 0` and `worldTimeMs = 2000`. Starting a fresh game restores zero. Change the path of the adjustment to an undeclared field and verify that project validation identifies the bad reference.

### Loader contract

1. Inject `readText(path)` and `readBytes(path)`. Browser directory readers encode literal filename segments, including `#` and `%`. A workspace reader requests the same bytes via the file API. Distinguish missing files, I/O failures, bad JSON and invalid definitions.
2. Parse the manifest, then load the assigned CSS and referenced JSON using each resource's schema. Require declared IDs to agree with references where the file carries an ID. Keep raw source available separately for editing.
3. Merge inventory sections and rule files, rejecting duplicate identities. Resolve catalogue links, form fields, map views, combat imports, actor roles and story references. Validate scene-local links, destination types, state paths, numeric constraints, input reachability and initial positions. Detect failures before mounting.
4. Load every declared catalogue and build validated language variants. Compute gameplay identity from the definitions independently of the selected language. Treat assembled definitions as read-only. Source schema versions belong at the file boundary.
5. On success, give the host one complete game. On failure, identify the offending resource and release partial work. Editor inspection also returns recoverable diagnostics. Asset inspection and export check actual registered image bytes.

See [manifest schema](../packages/schemas/src/game.ts), [loader](../packages/game-runtime/src/gameLoader.ts), [assembly](../packages/game-runtime/src/gameData.ts) and [pipeline tests](../tests/game-data-pipeline.test.ts).

## Runtime and time

### Session, playthrough and scene transitions

An `Engine` receives a loader, host, logger, bus factory and runtime services. The host mounts `GameData` with a session exposing lifecycle, actions, messages, input, timers, optional form submission and saves. It returns a teardown function.

| Operation                   | Observable result                                                                                                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `start()`                   | Move from stopped to starting. Coalesce concurrent starts. Create a fresh bus, load, bind lifecycle and services, enter the explicit initial scene, mount, then report running. The browser falls back to the first scene if none is active. A game scene needs a playthrough. |
| `startGame()` / New game    | Create fresh state, rules and services. Retire the previous game and its game scene. A stand-alone scene can survive replacement. A New game button also enters its target game scene.                                                                                         |
| `enterScene` / leave        | A game scene shares the playthrough. Stand-alone scenes can exist without one. Ordinary navigation releases the old scene and retains any game. Re-entering the same scene normally does nothing. An explicit entrance can reposition the player.                              |
| `open-menu`                 | Reset held input and settle queued work. Suspend the gameplay scene, freeze its clock and remaining delays, then show a stand-alone menu. Submenu navigation preserves that suspension. Ordinary entry to a stand-alone scene alone does not pause time.                       |
| `resume-game` / `main-menu` | Resume restores the same suspended instance. Main menu ends the playthrough and opens its stand-alone destination.                                                                                                                                                             |
| `stop()`                    | Cancel startup, discard stale results, dispose saves, input, timers, lifecycle, views and subscriptions. Seal the bus after reporting stop. Repeated stops are safe. Restart creates a new session.                                                                            |

Publish `engine.starting`, `engine.started`, `engine.failed` and `engine.stopped` at their respective boundaries. Validate a replacement before retiring a working context. Notify scene observers synchronously with previous and current instances after the change commits. Prevent reentrant transitions. Attempt all cleanups and observers, then report errors without reversing a completed change.

### Dispatch and atomic changes

The message bus is first-in, first-out. A flush detaches one batch. Nested publications enter a later batch and nested flushes cannot recurse. The scheduler arranges delivery, while tests can explicitly flush. Scope queued work to its owning session and game. Capture scene, selection, target and turn identity where they matter. Revalidate at execution so a queued keypress cannot buy a different item or affect a replacement game.

```text
physical gesture → virtual input → captured slot or action request
  → validate ownership, actor, targets and live conditions
  → prepare candidate changes → check still current → commit → notify
  → refresh bindings, quest evaluation, schedules and autosave
```

An action request carries an ID, action name, optional payload, origin (direct, input, timer or world time) and optional actor attribution. Route through the current game's action service. For each `action.requested`, run a synchronous handler. Emit `action.applied` with result and snapshots, `action.rejected` with a reason, or `action.failed` with a logged exception or invalid result. Charge action time and turns only on success. Publish changed turn before changed world time when both advance.

Use a prepare/check/commit/notify protocol for changes spanning services, such as a quest consuming items while paying XP. Prepare against immutable snapshots, verify all participants are current, commit all writes and receipts, then notify. A stale proposal changes nothing. A listener failure after commit must never cause a second payment. Custom handler side effects have no general rollback facility.

### Three independent measures of time

- **Host time** — Use an injected monotonic clock and cancellable one-shot scheduler. Engine timers outlive game replacements. Game timers are owned by one playthrough and retain their remaining delay across explicit pause. A published wakeup cannot be retracted.
- **Turn count** — Start at zero. Explicit turn expenditure, a completed player step or a resolved combat round increments the counter. Ordinary accepted actions can be free. Steps and combat rounds do not rotate a separately configured actor roster.
- **World time** — Start at zero milliseconds. Default `action-driven` adds accepted costs. `elapsed` uses host delta times a positive rate and ignores action costs. `hybrid` adds both. Account each elapsed interval once, including late pulses. Exclude loading and explicit pause. The default rate is 1 and pulse interval is 1,000 ms.

The host API can configure a cyclic actor roster, ordered phases and a global or actor-specific policy per action. Begin at round 1, phase 1 of the first actor, revision 0. Check actor ID, registration generation, turn revision and allowed phases before invoking a handler. Completing the last phase ends an actor turn. Remove actors immediately, admit additions next round and support an idle roster with global work still running. Reusing an ID gets a fresh generation.

Support cancellable host delays and one-shot world actions at relative or absolute deadlines. On a time jump, enqueue due actions by deadline then registration order, behind already queued work. Keep the original deadline and observed time. Never rewind the world. In elapsed modes arm a wakeup for the nearest deadline. Recurring calendar entries specify `id`, `firstDay`, `at` (24-hour HH:MM), `everyDays` and `action`. Day 1 starts at the configured clock minute. Anchor each recurrence to its original schedule, process crossed dates in order and retain the next deadline through saves.

See [engine](../packages/game-runtime/src/engine.ts), [dispatch](../packages/game-runtime/src/actionProcessor.ts), [actor tests](../tests/actor-turns.test.ts) and [world scheduling tests](../tests/world-actions.test.ts).

## Scenes and player interaction

A scene has an ID, title or translation key, optional description, `type`, `screen` and ordered `components`. Use a CSS grid with positive dimensions, one-based row and column, and spans defaulting to 1. Reject out-of-bounds placements and duplicate component IDs. Permit empty scenes and intentional overlap. References to panels, views and text targets must identify compatible components in the same scene.

### Component inventory

The baseline has 26 component types. Model these as a discriminated union and map each type to a renderer, validation logic and authoring controls.

| Types                                                        | Behavior                                                                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `text`, `button`, `language-select`                          | Body or heading text, alignment, placeholders, labeled actions and language switching. A button without an action is disabled. |
| `graphic`, `background-image`, `character-view`              | Display artwork, decorative backgrounds, portraits and full-body appearances.                                                  |
| `form`, `character-sheet`, `character-progression`           | Edit typed fields, present character stats and show XP, level and gain details.                                                |
| `map-view`, `nearby`                                         | Display a tile viewport, control movement and interact with objects or conditional nearby entries and conversations.           |
| `inventory`, `item-details`, `equipment`, `crafting`, `shop` | Browse owners, inspect and compare items, equip, move, use, make and trade them.                                               |
| `action-bar`, `action-info`, `status-panel`                  | Contextual shortcuts, descriptions and disabled reasons, numeric values, bars and effects.                                     |
| `combat`, `quest-log`                                        | Plan rounds, examine results and loot, track quests and choose outcomes.                                                       |
| `message-history`, `story-reader`                            | Scroll through recent playthrough text and turn authored pages, showing facing pages when space permits.                       |
| `save-slots`, `save-status`, `save-point`                    | Choose a manual slot, show feedback and define eligible save locations.                                                        |

Allow at most one action bar, shop and combat view of each kind per game scene. Require game context for interactive gameplay panels and game bindings. A stand-alone overlay can be opened as a menu over gameplay. Its optional tabs list component IDs. Unassigned components appear on every tab. Each assigned component belongs to one tab. Close or the menu key resumes play.

### Rendering and input

- Size the surface to its containing viewport. Use `--ge-scene-unit-size: min(0.1cqw, 0.135cqh)`, with default body and heading sizes of 16 and 22 units. Scale controls and spacing in relative units. Expose stable `data-scene-id`, `data-component-id`, component classes and authored `cssClasses`.
- Scope the assigned game CSS to the viewport using native `@scope`. Support ordinary rules and media, supports and container queries. Keep editor chrome outside. Ignore imports and reject unsupported global rules. Only preview trusted stylesheets, as declarations can still reference external resources.
- Map physical `KeyboardEvent.code` values to virtual keys, then use the current context to translate those keys to inputs. Emit pressed, released or cancelled phases. Aggregate alternate keys, suppress repeats and release ownership on blur, reset or context change. Respect text editing, composition, browser shortcuts and native button activation. Keep gameplay input inside the game surface.
- Provide arrow-key movement and Escape menu toggle with configurable `scene-keys`. Support direct menu shortcuts. A confirmation dialog gets Escape first. One action-bar slot can own each context/input pair. The bar defaults to 3 rows by 5 columns, each dimension 1–64, with numbered slots starting at 1.
- Route pointer and keyboard activation through the same eligibility checks. A disabled action can claim a key without executing. Support navigation, rule requests, movement and interaction, inventory actions, item use, equipment, nearby actions, dialogue, quests, shopping and combat commands. Show explanations on focus or hover and support hiding inactive slots.

### Text and languages

A text binding names a source, nonempty path and optional fallback. Sources are `game.state`, `game.progression`, `game.leveling`, `game.combatStats` and `game.quests`. Read own data properties, string Map keys and numeric array indices. Accept finite numbers, booleans and strings, including zero, false and empty strings. Avoid getters, inherited properties and evaluation.

Resolve translation keys before replacing `{{alias}}` once as plain text. Without bindings, braces are literal. Report missing sources, missing or unreadable paths and unsupported leaves. Player views show the fallback or empty text. Preview shows `[unresolved: alias]` with a diagnostic. Subscribe to invalidations and update only changed output.

Catalogue files contain flat key-to-text maps. Match language tags case-insensitively, trying regional then base tags. Prefer an explicit language (`?language=nl` or the preview field), the saved per-game preference, then the game default. The default catalogue must contain all referenced keys. Missing translations fall back, while explicit empty strings remain empty where allowed. Validate translated placeholders and required labels. For built-in `runtime.*` controls use selected catalogue, default catalogue, then built-in English or Dutch text with English fallback. Single-brace substitutions in those messages are separate from scene bindings.

Changing language updates the current view and `lang` without resetting play, timers or selections. Retain captured text and state values. Preference storage is best effort. Editor interface language is independent and starts in English.

### Graphics and appearance

Use one catalogue with distinct IDs across images, parts and compositions. Verify actual source format and bounds. PNG, JPEG and WebP use encoded dimensions. SVG uses a positive viewBox and a static allowlist of shapes, groups, local references, gradients, masks and clips. Reject scripts, event handlers, styles, external references, animation and DTDs. Limit sources to 10 MiB, SVGs to 20,000 elements and 128 levels. Recolor only declared SVG paint slots such as `var(--fabric, #397c73)`. Render isolated images and release cached object URLs when unused.

A part groups pieces with source anchors, destination anchors, layers, transforms and color mappings. A composition defines bounds, ordered layers, anchors and slots with allowed parts and defaults. Switching a slot swaps all its pieces. Sort by layer then original slot and piece order. Use the transform `translate(destination) × rotate × scale × translate(-sourceAnchor)`. Compositions cannot contain compositions.

Resolve defaults, palette presets and explicit colors, with typed state bindings and static fallbacks for choices, visibility and colors. Named characters inherit presets with personal overrides, portrait crops and optional equipment-owner links. The same equipped item and dyes must appear in inventory, full-body and portrait views. Keep characters independent. When loads race, keep the last complete appearance until the newest one is ready, ignore late results and show an accessible placeholder on failure.

See [scene definitions](../packages/schemas/src/scene.ts), [shared game view](../packages/ui-components/src/gameView.ts) and [artwork contract](asset-workshop.md).

## Gameplay systems

### Rules, forms and state

A rule file has a `state` array of path/value declarations and an `actions` dictionary of ordered branches. Support strings, booleans, finite numbers and explicitly typed numbers that may start unset. One game can define a bounded activity log, a formatted clock and recurring schedules across multiple rule files. Enforce unique paths and action IDs across files.

For a request, choose the first branch whose `when` conditions all pass. An empty condition list always matches. Reject if none match. Allow an empty effect list. Conditions can compare state, inspect the scene, test carried versus owned items, quest stage/status/outcome, combat outcome, or match the payload's item or target.

Apply effects in order, reading provisional values from earlier writes. Support `set-state`, `adjust-state` (add, subtract, multiply, divide), `append-log`, quest start/completion, `move-item`, `collect-items`, `grant-loot`, `move-map-object`, `warn-patrol`, `leash-player`, `release-player`, `enter-scene` and `open-menu`. Reject division by zero, arithmetic on an unset field, nonfinite results, invalid health and writes to managed level fields. Preserve fractions and negative values where allowed.

Use at most one movement, inventory operation or scene transition per branch. Quest settlement cannot be combined with those operations. Validate a single menu destination. A successful branch can spend a player turn and add `worldTimeCostMs`. If a rule explicitly charges for a destination map view, add its entrance terrain cost. Record log time at completion.

A reusable choice defines a state path, labeled options, a default and a stable ID. A form is rows of columns of elements. Support choice, text with optional trimming, number, checkbox, portrait, full-body and graphic elements. Preview appearance from draft answers. On submit, validate typed answers and evaluate the linked action with those proposed values. Apply the answers, accepted effects and destination together. Use the form's continuation if the branch supplies no destination. Allow a stand-alone creation form to start play and an in-game form to edit the current character. Keep a failed form editable and support cancel/back navigation.

### Maps and exploration

Store a `square-grid` with width, height, terrain dictionary and row-major `tiles[y][x]`. Coordinates start at (0, 0) in the upper left. Terrain has a color or image tile, walkability, optional sight blocking and movement cost in milliseconds. Tilesets reference an image, tile dimensions, margin and spacing. Overlay layers contain nullable cells with independent visibility, order and collision options.

1. **Resolve the view.** Support fixed and player-following views, viewport dimensions, spawn and optional destination walking. Keep fixed positions by scene and component. A following view can switch maps through an entrance. Clamp the viewport to the map and center it on the player where possible.
2. **Find a route.** Allow cardinal steps only. Ground and visible colliding layers must be passable. Pay the largest terrain cost on entry, default zero. Check live blocking objects. For click-to-walk, search known tiles from the player with a priority queue ordered by total time, step count, then row-major tile index. Visit north, east, south, west. Keep predecessors, preview the route, distance and duration, and allow keyboard destination selection, confirmation and interruption.
3. **Complete a step.** Wait for the terrain delay. Recheck ownership and passability. Commit position, one turn and world cost before observers and entry actions. Cancelled or blocked steps cost nothing. Replan an obstructed walk when possible. A trigger stops the remaining route and queues its action. Spawn, explicit arrival and restore do not recursively fire entry triggers. Ordinary scene exit cancels unfinished movement. A pause preserves the current step delay and clears the rest of the walk.
4. **Update sight.** With a sight radius, test tile centers inside Manhattan distance. Opaque terrain, visible opaque layers and present opaque objects block rays beyond themselves. At an exact corner both side cells must block to stop sight. Keep explored indices `y × width + x` per map. Distinguish visible, previously seen and unexplored tiles. Recompute on movement and changes to blockers.
5. **Interact.** Objects have ID, tile, terrain, label, action, visibility, blocking and optional states. Use the first matching boolean override, inheriting omitted properties. A hidden object cannot obstruct, render or be targeted. Require cardinal adjacency, a stationary player and a current target. If several neighbors qualify, require an explicit choice. Pass the original object ID to the action.
6. **Move objects.** Share live positions across views. Patrol routes loop, reverse or depart one way with optional return delay. Advance on timers, player steps or a configured number of player turns. Resolve competing patrols in authored order. Support first-sighting actions, approach guards, warnings, retreat and redeployment. A leashed player follows behind the leader until release or disappearance. Preserve route direction, timers, partial turn counts and encounter flags.

### Inventory, economy and leveling

| Concept                 | Required behavior                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity                | Merge `owners`, `itemTypes`, `items` and loot tables across files. Each item instance has a stable ID, type, colors and exactly one placement. Follow containers to find the ultimate owner.                                                                                                                                            |
| Placement               | `carried` names an owner, `equipped` an owner and slot, `inside` a container instance. Reject cycles, unknown owners, incompatible or occupied slots and over-capacity moves. Capacity counts direct children. Moving a bag moves its contents.                                                                                         |
| Stacks                  | Group only stackable, unequipped, non-container items with equal type, placement and colors. Keep first-seen row order and individual IDs. Move a requested quantity in ID order, skipping reserved copies and checking capacity again before commit.                                                                                   |
| Selection and equipment | Share selection between inventory, inspection, details, comparisons and equipment. Support read-only panels. Auto-select only a unique slot. Equip can displace an existing item atomically. Derive bonuses from directly worn items, leave base stats intact and clamp health if the effective maximum falls.                          |
| Use                     | Resolve a library ability, allowed contexts, optional enable binding and consume/keep policy. Check ownership, availability and reservations. Outside combat clamp healing and reject ineffective use. In combat reserve an exact instance and protect its ancestors. Consume only on execution.                                        |
| Crafting                | Attach ingredient types and quantities to the output type. Count direct carried items only. Exclude equipped, nested, nonempty containers and reserved items. Consume all ingredients and create one uniquely identified output in one update. Persist the creation counter.                                                            |
| Trading                 | Link two distinct single-owner read-only inventories. Use literal or state-bound prices and player balance, plus finite or unlimited merchant funds. Recheck selection, stock and money. Transfer the actual item and balances together. Permit free trades and eligible nested goods. Reject equipped, reserved and filled containers. |
| Loot                    | Each positive integer weight covers a half-open ticket interval in declaration order. Use an unbiased draw from a 32-bit seed and per-source counter. Advance the counter only on commit. Generate unique items for the drawn quantity. Share tables between rules, quests and victories.                                               |
| Leveling                | Bind XP, level and stat paths to ordered thresholds. Process every level crossed by a grant, apply each gain once and store a receipt. Preserve starting stats for a higher initial level. Expose current level, progress, next threshold and cap. Protect XP from decreases and levels from direct writes. Level can gate moves.       |

### Dialogue, quests and history

Nearby entries have stable identities, visibility, descriptions and actions. Dialogue graphs have an entry node, ordered speaker lines, conditional choices, optional effects and next-node or terminal destinations. A choice can also navigate. Separate visibility from availability and keep hidden positions blank when paging by authored order. Capture actor, node, page, version and selected reply when queuing input. Reject stale replies. Resume unfinished conversations across matching identities. Restart finished exchanges on a new conversation.

Store node and choice references with captured scalar substitutions so later state changes cannot rewrite past dialogue values. Default transcript capacity is 100, configurable up to 1,000. A separate rolling message history keeps up to 200 narration, dialogue and choice entries, including repeats. Keep the authored activity log independent.

Quest states progress from `not-started` to `active`, then `ready` and `completed`. Evaluate ordered stage objectives from conditions and optional numeric binding targets. Advance intermediate stages at a queued evaluation boundary, including facts already true on acceptance. Compute final readiness from live conditions and hand-ins. Losing required items can remove readiness. Permit journal filtering, tracking, accepting, inspecting and turning in.

For settlement, combine shared and selected outcome costs and rewards. Reserve specifically named instances first, then allocate eligible type quantities by sorted ID without reuse. Nested contents count. Equipped items, filled containers and combat reservations are ineligible. Consume items or transfer them to a named recipient. Commit quest outcome, items, weighted loot, numeric rewards, XP, state, log and dialogue changes as one transaction. Outcome conditions can drive later story branches. Repeated turn-in must pay nothing.

See [rule operations](../packages/schemas/src/rules.ts), [route search](../packages/game-runtime/src/mapDistanceMap.ts), [inventory](../packages/game-runtime/src/inventory.ts), [quest settlement tests](../tests/quest-transactions.test.ts) and [dialogue tests](../tests/dialogue-quests.test.ts).

## Combat

### Definition and session

An encounter defines the player, ordered enemies, health bindings, action points (AP), legal moves, targets, round duration, seed, messages, optional mechanics, equipment, items, rewards and scenarios. Share health and other authored state by binding. Maintain a distinct session per encounter for round, plan, enemy cursors, guard, effects, cooldowns, phase, resources, log, random state, result and reward delivery.

Author reusable moves, statuses, passive abilities, enemy AI profiles and rulesets in combat libraries. Resolve references and role-to-actor bindings first. Compose ordered ruleset layers, diagnose collisions and require explicit replacement for conflicting entries. Apply sparse encounter overrides last. Record where effective definitions came from. Allow resetting overrides, copying a shared entry locally and detaching a composition to inline mechanics. Preserve the editable references when saving an inherited value.

### Planning and resolution

1. **Plan.** Choose a living target, queue an attack, guard, ability or approved item, and support previous/next target, undo, clear, escape and end turn. Display AP, costs, cooldowns, effects, enemy intent and reasons for disabled commands. Reserve AP, resources, cooldown uses and item instances. Never assume a later recovery will fund a queued move. Lock the relevant equipment while the encounter is unfinished, even across scenes.
2. **Prepare a round.** Validate the captured encounter and round, inventory reservations, equipment and health. Copy mutable state and seed into a candidate. Check existing outcomes and escape. Start mechanics once, then emit round-start. Visit the player first and surviving enemies in declaration order.
3. **Start each actor.** Clear that actor's old guard. Run turn-start triggers, then periodic damage and regeneration in that order. Stun can suppress the plan. Recompute the available AP budget and relevant modifiers using current effects.
4. **Choose and execute.** Use queued player actions. Enemies can use a rotation or ordered conditional AI with per-turn usage limits and rotation/wait fallback. Reevaluate AI against live conditions before each choice. Preview must consume no randomness. Check requirements, before-action triggers, target, restrictions, AP and resource costs at execution. Record skipped actions and reasons. Execute effects in order, pay valid costs, start cooldowns and emit lifecycle events. Stop when a terminal outcome occurs.
5. **Finish.** Run turn-end processing. Decrement statuses present at turn start, except those whose durations refreshed this turn. Expire exhausted statuses. Run round-end processing. A move used in round `r` with cooldown `c` next becomes available in `r + c + 1`.
6. **Commit.** Publish health, effects, costs, executed consumables, RNG state, log and result together with one progression turn and the encounter's round time. Clear the plan and prepare the next round if necessary. A failed candidate leaves the old plan and seed intact. Undo, clear and escape release unused reservations.

### Calculations and effects

- **Numbers** — Evaluate additive scaling as `base + sum(terms)` or percentage scaling as `base × (1 + sum(terms) / 100)`. Terms can read health, missing health, stats, round, resources or status strength and duration. Support raw or percentage measures where defined, two-decimal coefficients, bounds, floor, ceiling and nearest rounding. Use exact intermediate arithmetic and reject overflow or unavailable inputs. Apply scaling to costs and effect values as well as attacks.
- **Damage** — Scale the range endpoints, add attack and apply outgoing modifiers. For an inclusive integer roll, advance a nonzero unsigned 32-bit xorshift seed with left 13, unsigned right 17, left 5, XORing after each shift. Use `min + floor(seed / 2^32 × (max - min + 1))`. Subtract flat defense, then apply type immunity or the net vulnerability minus resistance percentage, flooring at the percentage step. Default type is physical. Spend guard, intercept the remaining amount, then clamp HP loss. Periodic damage bypasses flat defense and guard. Immunity preserves guard.
- **Worked hit** — A roll of 22 against defense 2, resistance 25%, guard 4 and a shield with 3 points leaves 20 after defense, 15 after resistance, 11 after guard and 8 damage after the shield. With only 5 HP left the actual loss is 5. A reaction based on HP lost uses 5.
- **Effects** — Support damage, healing, guard, resource changes and status application/removal. Combine damage over time, regeneration, stat changes, stun, AP and cost modifiers, immunities and category restrictions. One entry per status shares a capped stack count, duration and intensity. Reapplication can refresh or preserve duration and replace, maximize or add intensity. Equipment can grant defenses, moves, resource modifiers and passives.
- **Mechanics** — Clamp named resources to their ranges. Trigger on encounter, round, turn, action, resource, phase, status and effect events. Match actor, target, move, delivery, damage type, event values and live conditions. Permit phase transitions and explicit victory or defeat. Evaluate encounter and passive triggers together by descending priority with stable ties. Track once-only use, turn limits, encounter charges and cooldowns per granting source. Reserve use before nested reactions. Bound trigger processing to 1,000 operations and discard a runaway candidate.
- **Interception and reaction** — Before HP changes, allow amount adjustment, shield absorption, redirection to another living actor and lethal prevention. Apply recipient defenses to redirected damage without repeating outgoing bonuses or chaining redirects. Adjust healing before capping at missing HP. After resolution, retain immutable facts including requested, prevented, redirected, actual and overheal amounts. Distinguish zero-result events from positive damage or healing. Queue reactions in order and require explicit opt-in for reaction chains.
- **Outcome** — Zero player health takes defeat precedence. Normally all enemies at zero yields victory. Trigger-only victory can leave enemies alive. Escape and defeat pay nothing. A resolved victory prepares grouped numeric awards, XP and finite drops with randomness independent of attack rolls. Commit once, retry failed delivery without partial payment, allow taking one or all remaining items and retain unclaimed loot after Continue.

See [round resolution](../packages/game-runtime/src/combatResolution.ts), [mechanics](../packages/game-runtime/src/combatMechanics.ts), [damage interception tests](../tests/combat-interception.test.ts) and [encounter walkthroughs](../sample-games/combat-mechanics/README.md).

## Player saves

### Player operations

Offer five independent manual slots (`1`–`5`, initially `1`), optional names up to 80 characters and a separate `autosave`. Save controls are authored scene components. Provide save, load, load autosave, delete, export and import. New game keeps manual slots. Export downloads the selected stored snapshot as `.save.json`. Import validates up to 5 MiB of UTF-8 JSON and writes only the selected slot. Loading is a separate operation.

Confirm replacement of an active playthrough, deletion and import over an occupied slot in a game dialog with Cancel focused. Cancel on Escape, changed scene or slot, or disposal. Allow removal of corrupt saves. Empty slots disable load, delete and export. Surface storage and quota failures while preserving the previous snapshot. Keep manual and automatic feedback separate.

Manual policy is `anywhere` (default), `save-points` or `disabled`. Automatic policy is `automatic` (default), `save-points` or `disabled`. Enforce at the service, including when a menu is open. A save point covers its gameplay scene or an interactive map location within a Manhattan radius. It can save directly or open a menu. Manual restrictions do not block import, export, delete or load.

Coalesce automatic checkpoints about 500 ms after changes with a 30-second fallback. At eligible save points request a deferred checkpoint immediately in save-point mode. Defer while moving and suppress background saves during pause. Cancel outstanding work when a game is replaced or stopped. Settle pending messages before capture. Reject manual saves mid-step during play. A paused save uses the suspended gameplay scene and last completed tile. Live resume can continue the unfinished step.

### Snapshot contract

| Fields in save version 1                                                                                   | Required information                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `save-version`, `slotName`, `gameId`, `gameVersion`, `contentVersion`, `scene`, `language`, `inputContext` | Format, identity and resumption context.                                                                                                                    |
| `state`, `log`, `messageHistory`                                                                           | Path/value scalars, activity entries and bounded narration, dialogue and choice history.                                                                    |
| `inventory`, `craftingSequence`, `loot`, `inventorySelection`                                              | Instance placements and dyes, generated identities, seed and draw counts, panel selections.                                                                 |
| `progression`, `worldActions`, `worldSchedules`                                                            | Turn and world time, registration sequence, pending and queued one-shots with JSON payloads, deadlines and order, recurring deadlines.                      |
| `combat`, `rewards`, `leveling`                                                                            | Plans, targets, enemy decisions, seed, mechanics, activation history, statuses, cooldowns, logs, outcomes, delivery and collection records and level gains. |
| `quests`, `dialogue`, `activeDialogue`, `nearby`                                                           | Quest stage, outcome and tracking, conversation progress, transcript values and selections.                                                                 |
| `mapPositions`, `exploredTiles`, `mapObjectPositions`, `playerLocation`, `playerLeash`                     | Visited views, discovery, live object and patrol state, following position and leader.                                                                      |

Before replacing a game, check format, game ID, game version and `gameplay-v1:` content fingerprint. Parse a strict snapshot and validate a fresh candidate against the actual game, including inventory topology, effective health, receipts, pending actions and destinations. Rebuild services, reservations, locks and subscriptions. Reject corrupt or incompatible candidates without disturbing live progress. Never replay a payout, draw or level grant on restoration. Fall back to the current or default language if a saved language disappeared.

**Save compatibility and editor revisions serve different purposes.** Compute the save fingerprint over the ordered, schema-aware gameplay projection, including resolved combat, input and the asset catalogue. Exclude translation catalogues, designated presentation fields, CSS, decorative background components and scenario definitions. Preserve dictionary IDs even if named `label` or `messages`. A CSS edit preserves a save while changing the editor revision. Changing a move's damage range invalidates the save even with the same game version. The fingerprint detects compatibility and provides no authenticity guarantee.

Inject a store with read, write and optional remove. Browser local storage keys use origin, game-location namespace, game ID and slot. The preview uses a project-specific storage identity. Built-in persistence covers the default authored runtime, including games without rules. Custom lifecycle, rules or transaction factories must supply their own persistence. There is no cloud synchronization or general save migration.

See [snapshot schema](../packages/schemas/src/save.ts), [gameplay projection](../packages/schemas/src/saveCompatibility.ts), [fingerprint](../packages/game-runtime/src/saveCompatibility.ts) and [restore tests](../tests/save-game.test.ts).

## Visual editor

### Workbench and drafts

Begin with project discovery and an explorer. After opening, collapse the folder controls and show a searchable, expandable tree, an editing pane with section navigation and an optional playable preview. Support Edit, Split and Preview layouts, resizable panes, compact navigation and persisted layout preferences. Switching English/Dutch interface language preserves drafts and running play.

Register each section with its tree entries, selection matching, activation, refresh, draft detection, recovery, shortcuts, optional local history and disposal. Allow a primary editor plus supporting controls and a fallback view. Keep the project controller independent of DOM widgets. Inject the HTTP client, preview and download services.

1. Inspect the selected project, store its revision and diagnostics, and populate forms from the view. Keep per-section draft fields separate from the last saved view.
2. Validate and save the active form with its expected revision. Ctrl/Cmd+S follows the focused form or the single visible dirty form. Apply the returned view, preserve unrelated drafts and reconcile selection. On conflict retain the draft and support **Reload latest (keep entries)** for deliberate review.
3. Checkpoint unsaved work locally by project and browser tab during edits and on page hide. Warn on leaving. Let the user restore or discard a recovery copy. Retain the original revision, require reselecting upload files and rebuild local map history. A storage failure must leave manual editing available.
4. Use Ctrl/Cmd+Z and redo shortcuts outside editable fields. Prefer unsaved map history when applicable. Require clean drafts before shared saved-history replay. Confirm before abandoning work or performing destructive actions. Preserve the active project and drafts on cancellation or failure.
5. Play and export read saved files. Warn before starting with dirty forms. When the editor accepts a changed saved revision, restart an active preview without a second prompt. Cancel stale startup requests and detach old listeners. Provide a scene picker, language override and diagnostic placeholders. Preview an overlay against a gameplay scene so close/resume works.

### Editing surface

| Area            | Author controls and constraints                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Game and scenes | Metadata, translation keys, saving, startup and menu, type, grid and overlay tabs. Create, duplicate, rename, delete and redirect incoming references. Rewrite manifest, filenames, navigation, conditions, stories and combat destinations on ID rename. Reject case-only renames and occupied targets. Retarget direct self-navigation on duplication and share external definitions. Protect the last scene from deletion. |
| Components      | Add, inspect, place, resize, reorder, duplicate, copy, paste and remove. Retain raw extensions in the project clipboard. Copy a saved snapshot, suggest a unique ID and fitting placement, then revalidate local dependencies, singleton limits and scene type on paste. Reordering changes render order, leaving coordinates intact.                                                                                         |
| Gameplay        | Edit typed state, branches, clock, schedules and trigger links, inputs, action bars, text bindings with initial-value previews, nearby actions, status rows, choices, form layouts and character profiles. Link saved definitions through ID pickers.                                                                                                                                                                         |
| Maps            | Provide keyboard-accessible Paint, Terrain, Objects and Settings pages. Allow resize, terrain and tile-sheet editing, layers, brush and erase, rectangular copy/cut/paste, object states and patrols, entry triggers and sight preview. Retain tool, camera and draft across pages. Support 50–400% zoom, pan, minimap and reset. Defer cut until a valid paste. Undo a gesture as one local edit.                            |
| Artwork         | Import and replace images, author color slots and palettes, group pieces into parts, edit anchors, layers and slots, preview attachments and appearance bindings. Save related definitions together. Include a separate temporary asset lab at `/asset-lab.html` during development.                                                                                                                                          |
| Items and story | Edit inventory files, owners, slots, instances, types, descriptions, properties, images, dyes, recipes, loot, use and equipment effects. Link shops, dialogue graphs, quest stages, hand-ins, outcomes and rewards.                                                                                                                                                                                                           |
| Encounters      | Edit combat files and libraries, roles, AI, ruleset order, inheritance, overrides, requirements, abilities, statuses, triggers, resources, phases, equipment, passives, rewards, wording, leveling and saved simulations. Explain the origin of inherited settings.                                                                                                                                                           |
| Presentation    | Create and assign CSS, edit existing files or detach styling. Manage languages, fallback, catalogues, keys and translations. Save language configuration and catalogues together.                                                                                                                                                                                                                                             |

Protect referenced definitions from removal. Preserve untouched metadata by stable ID while clearing explicitly removed settings and obsolete fields when a variant changes. For concrete control layouts and authoring sequences see [editor authoring](editor-authoring.md).

### Reproducible scenarios

Use the real runtime behind isolated test controls. Run a draft independently or replay all saved scenarios for the selected scene or encounter. Show pass, failure or setup error with the step, expected value and observation. Scenario edits must preserve unrelated definitions and save compatibility.

- **Exploration** — Start a fresh playthrough at spawn or a specified map tile. Drive an injected clock. Step, walk to a destination, interact, activate a slot or advance time. Check positions, visibility, route cost and length, state and applied action counts. Report the actual last tile when a gate interrupts a walk.
- **Combat** — Initialize the seed, round, actor health, resources, effects, loadout and simulated items. Step through repeated plans, support fail/skip for unavailable moves, and inspect decision traces, costs and round frames. Provide a copyable JSON report. Check step or final outcome, phase, health, guard, resources, status strength, rounds, triggers, passive use, interception, damage/healing totals, action choices, cooldowns and item consumption. Derive assertions from authoritative state and observations even if debug history is truncated.

## Authoring service

### Workspace and project lifecycle

Confine the file service to a configured directory. Use forward-slash relative paths with `""` identifying a workspace-root game. Reject absolute paths, traversal, links, special files and access to private management metadata. Keep nested games separate. Check the addressed Host against local names, IP literals or the configured host. If Origin is present require a local, configured or addressed host. The server is designed for local development.

| Operation          | File and identity behavior                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover and open  | List projects recursively, skipping private and dependency directories. Include recognizable folders missing their manifest for recovery. Inspection never creates a folder.                                                                                                                                                                                                                                                                      |
| Create             | Reserve a new portable top-level folder of 1–64 ID characters. Use its name as game ID. Empty creates a manifest with no scenes. Starter adds start, adventure, game menu, save, load and settings scenes with `theme.css`.                                                                                                                                                                                                                       |
| Duplicate          | Copy saved project files, including unused regular files, into an unused folder. Use a new ID, a literal title with the old title key cleared, independent save identity and empty history.                                                                                                                                                                                                                                                       |
| Rename             | Allow a title change, same-parent folder change or both. Preserve game ID and preview saves. A folder-only change preserves manifest bytes.                                                                                                                                                                                                                                                                                                       |
| Delete and restore | Require confirmation. Move the entire folder into `.ancadeba-trash` and list recoverable entries with revisions. Restore to an unused path with an existing parent. Keep preview identity across moves in `.ancadeba-projects.json`. A reused folder gets independent saves. Prevent moving/deleting the workspace root or a folder containing nested games.                                                                                      |
| Repair             | Show original text or a missing marker for each eligible file and structured diagnostics. Generate a reviewable manifest draft from surviving filenames when missing. A draft cannot recover original metadata or intended startup order. Check in memory, then save one revision-checked text file. Require syntactically valid JSON but allow remaining semantic errors. Recheck after further edits. Repair broken image sources individually. |

### HTTP surface

Use JSON unless specified. The table gives paths relative to `/api/editor/`, except for entries starting with `/`. Responses to editor operations use `Cache-Control: no-store`.

| Method and route                                                      | Contract                                                                                                                                                  |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`, `GET /api/workspace?path=…`                            | Return `{"status":"ok"}` or a directory listing.                                                                                                          |
| `GET /api/files?path=…`, `PUT /api/files?path=…`                      | Read or write file bytes. Return 201 on creation, 204 on replacement. Raw writes bypass project command validation and history.                           |
| `GET capabilities`                                                    | API version, command request JSON Schema, examples and live feature flags. Repository operations depend on backend support.                               |
| `GET projects`, `POST projects`                                       | Discover games or create with `path`, `title`, optional `description` and `template`.                                                                     |
| `GET project?path=…`, `GET scene?path=…&id=…`                         | Return inspected project or scene with revision and diagnostics. A damaged project can have a null game and repair files.                                 |
| `POST commands`                                                       | One command, project path and expected revision. Return updated view, `changedFiles` and `summary`.                                                       |
| `POST components/copy`                                                | Path, expected revision, scene ID and component ID return the saved component snapshot and revision.                                                      |
| `POST history`                                                        | Path, expected revision and `direction` of `undo` or `redo`. Return the updated view.                                                                     |
| `POST repair/check`, `POST repair`                                    | Path, expected revision, file and text. Check returns revision and diagnostics. Save returns the updated view. Limit repair text to 4 × 1024² characters. |
| `POST assets/import`                                                  | Multipart `metadata` containing path, expected revision, ID and format, plus `file` bytes. Create a unique source before publishing references.           |
| `POST projects/duplicate`, `POST projects/rename`                     | Path and expected revision with destination/title or the new title and/or folder name.                                                                    |
| `POST projects/delete`, `GET projects/trash`, `POST projects/restore` | Delete with `confirm: true` and expected revision, list trash, restore with trash ID, expected revision and optional destination.                         |
| `POST projects/export`, `POST projects/import?destination=…`          | Editable source ZIP from an inspected revision, or raw `application/zip` upload.                                                                          |
| `POST /api/exports`                                                   | Build and stream a playable ZIP from saved files. The body contains only `path`. One export at a time.                                                    |

For the counting game, read `GET /api/editor/project?path=counter`. Substitute its opaque revision in this `POST /api/editor/commands` body.

```json
{
  "path": "counter",
  "expectedRevision": "<revision from inspection>",
  "command": { "type": "scene.updateLayout", "sceneId": "hall", "rows": 3, "columns": 1 }
}
```

The result should list `scenes/hall.json` and return a new revision. Repeat with the old revision and expect HTTP 409. Undo with the new revision should restore the original two rows and exact bytes.

### Command inventory

The baseline exposes 64 command variants. Combine each prefix with a suffix in its row. The [command schemas and examples](../packages/editor-core/src/commands.ts) define the payloads. Keep examples and schema discovery synchronized with dispatch.

| Prefix       | Suffixes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `game.`      | `updateMetadata`, `setInitialScene`, `updateInput`, `updateRules`, `updateLocalization`, `upsertStylesheet`, `assignStylesheet`, `upsertInventory`, `upsertMap`, `removeMap`, `upsertChoice`, `removeChoice`, `upsertForm`, `removeForm`, `upsertDialogue`, `removeDialogue`, `upsertQuest`, `removeQuest`, `upsertCombat`, `removeCombat`, `upsertCombatLibrary`, `removeCombatLibrary`, `upsertLeveling`, `removeLeveling`                                                                                         |
| `scene.`     | `create`, `rename`, `duplicate`, `remove`, `updateMetadata`, `updateLayout`, `upsertComponent`, `removeComponent`, `duplicateComponent`, `moveComponent`, `pasteComponent`, `upsertRuleButton`, `setActionBar`, `upsertNearby`, `upsertStatusPanel`, `removeStatusPanel`, `upsertGraphic`, `removeGraphic`, `setInventoryDetails`, `upsertItemView`, `removeItemView`, `upsertShop`, `removeShop`, `setCombat`, `upsertLevelingView`, `removeLevelingView`, `upsertExplorationScenario`, `removeExplorationScenario` |
| `inventory.` | `setEquipmentSlots`, `setItemActions`, `setItemPresentation`, `setRuleInspection`                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `assets.`    | `upsertImage`, `upsertPart`, `upsertComposition`, `updateDefinitions`, `remove`                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `combat.`    | `copySharedEntry`, `upsertSimulationScenario`, `removeSimulationScenario`                                                                                                                                                                                                                                                                                                                                                                                                                                            |

### Revision, publication and failure rules

1. **Inspect.** Compute an opaque SHA-256 revision from an ordered list of paths and exact source bytes or missing markers. Cover the manifest, referenced definitions and catalogues, discovered project stylesheets and registered image digests. Include the recovery candidate list for a missing manifest. Formatting alone can change the revision.
2. **Serialize.** Queue operations within one server, including raw file reads/writes. Reread and compare `expectedRevision` inside the queue. Reject stale work before modifying files.
3. **Propose.** Apply one pure command to source documents, validate the resulting project and encode every changed document before publishing any. Block normal edits to invalid projects, with dedicated recovery paths. Preserve unrelated extensions. Refuse collisions even with unlisted files.
4. **Publish.** Use temporary files and atomic replacement for existing documents. Create new referenced files exclusively before updating references. Prefer hard-link publication with exclusive copy fallback. Publish the manifest last on creation. Remove references before deleting obsolete files. On failure check what actually landed and roll back only unchanged files owned by this operation. Retain uncertain or externally changed files for inspection.
5. **Record.** Reread, return the new view and save exact before/after bytes or absence as one labeled history step. No step for failed or unchanged commands. A new edit clears redo. Share history by canonical project folder across clients of this server. Keep at most 50 steps per project and 64 MiB total. Restart clears history. Outside revision changes invalidate it. Verify every affected file before replay, including currently unreferenced paths.

Diagnostics contain `code`, relative `file`, property `path` as string/index segments, and `message`. Structured editor errors include `error`, `code`, `diagnostics` and `outcome`. For `not_applied` correct the request or reload. For `unknown` inspect the actual files before retrying. Map invalid requests to 400, forbidden access to 403, missing resources to 404, conflicts to 409, size limits to 413, wrong media types to 415, invalid projects to 422, internal failures to 500 and unavailable services to 503. Default write limit is 10 MiB including multipart overhead.

The queue protects clients of one process. External programs can race after inspection. Multi-file publication has guarded recovery, no cross-process lock or crash journal. A crash can leave an orphan. Replacing an image retains its old source. Include these cases in recovery testing.

See [protocol](../packages/editor-core/src/protocol.ts), [routes](../apps/editor-server/src/server.ts), [repository](../apps/editor-server/src/editorProjectRepository.ts) and [persistence](../apps/editor-server/src/projectPersistence.ts).

## MCP adapter

Expose the editor API through stdio and stateful Streamable HTTP. Keep diagnostics on stderr. Connect only to a loopback HTTP editor origin. Both transports use the same tools, validate request and response data, and share the server's command, revision, archive and history behavior. The adapter has no independent filesystem writer.

### Session protocol

1. Start with no project (`null`) unless `--game` was supplied. An empty string explicitly selects the workspace root. Discovery, creation, imports, trash operations and capability/schema queries can run without selection. Otherwise return `project_not_selected` before contacting the editor.
2. Discover projects, choose an exact path and inspect it before committing a switch. Invalid projects may be inspected for diagnostics. Serialize switches per connection. A failed switch leaves the old selection. Each call captures its project before awaiting I/O, even if a switch is in progress.
3. Intersect installed command support with the connected server's capabilities. Supply schema and example for a single command on demand. Check live feature flags for optional operations. Tool discovery works offline. Operations requiring the editor report when it is unavailable.
4. Send the inspected revision for each guarded mutation. Use the returned revision for the next. Report diagnostics, affected paths and write outcome. Avoid automatic mutation retries after cancellation, timeout or unknown results.
5. Creating, duplicating, importing or restoring leaves selection unchanged. Renaming updates the active path. Deleting closes the binding until an explicit switch. Independent connections keep separate selections.

### Tool inventory

Prefix each name with `ancadeba_`. These 25 tools cover the baseline.

| Group    | Tool suffixes                                                                                                                          |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Discover | `get_capabilities`, `get_command_schema`, `list_projects`, `switch_project`                                                            |
| Manage   | `create_project`, `duplicate_project`, `rename_project`, `delete_project`, `list_deleted_projects`, `restore_project`                  |
| Inspect  | `inspect_game`, `inspect_scene`, `inspect_assets`                                                                                      |
| Edit     | `apply_command`, `edit_assets`, `upload_asset`, `update_game_metadata`, `create_scene`, `update_scene_metadata`, `update_scene_layout` |
| History  | `undo`, `redo`                                                                                                                         |
| Transfer | `export_game`, `export_project`, `import_project`                                                                                      |

For HTTP bind to `127.0.0.1`, default port 3101, at `/mcp`. Validate Host and exact allowed browser origins, handle CORS preflight, initialize a session and carry `MCP-Session-Id` on subsequent calls. Support `DELETE /mcp`, 32 simultaneous sessions and 30-minute idle expiry. On shutdown cancel pending calls and close adapter sessions while leaving the editor server running.

Default ordinary timeout is 10 seconds, configurable up to 60. Export defaults to 120 seconds, maximum 300. Accept canonical base64 for uploads. Image framing must fit the server's 10 MiB multipart request. Limit MCP ZIP transfers to 6 MiB and check both declared and streamed length. Export returns metadata and an embedded binary ZIP resource. See [MCP setup, arguments and results](editor-mcp.md).

## Distribution

### Three portable formats

| Artifact         | Producer and consumer                       | Contents and limits                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Player save      | In-game export and import                   | One compatible stored slot, `.save.json`, 5 MiB.                                                                                                                                                                                    |
| Editable project | Editor project ZIP, MCP project transfer    | Manifest, JSON definitions, CSS, catalogues, images and other project files. Preserve game ID, title and bytes. ZIP32, stored or deflated, up to 128 MiB compressed and unpacked and 10,000 entries including implicit directories. |
| Playable game    | CLI output directory or editor/MCP game ZIP | Compiled browser player, relative config and a copy of the saved game. Host on static HTTP(S), including beneath a subpath.                                                                                                         |

For editable import accept `game.json` at the root or inside one wrapping folder. Validate before reserving an unused destination and again before publication. Reject traversal, device names, duplicates, case and path conflicts, links, private paths, encrypted or ZIP64 entries, invalid checksums and nested games. Skip operating system clutter. Publish the manifest last. Imports have independent preview saves and clean history.

For copying and export, exclude nested projects, version-control and dependency directories, private editor state, credentials, environment and temporary files. Preserve eligible unused regular files. Duplication is limited to 128 MiB and 10,000 files/directories. Require references to match file capitalization for portable source transfer.

Run `pnpm export:game sample-games/basic` or specify `--out` with a new destination. Validate saved game content and registered image sources. Build the player with relative links in a temporary directory, copy game bytes and publish only on success. Reject a destination that exists or overlaps the source. Keep app configuration unchanged. Stream server builds from temporary storage and clean up on success or failure.

```text
dist/games/basic/
  index.html
  config.json          {"gameUrl":"./game/"}
  assets/              compiled JavaScript and CSS
  game/
    game.json
    scenes/
    ...                remaining game-relative files
```

The published site requires a browser and an HTTP(S) host. Opening it via `file://` is unsupported. The editor, Node, development asset lab and MCP adapter are unnecessary at play time. See [exporter](../tooling/game-export.ts) and [relocation tests](../tests/game-export.test.ts).

### Development setup

The reference implementation uses a pnpm workspace, ESM, TypeScript 7.0.2, Vite+ 1.5.1, Zod 4, vanilla browser DOM/CSS and Node HTTP. Use Node 24.11+ within 24.x or Node 26+, and pnpm 12.23.0. Build shared packages in dependency order and expose compiled ESM and declarations. Keep tests and fixtures under `tests/` with Vite+ test APIs.

Copy each app's `config.example.json` to `config.json` for local development. Validate startup settings and resolve local filesystem paths relative to their config files. Environment overrides take precedence. `pnpm dev` runs the apps and watchers, `pnpm dev:mcp` adds HTTP MCP.

| App           | Local defaults       | Configuration                                                                                                                                                                                                    |
| ------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Player        | Port 5173            | `gameUrl` selects a web directory. Development `gameMounts` maps URL prefixes to local directories, longest match first. Encode filenames and exclude private files and links. `ENGINE_PORT` overrides the port. |
| Editor UI     | Port 5174            | Proxy `/health` and `/api` to `editorServerUrl`. Overrides are `EDITOR_UI_PORT` and `EDITOR_SERVER_URL`.                                                                                                         |
| Editor server | `127.0.0.1:3000`     | `workFolder` must exist. Overrides are `EDITOR_WORK_FOLDER`, `HOST` and `PORT`.                                                                                                                                  |
| MCP           | `127.0.0.1:3101/mcp` | Set `--editor-server-url` and optional `--game`, `--timeout-ms`, `--port` and repeatable `--allowed-origin` as applicable.                                                                                       |

For isolated agent runs reserve the normal ports for the user. Use free alternatives such as 5273, 5274 and 3100. Set `EDITOR_WORK_FOLDER` to the checkout's absolute `.agent-games/` path and point `EDITOR_SERVER_URL` at the isolated server. Scope overrides to those processes.

## Build sequence

Use each row as a testable milestone. The sequence starts with an author-to-player round trip to catch differences between authored files, simulation and presentation early.

| Stage                            | Implement                                                                                            | Exit check                                                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1. Content and runtime           | Resource reader, manifest, scenes, rules, loader, lifecycle, queue, clock, binding and grid renderer | The three-file counting game behaves exactly as specified. Starting and stopping twice leaves one working button handler. |
| 2. Authoring loop                | Source model, validation, inspection, revision-checked command, project browser and preview          | Resize the counting game, reject a stale second write, undo exactly and reload the preview.                               |
| 3. Player continuity             | Navigation, input, menus, localization, storage and save validation                                  | Pause and resume. Verify language switching, manual slots, import and rollback on invalid load.                           |
| 4. World and character           | Time policies, maps, graphics, inventory, forms, equipment and economy                               | Pause mid-step. Run the route, wardrobe and crafting checks. Restore generated items, appearance and explored tiles.      |
| 5. Story and encounters          | Dialogue, quests, progression, combat, libraries, rewards and scenarios                              | Replay the saved journeys and encounters. Check failure paths, one-time payments and deterministic continuation.          |
| 6. Authoring depth               | All component and data editors, draft recovery, history, repair, project management and transfer     | Recover a broken project, restore a deleted one and transfer source to an empty workspace.                                |
| 7. External tools and publishing | Both MCP transports, command discovery, packaging and static hosting                                 | Edit through two clients, export, then run the relocated site with the editor server absent.                              |

## Acceptance checks

Behavioral parity requires the following end-to-end checks plus the failure cases below. Sample games are executable specifications. Keep their source alongside this guide when archiving a baseline. If the file format changes during a rebuild, update the samples directly and preserve the observable outcomes.

### Six sample games

The six games contain 58 scenes. A complete automated replay of this baseline runs **62 saved scenarios**. Square Map supplies 2 exploration scenarios and Combat Mechanics supplies 60 combat scenarios. Load each project's current definitions, start each scenario from its own setup, and require every result to be `passed`. The manual checks below also exercise behaviors outside the scenario runners.

| Project                                                        | Exercise                                                                                                                                                    | Expected result                                                                                                                                                                              |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Localized](../sample-games/localized/game.json)               | Load with English and Dutch preferences, then activate the welcome button.                                                                                  | Heading and button follow the chosen catalogue. The button safely targets the same scene.                                                                                                    |
| [Basic](../sample-games/basic/game.json)                       | Start in the museum, talk to the curator, choose a survey outcome, inspect items, unlock harbour travel, visit the shop and training, then save and reload. | Linked rules and inventory files work together. The chosen reward is paid once. Language switching, message history and portable save controls work in the menus.                            |
| [Graphics](../sample-games/graphics/game.json)                 | Swap parts and palettes, equip a dyed cloak and change markings on one character. Visit the ranger post.                                                    | Rear fabric and front clasp render in the intended order. Portrait, equipment and item art agree. The second character retains its own appearance.                                           |
| [Market Value](../sample-games/market-value/game.json)         | Create a castaway, change appearance, collect driftwood and rope, craft a fishing rod and reload.                                                           | Preview reflects choices. One of each ingredient becomes one rod. On easy difficulty one pickup can collect both ingredients.                                                                |
| [Square Map](../sample-games/square-map/README.md)             | From (9, 4) choose (8, 2). Walk, move east once and interact twice. Return through (0, 4). Run both saved exploration scenarios.                            | Preview shows 3 steps and 450 ms. Arrive in the village at (1, 4). Collect 25 coins and one parcel, then nothing on repeat. Return to (8, 3). The caravan discovery fires once.              |
| [Combat Mechanics](../sample-games/combat-mechanics/README.md) | Compare Reef and Deep water, then channel 25 energy per move against the three-seal guardian. Run saved encounter scenarios.                                | Shared rules produce the encounters' distinct initial stamina and pressure. Three fills of 100 change phases and trigger victory with the guardian still alive. The reward is credited once. |

For additional cross-system checks in Square Map, put three of four berries into the basket, verify the fourth stays loose, save and reload, then hand in three berries. Rest six hours eight times from Day 1 at 06:00. The market should open at Day 3 at 06:00 and close at noon. Verify that the field book opens with J, has journal and story tabs, and returns to the same gameplay scene.

### Failure and recovery checks

| Test                                                                                          | Pass condition                                                                                      | Reference                                                                                                             |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Stop during load, replace a game with messages pending, throw from a scene observer           | No late mount or stale gameplay event. Cleanup completes and committed transitions survive.         | [Lifecycle](../tests/engine-lifecycle.test.ts), [dispatch](../tests/engine-dispatch.test.ts)                          |
| Hold a key, change focus or input context and release it                                      | No repeat activation or retargeted action. Editable controls retain native behavior.                | [Keyboard](../tests/keyboard-input.test.ts)                                                                           |
| Save before a loot draw, load twice, then save after claiming it                              | Same draw before the claim. No second grant after it.                                               | [Loot](../tests/loot-tables.test.ts), [saves](../tests/save-game.test.ts)                                             |
| Attempt a containment cycle, unaffordable purchase or stale hand-in                           | Item locations, currency, quest state and rewards stay consistent.                                  | [Inventory](../tests/inventory.test.ts), [shop](../tests/shop.test.ts), [quests](../tests/quest-transactions.test.ts) |
| Interrupt a timed step, cross a gate and change a sight blocker                               | No duplicate entry, charge or lost discovery.                                                       | [Movement](../tests/map-movement.test.ts), [sight](../tests/map-sight.test.ts)                                        |
| Cause combat overflow or an infinite reaction chain                                           | No partial mutations to health, reservations, charges, seed or combat history.                      | [Reactions](../tests/combat-reactions.test.ts), [trigger limits](../tests/combat-trigger-limits.test.ts)              |
| Edit CSS, change gameplay, import corrupt JSON, exhaust storage                               | Cosmetic changes preserve saves. Incompatible, malformed and failed writes preserve valid progress. | [Compatibility](../tests/save-compatibility.test.ts), [persistence](../tests/save-game.test.ts)                       |
| Edit the same revision twice, alter a file externally, then attempt undo                      | One writer succeeds. The stale edit and unsafe history replay are rejected.                         | [Project API](../tests/editor-project-api.test.ts), [history](../tests/editor-history.test.ts)                        |
| Lose a draft, remove a manifest or corrupt a referenced file in a disposable project          | Draft restoration performs no automatic write. Repair can restore exact bytes through undo.         | [Drafts](../tests/editor-draft-recovery.test.ts), [repair](../tests/project-repair.test.ts)                           |
| Import a hostile or oversized archive, reuse a destination, switch MCP project during an edit | No unsafe extraction or overwrite. An in-flight edit remains bound to its original project.         | [Transfer](../tests/project-transfer.test.ts), [MCP](../tests/editor-mcp-switching.test.ts)                           |

For the reference checkout, run `pnpm lint`, `pnpm test` and `pnpm build`. Run `pnpm typecheck` when tests or TypeScript configuration change. Verify deployed output beneath a nested HTTP path and repeat representative interactions in both preview and exported play. Preserve the [sample guide](../sample-games/README.md), [schemas](../packages/schemas/src/), [command contract](../packages/editor-core/src/commands.ts) and [test suite](../tests/) with the baseline for exact field definitions and edge cases.
