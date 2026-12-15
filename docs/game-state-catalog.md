# Game State Catalog

This catalog describes the server-owned game modes and how mode state and
current food are shared with SugarCube.

## Game modes

| Mode | Meaning | Entry event | Story behavior | Dashboard behavior |
|---|---|---|---|---|
| `character-selection` | Initial game mode; players join and enter their names. | The game initializes or a new game starts. | Players remain in the existing join/name flow. | Shows `FISH GAME`; becomes unavailable after leaving this mode. |
| `feeding-1` | First feeding mode, using the ordered worksheet-index-2 database. | Dashboard operator selects **Feeding 1**. | Players with active fish enter `02-Food-001`; the server selects the first food. New runs enter the active passage without resetting shared progress. | Shows the current food and its `current/total` position; **Feeding time** advances the list and is disabled after the last item. Leaving and re-entering resets the list to its first item. |
| `feeding-2` | Individual random food offers from the worksheet-index-3 database. | Dashboard operator selects **Feeding 2**. | Players with active fish enter `03-Food-001`; each receives their own `currentFood` offer when one is assigned. A new run resets only that player's encountered pool and receives a new offer at the current size. | Player cards show each player's offered food name; the Info Card displays floating numbered fish images. **Feeding time** offers unseen foods at the current size; size advances after two clicks and stops at the largest distinct size. |
| `combat-1` | Placeholder for future combat behavior. | Dashboard operator selects **Combat 1**. | Joined players enter `04-Combat-001`. | Shows placeholder text; no combat controls yet. |

The server owns the mode catalog, validates transitions, and persists the
active mode. Leaving Character Selection locks it until a new game starts.
Selecting the already-active mode does not repeat its entry behavior. Entering
Feeding 2 resets its per-player offer histories, restarts the size sequence,
and immediately assigns an initial offer at the first size to each active
fish. This initial assignment does not count as a button click. A player who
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

## Current food synchronization

The server owns the selected current food. Feeding 1 persists one shared
selection; Feeding 2 persists an individual offer per player. The successful
`game:join` acknowledgement includes the active mode and that player's
appropriate current food. The client restores the mode passage and SugarCube
`currentFood`. If no food is selected, the acknowledgement carries `null`,
clearing stale client data.

The `game:mode:changed` event navigates active fish to the selected mode's
entry passage. The `feeding:food` event updates a player's selected food and
returns them to the active Feeding mode passage without changing modes. Food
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

## Player runs and death

Each Player ID owns persistent mutation and an ordered history of fish runs.
Each run stores its fish name and the food names eaten during that run. New
runs reset strength and speed to `5` and fish size to `1`, matching the shared defaults in
`shared/player-variables.js` and SugarCube `StoryInit` in
`client/project/twee/00-Start.twee`; preserve mutation and start with an empty
eaten-food list. Fish size is server-derived as `1 + foodsEaten.length` for
the current run; eating increments it, declining does not. The `00-Eaten-Fish`
passage prints the current run's eaten foods in order. Only eaten foods apply
their mutation modifier or enter the list; declining food costs one strength.

When a food choice leaves strength at or below zero, the server clamps
strength to zero, marks the active fish dead, saves the result, and routes the
player to `01-Death-001`. The lifecycle response includes copied structured
run records (`name` and `foodsEaten`); it does not include preformatted
history text. The client stores these records in `$runHistory` and the passage
renders them newest-first as `fish name: food, food`, with runs separated by a
newline, `---`, and another newline. If a run has no foods eaten, its food
list is blank after the colon. An in-progress run is omitted until it has a
name, and the server rejects food decisions for unnamed runs. Starting over
creates a new run for the same Player ID. A new run in Feeding 1 or Feeding 2
uses the current shared mode without resetting its progress; in Feeding 2,
only that player's encountered-food pool resets. A new run in Combat 1 enters
`04-Combat-New-Life-001`. Dead players remain on the death passage across
reconnects and are not navigated by dashboard mode changes.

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
persisted. Leaving and re-entering Feeding 2 resets this state.

## State ownership

| State | Owner | Persistence |
|---|---|---|
| Active mode and Character Selection lock | Server game state | Mode ID and lock are persisted; clients receive the active mode on join/reconnect and mode transitions. |
| Current food and Feeding 1 progress | Server game state | Current selection, next worksheet-row index, and served rows are persisted; mode entry and food advances are sent to clients. |
| Feeding 2 database | Google Sheets worksheet index 3, normalized by the server | Sheet `Size` maps to application field `foodSize`; data is loaded at startup and new-game time and persisted separately from Feeding 1. Legacy save records using `size` are normalized to `foodSize`. |
| Feeding 2 food-size progression and per-player offers/history | Server game state | Persisted across restarts; global progression resets when entering Feeding 2 or starting a new game, and a player's encountered pool also resets at the start of each run. |
| Player variables | Server game state, synchronized from SugarCube | Defaults and supported keys are defined in `shared/player-variables.js`; values are persisted per player and returned on join/reconnect. Mutation and derived fish `size` are server-owned and cannot be overwritten by client synchronization. Twine's `StoryInit` defaults are tested against this contract. |
| Player runs, death, mutation, and pending food decision | Server game state | Persisted per Player ID; reset for a new game. The Feeding 2 encountered-food pool resets for that player at each new run. |

Update this catalog whenever a phase transition or server-to-story
synchronization behavior changes. Update the [Player Card State Catalog](./player-card-state-catalog.md)
for player-card and connection-state changes.
