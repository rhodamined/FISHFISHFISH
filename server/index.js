require('dotenv').config();

const path = require('node:path');
const express = require('express');
const { createServer } = require('node:http');
const { Server } = require('socket.io');
const registerSocketHandlers = require('./socket_handlers');
const GameState = require('./classes/game_state');
const StateStore = require('./state_store');
const { DashboardConfigStore } = require('./dashboard_config_store');
const { readGameDataFromGSheet } = require('./google_sheets');

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);
const clientDist = path.resolve(__dirname, '../client/dist');
const dashboardDirectory = path.resolve(__dirname, '../dashboard');
const port = process.env.PORT || 3005;
const host = process.env.HOST || '127.0.0.1';
const gameState = new GameState();
const stateStore = new StateStore(path.join(__dirname, 'data', 'game-state.json'));
const dashboardConfigStore = new DashboardConfigStore(path.join(__dirname, 'data', 'config.json'));
const dashboardConfig = { version: 1, statusDisplayMode: 'full' };

if (process.env.NODE_ENV === 'production'
  && (!process.env.DASHBOARD_PASSWORD || process.env.DASHBOARD_PASSWORD === 'jasper')) {
  throw new Error('Set a non-default DASHBOARD_PASSWORD before running in production.');
}

app.use(express.static(clientDist));
app.use('/dashboard', express.static(dashboardDirectory));
// Expose a lightweight endpoint for local and deployment health checks.
app.get('/health', (req, res) => {
  res.json({ ok: true });
});
// Serve the separate live game dashboard.
app.get('/dashboard', (req, res, next) => {
  res.sendFile(path.join(dashboardDirectory, 'index.html'), (error) => {
    if (error) next(error);
  });
});
// Serve the generated Tweego story as the application entry point.
app.get('/', (req, res, next) => {
  // Pass file errors to Express so a missing build is reported as an error.
  res.sendFile(path.join(clientDist, 'index.html'), (error) => {
    if (error) next(error);
  });
});

// Restore saved game state, or initialize it from Sheets before accepting clients.
async function startServer() {
  const savedDashboardConfig = await dashboardConfigStore.load();
  if (savedDashboardConfig) {
    Object.assign(dashboardConfig, savedDashboardConfig);
  } else {
    await dashboardConfigStore.save(dashboardConfig);
  }

  const savedState = await stateStore.load();
  if (savedState) {
    let migratedSavedState = false;
    if (!Array.isArray(savedState.foodDatabase)
      || !Array.isArray(savedState.feedingTwoFoodDatabase)) {
      const gameData = await readGameDataFromGSheet({ includeFishParts: false });
      if (!Array.isArray(savedState.foodDatabase)) {
        savedState.foodDatabase = gameData.foodDatabase;
      }
      if (!Array.isArray(savedState.feedingTwoFoodDatabase)) {
        savedState.feedingTwoFoodDatabase = gameData.feedingTwoFoodDatabase;
      }
      migratedSavedState = true;
      console.info(`[Google Sheets] Loaded food worksheets to upgrade the saved game state.`);
    }
    gameState.restorePersistentState(savedState);
    if (migratedSavedState) {
      await stateStore.save(gameState.getPersistentState());
    }
    console.info(`[Game ${gameState.gameID}] Restored saved game state with ${savedState.players.length} player IDs.`);
  } else {
    const gameData = await readGameDataFromGSheet();
    gameState.startNewGame(
      gameData.players,
      gameData.foodDatabase,
      gameData.feedingTwoFoodDatabase,
      gameData.fishPartsDatabase,
    );
    await stateStore.save(gameState.getPersistentState());
    console.info(`[Google Sheets] Sync successful for game ${gameState.gameID}: loaded ${gameData.players.length} player IDs, ${gameData.fishPartsDatabase.length} fish parts, ${gameData.foodDatabase.length} Feeding 1 foods, and ${gameData.feedingTwoFoodDatabase.length} Feeding 2 foods.`);
  }
  registerSocketHandlers(
    io,
    gameState,
    readGameDataFromGSheet,
    (state) => stateStore.save(state),
    dashboardConfig,
    (config) => dashboardConfigStore.save(config),
  );

  // Start serving the story and its Socket.IO endpoint on the same port.
  await new Promise((resolve, reject) => {
    const onListening = () => {
      httpServer.off('error', onError);
      console.info(`[Game ${gameState.gameID}] FISHFISHFISH server listening on ${host}:${port}`);
      resolve();
    };
    const onError = (error) => {
      httpServer.off('listening', onListening);
      reject(error);
    };

    httpServer.once('listening', onListening);
    httpServer.once('error', onError);
    httpServer.listen(port, host);
  });
}

startServer().catch((error) => {
  console.error('Unable to initialize the FISHFISHFISH server.', error);
  process.exitCode = 1;
});
