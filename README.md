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

The initialized player variables `$name`, `$strength`, `$speed`, and `$status`
are saved in the same JSON state. Name input updates are sent live; the client
also synchronizes variables when a SugarCube passage changes. The server
validates and saves each update before broadcasting the changed name to the
dashboard. Rejoining restores the saved values and sends players with a saved
name to `01-Fish-002`; players without a saved name go to `01-Fish-001`.
Starting a new game resets variables to the story's `StoryInit` defaults.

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
**Feeding 2** and **Combat 1** currently show
placeholders in the Info Card and have placeholder player passages.

### Adding a game mode

Game modes are defined centrally in `server/game_modes.js`. To add a mode,
give it a stable, unique `id`, a dashboard `label`, a player-story `passage`
(or `null` if players should stay in their current flow), `infoText` for
placeholder Info Card content, and set `hasFeedingControl` if it should show
the existing **Feeding time** control. The dashboard gets its mode options and
active-mode state from the server, so do not add a separate client-side mode
list or trust a client request to validate a mode.

Add the corresponding passage to `client/project/twee/` and ensure it is
included in the client build. On a successful mode change, the server sends
the active mode to joined players; the client navigates to the passage named
by that server-provided mode. Rejoining players also receive the active mode
and are routed to its passage. Keep mode IDs and passage names consistent
between the server catalog, story, and tests.

Mode selection and behavior belong on the server. Update `GameState` when a
mode needs shared state: define its initial/reset behavior, include it in
persistent state, validate it when restoring saves, and capture/restore it if
a transition must roll back after a failed save. Handle mode-specific socket
actions only after authentication and active-mode validation; serialize
state-changing writes through the existing `gameStateWrites` queue, persist
before broadcasting, and send the resulting state to the dashboard and joined
players. Existing **Feeding time** is specifically gated to `feeding-1`; a new
mode should not reuse that action unless its behavior is intentionally the
same.

For dashboard presentation, update the shared mode metadata and keep the
Info Card and controls in sync with mode state. Add client-side controls and
server-side handlers for any new interactions rather than making UI state
authoritative. Add tests for mode selection/validation, re-entry and reset
semantics, persistence/rollback when applicable, player navigation on mode
change and rejoin, and any controls or broadcasts. Update the [Game State
Catalog](./docs/game-state-catalog.md) with the mode's behavior and state
ownership.

Across all modes, if the dashboard loses its server connection, it keeps the
player cards and Info Card as last displayed rather than replacing them with
empty or placeholder content. The header and connection indicators may still
change to reflect the disconnection. After reconnecting, the dashboard
resubscribes and displays the latest state received from the server.

The dashboard subscribes with `dashboard:subscribe` and receives the Game ID
and Player ID state through `dashboard:state`. The server broadcasts changes
to connected dashboard clients.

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
Sheets worksheet index 0 supplies Player IDs and colors, while worksheet index
2 supplies the food database (name, size, speed, strength, and mutation
modifiers, plus flavor text). Both datasets are loaded together when a game is
first initialized and whenever a new game starts, then saved in
`server/data/game-state.json` for server-side game logic. The
`writeStateToGSheet` helper is not wired into gameplay. Database-backed
multi-instance coordination remains future work.

The authenticated dashboard's **Feeding time** control is available in
**Feeding 1**. It serves the next unserved food item in worksheet order and
sends it to joined player clients; each item is served at most once during a
visit to Feeding 1. The dashboard shows the selected item's position as
`current/total`, and **Feeding time** is disabled once the list is exhausted.
The next worksheet row and served items are saved, so progress continues after
a server restart. Leaving and re-entering Feeding 1 restarts the list at the
first item.
Each client enters passage `02-Food-001`; choosing **Eat this** shows the
selected item's strength, speed, and mutation modifiers plus its flavor text.
