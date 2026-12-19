# Game State Catalog

This catalog describes the server-owned game modes and how mode state and
current food are shared with SugarCube.

## Game modes

| Mode | Meaning | Entry event | Story behavior | Dashboard behavior |
|---|---|---|---|---|
| `character-selection` | Initial game mode; players join and enter their names. | The game initializes or a new game starts. | Players remain in the existing join/name flow. | Shows `FISH GAME`; becomes unavailable after leaving this mode. |
| `feeding-1` | First feeding mode, using the ordered worksheet-index-2 database. | Dashboard operator selects **Feeding 1**. | Players with active fish enter `02-Food-001`; the server selects the first food. New runs enter the active passage without resetting shared progress. | Shows the current food and its `current/total` position; **Feeding time** advances the list and is disabled after the last item. Leaving and re-entering resets the list to its first item. |
| `feeding-2` | Individual random food offers from the worksheet-index-3 database. | Dashboard operator selects **Feeding 2**. | Players with active fish enter `03-Food-001`; each receives their own `currentFood` offer when one is assigned. A new run resets only that player's encountered pool and receives a new offer at the current size. | Player cards show each player's offered food name; the Info Card displays floating numbered fish images. **Feeding time** offers unseen foods at the current size; size advances after two clicks and stops at the largest distinct size. |
| `combat-1` | Server-selected predator/prey encounter plus Feeding 2 offers for other active fish. | Dashboard operator selects **Combat 1**. | Selected fish enter their role choice passage; other active fish enter `03-Food-001` when offered food. | Player cards show combat role or food offer; **Feeding time** starts another combat round and advances Feeding 2 progression. |

The server owns the mode catalog, validates transitions, and persists the
active mode. Leaving Character Selection locks it until a new game starts.
Selecting the already-active mode does not repeat its entry behavior. Entering
Feeding 2 resets its per-player offer histories, restarts the size sequence,
and immediately assigns an initial offer at the first size to each active
fish. Combat 1 does the same for its non-combatants after selecting a pair.
These initial assignments do not count as a button click. A player who
has not started a fish chooses a name first, then receives the current food
size offer. Food-level sizing is named `foodSize` in application records,
separate from the fish's player variable `size`.
Offer history means foods assigned by the server, not foods accepted or eaten.
Different players may receive the same food; an individual player will not
receive the same food twice during one visit to Feeding 2. A late player
receives an offer when their fish starts at the current size without advancing
the global click counter. A new run resets only that player's encounter
history. After two clicks at the largest size, further clicks are no-ops and
report that no new foods are available; unoffered foods at earlier sizes are
not revisited.

### Combat 1 rounds

The server selects two joined, named, living fish uniformly from the eligible
pool. The larger fish is predator. If their sizes are equal, the fish with more
items in its current run's `foodsEaten` history is predator; if that count also
ties, roles are assigned randomly. Pairing is isolated in
`GameState.startCombatRound()` so future conditional selection weights can
replace the uniform draw without moving authority to the client. The predator
sees `04-Predator-001` and chooses `gulp`, `slurp`, or
`hear-it-out`; the prey sees `04-Prey-001` and chooses `fight`, `flee`, or
`give-up`. Each choice is bound to the persisted encounter ID and resolves
only after both choices are saved.

The nine predator/prey choice pairs each route both players to one shared,
matchup-specific passage with role-conditional text. Gulp + Fight compares
strength to strength; Gulp + Flee compares predator strength to prey speed;
Slurp + Fight compares predator speed to prey strength; and Slurp + Flee
compares speed to speed. In all four checks, the prey escapes only when its
compared stat is strictly greater; ties favor the predator. Gulp/Slurp + Give
up kills and feeds the prey to the predator. Hear it out + Fight/Flee lets the
prey escape without a check. Hear it out + Give up spares the prey and sets its
strength to half, rounded down with a minimum of one.

Whenever the predator does not eat, its strength decreases by its current fish
size, clamped at zero. Reaching zero kills the predator and records its death
cause as `declining`, so `01-Death-001` displays the starvation text. A
participant who dies automatically acknowledges the shared matchup passage
through the server and proceeds to `01-Death-001`; living participants wait
there for the next dashboard **Feeding time** trigger.

When prey is eaten or surrenders, the predator records the prey's fish name and
full size as an eaten item, including in equal-size matchups. The prey's full
size is stored as the item's `foodSize` and contributes to the predator's size
through the normal threshold. The predator also gains
`max(1, floor(prey strength / 4))` strength and
`max(1, floor(prey speed / 4))` speed. Fish size is derived as
`1 + floor(sum(currentRun.foodsEaten.foodSize) / 10)`, so the prey contribution
is added to the predator's current-run total and size updates at each ten-point
threshold. The prey's run is marked dead and the predator's size is recalculated
from its current-run history. Combat records the effective strength, speed, and
derived size deltas in `lastActionResult` for the stat widgets. Every
dashboard **Feeding time** click cancels an unresolved encounter, selects a
fresh pair, and advances the Feeding 2 size/click progression for the other
active fish. Offers and combat state are saved before clients are notified;
save failures restore the previous encounter, offers, and participant runs.
Reconnecting players are routed to their current role, waiting, matchup, or
death passage. The server rejects choices submitted against a cancelled or
already-resolved encounter.

## Current food synchronization

The server owns the selected current food. Feeding 1 persists one shared
selection; Feeding 2 and Combat 1 persist individual offers per player.
Combat participants instead receive their server-assigned encounter and role.
The successful
`game:join` acknowledgement includes the active mode and that player's
appropriate current food. The client restores the mode passage and SugarCube
`currentFood`. If no food is selected, the acknowledgement carries `null`,
clearing stale client data.

The `game:mode:changed` event navigates active fish to the selected mode's
entry passage. The `feeding:food` event updates a player's selected food and
returns them to the active Feeding mode passage without changing modes.
`game:combat:round` assigns the next combat roles and food offers after a
dashboard **Feeding time** press. Food
offers are game state, not part of per-player variables. A player's pending
offer is stored with their current run. Eating or declining it is validated
and persisted by the server before the player story navigates to a result
passage.

### Client food decision flow

The client treats SugarCube `$currentFood` as a display cache. `client.js`
sets it from server join/run acknowledgements, mode transitions, and
`feeding:food` events; it must not infer the authoritative offer from the
current passage or player variables. Feeding passages display that offer and
call `FishGame.resolveFood("eat")` or `FishGame.resolveFood("decline")`.

The client sends the chosen action and displayed food to the server. The
server verifies the player is alive, has a named current run, and that the
expected food matches the active-mode pending offer. It applies the choice,
persists updated player/run state, then returns updated variables, lifecycle,
food, and result passage. Only a successful acknowledgement should update the
client's state and navigate; on failure, keep the current passage and show an
actionable message. A prepared run remains unnamed until valid name input is
accepted, and cannot resolve food before then.

### Client combat choice flow

The client treats `$combat`, `$predator`, `$preyName`, and `$otherFishName` as
presentation data restored from the server. Choice passages submit an action
with the current `encounterId` through `FishGame.chooseCombatAction()`. The
server accepts only the choice valid for that player's role, persists it, and
waits for the other participant. Once both choices are recorded, it persists
the outcome and updated player/run state before sending
`game:combat:resolved` to both players. Both players are routed to the shared
passage for their exact choice pair, where the applicable stat check and
outcome are shown without a separate check/result hop. If a participant is
dead, the passage automatically calls the persisted Continue action to route
them to `01-Death-001`. Living players remain on the result passage until the
dashboard's next **Feeding time** trigger.

The dashboard's **Feeding time** press is the only combat round-advance
control. It cancels the previous encounter, creates a new pair, clears stale
pending offers, and issues Feeding 2 offers to the other active fish. Every
choice carries an encounter ID, so a client action from a cancelled round
cannot affect the new one. Assigning a pair resets only those two players'
`lastActionResult` values to a zero-delta combat result and sends the updated
lifecycle with the mode/round event; the resolved combat result replaces that
reset. Other fish retain their previous action results. On reconnect, the
server routes each client to its current role choice, waiting, matchup, or
death passage.

## Player runs and death

Each Player ID owns persistent mutation and an ordered history of fish runs.
The fish name is chosen once during Character Selection. Later runs use the
original name followed by their one-based run number (`Bob 2`, `Bob 3`, etc.);
the server assigns these names and ignores later client attempts to change
them. Each run stores its fish name and ordered food records (`name`,
`foodSize`) eaten during that run. New runs reset strength and speed to their shared
defaults and fish size to `1`, matching the contract in
`shared/player-variables.js` and SugarCube `StoryInit` in
`client/project/twee/00-Start.twee`; preserve mutation and start with an empty
eaten-food list. For the current run, fish size is server-derived as
`1 + floor(sum(foodsEaten.foodSize) / 10)`: totals 0-9 yield size 1, 10-19
yield size 2, 20-29 yield size 3, and so on. An ordinary eaten food contributes
its database `foodSize`; an eaten prey contributes `floor(current fish size / 4)`.
These contributions are stored in the ordered food records. The `00-Eaten-Fish`
passage prints the current run's eaten foods in order. Only eaten foods apply
their mutation modifier or enter the list; declining food is not recorded and
instead reduces strength by the fish's current size. Strength is clamped at
zero, and the persisted result records the effective stat change.
The server also persists the last resolved action and its effective changes to
strength, speed, mutation, and size. Food actions include the resolved food;
combat actions use the same result shape with no food. Stats widgets display
these deltas rather than inferring changes from the current offer. Declining
displays a strength loss equal to the fish's current size, with `0` speed and
`0` mutation; the displayed strength delta reflects clamping at zero. Combat
records size changes for the predator and the prey. A new run clears the
previous result.

When adding an action that changes stats, resolve and validate it on the
server. Record its action identifier, food or `null`, and effective integer
deltas for every tracked stat in `lastActionResult.changes`; unchanged stats
must be `0`. Compute each delta from authoritative values before and after the
action, after applying clamping and deriving size, so the result describes the
actual visible change. For size, record the change in derived fish size, not
the contributed food-size points. Include the result in lifecycle responses so
the client can restore it after reconnecting.

Keep the action result contract wired end-to-end: update validation and
normalization, cloning and persistence, server response/broadcast behavior,
client restoration, and relevant difference widgets/passages. Save before
broadcasting results and roll back action state on save failure. Tests should
cover accepted and rejected choices, changed and unchanged stats, clamping or
threshold boundaries, persistence/reconnect, and failed-save rollback. Adding
a new tracked stat also requires updating the result schema and its display.

When a food choice leaves strength at or below zero, the server clamps
strength to zero, marks the active fish dead, and saves the death cause on the
run. Eating a food that drops strength to zero routes to `01-Death-By-Eating`;
declining food and combat deaths route to `01-Death-001`. For an eating death,
the server persists a snapshot of the fatal food so the passage can show its
details again after reconnecting. The lifecycle response includes copied structured
run records (`name` and `foodsEaten`); it does not include preformatted
history text. The client stores these records in `$runHistory` and the passage
renders them newest-first as `fish name: food, food`, with runs separated by a
newline, `---`, and another newline. If a run has no foods eaten, its food
list is blank after the colon. An in-progress run is omitted until it has a
name, and the server rejects food decisions for unnamed runs. Starting over
creates a generated-name run for the same Player ID. The client presents the
assigned name in `01-Fish-New-Life`, then continues into the active mode. A new
run in Feeding 1 or Feeding 2 uses the current shared mode without resetting
its progress; in Feeding 2, only that player's encountered-food pool resets.
A new run in Combat 1 is
eligible for a later pairing and receives a Feeding 2 offer when one is
available and the player is not currently assigned to combat. Any participant
who dies in combat reconnects to `01-Death-001` after their passage completion
is persisted. Dead players are not navigated by subsequent dashboard mode
changes.

## Feeding order and progress

In Feeding 1, **Feeding time** serves food sequentially in worksheet order,
regardless of item size. Each row is served at most once during a visit to
Feeding 1. The server persists the cursor and served rows across restarts.
Leaving and re-entering Feeding 1 resets its cursor and served rows. Starting
a new game also resets them.

In Feeding 2, the server randomly offers each active fish one food it has not
previously been offered at the current `foodSize`. The current food size advances
after every two button clicks through distinct sizes in ascending order, then
stops at the largest size. The global size and click progress, each player's
current offer, and each player's encountered worksheet-row indexes are
persisted. Leaving and re-entering Feeding 2 resets this state. Combat 1 uses
the same progression: entering Combat resets it and gives the non-combatants
initial offers; each **Feeding time** press advances the progression for the
fish not selected into the new encounter.

## State ownership

| State | Owner | Persistence |
|---|---|---|
| Active mode and Character Selection lock | Server game state | Mode ID and lock are persisted; clients receive the active mode on join/reconnect and mode transitions. |
| Current food and Feeding 1 progress | Server game state | Current selection, next worksheet-row index, and served rows are persisted; mode entry and food advances are sent to clients. |
| Feeding 2 database | Google Sheets worksheet index 3, normalized by the server | Sheet `Size` maps to application field `foodSize`; data is loaded at startup and new-game time and persisted separately from Feeding 1. Legacy save records using `size` are normalized to `foodSize`. |
| Feeding 2 food-size progression and per-player offers/history | Server game state | Persisted across restarts; global progression resets when entering Feeding 2 or starting a new game, and a player's encountered pool also resets at the start of each run. |
| Fish Parts database | Google Sheets worksheet index 1, normalized by the server | Columns A-F define part, default count, minimum mutation score, mutation weight, and inclusive minimum/maximum change. Loaded for a new game and persisted with it; legacy saved games do not fetch this sheet during food-data upgrades. |
| Combat encounter, choices, matchup outcomes, and death routing | Server game state | Pair, roles, run identities, choices, outcome, stat snapshot, and each participant's death-passage completion are persisted. A new Feeding time round replaces the encounter. |
| Stop-everything latch and return passages | Socket handler memory | The server snapshots each joined player's current routed passage. Players are redirected to `00-Holding` until resumed; the latch and snapshots clear on new game or server restart. |
| Player variables | Server game state, synchronized from SugarCube | Defaults and supported keys are defined in `shared/player-variables.js`; values are persisted per player and returned on join/reconnect. Mutation and derived fish `size` are server-owned and cannot be overwritten by client synchronization. Twine's `StoryInit` defaults are tested against this contract. |
| Player runs, death, mutation, fish-part counts, and pending food decision | Server game state | Persisted per Player ID; reset for a new game. Fish-part counts start at their configured defaults and carry forward across lives. The Feeding 2 encountered-food pool resets for that player at each new run. |

### Fish-part mutation flow

The initial character-selection life starts with each configured part's
default count and does not roll a mutation. Preparing a retry life through
`player:run:prepare` applies one server-side mutation before saving and
returning the new lifecycle only when the accumulated mutation score is at
least 10. Below 10, it skips all mutation rolls and preserves the current part
counts. The alternate `player:run:start` retry path uses the same resolver;
clients cannot submit mutation scores, weights, or part counts.

At 10 or higher, each part with a minimum mutation score less than or equal to
the current score and a positive weight is independently checked. Its trigger
probability is its weight divided by the sum of all eligible weights, so zero
or multiple parts may change in a single retry. A triggered part rolls an
inclusive amount from its configured bounds, randomly adds or subtracts it,
and clamps the resulting count to zero or above. Zero-weight rows never
trigger; if there are no eligible positive-weight rows, no parts change.
Current counts are returned as `lifecycle.parts` alongside each part's
`defaultCount`. `00-Your-Parts` always displays parts whose default count is
positive, even when their current count is zero; parts whose default count is
zero are displayed only when their current count is positive. The `part_diff`
widget shows a matching non-zero `partChanges.delta` beside the count, green
for gains and red for losses.
At mutation scores of 10 or higher, if ordinary rolls produce no actual count
change, the server forces a non-zero roll on a weighted eligible part with
`maxChange > 0`, respecting the row's threshold and bounds. If no eligible
part can change within those rules, the guarantee is skipped. The action
result includes `partChanges` records with `part`, `before`, `delta`, and
`after`. Counts and action results are persisted before the retry
acknowledgement, and a save failure restores the pre-retry snapshot.

Update this catalog whenever a phase transition or server-to-story
synchronization behavior changes. Update the [Player Card State Catalog](./player-card-state-catalog.md)
for player-card and connection-state changes.
