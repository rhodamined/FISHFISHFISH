(() => {
  const grid = document.querySelector('#game-grid');
  const loginForm = document.querySelector('#dashboard-login-form');
  const passwordInput = loginForm.elements.namedItem('password');
  const authStatus = document.querySelector('#dashboard-auth-status');
  const socketStatus = document.querySelector('#socket-status');
  const newGameButton = document.querySelector('#new-game-button');
  const feedingTimeButton = document.querySelector('#feeding-time-button');
  const feedingStatus = document.querySelector('#feeding-status');
  const gameIdInfo = document.querySelector('#game-id-info');
  const gameIdDisplay = document.querySelector('#game-id');
  const statusDisplayControl = document.querySelector('#status-display-control');
  const statusDisplayMode = document.querySelector('#status-display-mode');
  const statusDisplayStatus = document.querySelector('#status-display-status');
  const statusDisplayModes = new Set(['full', 'dots', 'hidden']);
  let currentStatusDisplayMode = 'full';
  let currentFood = null;

  const applyStatusDisplayMode = (mode) => {
    if (!statusDisplayModes.has(mode)) return;
    currentStatusDisplayMode = mode;
    statusDisplayMode.value = mode;
    grid.querySelectorAll('.game-statuses').forEach((statuses) => {
      statuses.dataset.displayMode = mode;
    });
  };

  // Render the current game ID and player availability as dashboard cards.
  const renderGames = (state) => {
    if (!state || typeof state.gameID !== 'string' || !Array.isArray(state.players)) return;
    gameIdDisplay.textContent = state.gameID;
    grid.replaceChildren();

    state.players.forEach((player, index) => {
      const playerSlot = document.createElement('div');
      playerSlot.className = 'player-slot';

      const card = document.createElement('article');
      card.className = `game-card player-card is-${player.status}`;

      if (player.cardState === 'welcome') {
        const welcome = document.createElement('div');
        welcome.className = 'welcome-content';

        const welcomeTitle = document.createElement('strong');
        welcomeTitle.className = 'welcome-status';
        // welcomeTitle.textContent = `STATUS: ${(player.playerVariableStatus || '').toUpperCase()}`;
        welcomeTitle.textContent = `> ${(player.playerVariableStatus || '').toUpperCase()}`;

        // const playerImage = document.createElement('img');
        // playerImage.className = 'player-image';
        // playerImage.src = `/dashboard/img/${index + 1}.png`;
        // playerImage.alt = `Fish ${index + 1}`;
        // playerImage.loading = 'lazy';

        const playerVideo = document.createElement('video');
        playerVideo.className = 'player-video';
        playerVideo.src = '/dashboard/video/1.mp4';
        playerVideo.autoplay = true;
        playerVideo.loop = true;
        playerVideo.muted = true;
        playerVideo.playsInline = true;
        playerVideo.setAttribute('aria-label', `Fish ${index + 1}`);

        const playerName = document.createElement('span');
        playerName.className = 'welcome-name';
        playerName.textContent = player.playerName || '';
        if (player.color) playerName.style.color = player.color;

        // welcome.append(welcomeTitle, playerImage, playerName);
        welcome.append(welcomeTitle, playerVideo, playerName);
        card.append(welcome);
      } else {
        const instruction = document.createElement('div');
        instruction.className = 'player-instruction';

        const enterCode = document.createElement('span');
        enterCode.className = 'instruction-text';
        enterCode.textContent = 'ENTER';

        const playerId = document.createElement('strong');
        playerId.className = 'player-id';
        playerId.textContent = player.playerId.toUpperCase();
        if (player.color) playerId.style.color = player.color;

        const joinPlayer = document.createElement('span');
        joinPlayer.className = 'instruction-text';
        joinPlayer.textContent = `TO JOIN`;
        // joinPlayer.textContent = `TO JOIN PLAYER ${index + 1}`;

        instruction.append(enterCode, playerId, joinPlayer);
        card.append(instruction);
      }

      const playerStatus = document.createElement('span');
      playerStatus.className = `game-status player-status is-${player.status}`;
      playerStatus.textContent = player.status === 'joined' ? 'joined' : 'available';

      const connectionStatus = document.createElement('span');
      connectionStatus.className = `game-status connection-status is-${player.connectionStatus.replaceAll(' ', '-')}`;
      connectionStatus.textContent = player.connectionStatus === 'not joined'
        ? 'not connected'
        : player.connectionStatus === 'connected' ? 'connected' : 'disconnected';

      const statuses = document.createElement('div');
      statuses.className = 'game-statuses';
      statuses.append(playerStatus, connectionStatus);

      playerSlot.append(card, statuses);
      grid.append(playerSlot);

      if (index === 4) {
        const infoCard = document.createElement('article');
        infoCard.className = 'game-card info-card';

        const infoTitle = document.createElement('h2');
        infoTitle.id = 'info-card-title';
        infoTitle.textContent = 'FISH GAME';
        infoCard.append(infoTitle);

        const infoFood = document.createElement('p');
        infoFood.id = 'feeding-food';
        infoFood.setAttribute('role', 'status');
        infoFood.setAttribute('aria-live', 'polite');
        infoCard.append(infoFood);
        grid.append(infoCard);
      }
    });
    applyStatusDisplayMode(currentStatusDisplayMode);
    renderFeedingFood(currentFood);
  };

  if (typeof window.io !== 'function') {
    socketStatus.textContent = 'SOCKET.IO UNAVAILABLE';
    socketStatus.className = 'socket-status is-disconnected';
    authStatus.textContent = 'Unable to load the dashboard connection.';
    return;
  }

  const socket = window.io();
  let dashboardPassword = '';
  let authenticated = false;

  // Authenticate this dashboard socket before requesting game state or reset controls.
  const authenticate = (password) => {
    authStatus.textContent = 'Checking password...';
    socket.timeout(5000).emit('dashboard:authenticate', { password }, (timeoutError, response) => {
      if (timeoutError || !response?.ok) {
        authenticated = false;
        dashboardPassword = '';
        loginForm.hidden = false;
        feedingTimeButton.hidden = true;
        newGameButton.disabled = true;
        feedingTimeButton.disabled = true;
        gameIdInfo.hidden = true;
        statusDisplayControl.hidden = true;
        statusDisplayMode.disabled = true;
        authStatus.textContent = timeoutError
          ? 'The server did not respond. Please try again.'
          : 'Incorrect password.';
        return;
      }

      authenticated = true;
      dashboardPassword = password;
      passwordInput.value = '';
      loginForm.hidden = true;
      feedingTimeButton.hidden = false;
      gameIdInfo.hidden = false;
      statusDisplayControl.hidden = false;
      statusDisplayMode.disabled = false;
      newGameButton.disabled = false;
      feedingTimeButton.disabled = false;
      socket.emit('dashboard:subscribe');
    });
  };

  // Submit the password through Socket.IO; it is checked by the server, not bundled in the client.
  loginForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!socket.connected) {
      authStatus.textContent = 'Not connected to the server.';
      return;
    }

    authenticate(passwordInput.value);
  });

  // Ask the server to serve the next food in worksheet order.
  feedingTimeButton.addEventListener('click', () => {
    if (!authenticated) return;

    feedingTimeButton.disabled = true;
    feedingStatus.textContent = 'Choosing food...';
    socket.timeout(10000).emit('dashboard:feeding-time', (timeoutError, response) => {
      feedingTimeButton.disabled = !authenticated;
      if (timeoutError || !response?.ok) {
        feedingStatus.textContent = response?.error === 'no_food_available'
          ? 'No more food items are available.'
          : response?.error === 'state_save_failed'
            ? 'Could not save the feeding selection.'
            : 'Unable to start feeding time.';
        return;
      }

      feedingStatus.textContent = `Feeding time! Size ${response.food.size}.`;
      renderFeedingFood(response.food);
    });
  });

  const renderFeedingFood = (food) => {
    currentFood = food ? { ...food } : null;
    const infoFood = document.querySelector('#feeding-food');
    const infoTitle = document.querySelector('#info-card-title');
    if (infoFood) infoFood.textContent = currentFood?.name || '';
    if (infoTitle) infoTitle.hidden = Boolean(currentFood);
  };

  statusDisplayMode.addEventListener('change', () => {
    const previousMode = statusDisplayMode.dataset.savedMode || 'full';
    const requestedMode = statusDisplayMode.value;
    statusDisplayMode.disabled = true;
    socket.timeout(5000).emit(
      'dashboard:status-style:set',
      { mode: requestedMode },
      (timeoutError, response) => {
        if (timeoutError || !response?.ok) {
          statusDisplayMode.value = previousMode;
          statusDisplayStatus.textContent = 'Could not save status display preference.';
          statusDisplayMode.disabled = !authenticated;
          return;
        }

        statusDisplayStatus.textContent = '';
        statusDisplayMode.dataset.savedMode = response.mode;
        statusDisplayMode.disabled = !authenticated;
        applyStatusDisplayMode(response.mode);
      },
    );
  });

  // Start a new game only after the dashboard operator confirms the reset.
  newGameButton.addEventListener('click', () => {
    if (!authenticated || !window.confirm('Start a new game? All players will need to sign in again.')) {
      return;
    }

    newGameButton.disabled = true;
    feedingTimeButton.disabled = true;
    authStatus.textContent = 'Starting a new game...';
    socket.timeout(10000).emit('game:new', (timeoutError, response) => {
      newGameButton.disabled = !authenticated;
      feedingTimeButton.disabled = !authenticated;
      if (!timeoutError && response?.ok) {
        renderFeedingFood(null);
        feedingStatus.textContent = '';
      }
      authStatus.textContent = timeoutError || !response?.ok
        ? response?.error === 'sync_failed'
          ? 'Unable to refresh player IDs. The current game was not reset.'
          : response?.error === 'reset_failed'
          ? 'Player IDs refreshed, but players could not all be reset.'
          : 'Unable to start a new game.'
        : 'New game started.';
    });
  });

  // Reauthenticate after automatic Socket.IO reconnection before subscribing again.
  socket.on('connect', () => {
    socketStatus.textContent = 'CONNECTED TO SERVER';
    socketStatus.className = 'socket-status is-connected';
    if (dashboardPassword) authenticate(dashboardPassword);
    else {
      loginForm.hidden = false;
      feedingTimeButton.hidden = true;
      authStatus.textContent = 'Enter the dashboard password to view player IDs.';
    }
  });

  // Update every card when the server sends an initial snapshot or a join/reset update.
  socket.on('dashboard:state', renderGames);
  socket.on('dashboard:feeding-food', (payload) => renderFeedingFood(payload?.food));
  socket.on('dashboard:status-style', (payload) => {
    if (!statusDisplayModes.has(payload?.mode)) return;
    statusDisplayMode.dataset.savedMode = payload.mode;
    statusDisplayStatus.textContent = '';
    applyStatusDisplayMode(payload.mode);
  });
  socket.on('disconnect', () => {
    socketStatus.textContent = 'RECONNECTING TO SERVER';
    socketStatus.className = 'socket-status is-connecting';
    authenticated = false;
    newGameButton.disabled = true;
    feedingTimeButton.disabled = true;
    feedingTimeButton.hidden = true;
    renderFeedingFood(null);
    feedingStatus.textContent = '';
    gameIdInfo.hidden = true;
    statusDisplayControl.hidden = true;
    statusDisplayMode.disabled = true;
    authStatus.textContent = 'Disconnected - reconnecting...';
  });
  socket.on('connect_error', () => {
    socketStatus.textContent = 'SERVER CONNECTION FAILED';
    socketStatus.className = 'socket-status is-disconnected';
  });
})();
