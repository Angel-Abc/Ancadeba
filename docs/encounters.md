# Authoring encounters in Ancadeba

Create, edit and share encounter templates in the visual editor. The same rules support authoring, validation, simulation and replay over stdio and Streamable HTTP.

- [Coordinated changes](#preview-and-undo-coordinated-changes) · [A6.2 story #1170](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1170)
- [Visual encounter templates](#visual-encounter-templates) · [A6.1 story #1169](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1169)

- [Timed interactions and replay](#timed-interactions-and-replay) · [A5.3 story #1168](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1168)
- [Nested encounters](#suspend-an-encounter-and-return-a-result) · [A5.2 story #1167](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1167)
- [Player interface bindings](#bind-an-encounter-to-a-player-interface) · [A5.1 story #1166](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1166)
- [Scenario validation and replay](#scenario-validation-and-replay) · [A4.6 story #1153](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1153)
- [Authoring over MCP](editor-mcp.md#authoring-encounters) · [A4.5 story #1152](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1152)
- [Reusable mechanics and overrides](#reusable-mechanics-and-overrides) · [A4.4 story #1151](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1151)
- [Lifecycle and recovery](#lifecycle-and-recovery) · [A4.3 story #1150](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1150)
- [Action executor](../packages/game-runtime/src/encounterActions.ts) and [program validation](../packages/schemas/src/encounterValidation.ts)
- [A4.2 · Azure Boards story #1149](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1149)
- [Schemas and entry checks](../packages/schemas/src/encounter.ts)
- [Complete pilot fixtures and negative examples](../tests/encounter.test.ts)
- [Azure Boards story #1148](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1148)

The `@ancadeba/schemas` package validates authored data and result mappings. `EncounterActions` in `@ancadeba/game-runtime` applies local effects. `GameEncounters` manages turns, outcomes and recovery. The calling game supplies campaign transactions. Existing combat formats continue to load as before.

## Visual encounter templates

Open **Encounters** on the editor rail or **Data files → Encounter templates**. The editor works on a draft of the same encounter document used by MCP. Use **Validate** to check the whole draft and **Save encounters** to persist it. **Discard draft** restores the last loaded version, including any entries changed since opening this section.

1. Choose **New** in an existing project. The creation form is already open for an empty project. Select **Starter challenge · reach a goal**, enter `bridge` and click **Create draft**. The starter includes a library, a definition and an instance. An `advance` action raises progress and completes the encounter at three.
2. Select **Instance · bridge** under **Editing**. Use **Inheritance** to find the `goal` input value, then **Override here** to change it for this placement. Select **New → Use instance · bridge** to make another placement with its own inputs and child links. Both still refer to the same definition.
3. For a shared change, follow the path to `libraries.bridge.rules.actions.advance`. Open **Actions** to edit the comparison, outcome or effects. The mechanic picker also exposes resources, events, selectors, policies and participant templates. Definitions have phases, entry conditions and timed actions. Instances have participants, result routes and child encounters.
4. Choose **Structured source** to inspect or edit the selected entry as JSON. Switch back to **Visual** to see it in the form. Structural errors keep the text open for repair. Fix cross-references across entries before saving. Save before handing off to [MCP](editor-mcp.md#authoring-encounters), then reload the project to see external changes.

A library groups reusable declarations. Select **Empty library** to create one, **Build definition from library** to compose it, or **Use definition** to make a fresh placement. Supply any required inputs or participants and review result routes. A new placement starts with unmapped results. Prefer **Use instance** when you want to retain existing bindings. The last source path in an inheritance chain supplies the effective value. Removing a local override restores inheritance.

### Share between projects

**Export template** downloads the selected library, definition or instance as `<id>.encounter.json` from the validated draft. An instance includes its definition, transitive libraries, reachable child instances, referenced catalog signatures and scenarios for the included instances. Library and definition exports omit placements. A template carries encounter rules and bindings only. Transfer scenes, artwork, player controls and campaign implementations separately or use a full project export.

In the destination, select **Import template**, choose the file, review the draft, validate and save. Imports check the file independently before merging. Identical entries are reused. Missing dependencies and incompatible IDs report the offending paths and leave the draft intact. Resolve conflicts in the source or destination before retrying. A second import of the same template is safe.

The version 1 file uses `format: "ancadeba.encounter-template"`, a `root` with `section` and `id`, and a self-contained `project` subset. The editor accepts files up to 4 MiB. Keep optional author extensions inside a JSON `metadata` object on a library, definition or instance. These fields survive visual edits, MCP and sharing. Project-level metadata remains local to each project. Author metadata is excluded from executable setups and save compatibility checks. Unknown rule fields still fail validation.

## Preview and undo coordinated changes

[Story #1170](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1170) covers this workflow in the editor and [over MCP](editor-mcp.md#coordinated-encounter-changes).

1. Open **Encounters** and edit a library, definition or instance. Choose **Preview changes**. The report lists changed files, field values, affected encounters and their source paths, parents calling affected children, and the scenarios to check. Expand **Field changes** to review differences by file and action. Follow the page controls for more than 100 changes. Each entry distinguishes local and inherited paths, and marks a pure list reorder separately from a changed value. The total and affected scenarios stay visible. Long values are shortened.
2. Open **Shared player layout**. Choose the root or child encounters to change everywhere they are displayed. Hover over an ID to see the scenes. Choose a row starting at 1, enter a heading or column count, and select **Add to draft**. Adding a row edit queues a change to an existing row. A missing row blocks the commit.
3. Under **Scenarios and additional changes**, select a saved scenario and **Include scenario** to edit its expectations or steps as JSON. This list also accepts [additional encounter commands](editor-mcp.md#coordinated-encounter-changes). They run after the visual draft and layout edits. Check the combined preview before saving.
4. Review the warnings and source paths. Structural and binding diagnostics block publication. Scenario failures are advisory so you can also save a deliberately failing test. The report shows the number of scenarios run. Proof searches and checks beyond the preview budget are left to explicit simulation.
5. Choose **Commit as one change**. Use **Undo** or **Redo** once to restore the complete set of files. Both controls share the editor server’s session history with MCP clients. **Discard draft** leaves the saved project unchanged.

For example, the Reed Bend `b12` instance uses the `limit` input. Changing that input alone affects three scenarios in the A6.1 copy. Changing `libraries.tempo.defaults.beat` changes the default for seven placements. The `reedTrip` instance has its own override. A shared layout edit targeting `fishing` can still affect that instance through its child call.

Editing the draft invalidates its previous review. If the project revision changes, reload the project and reconcile the edits before making another preview. A review expires after ten minutes or earlier if evicted. The server retains up to 32 previews within 32 MiB. A restart clears reviews and undo history. Pending publications are recovered separately from a private workspace journal on the next project load. Preserve the journal and investigate external file changes if recovery cannot safely restore the original bytes.

## Timed interactions and replay

A definition can schedule ordinary actions at integer milliseconds of active play. Put `timing` beside `rules` in the project definition. Here the last action resolves the encounter if play has not already ended.

```json
{
  "timing": {
    "startPaused": true,
    "events": [
      { "atMs": 3000, "action": "bite" },
      { "atMs": 6000, "action": "slacken" },
      { "atMs": 10000, "action": "escape" }
    ]
  }
}
```

Declare each event action in the composed action table. Use 1–128 entries in nondecreasing order from 1 to 3,600,000 ms. Event actions have no arguments, participants, selectors, phase guards, conditions, policies or child calls. The last event needs a final resolution rule with `when: true`. For example, `"escape": { "resolve": [{ "when": true, "outcome": "escaped", "fields": {} }] }` works for an empty result signature. Bind only the player actions to the view. A scheduled action is unavailable as a player request.

- The portable runtime uses the host's monotonic clock and scheduler. Supply both through `EncounterRules.time` when constructing `GameEncounters` directly. The engine provides them for a normal playthrough. A clockless instance supports step mode and internal journal replay.
- The scheduler wakes at the next event. Before applying input or saving, the runtime also processes any overdue events in authored order. At 3,000 ms the bite happens before the hook. At 10,000 ms escape happens before the reel. The first resolution ends the schedule. A rejected event rolls back its own draft and stops the clock. Inspect the error, retry the root or cancel a failed child.
- Pausing freezes the active encounter. A menu, hidden document or nested call independently stops elapsed time. Returning from a child resumes the caller's remaining delay. Time spent in a different document or between closing and loading a save never counts.
- With `startPaused`, players can choose **Use step mode** before pressing **Resume**. **Next event** advances to the next distinct timestamp, including ties. There is no time pressure between presses. **Use live time** resumes the same schedule. Native buttons work with touch, pointer, Enter and Space.
- Saves keep elapsed time, the event cursor, pause and mode. The trusted definition supplies the deadline. Remaining time is the difference. Consecutive live advances coalesce in the journal. Restoration replays event actions, inputs and controls against the same seed and compares the frame, cursor, results and random state before activation. A waiting parent consumes the child result once.

### Timestamped scenarios

`atMs` is absolute scenario time, including paused intervals. Omitted values keep the previous timestamp, starting at zero. Equal-time requests retain array order. Use `$wait` to advance without input, `$pause` and `$resume` to control a pause, `$manual` and `$live` to select step or live mode, and `$step` to advance one group of events. These controls are available on timed frames. Use `$return` or `$cancel` for a child. The trace lists due actions and the resulting timer. Timed positions are outside the scalar impossibility proof.

```json
{
  "instance": "river",
  "frameMs": 16,
  "saveAfter": 4,
  "steps": [
    { "atMs": 0, "request": { "action": "cast" } },
    { "atMs": 0, "request": { "action": "$resume" } },
    { "atMs": 3000, "request": { "action": "hook" } },
    { "atMs": 4750, "request": { "action": "$wait" }, "expect": { "remainingMs": 5250 } },
    { "atMs": 8000, "request": { "action": "reel" }, "expect": { "outcome": "caught" } },
    { "atMs": 10000, "request": { "action": "$return" } }
  ],
  "expect": { "state": { "bait": 0, "portions": 1 } }
}
```

Replay the same scenario with `frameMs: 40`. Both runs should have the same seed, ordered trace, result and final position, and `replay.matched` should be true. The optional interval ranges from 4 to 1,000 ms. A partial frame ends exactly at the input timestamp. Without an interval the scenario clock delivers callbacks at their deadlines. Timestamps are bounded to one hour. See [runtime tests](../tests/encounterTiming.test.ts) and [player replay](editor-mcp.md#timed-player-input).

## Project storage and loading

The first encounter edit attaches `"encounters": "main"` to `game.json` and creates `encounters/main.json`. A project may choose another resource ID in its manifest. The document contains `schema-version` (currently `1.0.0`), `libraries`, `definitions`, `instances`, `catalog` and optional `scenarios`. A definition is a reusable encounter type. An instance selects a type, supplies its placements and binds outcomes. Use the [MCP walkthrough](editor-mcp.md#authoring-encounters) to try the lock example, adjust one input and inspect its source chain.

Store the validated source returned by `encounterProjectSchema`. It keeps library and participant template references intact. The resolver builds effective setups and source paths on demand. `GameLoader` loads the referenced document into `GameData.encounterSetups`. The engine uses those setups by default. A host that supplies `createEncounterRules` can select its own setups and prepare campaign effects. Scenes can bind the setup to an encounter view, or a host can control entry and presentation. A declared effect signature alone cannot commit a campaign change.

## Resolve one encounter action from a Rules button

[Story #1171](https://dev.azure.com/dovalmo/Lantern%20Works/_workitems/edit/1171) keeps an existing campaign's buttons, scenes and save fields while sharing decisions between battles. For example, put this branch in the list for an end-of-round action.

```json
{
  "when": [{ "type": "scene-is", "scene": "fight-b22" }],
  "encounter": {
    "instance": "b22",
    "action": "respond",
    "destinations": { "win": "win-b22", "lost": "fallen" }
  },
  "effects": []
}
```

The action runs from its configured starting state on each press. It reads the declared scalar arguments from campaign state and returns a scalar patch through the first matching result. A result without a destination keeps the current scene. Ordinary Rules transactions apply the patch and any transition together. A rejection, unresolved action or failed transition leaves the campaign unchanged. Guard a paying action with the fight scene and transition away on success so another press cannot claim the same reward. Saves and retries use the normal campaign fields. Use a persistent encounter view for ongoing turns, suspended calls or timed interactions.

Argument and result field names default to one-element campaign paths. For example, `"paths": { "ready": ["p"], "move": ["pipMove"] }` lets the same action serve several heroes. Use `"constants": { "chosen": "A", "special": false }` for fixed arguments. Constants only affect reads. Each result writes each destination at most once. Bind a resolving action without an actor, target, turn order, clock or calls. Its instance must have null routes for all of that action's results. Keep `effects` empty. The editor and loader validate references, field types, aliases and destination scenes.

Three additions support variable objectives and forecasts.

- Numeric state can declare `"bounds": { "min": 0, "max": { "input": "limit" } }`. Initializing that state from the required job count catches a six-job, five-round setup during validation.
- `cycleNumber` reads a repeating ID list of signed decimal integer strings using a zero-based nonnegative integer index. Empty cycles, unsafe integers and invalid entries reject the move. Brindle interprets positive entries as damage, zero as rest and negative entries as Beat drain.
- `concat` joins two scalars into a string, with a 4,096-character limit and the ordinary action work budget.

See [campaign transaction tests](../tests/encounterStep.test.ts) for aliases, bounds, invalid outcomes and rollback.

## Bind an encounter to a player interface

A game scene can contain one `encounter-view`. Add it in the scene inspector after defining an instance. A starter layout includes public values, participant selectors and actions whose arguments the editor can infer. Changing to an incompatible instance generates a fresh layout in the draft. Review it before saving. Use the inspector to edit the title, instructions, control labels, feedback, row order and column counts. Use `scene.upsertComponent` for the complete binding, including board positions, collection arguments and forecasts.

For the two-pin lock below, place this component in a game scene with a grid at least 12 rows by 8 columns. Supply the complete component on each edit. The smaller lock in the MCP quick start has different actions and fields.

```json
{
  "id": "arena",
  "type": "encounter-view",
  "encounter": "cellar",
  "placement": { "row": 1, "column": 1, "rowSpan": 12, "columnSpan": 8 },
  "view": {
    "title": "The cellar lock",
    "instructions": "Apply tension, then lift a pin. Restore tension between lifts.",
    "outcomes": { "opened": "Lock opened", "jammed": "Lock jammed" },
    "rows": [
      {
        "columns": 2,
        "cells": [
          {
            "kind": "value",
            "id": "attempts",
            "label": "Attempts",
            "field": "remaining",
            "max": 2
          },
          { "kind": "value", "id": "tension", "label": "Tension", "field": "tension" }
        ]
      },
      {
        "cells": [
          {
            "kind": "board",
            "id": "pins",
            "label": "Pins",
            "field": "pinsSet",
            "positions": [
              { "value": "outer", "label": "Outer pin" },
              { "value": "inner", "label": "Inner pin" }
            ],
            "send": "remainingIndex",
            "play": { "action": "lift", "argument": "pin" }
          }
        ]
      },
      {
        "cells": [
          {
            "kind": "action",
            "id": "tighten",
            "action": "applyTension",
            "label": "Apply tension",
            "feedback": "Choose a pin."
          }
        ]
      }
    ]
  }
}
```

The [binding schema](../packages/schemas/src/encounterView.ts) checks references against the effective setup after composition and overrides. Invalid bindings produce `invalid_encounter_view` diagnostics with the scene path. The runtime loader also rejects invalid bindings. Up to 24 rows can hold 128 controls in total, with 1–8 columns per row. Each control needs a distinct ID. Reserve the component ID followed by `--` for its children.

| Cell kind     | What the player sees and can do                                                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `value`       | Read a public `field`. Add a positive `max` for a numeric meter.                                                                                                                                                  |
| `participant` | Display a `slot`, an optional `artClass` and an optional map of field names to labels. Use `select` with `actor` or `target` to choose by slot, even when two slots share art.                                    |
| `action`      | Invoke `action` with optional typed `args`. Set `actor` or `target` to a slot ID or `{"selected":true}`. An optional `unavailable` hint explains a disabled action. `feedback` supplies the success announcement. |
| `cards`       | Display a public ID list in pages of 12. Optionally supply display `names` and `play` with an action and argument name. Each button supplies its card ID.                                                         |
| `board`       | Render the declared positions and mark members of the public ID list as occupied. Send `value`, zero-based `index`, or `remainingIndex` among vacant positions in the declared order.                             |
| `forecast`    | Preview a named `policy` using the runtime that executes it. Map effect IDs to labels with `effects`. Use `changes` to label projected changes in public numbers.                                                 |

`phase` and `visibleWhen` (a public scalar `field` and matching `equals`) control visibility. A visible control still needs a successful runtime check. The [presenter](../packages/game-runtime/src/encounterPresenter.ts) computes requests for live slots. The [renderer](../packages/ui-components/src/encounterViewRenderer.ts) submits them through native buttons with pointer, touch, Enter and Space support. The runtime checks again on activation. No drag gesture is required. Hidden lists, the random stream and action history stay out of the model. This protects the player interface. Packaging a local game still gives its owner access to its resources and saves.

The first activation begins a visit. A matching save reopens the existing visit. Retry restarts it and Leave abandons it. Use `phases`, `outcomes` and `resultFields` to label visible feedback. Set `finishLabel` to offer a separate commit button when the host can process the result. A failed campaign write keeps the pending result available. Layout, page and selection changes do not change the saved encounter. Changing the bound instance or effective rules can invalidate a save. Only the top encounter in the current stack accepts input.

### Share one battle layout across formations

A game scene can show one, two or three opponents without duplicating its controls. Have the encounter write each slot's identity and remaining life to bound game state. Set `visibleWhen` on a text panel, a request-action button or an action-bar slot. Boolean true and positive numbers show it. Missing, zero and negative values hide it. Hidden controls cannot receive focus or fire their actions.

For a portrait, give a text component permanent layout classes and map state values to explicit CSS classes with `classByState`. Define each class's background image in the game stylesheet. These fields illustrate the first opponent.

```json
{
  "visibleWhen": { "source": "game.state", "path": ["enemyLife"] },
  "classByState": {
    "binding": { "source": "game.state", "path": ["enemyKind"] },
    "classes": { "hound": "portrait-hound", "moth": "portrait-moth" }
  }
}
```

Only listed values select a class. A missing match leaves the base layout in place. Bind the adjacent name, life and target controls to the same visibility condition. A local override can change a slot's explicit class map while the party panel and common controls stay shared.

## Try a lock without any actors

This complete setup can be passed to `resolvedEncounterSchema.parse`. The two versioned source documents belong to the author. The catalog describes interfaces available in the calling game.

```json
{
  "definition": {
    "schema-version": "1.0.0",
    "id": "lockpicking",
    "inputs": { "attempts": "number" },
    "state": {
      "remaining": { "type": "number", "initial": { "input": "attempts" } },
      "tension": { "type": "boolean", "initial": false },
      "pinsSet": { "type": "ids", "initial": [] },
      "pinsLeft": { "type": "ids", "initial": ["outer", "inner"], "private": true }
    },
    "actions": {
      "applyTension": {
        "requires": { "op": "gt", "left": { "scope": "state", "field": "remaining" }, "right": 0 },
        "effects": [
          { "type": "set", "to": { "scope": "state", "field": "tension" }, "value": true }
        ]
      },
      "lift": {
        "args": { "pin": "number" },
        "when": { "state": "tension", "equals": true },
        "effects": [
          {
            "type": "set",
            "to": { "scope": "state", "field": "remaining" },
            "value": {
              "op": "subtract",
              "left": { "scope": "state", "field": "remaining" },
              "right": 1
            }
          },
          { "type": "set", "to": { "scope": "state", "field": "tension" }, "value": false },
          {
            "type": "move",
            "from": "pinsLeft",
            "to": "pinsSet",
            "item": {
              "op": "at",
              "left": { "scope": "state", "field": "pinsLeft" },
              "right": { "scope": "arg", "field": "pin" }
            }
          }
        ]
      }
    },
    "outcomes": {
      "opened": { "fields": {} },
      "jammed": { "fields": { "toolBroken": "boolean" } }
    }
  },
  "instance": {
    "schema-version": "1.0.0",
    "id": "cellar",
    "definition": "lockpicking",
    "inputs": { "attempts": 3 },
    "presentation": "pins",
    "routes": {
      "opened": { "effect": "unlock", "bindings": {} },
      "jammed": { "effect": "wear", "bindings": { "consume": "toolBroken" } }
    }
  },
  "catalog": {
    "presentations": ["pins"],
    "effects": { "unlock": {}, "wear": { "consume": "boolean" } }
  }
}
```

With this JSON in `setup`, the following calls exercise the boundary.

```ts
import {
  resolvedEncounterSchema,
  encounterActionSchemaFor,
  encounterResultSchemaFor,
  publicEncounterState,
} from '@ancadeba/schemas'

const entry = resolvedEncounterSchema.parse(setup)
const requests = encounterActionSchemaFor(entry)
const visible = publicEncounterState(entry)
const allowed = requests.safeParse({ action: 'applyTension' })
const refused = requests.safeParse({ action: 'lift', args: { pin: 1 } })
const candidate = encounterResultSchemaFor(entry).parse({
  outcome: 'jammed',
  fields: { toolBroken: false },
})
```

The public state contains three attempts, no tension and an empty collection. Applying tension is eligible. Lifting a pin is refused at `action` with `Unmet condition on tension`. Validating a request leaves the state unchanged. The proposed jammed result produces `{ effect: 'wear', args: { consume: false } }`. A later caller will decide whether to commit that effect.

## Execute typed actions

Use the lock setup above with the portable executor. The request schema checks its shape, phase, roles and simple `when` flag. For actual eligibility call `check`, which also evaluates the typed guard and attempts every effect in isolation. Calling `apply` rechecks the request against current state.

```ts
import { EncounterActions } from '@ancadeba/game-runtime'
import { encounterSetupSchema } from '@ancadeba/schemas'

const game = new EncounterActions(encounterSetupSchema.parse(setup))
const lift = { action: 'lift', args: { pin: 1 } }
game.check(lift) // refused, no tension
game.apply({ action: 'applyTension' })
game.apply({ action: 'lift', args: { pin: 9 } }) // refused, no attempt spent
game.apply(lift) // success
game.publicState() // { remaining: 2, tension: false, pinsSet: ['inner'] }
```

A successful call returns `{ ok: true }`. A failure returns a code, message and path. In the example the invalid pin is detected at `actions.lift.effects.2`, after the draft has already spent an attempt and released tension. The executor discards both changes. A successful apply publishes the new state and one history entry containing the request and the ordered event names. An action declared without effects returns `undefined_effects` until its behavior is implemented.

### Expressions

Use JSON numbers, booleans and strings for literals. Use `{ "scope": "actor", "field": "attack" }` to read a field. Scopes are `state`, `input`, `arg`, `actor` and `target`. Only local state and the two selected participants are writable. Inputs come from the instance and arguments come from the current request. Actor and target fields must belong to the roles declared on the block.

| Expression                                            | Operands                                                                                                        | Result                                   |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `add`, `subtract`, `multiply`, `divide`, `min`, `max` | Numeric `left` and `right`                                                                                      | Finite number                            |
| `floor`                                               | Numeric `value`                                                                                                 | Round toward negative infinity           |
| `remainder`                                           | Numeric `left` and nonzero numeric `right`                                                                      | Signed remainder after division          |
| `lt`, `lte`, `gt`, `gte`                              | Numeric `left` and `right`                                                                                      | Boolean                                  |
| `eq`, `neq`                                           | Same scalar type on both sides                                                                                  | Boolean                                  |
| `and`, `or`, `not`                                    | Boolean `left` and `right`, or unary `value`                                                                    | Boolean with short-circuit evaluation    |
| `if`                                                  | Boolean `condition`, same type for `then` and `else`                                                            | Only the chosen arm is evaluated         |
| `clamp`                                               | Numeric `value`, `min`, `max`                                                                                   | Number limited to the inclusive interval |
| `count`, `contains`, `at`                             | ID list as unary `value` or `left`. For `right` use a string with `contains` or a zero-based integer with `at`. | Length, membership or selected ID        |

Use `requires` on an action for a boolean expression checked before effects. The schema type-checks every branch, including unused groups and unselected expressions. Numeric locals may declare `bounds` with `min` and `max`. These reject invalid initial values and writes. Use `clamp` when a value should saturate. Division by zero, non-finite arithmetic, reversed clamps and invalid indexes reject the entire action.

With power 13, `{"op":"floor","value":{"op":"multiply","left":1.8,"right":13}}` produces 23. Changing the multiplier to 0.65 produces 8. Flooring −1.3 produces −2. For a repeating three-round sequence, take the remainder of an increasing nonnegative round counter divided by 3. The sign follows the dividend, so `{"op":"remainder","left":-5,"right":3}` produces −2. A zero divisor rejects the action with `arithmetic` and leaves the prior state intact.

### Ordered effects

- `set` assigns an expression to a typed `to` field. List assignment copies the list.
- `move` transfers one ID from local list `from` to local list `to`. Omit `item` for the first ID or supply a string expression. An empty source or missing ID rejects the action. Use distinct instance IDs for distinct cards.
- `require` checks a boolean `condition` at that point in the sequence. A false result rolls back earlier effects.
- `use` executes a `namedEffects` block by `name`. Declare the actor role, target role or argument types the block needs. The caller must supply compatible bindings.
- `emit` runs the handlers in `triggers[event]` synchronously in declaration order. Each handler can have a boolean `when` expression and declares its own required bindings. It observes prior writes, including earlier handlers. A repeated event is allowed after its previous dispatch returns. Re-entering an event still on the stack rejects the draft.

For example, the crew uses a named block to mark the acting hero spent after either a strike or Work.

```json
{
  "namedEffects": {
    "spendMove": {
      "actor": "hero",
      "effects": [{ "type": "set", "to": { "scope": "actor", "field": "ready" }, "value": false }]
    }
  }
}
```

Invoke it with `{ "type": "use", "name": "spendMove" }`. Complete working examples are in [the pilot tests](../tests/encounter.test.ts). See [failure cases](../tests/encounterEffects.test.ts) for assertions on rollback.

**Limits.** Parsed documents and requests allow 48 levels and 50,000 entries. Mutable collections together can hold 50,000 IDs. A block holds up to 128 effects and an event up to 64 handlers. Calls can nest 32 levels. Each action shares 2,048 units across all evaluated expression nodes, effects and dispatched handlers. List searches, copies and transfers consume additional units per 64 entries. Named cycles fail validation. Dynamic recursion and budget failures reject the entire request.

Use `publicState()` for public locals. The detached `snapshot()` contains participant fields, private state, phase and history. Treat it as trusted author data. It is not a save format. History currently lasts for the executor’s lifetime.

Check `simulation.peakWork` to find the most expensive step. Its one-based `step`, `used` and `budget` describe the action. Each attempt's `work` also includes the most costly source path and its accumulated units under `hottest` when work was measured. For a rejection, inspect `rejectedAt`. A 129th effect fails schema validation before simulation. Splitting work into named effects still consumes the same action budget.

## Which data belongs where?

| Owner                      | Contract                                                                                                                                                   | Validation                                                                                                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Author of a reusable type  | `encounterDefinitionSchema` names input types, initial locals, optional role counts and participant fields, optional phases, actions and outcome payloads. | Check input references, literal types, role references, phase names and scalar eligibility checks. Declare at least one action and one outcome.                                       |
| Author placing an instance | `encounterInstanceSchema` supplies the definition ID, concrete inputs, optional participants and presentation ID, and an explicit route for each outcome.  | Check source structure and stable IDs. Participant IDs identify individual instances. Two occurrences of the same creature have separate identities.                                  |
| Calling game               | The catalog supplies known presentation IDs and typed effect arguments.                                                                                    | `encounterSetupSchema` checks both documents together with this catalog. Check references, exact fields, participant counts, and each result binding.                                 |
| Runtime                    | `resolvedEncounterSchema` reads a setup and creates fresh local state and participants.                                                                    | The first phase is the entry phase. Omit phases for free interaction. The snapshot is a separate shape and cannot be saved as an instance definition.                                 |
| Presenter                  | `publicEncounterState` returns a copy of the explicitly public locals.                                                                                     | The full snapshot includes private state, raw inputs and author metadata. Pass only the projection to a public view. Per-player visibility and network authority are future concerns. |

Use the same safe IDs as the game schema. A definition, instance, role, participant, phase, action, field and outcome each have their own namespace. Use stable keys across wording, layout or order changes. Enter values as finite numbers, booleans, strings or ordered ID lists (`ids`). Lists alone do not prove ownership or card conservation.

Action requests can supply a participant in an actor role, a target participant in a target role and typed arguments. Omit all three when unnecessary. A declared phase and a scalar equality guard restrict eligibility. These checks cover one snapshot. They do not prove affordability, membership of a card in a hand or reachability from a previous state.

Outcome routes map **destination argument to returned field**. Bind every required argument to a field of the same type. A route may be explicitly `null` when the caller ignores the result. Unmapped fields in the result remain available to the caller. A missing route is an error. For example, binding the numeric Brindle payout to a boolean destination reports `Expected boolean, received number` at `instance.routes.victory.bindings.cash`. Use `safeParse` and retain issue paths in editor and MCP responses.

## Four lifecycle pilots

| Pilot     | State carried across recovery                                                                        | Resolution                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Crew      | Stable heroes and enemy slots, readiness, stamina, Beat, remaining jobs, pending responses and round | Job success before timeout. Lethal final damage before survival.           |
| Council   | Evidence, influence, credibility and patience                                                        | Convince first, then compromise, then expel. Commit the trust change once. |
| Lock      | Tension, attempts, set pins and hidden pins                                                          | Open before checking for a jam. Charge a broken tool on finish.            |
| Card duel | Turn, ordered piles, selected cards, hidden hand and random state                                    | Reveal the two selected cards together and return score and card IDs.      |

Brindle tests use the shared **crew** type with six distinct creature definitions across three encounters. The initial stamina and Beat represent one example loadout. Actual values come from entry parameters. Compare the project archive with the saved encounters before changing their rules.

| Encounter | Enemy slots in order                       | Original resolution behavior                                                                                                          |
| --------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| B12       | Salt hare 14, Glass mite 10, Salt hare 14  | Three jobs in five rounds. Check jobs at resolution even if enemies remain.                                                           |
| B13       | Bread Ram 38, Glass mite 10                | Both enemies at zero and one job complete within eight rounds. Evaluate success before timing out.                                    |
| B22       | Marching pot 22, Choir fox 18, Lamp eel 19 | Survive the fifth response. Apply lethal damage before victory. The third-round hazard costs three stamina even with no enemies left. |

The archive checks inspect the original rules and scenes and compare 192 single strikes, five played resolution boundaries and 100 combinations of round and surviving enemy slots with the original branches. Retain the A3 route traces for subsequent comparisons of full encounters.

## Reusable mechanics and overrides

An encounter project keeps four things together. Libraries contribute named rules, defaults and participant templates. Definitions combine libraries and choose their phases and seed input. Instances bind parameters and stable participant slots to a definition. The catalog describes known presentations and campaign effects.

```ts
import {
  encounterOrigins,
  encounterProjectSchema,
  resolveEncounterProject,
} from '@ancadeba/schemas'
import { GameEncounters } from '@ancadeba/game-runtime'

const source = encounterProjectSchema.parse(JSON.parse(text))
source.libraries.tempo!.defaults!.gain = 2
source.instances.b12!.inputs!.limit = 4
const project = resolveEncounterProject(source)
const savedText = JSON.stringify(project.source, null, 2)
const info = project.inspections.get('b12')!
const gain = encounterOrigins(info, 'instance.inputs.gain')
const game = new GameEncounters({ setups: project.setups, prepare })
game.enter('b12', 'market-day')
```

Here `text` contains the exported pilots and `prepare` is the campaign transaction function described below. Save `project.source`. Each resolution creates independent validated setups for the runtime, without writing defaults, participant copies, origins or generated rules back into the authored document. Resolve again after edits. An active run keeps its entry setup. Recovery checks the effective definition and instance, excluding presentation and unrelated catalog entries. An unrelated B12 edit leaves a B13 save compatible. A shared change to Beat invalidates an earlier B13 run.

### Composition rules

- The project uses `"schema-version": "1.0.0"`. The keys in `libraries`, `definitions` and `instances` are stable IDs. A library may supply `uses`, `rules`, `defaults` and `templates`. A definition has the same options plus `phases`, `entryRequires`, `seedInput` and `overrides`. The [schema and resolver](../packages/schemas/src/encounterLibraries.ts) expose the source types and the effective setup map.
- Resolve `uses` in listed order, dependencies first. A shared dependency reached through two paths contributes once. Two different owners declaring the same key in a section cause an error. Remove the duplicate declaration and put the intended change in an explicit override. Missing libraries and cycles fail even if the library is currently unused. Each composed definition checks all references in the resulting program.
- `rules` can contribute inputs, state, roles, actions, named effects, triggers, selectors, policies and outcomes. Use typed locals for shared resources and collections. Use role fields for individual attributes, relationships and statuses. Effects, conditions and triggers determine how they change. For example, a guard's `stunned` field excludes it from a patrol. See the [policy and override tests](../tests/encounterLibraries.test.ts).
- `defaults` supply typed values for declared inputs. Instance `inputs` take precedence. Definition overrides apply before instance overrides. Under `overrides`, replace a complete existing state member, action, named effect, trigger list, selector or policy. Arrays are replaced as a unit. Overrides cannot create members, change local types or change action and named-effect actor, target or argument contracts.
- Slot keys remain stable when the same template is used more than once. A participant can be inline or a reference such as `"foe2": { "template": "hare", "overrides": { "hp": 12 } }`. Slot overrides must name existing typed fields. Changing the template updates the other hare and every inherited field of this hare.
- `encounterOrigins(info, path)` returns authored paths in application order. Use `definition.actions.hit`, `instance.inputs.limit`, `instance.participants.foe2.fields.hp` or `state.beat`. The last path identifies the effective source. `info.libraries` gives the ordered dependencies. Use `encounterProjectSchema.safeParse` for issue paths.
- Limits are 64 direct imports, 32 levels, 128 dependencies per composition and 500,000 entries of expansion work per project. The existing per-document limit of 50,000 entries applies to the source and each setup.

### Targets and forecasts

A selector has a role and a boolean `when` expression over target, input and local state. Attach it to a targeted action with `selector`. `game.targets('standing')` returns the matching participant IDs. Use `check` for turn, phase, costs and other eligibility checks.

A policy is an ordered list of named effects. This example models opposing responses with an independent hazard.

```json
{
  "selectors": {
    "standing": {
      "role": "foe",
      "when": { "op": "gt", "left": { "scope": "target", "field": "hp" }, "right": 0 }
    }
  },
  "policies": {
    "incoming": [
      {
        "effect": "counter",
        "when": {
          "op": "and",
          "left": { "scope": "actor", "field": "ready" },
          "right": { "op": "gt", "left": { "scope": "actor", "field": "hp" }, "right": 0 }
        }
      },
      {
        "effect": "hazard",
        "when": {
          "op": "eq",
          "left": { "scope": "state", "field": "round" },
          "right": { "scope": "input", "field": "hazardInterval" }
        }
      }
    ]
  },
  "actions": { "wave": { "phase": "respond", "policy": "incoming", "advancePhase": true } }
}
```

The `counter` group declares actor role `foe`. It runs once per matching participant in ascending ID order. A group without an actor runs once. A targeted group needs a selector on its policy step. It takes the first matching ID in the current draft and skips the step when no target remains. Each later step sees earlier effects. Groups used by policies cannot require arguments.

Call `game.forecast('incoming')` to see the pending steps and projected public locals. This evaluates the policy alone. The enclosing action still owns eligibility, phase transitions and outcomes. `game.act({ action: 'wave' })` consumes the prepared response when the state is unchanged. Every accepted move invalidates the plan. Recovery recomputes it from the restored state. A failed step rolls back all previous steps, including resource changes and random draws. Expose a forecast only when the player is allowed to see its actor and target IDs.

## Suspend an encounter and return a result

A call belongs to the **parent instance**. Put it in `calls` under the ID of an existing parent action. The action defines the actor, target, request arguments, guard and continuation effects. Calls can use the same definition in different contexts. A response policy cannot itself be a call.

For example, the Brindle crew can investigate a lock. Give the parent action `investigate` a numeric `tries` argument. Declare a numeric local `lead` and boolean `broken` on the parent. Add the following property to its placement.

```json
{
  "calls": {
    "investigate": {
      "instance": "cellar",
      "inputs": { "attempts": { "arg": "tries" } },
      "outcomes": {
        "opened": { "lead": { "value": 1 }, "broken": { "value": false } },
        "jammed": { "lead": { "value": 0 }, "broken": { "field": "toolBroken" } }
      }
    }
  }
}
```

Each input overrides one configured child input. Use a typed literal (`value`), a parent input (`input`), a public local (`state`) or a request argument (`arg`). Map **every** declared child outcome, even an outcome whose mapping is `{}`. The destination is a parent local. The source is a same-type child result field or literal. The compiler checks all edges after participant templates and overrides resolve. Unknown instances, private state sources, invalid types, cycles and paths exceeding four simultaneous encounters including the root are errors. The runtime also checks the active path and the configured child's bounds and entry guard.

1. Call `check` or `act` with the ordinary parent request. For a call, checking validates the launch. Acting pushes a frozen caller with the full request. The caller has spent no item, advanced no turn and consumed no random number. Only the child accepts actions.
2. Keep the token from `game.child` for the current visit. An unresolved child can use `cancelChild(token)` to discard its work and resume its parent unchanged. Neither retry nor a resolved cancellation can erase a failed outcome. `abandon()` discards the whole stack without paying anything.
3. Once resolved, `returnChild(token)` uses the child's own result. Callers cannot supply a result. The ordinary action guard is checked again. The mapped writes, original effects, events, outcome checks and phase changes share one atomic draft. For example, decrement a pick in the pending action to charge once on either result. A failed continuation leaves the resolved child available and the parent unchanged.
4. A successful return closes the token before notifying listeners and pops exactly one frame. A stale token or repeated return fails. A child never exposes a pending campaign effect or invokes the host's campaign writer. Only the root can `finish()`. Retrying the root resets its local state and retains used tokens. Prefix `child--` is reserved for generated visits.

An `encounter-view` needs a `childViews` map alongside its root `view`, keyed by each reachable child instance. Supply a complete layout for each, including grandchildren. A child can name its return button with `finishLabel`. The built-in controls end in `--return`, `--cancel` and `--close` (abandon all). Only the top frame is rendered.

Saves include suspended frames, pending requests and the active frame. For roots that can call children, a journal records accepted requests, child gameplay versions, returns, cancellations and retries. Recovery replays a private candidate from trusted setups without paying campaign effects. It compares all frames, pending requests, completed child versions and receipts before publishing. The journal allows 8,192 events per root visit and reserves room for open returns. Each frame retains the existing 2,048-action limit. A host recovering multiple candidates for one campaign state must share its receipt set. An independent save loaded as a separate timeline has its own receipts.

See [nested scenario steps](editor-mcp.md#nested-encounter-scenarios) for checkpoint replay through MCP.

## Lifecycle and recovery

Use `GameEncounters` for a playthrough. The [runtime](../packages/game-runtime/src/gameEncounters.ts) owns the active run, the current result and campaign receipts. The calling game owns campaign state. A run ID identifies a particular visit across save, load and retry. A later intentional visit needs a new ID.

```ts
import { GameEncounters } from '@ancadeba/game-runtime'

const encounters = new GameEncounters({
  setups: new Map([[setup.instance.id, setup]]),
  prepare: ({ effect, args }) => {
    if (effect !== 'pay' || typeof args.cash !== 'number') return undefined
    const gold = readGold()
    return story.prepare(
      [{ path: ['player', 'gold'], expected: gold, value: gold + args.cash }],
      [],
    )
  },
})

encounters.enter('b13', 'chapter1-fold-visit1')
encounters.act({ action: 'hit', actor: 'ori', target: 'foe1' })
encounters.pause()
const saved = encounters.save()
```

Here `setup` is the B13 setup, `readGold` reads current campaign gold and `story` is the campaign's story transaction service. Provide handlers for every non-null effect you intend to commit. For integration with the engine, use `EngineRuntimeServices.createEncounterRules(game, transactions)` to return the same setups and preparation function per playthrough. Use `game.encounters` for player actions. The [save-slot test](../tests/save-game.test.ts) includes a complete example using the basic game. A game without a referenced encounter document or a host hook keeps its existing save shape.

### Choose the checkpoint

1. **Enter.** Resolve inputs and roles into a private entry snapshot. An optional `entryRequires` boolean expression can reject an impossible setup. The crew checks that jobs fit within the round limit.
2. **Act.** For an ordinary action, `check` simulates the entire request, including the result check. For a child interaction it checks the launch. `act` runs it again and publishes only a successful draft. Order is free by default. An instance can declare a unique `turnOrder` of participant IDs. Only the current actor can perform actor actions. Actorless actions remain available subject to guards. An action marked `endTurn: true` rotates to the next ID. The `setEach` effect evaluates a value once and writes it to a declared field of each participant in a role, for example to refresh readiness.
3. **Resolve.** After effects and synchronous listeners, evaluate the action's optional `resolve` list in order. The first true condition wins. Evaluate its typed fields in the same scope. The result belongs to the originating phase and stops further actions. Without a match, `advancePhase: true` advances through the declared phase list and wraps at the end. A failed expression rolls back the full draft. Authors can put a checkpoint on a dedicated action or attach one directly to a move.
4. **Finish.** `finish()` takes no result from the caller. It maps the resolved outcome through the instance route. The host prepares an observer-free, synchronous transaction. If preparation fails or is stale, the result stays pending. On success the runtime commits the change and closes the run before publishing changes. A null route simply closes the run. Repeated finish calls return false.
5. **Leave or retry.** `abandon()` cancels a pending or active visit without committing effects and records its closure. A retreat can instead be an authored result. `retry()` starts the same unfinished visit again with its original participants, inputs, locals, phase, turn and random stream. It clears the pending outcome and local action history while retaining campaign state and the visit journal. Resume a paused encounter before retrying or finishing.

In this lock checkpoint, opening the last pin takes priority over exhausting the final attempt. Attach this array to `lift.resolve` in the two-pin pilot.

```json
[
  {
    "when": {
      "op": "eq",
      "left": { "op": "count", "value": { "scope": "state", "field": "pinsLeft" } },
      "right": 0
    },
    "outcome": "opened",
    "fields": {}
  },
  {
    "when": { "op": "eq", "left": { "scope": "state", "field": "remaining" }, "right": 0 },
    "outcome": "jammed",
    "fields": { "toolBroken": true }
  }
]
```

### Recover between actions

- The engine includes `encounters` in manual saves and autosaves. An explicit `pause()` survives reload until `resume()`. A host or menu pause is temporary. For a standalone host, persist the campaign and `save()` in one record and call `restore(data)` on a fresh game service. Keep the setup registry trusted. Share one `receipts` set if multiple services access the very same campaign state. Use a fresh ledger for a new campaign.
- The version 1 record stores closed run IDs and an optional active run. This includes entry and current frames, inputs, turn order, IDs, accepted requests and any pending result. The host checks the setup fingerprint and replays at most 2,048 requests locally. It verifies the reconstructed state and result before installing the run. Replay never performs campaign writes. The fingerprint detects content changes and does not authenticate a save. The engine's existing save size limit still applies.
- A `shuffle` effect names a local ID list. The definition's optional `seedInput` points to an unsigned 32-bit input, with zero used when the definition omits the pointer. Fisher-Yates uses a deterministic stream local to the encounter. Preview, a rejected action and retry never consume future draws.
- `publicState()` exposes only public locals, instance, status, phase and current actor. Keep saves, private hands and action logs away from presenters. `child` exposes only the token, root and parent IDs and depth needed for controls.

## Scenario validation and replay

A project can store a `scenarios` dictionary alongside its instances. See [the MCP example](editor-mcp.md#simulating-encounters) for creation, editing and execution. Runtime hosts can import `simulateEncounter` from `@ancadeba/game-runtime` and pass a resolved setup and the corresponding scenario. The simulator uses `GameEncounters` for player actions, eligibility and save recovery. A pending campaign effect is observable but never committed.

A run supports up to 256 requested steps. Input overrides apply to a private setup copy, including the seed selected by the definition. Each attempt can assert partial field values, ordered ID lists, result fields, turn and phase. A step marked with a rejection code must fail with exactly that code. A rejected action has no committed state changes. The trace distinguishes attempted effects from committed changes. Up to 128 effect paths and 64 condition checks are retained per attempt. `truncated` flags a partial trace. The evaluator's own work, recursion and event limits still apply.

The checkpoint contains the original entry, frame, requests and random stream. A fresh runtime revalidates the serialized save and re-executes the suffix. Comparisons include private state, participants, random state, history, results and trace records. Reports expose public local changes and the declared result. Private locals, raw input overrides and save contents remain outside simulation replies. Authors can separately inspect private source and specify expectations on hidden fields. Player interfaces should use `publicState()`.

The simulator checks up to 48 candidate combinations per position and scans up to 128 action definitions. A request with typed arguments supplies a sample. Parameterized moves or a truncated search prevent a definitive deadlock diagnosis. `no_legal_moves` requires exhaustive rejection. A final position with only an unsuccessful sample is inconclusive. The runtime keeps first-match outcome ordering. Overlapping matches produce a warning, and lower-priority guards are probed on a separate budget. Setup size multiplied by step count plus one, and accumulated trace size, each have a four-million-character work limit. A budget stop is inconclusive.

When guards overlap, the summary includes `conflicting_outcomes` in `diagnosticCodes`, the total `conflictCount` and the first eight `conflicts`. Each includes a one-based `step`, all `matched` outcomes and the `selected` outcome. Set `"strictOutcomes": true` on a scenario to fail it on overlap. Existing scenarios retain first-match behavior and show the warning even when their expectations pass.

### Proving an outcome unreachable

Use empty steps and a proof request to explore a conservative projection of the action rules. An example in the crew project follows.

```json
{
  "instance": "b12",
  "inputs": { "jobs": 6 },
  "steps": [],
  "proof": { "outcome": "victory", "track": ["round", "canWork", "jobsLeft"] }
}
```

The [analysis](../packages/game-runtime/src/encounterProof.ts) tracks the phase and up to twelve public scalars. It deliberately ignores the entry guard, allows extra actor and target choices, and keeps any transition whose eligibility is uncertain. Direct writes to tracked locals must be computable from known inputs and tracked fields. An indirect write to a tracked field or a possible path to the outcome makes the answer inconclusive. Only exhausting the enlarged graph without the outcome proves impossibility. The default budget is 1,024 distinct states, configurable through `proof.maxStates` up to 4,096. A separate work budget bounds the analysis.

The crew test allows one job before the work flag clears. Only the next round restores that flag. Even allowing moves with no eligible actor, six jobs leave at least one outstanding at the deadline. The regression checks remove the entry guard, reduce the budget to two states, then change the job count or progress per action. These controls distinguish the rule-based proof from an entry rejection and from an incomplete search.

## Reuse decisions

| Existing code                                                                                                                                      | Reuse                                                                                                | Boundary                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/schemas/src/{gameId,jsonKeys,rules,ruleValidation}.ts` and `packages/game-runtime/src/{authoredRules,ruleArithmetic}.ts`                 | Reuse safe IDs, reserved-key detection, arithmetic operator names and finite arithmetic.             | Keep encounter locals separate from campaign paths. Existing first-match game rules retain their order. Encounter effects have their own bounded transaction. |
| `packages/schemas/src/{combatLibraries,combatRulesets,combatRulesetResolution}.ts`                                                                 | Reuse dependency discovery, actor rebinding and explicit conflict handling when composing libraries. | Preserve source overrides and origins. Health, targeting and attack categories remain optional combat mechanics.                                              |
| `packages/game-runtime/src/{turnCoordinator,turns,actorRoster}.ts`                                                                                 | Reuse prepared transitions, generation checks and roster handling where an interaction has turns.    | A lock needs none of these. Crew free order and simultaneous selection require their own policies.                                                            |
| `packages/schemas/src/{save,saveCompatibility}.ts` and `packages/game-runtime/src/gameSaves.ts`                                                    | Reuse version checks, slots and validation before restore.                                           | A separate encounter snapshot must preserve collections and phases. Existing scalar world state and saved combat alone cannot represent every pilot.          |
| `packages/game-runtime/src/{combatScenarioRunner,explorationScenarioRunner,explorationReplayClock}.ts` and `apps/editor-mcp/src/previewSession.ts` | Reuse step checks, replay clocks and A3 player evidence.                                             | A4.6 uses generic requests, expected results, random state and explicit inconclusive searches. Keep browser testing independent from the simulator.           |

## Run the comparison

From the standalone checkout, build the packages and run the focused tests.

```powershell
pnpm.cmd build:packages
pnpm.cmd exec vp test run tests/encounter tests/save-game.test.ts tests/editor-mcp-encounters.test.ts
```

To add fourteen archive checks, set `ANCADEBA_BRINDLE_PROJECT` to the absolute path of the editable `Brindle-project.zip` before running the same test. The tests read the archive in memory. A missing or malformed supplied archive fails the run.

To export a new editable project, set `ANCADEBA_ENCOUNTER_EXPORT` to a new JSON file path for the focused run. The optional export test writes the six pilot instances with their shared libraries, then reopens and resolves the document. An existing file is never overwritten. Clear the variable before repeating the run.

Set `ANCADEBA_ENCOUNTER_EXAMPLE` to the absolute path of that saved JSON file to run the four pilot projects in [the MCP transport tests](../tests/editor-mcp-encounters.test.ts). With `ANCADEBA_BRINDLE_PROJECT` set, each transport imports a private copy of the original project for the crew encounters. Otherwise the tests use an empty starter for the crew. Set `ANCADEBA_SCENARIO_EXPORT` to a new file to export the twelve regression scenarios from the runtime tests. Clear the export variable and set `ANCADEBA_ENCOUNTER_SCENARIOS` to that file alongside `ANCADEBA_ENCOUNTER_EXAMPLE` to run the same cases on both transports. The small lock example, revision checks, history, size limits and source ZIP checks run on both transports without external files.
