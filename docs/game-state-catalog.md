# Game State Catalog

This catalog describes the server-owned game modes and how mode state and
current food are shared with SugarCube.

## Game modes

| Mode | Meaning | Entry event | Story behavior | Dashboard behavior |
|---|---|---|---|---|
| `character-selection` | Initial game mode; players join and enter their names. | The game initializes or a new game starts. | Players remain in the existing join/name flow. | Shows `FISH GAME`; becomes unavailable after leaving this mode. |
| `feeding-1` | First feeding mode, using the existing ordered food database. | Dashboard operator selects **Feeding 1**. | Joined players enter `02-Food-001`; the server selects the first food. | Shows the current food and its `current/total` position; **Feeding time** advances the list and is disabled after the last item. Leaving and re-entering resets the list to its first item. |
| `feeding-2` | Placeholder for a future feeding data source. | Dashboard operator selects **Feeding 2**. | Joined players enter `03-Feeding-001`. | Shows placeholder text; no feeding control. |
| `combat-1` | Placeholder for future combat behavior. | Dashboard operator selects **Combat 1**. | Joined players enter `04-Combat-001`. | Shows placeholder text; no combat controls yet. |

The server owns the mode catalog, validates transitions, and persists the
active mode. Leaving Character Selection locks it until a new game starts.
Selecting the already-active mode does not repeat its entry behavior.

## Current food synchronization

The server owns the selected current food. It persists that selection and
includes both active mode and food in the successful `game:join` acknowledgement
for first joins and reconnects. The client restores the mode passage and
SugarCube `currentFood`. If no food is selected, the acknowledgement carries
`null`, clearing stale client data.

The `game:mode:changed` event navigates players to the selected mode's entry
passage. The `feeding:food` event updates the selected food and returns players
to the Feeding 1 passage without changing modes. Food is shared game state,
not part of per-player variables.

## Feeding order and progress

The dashboard's **Feeding time** control is available only in Feeding 1 and
serves food sequentially in worksheet order, regardless of item size. Each row
is served at most once during a visit to Feeding 1. The server persists the
cursor and served rows across restarts. Leaving and re-entering Feeding 1
resets its cursor and served rows. Starting a new game also resets them.

## State ownership

| State | Owner | Persistence |
|---|---|---|
| Active mode and Character Selection lock | Server game state | Mode ID and lock are persisted; clients receive the active mode on join/reconnect and mode transitions. |
| Current food and Feeding 1 progress | Server game state | Current selection, next worksheet-row index, and served rows are persisted; mode entry and food advances are sent to clients. |
| Player variables | Server game state, synchronized from SugarCube | Defaults and supported keys are defined in `shared/player-variables.js`; values are persisted per player and returned on join/reconnect. Twine's `StoryInit` defaults are tested against this contract. |

Update this catalog whenever a phase transition or server-to-story
synchronization behavior changes. Update the [Player Card State Catalog](./player-card-state-catalog.md)
for player-card and connection-state changes.
