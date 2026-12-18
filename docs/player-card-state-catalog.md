# Player Card State Catalog

This catalog describes what each player card means and how it should behave.
Update it whenever a player state, card appearance, or card interaction is
added or changed.

## Player game states

| State | Meaning | How the player gets here | Card display | Available actions | Next states |
|---|---|---|---|---|---|
| `AVAILABLE` | Nobody has claimed this player slot in the current game. | A new game starts, or the slot is reset for a new game. | Show the join instructions and the Player ID. | None on the card. The player can enter the ID in the game client. | `WELCOME` when the server accepts a player's Player ID. |
| `WELCOME` | A player has successfully claimed this slot and is entering their name or has a living fish. | The server accepts the Player ID and issues a player token. | Show `STATUS: …`, the matching numbered image, and the name. A dead fish uses `dead_<number>.png` instead of `<number>.png`; the Feeding 2 aquarium uses the same dead-fish image. | Player enters a name in passage `00-Enter-Name`; updates appear live on the dashboard and are saved with the player's game variables. | Fish becomes dead when strength reaches zero; starting a new game returns the slot to `AVAILABLE`. |

Death is per fish run and does not change the player's claimed-slot or
connection state. The server includes `dead: true` in the dashboard player
state only for a dead fish; the dashboard uses the player's numbered slot
(1–10) to select `/dashboard/img/dead_<number>.png`. Starting another run
clears the dead indicator and restores the normal image. A whole-game reset
also clears run history and death state.

## Persisted player variables

The server saves the initialized SugarCube variables `name`, `strength`,
`speed`, fish `size`, `mutation`, and `status` (defaulting to `welcome`) in
`server/data/game-state.json`. The joined card displays the live status value.
Name input and passage changes synchronize these values to the server; a
successful save is required before the dashboard receives the updated player
name and status. On reconnect or server
restart, the server returns the saved values to the client. Starting a new game
resets them to their `StoryInit` defaults. Fish size starts at `1` and is
derived as `1 + floor(sum(current-run eaten-food foodSize) / 10)`. Ordinary
food contributes its `foodSize`; eaten prey contributes its current fish size.
Declining food costs strength equal to current fish size. Keep
`shared/player-variables.js` and
`client/project/twee/00-Start.twee` aligned.

## Connection status

Connection status is separate from the player game state. It describes the
player's live Socket.IO connection and does not change whether that player
slot is claimed.

| Connection status | Meaning | When it appears |
|---|---|---|
| `NOT CONNECTED` | The slot has not been claimed. | While the player state is `AVAILABLE`. |
| `CONNECTED` | The claimed player's client currently has a live socket connection. | After a successful join or reconnection. |
| `DISCONNECTED` | The slot remains claimed, but its client has no live socket connection. | After a joined player disconnects or the server restarts. The player can reconnect with their saved token. |

The status-indicator viewing preference (text and dots, dots only, or hidden)
only changes how these indicators are presented. It does not change player
state, connection status, or card behavior.

## Current transitions

```text
AVAILABLE -- server accepts Player ID --> WELCOME
WELCOME -- new game starts --> AVAILABLE
WELCOME / CONNECTED -- client disconnects or server restarts --> WELCOME / DISCONNECTED
WELCOME / DISCONNECTED -- client reconnects with saved token --> WELCOME / CONNECTED
```

## Adding or changing a state

For each new state or behavior, update this catalog with its meaning, entry
event, card display, available actions, and possible next states. Keep
connection status separate unless a new state genuinely changes game
progress.
