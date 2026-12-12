# Game State Catalog

This catalog describes the story-level phase of a game and how the server's
current food is shared with SugarCube.

## Game phases

| Phase | Meaning | Entry event | Story behavior | Next phase |
|---|---|---|---|---|
| `CHARACTER_SELECTION` | The game is waiting for players to join and choose their characters. | The game initializes or a new game starts. | Players enter a Player ID and name in the story. | `EATING` when the Feeding Time button is pressed for the first time. |
| `EATING` | Feeding has begun for the game. | The dashboard operator presses Feeding Time for the first time. | The server selects food and sends it to joined players, whose story displays the food passage. | Remains `EATING` for subsequent Feeding Time presses. |

These are story-level phases. The server does not currently persist a separate
phase field; the phase progression is represented by initialization and the
feeding interaction.

## Current food synchronization

The server owns the selected current food. It persists that selection and
includes it in the successful `game:join` acknowledgement, both for a first
join and for a reconnect using the player's token. The client restores the
value to SugarCube's `currentFood` variable. If no food has been selected,
the acknowledgement carries `null`, which clears any stale client value.

The live `feeding:started` event also updates the SugarCube `currentFood`
variable and opens the food passage. The selection is not part of the
per-player variables (`name`, `strength`, `speed`, and `status`); it is shared
game state.

## Feeding order and progress

The dashboard's **Feeding time** control serves food sequentially in the order
of rows in the food worksheet, regardless of item size. Each worksheet row is
served at most once per game. The server persists the next food index and the
set of served rows so progress is retained after a restart. Starting a new
game resets the cursor and served-row set. Older saves migrate to the first
food row not recorded as served.

## State ownership

| State | Owner | Persistence |
|---|---|---|
| Game phase | Story flow / dashboard interaction | Not currently stored as a separate field. |
| Current food and feeding progress | Server game state | Current selection, next worksheet-row index, and served rows are persisted; current food is sent to players on join/reconnect and when feeding starts. |
| Player variables | Server game state, synchronized from SugarCube | Defaults and supported keys are defined in `shared/player-variables.js`; values are persisted per player and returned on join/reconnect. Twine's `StoryInit` defaults are tested against this contract. |

Update this catalog whenever a phase transition or server-to-story
synchronization behavior changes. Update the [Player Card State Catalog](./player-card-state-catalog.md)
for player-card and connection-state changes.
