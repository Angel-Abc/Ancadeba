# Player tools

Open the project’s **General** tab and expand **Player tools**. Choose the scenes where each control belongs. Save the project, check it in preview and export offline HTML or a hosted ZIP. Both use the same controls. Existing games have all three features off.

Enter scene IDs separated by commas. Clear all fields in a section to disable that feature. The editor checks JSON syntax and field shapes. Project validation checks scene and component references. Update these references when renaming a scene or component.

| Editor field                | Example                                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Checkpoint name             | decision                                                                                                       |
| Capture scenes              | choice                                                                                                         |
| Restore scenes              | load                                                                                                           |
| Playtest controls on scenes | title, menu, credits                                                                                           |
| Recording options (JSON)    | `{"excludedScenes":["title","menu"],"milestones":[{"scene":"credits","label":"Finished"}],"fields":["score"]}` |
| Artwork button label        | Field view                                                                                                     |
| Artwork groups (JSON)       | `[{"scenes":["battle"],"items":[{"component":"portrait","caption":"intent"}]}]`                                |

## Checkpoint behavior

Entering a capture scene in gameplay takes a validated snapshot once the transition settles. Use this at a decision **before** its consequences. There is one protected copy per game and storage namespace. Entering another capture scene replaces it. The five manual slots and autosave remain independent, including when automatic saving is disabled.

Use **Download** on the capture scene to keep a portable copy. A session warning means that persistence could not be verified. Import the download into a free manual slot in the ordinary save menu to use it elsewhere. Restore controls appear on the configured scenes when there is a checkpoint. Restoring over a running game asks for confirmation. Saves must still match the game and pass runtime validation. Changing the player tools or text accessibility options alone does not invalidate saves.

## Playtest reports

**Playtest** asks for consent and lists the recorded state fields. Recording is local, in memory, and ends when the player closes or reloads the game. Use **Pause timer** for breaks and **Export timing** before leaving. Silence or inactivity on a visible screen still counts. The player does not upload data. Request permission before collecting a participant’s download.

The recording options field accepts the following JSON object. Each member is optional.

```json
{
  "excludedScenes": ["title", "menu", "credits"],
  "activities": [{ "name": "combat", "scenes": ["battle"] }],
  "optionalScenes": ["errand"],
  "optionalWhen": { "scenes": ["battle"], "field": "fight", "values": ["hunt"] },
  "retryScenes": ["defeat"],
  "retryEnd": ["victory", "camp"],
  "milestones": [
    { "scene": "camp", "label": "Gate open", "when": { "field": "gate", "equals": true } },
    { "scene": "credits", "label": "Finished" }
  ],
  "fields": ["score", "supplies"]
}
```

The report format is `ancadeba-playtest-1`. Its `clock` is active milliseconds. `events` describe intervals by scene, action, activity and optional status. `totals` separates main and optional activities. The first matching activity wins and unmatched scenes count as `other`. Retry time overrides the activity until a retry end scene. `attempts` records retry entries. Milestones appear once per label, in the order reached. Excluded scenes can mark milestones without adding time. Pausing and hiding the page suspend timing.

`visits[].fields` contains only the listed top-level scalar game-state fields. Use public game counters and codes only. The recorder does not inspect form controls, typed text, save names or credentials. Authors must also keep personal data out of selected game-state fields and IDs.

## Artwork

Each gallery shares an ordered list of items across one or more scenes. Reference a native graphic, background image or text component with a CSS background. The caption is the ID of an optional text component in that scene. An optional item `label` supplies an accessible description. Otherwise the viewer uses the graphic’s alternative text when present.

The dialog follows changes to the rendered artwork and caption. It can show pictures collapsed by responsive CSS. Components hidden by gameplay stay hidden. Close with the button or Escape to return focus to the trigger. Text components can also opt into `focusable: true` for keyboard scrolling and `announce: true` for polite live updates.

The controls default to the top right of the viewport. Keep that area clear or use the game stylesheet to position `.ancadeba-player-tools`, `.ancadeba-inspect-artwork` and `.ancadeba-player-tools[data-checkpoint]`. Check both narrow and wide layouts.

## Manifest and editor API

The same configuration is the optional `playerTools` property on `game.json` and the `game.updateMetadata` command. Omit it on updates to keep existing settings. Send `null` on the command to remove them. Recording options belong alongside `controls` in the `playtest` object.

```json
{
  "playerTools": {
    "checkpoint": { "label": "decision", "captureScenes": ["choice"], "restoreScenes": ["load"] },
    "playtest": { "controls": ["title", "menu", "credits"], "fields": ["score"] },
    "artwork": {
      "label": "Field view",
      "galleries": [
        { "scenes": ["battle"], "items": [{ "component": "portrait", "caption": "intent" }] }
      ]
    }
  }
}
```
