# Player Card State Catalog

This catalog describes what each player card means and how it should behave.
Update it whenever a player state, card appearance, or card interaction is
added or changed.

## Player game states

| State | Meaning | How the player gets here | Card display | Available actions | Next states |
|---|---|---|---|---|---|
| `AVAILABLE` | Nobody has claimed this player slot in the current game. | A new game starts, or the slot is reset for a new game. | Show the join instructions and the Player ID. | None on the card. The player can enter the ID in the game client. | `JOINED` when the server accepts a player's Player ID. |
| `JOINED` | A player has claimed this slot in the current game. | The server accepts the Player ID and issues a player token. | Show the join instructions and Player ID, with the player status as joined. | None on the card. | `AVAILABLE` when a new game starts. |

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
AVAILABLE -- server accepts Player ID --> JOINED
JOINED -- new game starts --> AVAILABLE
JOINED / CONNECTED -- client disconnects or server restarts --> JOINED / DISCONNECTED
JOINED / DISCONNECTED -- client reconnects with saved token --> JOINED / CONNECTED
```

## Adding or changing a state

For each new state or behavior, update this catalog with its meaning, entry
event, card display, available actions, and possible next states. Keep
connection status separate unless a new state genuinely changes game
progress.
