# FISHFISHFISH

FISHFISHFISH is a Tweego/SugarCube game with a Node.js server. Express serves
the compiled story and a separate live dashboard; Socket.IO handles Player ID
joins and dashboard updates.

## Project structure

```text
client/
  project/twee/       Twee story source
  src/
    scripts/          Browser-side JavaScript
    modules/
      socket_sync_coordinator.js Debounced and acknowledged live socket updates
    styles/           Browser-side CSS
  src/head-content.html
  build.js            Tweego build wrapper
  dist/               Generated story and client assets
shared/
  player-variables.js Shared player-variable defaults and keys
dashboard/
  index.html          Live Player ID dashboard
  dashboard.js        Dashboard Socket.IO client
  dashboard.css       Dashboard styling
server/
  index.js            Express and Socket.IO entry point
  socket_handlers.js  Player and dashboard socket events
  classes/            Game-state model and tests
  state_store.js      Private JSON save-state persistence
  data/               Runtime game-state and dashboard config (Git-ignored)
  google_oauth.js     Google credential helper
  google_sheets.js    Google Sheets reader and writer
```

The root `package.json` manages the server and provides scripts to build the
client. Express serves the compiled client and Socket.IO from the same
origin. The dashboard is available at `/dashboard`.

## Requirements

- Node.js 22 or newer and npm
- Tweego installed and available on `PATH` wherever you build the client
- Access to a Google spreadsheet with player IDs in column B, starting at
  cell `B2` on its first worksheet (currently ten Player IDs)
- Google Application Default Credentials and permission to impersonate the
  configured service account

The story targets SugarCube 2.36.1, the format version available in the
Tweego installation used to verify this project.

## Configure Google Sheets

Set these variables in the repository-root `.env` file:

```dotenv
FISH_SHEETID=your_spreadsheet_id
SERVICE_ACCOUNT=service-account@project.iam.gserviceaccount.com
GOOGLE_APPLICATION_CREDENTIALS=keys/your-credentials-file.json
DASHBOARD_PASSWORD=jasper
```

Keep the credentials JSON in the root `keys/` directory. Do not commit
credentials or `.env` files.

At startup, the server reads non-empty player IDs from column B, starting at
`B2`, and their optional color hex codes from column C on the same rows
(`C2`, `C3`, and so on). Player IDs are trimmed, normalized to uppercase, and
must be unique. Colors may be written with or without a leading `#`; valid
CSS hex lengths (3, 4, 6, or 8 digits) are accepted. A blank color leaves the
Player ID in the default text color. Invalid colors cause the server to report
an error rather than apply an unexpected style.

The spreadsheet's worksheet indexes are zero-based: index 0 contains Player
IDs and colors, index 1 contains Fish Parts, index 2 contains Feeding 1 foods,
and index 3 contains Feeding 2 foods. Fish Parts rows use columns A-F for
part name, default count, minimum mutation score, mutation weight, minimum
change, and maximum change. Part names must be unique without regard to case;
counts, thresholds, and change bounds must be non-negative integers, and
mutation weights must be finite and non-negative. Fish Parts are read when a
new game is initialized and saved with that game. Existing saved games do not
reload the Fish Parts worksheet during legacy food-data upgrades.

Fish begin with the configured default part counts. On each retry life after
the initial character-selection life, the server rolls for part changes only
when the mutation score is at least 10. Below 10, no rolls occur and current
counts carry forward unchanged. At 10 or higher, the server evaluates every
part whose minimum mutation score is met. Each eligible part independently has
a chance of changing equal to its weight divided by the sum of eligible
weights. A triggered part rolls an inclusive change amount between its
configured bounds, then adds or subtracts it at random; counts cannot fall
below zero. The server returns current counts and the mutation's `partChanges`
in the player lifecycle response. At a mutation score of 10 or higher, if
ordinary rolls produce no actual count change, the server forces a non-zero
change on a weighted eligible part that allows one, while respecting its
threshold and configured bounds. If no eligible part can change within those
rules, the guarantee is skipped.

The dashboard's status indicators can be shown with text and dots, as dots
only, or hidden. The selection is saved in `server/data/config.json`, created
with the default `full` mode when the server first starts. It is shared by
dashboard sessions and restored on subsequent server starts.

Player card states, connection statuses, and their transitions are documented
in the [Player Card State Catalog](./docs/player-card-state-catalog.md).
Whenever you add or change a player state, card appearance, or interaction,
update that table in the same change.

Story-level game phases and the state shared between the server and SugarCube
are documented in the [Game State Catalog](./docs/game-state-catalog.md).
Update it whenever a game phase or its synchronization behavior changes.

## Build and run

Build the Tweego story, then start the server:

```sh
npm install
npm run build:client
npm start
```

By default, the game is served at `http://localhost:3005/` and the dashboard
at `http://localhost:3005/dashboard`. Set `PORT` to use a different port.

During story development, run the Tweego watcher and server in separate
terminals:

```sh
npm run watch:client
npm start
```

Refresh the browser after the story recompiles. Run the server-state and
Socket.IO handler tests with:

```sh
npm test
```

## Deploy manually to the DigitalOcean droplet

The app is hosted at `fish.sourmilk.xyz`. Nginx handles public HTTP/HTTPS and
proxies requests to Node on `127.0.0.1:3005`; PM2 keeps the Node process
running. The subdomain has its own Nginx site configuration, separate from
the existing `dirt.sourmilk.xyz` and `dirtsocketserver.sourmilk.xyz` sites.

Deploy by building from local, pushing to origin master, and pulling from remote SSH. PM2 will automatically reload the site once pulled with new client/dist.

### One-time setup

The development machine should have Node.js 22 or newer, npm, Git, and Tweego
available on `PATH`. The droplet should have Node.js 22 or newer, npm, Git,
PM2, SSH access, and `curl`. Check these tools:

```sh
node --version
npm --version
tweego --version
```

On the droplet, check `node`, `npm`, `git`, `pm2`, and `curl` as well.

The repository, `.env`, and Google credentials must be readable by the same
Linux user that runs PM2. Keep credentials private and outside version
control. The `.env` file should define `FISH_SHEETID`, `SERVICE_ACCOUNT`,
`GOOGLE_APPLICATION_CREDENTIALS`, and a strong non-default
`DASHBOARD_PASSWORD`. The Google credential file must be readable by the app
user and have permission to impersonate `SERVICE_ACCOUNT`.

Configure PM2 to start the app from the repository root, so Node loads the
root `.env` file. For example, if it has not already been registered:

```sh
cd /path/to/FISHFISHFISH
NODE_ENV=production HOST=127.0.0.1 PORT=3005 pm2 start server/index.js --name fishfishfish
pm2 startup
```

Run the command printed by `pm2 startup`, then save the process list:

```sh
pm2 save
```

Run PM2 as the same Linux user consistently; `sudo pm2` and a regular user's
`pm2` manage different process lists. The app must bind to `127.0.0.1:3005`;
do not expose port 3005 through the droplet firewall.

Add a dedicated Nginx server block for `fish.sourmilk.xyz` in
`/etc/nginx/sites-available/fish.sourmilk.xyz`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name fish.sourmilk.xyz;

    location / {
        proxy_pass http://127.0.0.1:3005;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $http_connection;
        proxy_buffering off;
        proxy_read_timeout 75s;
        proxy_send_timeout 75s;
    }
}
```

Enable the new site without replacing either existing site. If the enabled
link already exists, inspect it instead of overwriting it:

```sh
sudo ln -s /etc/nginx/sites-available/fish.sourmilk.xyz /etc/nginx/sites-enabled/fish.sourmilk.xyz
sudo nginx -t
sudo systemctl reload nginx
```

After confirming DNS points `fish.sourmilk.xyz` to the droplet and HTTP works,
enable HTTPS with the droplet's Certbot installation:

```sh
sudo certbot --nginx -d fish.sourmilk.xyz
```

### Updating the app

The local source changes must be committed first. The deploy script refuses a
dirty worktree so that it cannot accidentally include unrelated local edits.
The current branch must track its Git upstream, and the droplet's repository
must already be checked out to that same branch.

Configure SSH access from the development machine and set the remote repository
path and PM2 process name. For example:

```sh
export DEPLOY_TARGET=fish-droplet
export REMOTE_APP_DIR=/path/to/FISHFISHFISH
export PM2_APP_NAME=fishfishfish
npm run deploy:manual
```

`DEPLOY_TARGET` is an SSH hostname or alias; the remote account must be able to
run Git, npm, PM2, and curl in the app checkout. Run PM2 as the same Linux user
that owns the process. The script runs tests and builds the client locally,
then commits only changed `client/dist` files with the message
`Build client for deployment`. It pushes the current branch; on the droplet it
checks for a clean worktree, pulls with fast-forward-only behavior, installs
production dependencies, restarts PM2, and checks `/health`. It does not copy
or overwrite `.env` or Google credentials. Review the build commit and confirm
the deploy output and logs:

```sh
curl --fail http://127.0.0.1:3005/health
curl --fail https://fish.sourmilk.xyz/health
pm2 status
pm2 logs fishfishfish --lines 100
```

The script requires Tweego only on the development machine. Generated files
under `client/dist/` are tracked in Git; other `dist/` folders remain ignored.
If source changes are made on the droplet, commit or otherwise safely preserve
them before deploying—the script intentionally refuses to pull over a dirty
remote worktree.

The current game and Player ID claims are saved in
`server/data/game-state.json`; PM2 restarts preserve them. This is a
single-instance deployment; do not run multiple app instances without adding
shared persistent state.

## Player join and reconnection

Each game has a unique six-character alphanumeric **Game ID**, generated when
a game is first initialized and whenever a new game begins. The current ID is
restored from the server save file after restarts, and is shown on the
dashboard and in server logs.

The spreadsheet values are **Player IDs**: they identify individual player
slots within the current game. The player enters a Player ID in the story's
join form. The client sends `game:join` with `{ "playerId": "..." }`. On
success, the server replies with the canonical Player ID and an opaque
`playerToken`, then places the socket in that player's `player:<playerId>`
Socket.IO room. Each Player ID can be claimed by only one player. A second
player receives `player_id_taken`; the form clears the input and asks them to
try another Player ID.

Socket.IO automatically retries a dropped connection. After a successful
join, the client stores the assigned Player ID and `playerToken` in
`sessionStorage`. When the socket reconnects, it resubmits both. The server
recognizes the existing claim, restores the socket to the player's room, and
marks the player connected. If the player disconnects, their Player ID remains
claimed and the dashboard reports them as disconnected; another player
cannot take that ID.

The client also stores the current Game ID in browser `localStorage`. On each
server connection, the server sends its current Game ID before the client
attempts to restore the player's claim. If the ID differs from the saved one,
the client clears its saved Player ID/token and calls SugarCube's restart API,
which returns the story to its start and reruns `StoryInit`. Starting a new
game sends the new Game ID to connected players and triggers the same restart.

The token is kept in the current browser tab's `sessionStorage` and on the
server in `server/data/game-state.json`. On server restart, the player's claim
and token remain valid, but the live socket connection starts disconnected;
the browser can reconnect using its saved token. The save file is ignored by
Git and should remain private because it contains player reconnect tokens.
Back it up securely if preserving the current game across droplet replacement
is important.

The initialized player variables `$name`, `$strength`, `$speed`, `$size`,
`$mutation`, and `$status` are saved in the same JSON state. Name input updates are sent
live; the client also synchronizes variables when a SugarCube passage changes.
The server validates and saves each update before broadcasting the changed
name to the dashboard. Run history, mutation, and the current pending food
decision are persisted alongside those variables. The shared initial values
for player variables are defined in `shared/player-variables.js`; keep them
aligned with the `StoryInit` assignments in
`client/project/twee/00-Start.twee`.

Each Player ID has a series of fish runs. The player chooses a name during
Character Selection; subsequent runs reuse that original name with a run
number, such as `Bob 2` and `Bob 3`. The server assigns retry names
automatically, and later variable synchronization cannot rename a run. Every
new run starts with strength and speed at the shared defaults and fish size
at `1`, while retaining the player's accumulated mutation. Each current-run
food record stores its name and `foodSize` points. Fish size is derived as
`1 + floor(sum(foodsEaten.foodSize) / 10)`: for example, totals of 0-9 points
give size 1, 10-19 give size 2, and 20-29 give size 3. Ordinary food contributes
its own `foodSize`; when prey is eaten, its full size is recorded as the
food's `foodSize`. The ordered food-name list is displayed in the
`00-Eaten-Fish` passage included in the shared stats passage.

The server validates each food choice and persists the result before the
client changes passage. Eating applies the food's strength, speed, and mutation
modifiers and records its size points. Declining does not add a food record and
reduces strength by the fish's current size. Strength is clamped at `0`; the
server records the effective stat change, marks the run dead when needed, and
routes death according to whether eating or declining caused it. If eating
caused the death, the client enters
`01-Death-By-Eating`; if declining food caused it, the client enters
`01-Death-001`. The death
passage shows each run newest-first as `fish name: food, food`; runs are
separated by a line containing `---`. A run with no foods eaten still shows
its fish name and colon, with the food list left blank. The server retains run
records as structured data; the client formats them for display. An in-progress
run is omitted from this history until its name is entered.

### Adding actions that change stats

Resolve stat-changing actions on the server, where authoritative player state
is available. After applying an action, set the player's persisted
`lastActionResult` with an action identifier, the associated food or `null`,
and a `changes` object containing effective integer deltas for `strength`,
`speed`, `mutation`, and `size`. Include every tracked stat in each result;
use `0` for stats the action did not change. Calculate deltas from authoritative
values immediately before and after the action, so clamping and derived-size
thresholds are reflected accurately. Size change is the difference between
derived sizes, not the food-size points consumed.

For a new action type, validate its choice on the server and record a
descriptive action identifier; never trust client-supplied stat changes.
Persist the result before broadcasting, and restore the previous state if the
save fails. Return the result through the player lifecycle so reconnects
restore it, and update the applicable stat-difference widgets and passages.
Add tests for valid and invalid choices, changed and unchanged stats, clamping
or derived-stat thresholds, persistence/restoration, and save-failure rollback.
When adding a tracked stat, update the result validator, normalizer,
clone/serialization paths, client restoration, and display widget together.

## Combat 1

Selecting Combat 1 immediately starts a server-owned round. The server randomly
selects two joined, named, living fish; the larger one is the predator, and
equal-size roles are randomized. The predator chooses Gulp it, Slurp it, or
Hear it out; the prey chooses Fight, Flee, or Give up. Both choices are
required before resolution. A failed Fight strength check or Flee speed check
kills the prey; the prey escapes only when its relevant stat is strictly higher
than the predator's. Hear it out lets a fighting or fleeing prey escape. Give
up always kills the prey. When the predator eats prey, including a surrender
or an equal-size matchup, it records the prey's name and full size in the
current run's food history. That full prey size contributes to the predator's
derived size using the normal ten-point threshold. The predator also gains
`max(1, floor(prey strength / 4))` strength and
`max(1, floor(prey speed / 4))` speed. The actual strength, speed, and size
deltas are recorded in `lastActionResult` for the stat widgets.

The dashboard's **Feeding time** button starts the next combat round: it
cancels unresolved choices, selects a fresh pair, and advances Feeding 2 offers
for the other active fish. Combat choices, round identity, stat-check results,
and per-player result-passage progress are persisted. Reconnecting clients
resume their server-assigned role and encounter passage; stale choices from
cancelled rounds are rejected. Each selected fish's previous action result is
cleared to a zero-delta combat result when the pair is assigned and synchronized
to the client; combat resolution replaces it with the final combat result.
The detailed flow and passage contract are in `docs/game-state-catalog.md`.

**Try Again** creates a fresh run for the same Player ID using the original
name followed by the next run number. It resets strength and speed, and carries
mutation and previous run history forward. The `01-Fish-New-Life` passage
shows the assigned name before continuing into the current mode. In Feeding 1
or Feeding 2, the new fish joins the active mode without changing shared mode
progress. In Combat 1, it receives a Feeding 2 offer when one is available and
otherwise waits for a future round. A dead prey can
resume its combat result passage after reconnecting until it continues; after
that, and on later mode changes, it returns to `01-Death-001`. Rejoining an
unstarted Player ID opens `00-Enter-Name`. Starting a new game resets all runs
and mutation to the `StoryInit` defaults.

## Dashboard status

The dashboard displays the current Game ID and one card per Player ID. Each
card shows:

- **Player status:** `Available` until an ID is claimed, then `Player joined`.
- **Connection status:** `Not connected` before a player joins, then
  `Connected` or `Disconnected` as the player's socket state changes.

Available player cards have a turquoise background. When a player joins, that
card changes to black and displays the matching numbered image from
`dashboard/img/`. Joined cards show the player's live `$status` as `STATUS: …`
at the top and the player's name at the bottom, with the image between them.
The initial `$status` value is `welcome`.

On desktop, the player cards are arranged in a four-column, three-row grid.
The first four players are on the top row; the middle row has players 5 and 6
on either side of a centered **Info Card** spanning two columns; the final
four players are on the bottom row. The Info Card matches the player cards'
height. On narrower screens, the grid adapts to two columns or a single column.
The dashboard header's **Game mode** selector is populated and validated by
the server. The game starts in **Character Selection**; after leaving that
mode, it cannot be selected again until a new game starts. Selecting **Feeding
1** serves the first food in its list. The header's **Feeding time** button
then advances to the next food, and the dashboard shows its position as
`current/total` (for example, `1/10`). The button is disabled after the last
item. Leaving and re-entering Feeding 1 restarts its list at the first item.
In **Feeding 2**, each player with an active fish receives an individually
selected, random food offer based on the current size as soon as the mode is
entered.
This initial offer does not count as a **Feeding time** click. A player's
offer history records foods offered by the server, whether or not the player
chooses to eat them.
Each size stays active for two **Feeding time** clicks, then advances to the
next distinct size in ascending order. The sequence stops at the largest size;
foods left unused at earlier sizes are not revisited. A player joining during
Feeding 2 chooses a fish name first, then receives an offer at the current
size. Player cards show only that player's offered food name, and the Info
Card displays the numbered fish images as a floating aquarium. The header
shows the current size and click progress. After the final size's two clicks,
the button remains enabled but further clicks do not change state and report
that no new foods are available. An active fish that starts a new run during
Feeding 2 has its own encountered-food pool reset and receives a fresh offer
without changing the shared size or click progress. The Feeding 2 passage
currently remains a placeholder for future story work.

Combat 1 selects two active named fish when entered. Fish size assigns the
predator; ties are broken randomly. Both participants choose before the server
resolves the encounter. Fight checks strength, Flee checks speed, Give up
always kills the prey, and the prey escapes a check only when its stat is
strictly higher. A deceased prey contributes its name and size to the
predator's current-run food history and size. Other fish receive Feeding 2
offers. The dashboard's **Feeding time** button cancels any unresolved
encounter, selects a new pair, and advances Feeding 2 progression for the
non-combatants.

### Client food interaction contract

When reviewing or changing the client food system, preserve the separation
between server-owned food decisions and client-side presentation:

- `client/src/scripts/client.js` owns the Socket.IO/SugarCube bridge.
  `currentFood` is a SugarCube presentation cache, not the authority for which
  food may be resolved. The server assigns the offer on mode entry, new-run
  start, or a `feeding:food` event; the client updates `currentFood` from the
  corresponding acknowledgement or event and navigates to the supplied or
  mode-appropriate passage.
- `client/project/twee/02-FeedingOne.twee` and
  `client/project/twee/03-FeedingTwo.twee` display `currentFood` and send only
  the player's `eat` or `decline` intent through
  `FishGame.resolveFood()`. Keep the offer/result passages aligned between
  modes, and treat their text as presentation rather than game-state updates.
- `resolveFood()` submits the intent and displayed food as the expected offer.
  The server validates that it matches the player's pending offer and active
  mode, applies the result, persists it, then acknowledges with updated
  variables, run history, food, and destination passage. The client should
  update SugarCube state and navigate only after a successful acknowledgement;
  errors must leave the player on the current passage and be shown to them.
- A prepared new run is unnamed until the player submits a non-blank name.
  The client validates this input for feedback, but the server is the
  integrity boundary: it rejects food decisions for an unnamed run. Preserve
  this guard so a run cannot eat, decline food, or die before its name is
  recorded.
- On join/reconnect and run start/prepare responses, restore server-provided
  lifecycle data and clear stale `currentFood` when the server sends `null`.
  Do not synchronize `currentFood` as a player variable or infer an offer from
  passage history.

When changing this flow, review `client/src/scripts/client.js`, both feeding
story files, `server/classes/game_state.js`, and the `player:food:resolve`
handler in `server/socket_handlers.js` together. Add tests for invalid/stale
offers, unnamed-run rejection, persisted results, and correct passage
navigation; update `docs/game-state-catalog.md` when ownership or
synchronization behavior changes.

### Adding a game mode

Use this file map as the starting point when adding or changing a mode:

| Concern | Main files |
|---|---|
| Mode IDs, labels, entry passages, placeholder text, and built-in control flags | `server/game_modes.js` |
| Active mode, validation, shared mode state, reset behavior, persistence, and save restoration | `server/classes/game_state.js` |
| Mode transitions, feeding actions, authentication, persistence-before-broadcast, and player/dashboard events | `server/socket_handlers.js` |
| Player passage navigation, mode-specific offer handling, and SugarCube variables | `client/src/scripts/client.js` |
| Mode-specific player cards, Info Card, controls, and animation | `dashboard/dashboard.js`, `dashboard/dashboard.css`, `dashboard/index.html` |
| Story passages and player-facing interaction | `client/project/twee/*.twee` |
| Google Sheets ingestion, when a mode adds or changes a data source | `server/google_sheets.js`, `server/index.js` |
| Mode behavior and ownership documentation | `docs/game-state-catalog.md` |

#### Implementation checklist

1. **Define the mode.** Add a stable, unique `id` and dashboard `label` in
   `server/game_modes.js`. Set the entry `passage`, placeholder `infoText`,
   and `hasFeedingControl` as appropriate. These fields describe shared
   behavior; mode-specific state transitions and controls still need explicit
   server handling.
2. **Specify entry, re-entry, and reset semantics.** Decide what happens on
   the first transition into a mode, selecting the already-active mode,
   leaving and returning, starting a new game, and restoring a saved game.
   The same-mode selection is a no-op by design; do not reset or replay entry
   behavior unless that is an intentional product change.
3. **Keep authority on the server.** `GameState` validates mode IDs and owns
   shared state. When adding state, normalize and validate it, initialize and
   reset it deliberately, include it in `getPersistentState()`, restore it
   safely from saves, and include it in mode-transition snapshots so failed
   saves can roll back. Consider migration for existing `game-state.json`
   saves when adding required persisted fields.
4. **Wire socket behavior end to end.** In `server/socket_handlers.js`,
   authenticate dashboard actions, validate that the requested action is
   valid for the active mode, and serialize state-changing writes through
   `gameStateWrites`. Save successfully before broadcasting. Send only
   player-specific data to that player's `player:<id>` room; send the
   dashboard a snapshot sufficient to render all cards. Include mode and
   current player data in `game:join` so reconnecting players restore the
   right story state. A late-joining player may need an explicit assignment
   path.
5. **Update the player story contract.** Add or edit the `.twee` file and
   passage referenced by the mode catalog. Keep the filename, passage name,
   server metadata, client navigation, and tests aligned. The client navigates
   to the server-provided entry passage and stores the player's current offer
   in SugarCube state when applicable. Keep mode-specific offer state separate
   from shared variables unless it truly is a per-player variable.
6. **Update dashboard rendering.** Use server mode state to render the Info
   Card and controls. For player-specific displays, put the offer in each
   player's dashboard snapshot and branch card rendering on the active mode.
   If changing the mode changes the card layout, rerender cards on mode-state
   updates as well as on player-state updates. UI state is presentation only;
   the server remains authoritative.
7. **If adding a Sheets data source,** use the existing food validation where
   the schema matches, load and validate all required worksheets before
   replacing the active game, and persist the loaded data if gameplay must
   remain stable across server restarts. Update startup restoration and new
   game refresh/migration paths together.
8. **Test and document the behavior.** Add targeted coverage for valid and
   invalid transitions, same-mode no-op, re-entry/reset behavior, save
   restoration and rollback, join/rejoin synchronization, authorization,
   broadcasts, per-player isolation, and UI-specific state. Update the Game
   State Catalog and relevant README description. Run `npm test`,
   `npm run build:client`, and `git diff --check`.

The current story sources are `client/project/twee/02-FeedingOne.twee`
(passages include `02-Food-001`) and
`client/project/twee/03-FeedingTwo.twee` (entry passage `03-Food-001`).
Feeding 1 uses a shared, sequential food selection; Feeding 2 has server-owned
per-player offers and its own size progression. Do not treat either behavior
as a generic default for new modes. **Feeding time** is explicitly handled for
the two feeding modes; adding another mode to its dropdown does not
automatically define what that button should do there.

Across all modes, if the dashboard loses its server connection, it keeps the
player cards and Info Card as last displayed rather than replacing them with
empty or placeholder content. The header and connection indicators may still
change to reflect the disconnection. After reconnecting, the dashboard
resubscribes and displays the latest state received from the server.

The dashboard subscribes with `dashboard:subscribe` and receives the Game ID
and Player ID state through `dashboard:state`. The server broadcasts changes
to connected dashboard clients.

The authenticated dashboard's **Stop everything** toggle routes joined
players to `00-Holding` and restores each player's saved server-routed passage
when resumed. Players who join or reconnect during the hold also enter
`00-Holding`. This is a presentation redirect, not a game pause: gameplay and
dashboard controls remain active, and clients defer passage navigation while
continuing to receive server updates. The hold and return passages are kept in
memory only, so they clear on server restart or when a new game starts.

The dashboard requires the password `jasper` to subscribe to game state and
start a new game. Set `DASHBOARD_PASSWORD` in the server environment to
override it. A new game is started from the dashboard's **New game** button
after a confirmation. The server reloads and validates the Player IDs from
Google Sheets, generates a new Game ID, saves the new game state, notifies
joined players, and replaces the previous saved state. This
supports adding or changing IDs in the sheet between games. If the read or
validation fails, the current game is left intact and the dashboard reports
the refresh failure. Player clients clear their saved Player ID and token and
return to the join form. The dashboard password is a simple development gate;
deploy behind HTTPS and change the default before exposing the app publicly.

## Current scope

The active Game ID, Player ID registry, and claim tokens are persisted to a
server-side JSON file; live socket connection state remains in memory. Google
Sheets worksheet index 0 supplies Player IDs and colors; indexes 2 and 3
supply the Feeding 1 and Feeding 2 food databases respectively (name, food
size, speed, strength, and mutation modifiers, plus flavor text). The sheet's
`Size` column maps to `foodSize` in application food records; it is distinct
from the player's `size` variable. Both food lists
are loaded together when a game is first initialized and whenever a new game
starts, then saved in `server/data/game-state.json` for server-side game logic.
Older saved games are upgraded by loading a missing food database from Sheets.
The `writeStateToGSheet` helper is not wired into gameplay. Database-backed
multi-instance coordination remains future work.

The authenticated dashboard's **Feeding time** control is available in
**Feeding 1** and **Feeding 2**. In Feeding 1, it serves the next unserved food
item in worksheet order and sends it to joined player clients; each item is
served at most once during a visit to Feeding 1. The dashboard shows the
selected item's position as `current/total`, and **Feeding time** is disabled
once the list is exhausted. The next worksheet row and served items are saved,
so progress continues after a server restart. Leaving and re-entering Feeding 1
restarts the list at the first item.
Each client enters passage `02-Food-001`; choosing **Eat this** shows the
selected item's strength, speed, and mutation modifiers plus its flavor text.
Feeding 2 offers are stored separately per player and persist across server
restarts. Entering Feeding 2 resets offer histories and restarts its size
sequence.
