# Coast Road and Pine Village

Open `square-map` in the editor preview, or export it with
`pnpm export:game sample-games/square-map`.

Move with the direction buttons, WASD, or arrow keys. The camera follows the
player. Forests and houses block movement; sand and grass take longer to cross
than the road. Gold tiles are exits. Press **E** or choose **Interact** beside an
object; clicking the adjacent object's button works too. The feedback below the
map shows the interaction result and coin balance.

To try the leash, walk two tiles east from the starting point to `(11, 4)`.
Press **E** when the blue **Coast Guide** is beside you at `(11, 5)`.
The guide walks to the beach and back, and you follow one tile behind.
Choose **Leave guide** to regain movement at your current tile.

## Try the round trip

To replay the journeys in the editor, select **Scenes → Coast Road and Pine Village**
and open **Exploration scenarios**. **Run all saved scenarios** runs both journeys
with a fresh player each time. **Coast gate and village chest** checks the gate
route and opens the chest twice. **Caravan discovery** watches the wagon pass
behind a house and checks that its discovery action fires once when it comes
into view. Select a journey to edit its steps and choose **Replay draft** to
try changes before saving.

1. Start on Coast Road at `(9, 4)`. Press **E** to read the signpost directly
   north at `(9, 3)`; it gives directions to Pine Village.
2. Select the gold gate at `(8, 2)`. The route dots lead around the signpost. The
   preview shows **3 steps · 0.45 s**. Choose **Walk here** to follow it. With
   a keyboard, activate **Choose destination**, move the selection with the arrow
   keys, and press Enter. **Stop walking** or a direction button interrupts the walk.
3. The same map view switches to Pine Village and places you at `(1, 4)`, beside its west gate.
4. Move east once to `(2, 4)` and press **E** to open the chest north of you at
   `(2, 3)`. You receive **25 coins** and a supply parcel. Press E again: the chest is empty and the
   balance stays at 25. Its reward stays collected across scene visits and saves.
5. Move west twice onto the village gate at `(0, 4)`.
6. You return to Coast Road at `(8, 3)`, just south of the coast gate. Move north
   once to visit the village again.

To try the disappearing pickup, move three tiles east from the village entrance
to `(4, 4)`. Press **E** beside the purple **Berry basket** south at `(4, 5)`.
You pick up the basket and its tile becomes passable. The **Backpack** panel
shows **Village berry basket (0/3)** and one loose **Wild berry ×4** stack.
Choose **Move quantity** and enter **4** to see how much room the basket has.
Enter **3**, choose **Inside Player / Village berry basket**, and press **Move**.
The basket shows **3/3** with **Wild berry ×3** inside. One **Wild berry** stays
in the backpack. Saving and loading preserves both placements.
Repeated interaction gives no further reward. The basket stays gone across visits
and saves, including when saving while standing on its tile. A new game restores it.

Stand beside the green ranger on the southeast patrol route and press **E** to
accept **Berries for the ranger**. Select the quest in the journal to see how
many wild berries you can hand in. Speak to the ranger again after collecting
the berries. The ranger takes three and gives you a supply parcel. If you packed
three berries, the ranger takes those three from the basket and the loose berry
stays in the backpack. Each parcel contains
two trail biscuits (60%), one beeswax candle (30%), or one carved fox charm (10%).
Both parcels use `pine-supplies` in `inventory/supplies.json`. Saving before
either reward preserves its draw. Saving afterward preserves the items and the
completed hand-in or opened chest.
Returning after saving and loading shows the completed quest.

### Visit the morning market

Pine Village opens its market from **06:00 to noon on Days 3, 6, 9** and every
third day thereafter. The clock above the map starts at Day 1, 06:00. Choose
**Rest six hours** eight times to reach the first opening. Time advances on
either map. Approach the stall at `(2, 6)` from `(1, 6)` and interact to read
its sign while closed or buy an enamel pine pin for **5 coins** while open.
The chest near the west gate holds enough coins. Saving preserves the pin,
the current market state, and the next opening and closing.

Coordinates start at zero. Arriving at an entrance does not activate a tile-entry
trigger. The exits run only when the player finishes a step onto their tiles, so
each return trip begins with another step.

The `world-map` component enables `destinationMovement` on both maps. In the
village, routes can cross remembered terrain. Explore on foot to extend the
known area. If a patrol blocks the next step, the player looks for another
known route and stops if the destination is cut off.

## Watch the village patrols

The red Courier walks between (5, 2) and (6, 2) every 1.2 gameplay seconds.
Speak to the Courier from the side to request a step south. Speak again to send
the Courier north and resume the route. The green Ranger follows a four-tile loop
after each completed player step. The blue Watchman walks back and forth after
each player turn. Choose **Wait** to advance the Watchman while the Ranger stays put.
Leaving the village or opening the pause menu freezes the Courier’s remaining delay.

## Meet the trade caravan

The brown caravan enters Pine Village at the east edge (11, 4), follows the road
west, and leaves through the south gate (6, 7). Approach within two tiles to stop
it. Stand beside the blue-gray guard and press **E** to speak. Walk away from both
to send the guard back and let the caravan continue. It offers one encounter per
crossing and returns eight seconds of active village play after it leaves.

## How the exits are authored

The `exploration` scene has one map view, `world-map`, with `followPlayer: true`.
It starts on `coast`. Both maps use the same action bar and `input/movement.json` bindings.

`maps/coast.json` defines the departure tile:

```json
"entryTriggers": [
  { "id": "village-exit", "x": 8, "y": 2, "action": "enter-village" }
]
```

`rules/travel.json` connects that trigger to the village entrance in the exploration scene.

```json
"enter-village": [{
  "when": [],
  "effects": [{
    "type": "enter-scene",
    "scene": "exploration",
    "mapView": "world-map",
    "map": "village",
    "position": { "x": 1, "y": 4 }
  }]
}]
```

`maps/village.json` defines the reverse trigger, `coast-exit`, at `(0, 4)`.
Its `return-coast` action switches the view back to `coast` at `(8, 3)`.
Each entrance is a walkable tile adjacent
to its return exit.

In the editor, the gates have **T** badges on the Maps grid. Choose **Edit
tile-entry triggers**, then click a gate to open its trigger fields or click
another walkable tile to add a trigger. Under
**Rules**, open either **Enter scene** effect. **Charge time from map view** selects
`world-map`. With **Place player at destination tile** enabled, **Destination map**
and the X/Y coordinates specify where the player arrives.

## How the interactions are authored

| Object               | Object tile | Adjacent player tile                       |
| -------------------- | ----------- | ------------------------------------------ |
| Coast Road signpost  | `(9, 3)`    | Initial spawn `(9, 4)`                     |
| Pine Village chest   | `(2, 3)`    | `(2, 4)`, one step east of the entrance    |
| Village berry basket | `(4, 5)`    | `(4, 4)`, three steps east of the entrance |

Both maps declare initially blocking objects in their `objects` array. The sign
uses a brown color, the chest uses a closed sprite tile, and the berry basket uses
a purple color. Their authored actions are `read-signpost`, `open-chest`, and
`collect-berries`. Action-bar slot **12** runs `interact-map` on `world-map`. It uses the `explore/interact` binding, mapped to `KeyE`
in `input/movement.json`. Automatic targeting requires exactly one cardinally
adjacent object, so neither a diagonal approach nor a distant E press activates
the chest. Interaction is also unavailable while a step is pending.

`rules/interactions.json` demonstrates source-scene and `payload-is-target`
conditions. Reading the sign sets `signRead` and an instruction message. The
chest's first branch checks `chestOpened: false`, sets it to true, and uses
`adjust-state` to add 25 to the current coin balance. It then displays the reward
message. Subsequent interactions use an empty-chest
branch that changes only the message. The `interaction-result` text component
displays the shared message and coin balance through state bindings.
The chest's `open` object state matches `chestOpened: true`, switches its label
to **Open chest**, uses the `chest-open` appearance terrain, and sets `blocking`
to false. The chest tile can then be crossed using the underlying grass movement
time (200 ms). The sign remains solid. `assets/objects.json` registers
`assets/chests.svg`, a sheet with two 32×32 tiles: closed on the left, open on the
right. `maps/village.json` selects these tiles and defines the chest's state override.

The basket's `collected` state matches `berriesCollected: true` and sets only
`visible: false`. Hidden objects are absent from collision and interaction even
though their base `blocking` flag is true. `collect-berries` checks the scene,
object ID, and uncollected flag, then transfers the basket and four berry instances to the
player, sets the collected flag, and records a feedback message.
The editor exposes **Object visible** and **State visible** alongside the other
object settings. It keeps hidden objects editable on the grid; play the preview
to see the live visibility change.

`inventory/supplies.json` defines a village-owned `berry-basket` container with
`capacity: 3`. It holds `berry-1` through `berry-3`, and the village carries
`berry-4` separately. The pickup uses:

```json
{
  "type": "collect-items",
  "items": ["berry-basket", "berry-1", "berry-2", "berry-3", "berry-4"],
  "owner": "player"
}
```

The transfer and state change complete together before inventory observers run.
If any berry is unavailable, the entire pickup is rejected and the map basket
stays visible. These are finite inventory instances, so repeat interactions cannot
duplicate them. In Rules, choose **Collect inventory items** to configure the
recipient and item list without JSON editing. The **Backpack** panel shows items carried by the player on either map.

Saving and loading preserves these flags, coins, feedback, and map positions.
Starting a new game resets them, allowing the chest to be collected again. In
the editor, choose **Place or edit map objects** and click an **O** badge to
inspect the label, appearance, action, blocking flag, and **Object states** controls.
The editor grid shows the default closed appearance; play the preview to see it open.
Inspect the **Interact**
slot and input configuration to see how the E key is connected.

## Field book

During exploration, press **J** or choose **Field book** in the first action-bar slot.
The slot requests the `read-field-book` action in [the interaction rules](rules/interactions.json).
Its `open-menu` effect opens the book and pauses exploration. **Journal** shows
the ranger's request and its progress. **Field Notes** has four pages about the
road, the village, and an earlier traveler. **Close** or **Esc** returns to the
same spot. The book remembers the selected tab and page during the playthrough.
