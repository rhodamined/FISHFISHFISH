(() => {
  const grid = document.querySelector('#game-grid');
  const loginForm = document.querySelector('#dashboard-login-form');
  const passwordInput = loginForm.elements.namedItem('password');
  const authStatus = document.querySelector('#dashboard-auth-status');
  const socketStatus = document.querySelector('#socket-status');
  const newGameButton = document.querySelector('#new-game-button');
  const feedingTimeButton = document.querySelector('#feeding-time-button');
  const feedingStatus = document.querySelector('#feeding-status');
  const stopEverythingButton = document.querySelector('#stop-everything-button');
  const stopEverythingStatus = document.querySelector('#stop-everything-status');
  const gameIdInfo = document.querySelector('#game-id-info');
  const gameIdDisplay = document.querySelector('#game-id');
  const statusDisplayControl = document.querySelector('#status-display-control');
  const statusDisplayMode = document.querySelector('#status-display-mode');
  const statusDisplayStatus = document.querySelector('#status-display-status');
  const gameModeControl = document.querySelector('#game-mode-control');
  const gameModeSelect = document.querySelector('#game-mode');
  const statusDisplayModes = new Set(['full', 'dots', 'hidden']);
  const aquariumLayouts = new Map();
  let currentStatusDisplayMode = 'full';
  let modeOptions = [];
  let dashboardState = null;
  let feedingTwoExhausted = false;
  let activeMode = {
    id: 'character-selection',
    label: 'Character Selection',
    infoText: null,
    hasFeedingControl: false,
    characterSelectionLocked: false,
  };
  let currentFood = null;
  let feedingProgress = { index: 0, total: 0 };
  let stopEverythingHeld = false;
  let stopEverythingPending = false;

  const createAquariumImage = (index, player) => {
    let layout = aquariumLayouts.get(index);
    if (!layout) {
      layout = {
        left: `${5 + Math.random() * 75}%`,
        top: `${10 + Math.random() * 60}%`,
        duration: `${7 + Math.random() * 9}s`,
        delay: `${Math.random() * -12}s`,
        drift: `${-24 + Math.random() * 48}px`,
        rotation: `${-25 + Math.random() * 50}deg`,
      };
      aquariumLayouts.set(index, layout);
    }

    const image = document.createElement('img');
    image.className = 'aquarium-fish';
    image.src = player.dead
      ? `/dashboard/img/dead_${index + 1}.png`
      : `/dashboard/img/${index + 1}.png`;
    image.alt = player.dead ? `Dead fish ${index + 1}` : `Fish ${index + 1}`;
    image.style.setProperty('--fish-left', layout.left);
    image.style.setProperty('--fish-top', layout.top);
    image.style.setProperty('--float-duration', layout.duration);
    image.style.setProperty('--float-delay', layout.delay);
    image.style.setProperty('--float-drift', layout.drift);
    image.style.setProperty('--float-rotation', layout.rotation);
    return image;
  };

  const applyStatusDisplayMode = (mode) => {
    if (!statusDisplayModes.has(mode)) return;
    currentStatusDisplayMode = mode;
    statusDisplayMode.value = mode;
    grid.querySelectorAll('.game-statuses').forEach((statuses) => {
      statuses.dataset.displayMode = mode;
    });
  };

  const renderStopEverything = (held) => {
    stopEverythingHeld = held;
    stopEverythingButton.textContent = held ? 'Resume everyone' : 'Stop everything';
    stopEverythingButton.setAttribute('aria-pressed', String(held));
    stopEverythingButton.disabled = !authenticated || stopEverythingPending;
  };

  // Render the current game ID and player availability as dashboard cards.
  const renderGames = (state) => {
    if (!state || typeof state.gameID !== 'string' || !Array.isArray(state.players)) return;
    dashboardState = state;
    gameIdDisplay.textContent = state.gameID;
    grid.replaceChildren();

    state.players.forEach((player, index) => {
      const playerSlot = document.createElement('div');
      playerSlot.className = 'player-slot';

      const card = document.createElement('article');
      card.className = `game-card player-card is-${player.status}`;

      if (activeMode.id === 'feeding-2' || activeMode.id === 'combat-1') {
        card.classList.add('is-feeding-two');
        const offer = document.createElement('p');
        offer.className = 'player-food-offer';
        offer.textContent = player.combatRole
          ? `COMBAT: ${player.combatRole.toUpperCase()}`
          : player.feedingTwoOffer?.name || '';
        card.append(offer);
      } else if (player.cardState === 'welcome') {
        const welcome = document.createElement('div');
        welcome.className = 'welcome-content';

        const welcomeTitle = document.createElement('strong');
        welcomeTitle.className = 'welcome-status';
        // welcomeTitle.textContent = `STATUS: ${(player.playerVariableStatus || '').toUpperCase()}`;
        welcomeTitle.textContent = `> ${(player.playerVariableStatus || '').toUpperCase()}`;

        const playerImage = document.createElement('img');
        playerImage.className = player.dead
          ? 'player-image is-dead'
          : 'player-image';
        playerImage.src = player.dead
          ? `/dashboard/img/dead_${index + 1}.png`
          : `/dashboard/img/${index + 1}.png`;
        playerImage.alt = player.dead ? `Dead fish ${index + 1}` : `Fish ${index + 1}`;
        playerImage.loading = 'lazy';

        // const playerVideo = document.createElement('video');
        // playerVideo.className = 'player-video';
        // playerVideo.src = '/dashboard/video/1.mp4';
        // playerVideo.autoplay = true;
        // playerVideo.loop = true;
        // playerVideo.muted = true;
        // playerVideo.playsInline = true;
        // playerVideo.setAttribute('aria-label', `Fish ${index + 1}`);

        const playerName = document.createElement('span');
        playerName.className = 'welcome-name';
        playerName.textContent = player.playerName || '';
        if (player.color) playerName.style.color = player.color;

        if (player.dead) {
          welcome.append(welcomeTitle, playerName, playerImage);
        } else {
          welcome.append(welcomeTitle, playerImage, playerName);
        }
        // welcome.append(welcomeTitle, playerVideo, playerName);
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
        infoCard.append(infoTitle);

        const infoFood = document.createElement('p');
        infoFood.id = 'feeding-food';
        infoFood.setAttribute('role', 'status');
        infoFood.setAttribute('aria-live', 'polite');
        infoCard.append(infoFood);
        const aquarium = document.createElement('div');
        aquarium.id = 'feeding-two-aquarium';
        aquarium.className = 'feeding-two-aquarium';
        state.players.forEach((fish, fishIndex) => {
          aquarium.append(createAquariumImage(fishIndex, fish));
        });
        infoCard.append(aquarium);
        grid.append(infoCard);
      }
    });
    applyStatusDisplayMode(currentStatusDisplayMode);
    renderModeDisplay();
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
        stopEverythingPending = false;
        dashboardPassword = '';
        loginForm.hidden = false;
        gameModeControl.hidden = true;
        gameModeSelect.disabled = true;
        feedingTimeButton.hidden = true;
        stopEverythingButton.hidden = true;
        newGameButton.disabled = true;
        feedingTimeButton.disabled = true;
        stopEverythingButton.disabled = true;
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
      gameModeControl.hidden = false;
      gameIdInfo.hidden = false;
      statusDisplayControl.hidden = false;
      statusDisplayMode.disabled = false;
      newGameButton.disabled = false;
      stopEverythingButton.hidden = false;
      stopEverythingButton.disabled = false;
      renderModeDisplay();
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

  const renderModeOptions = () => {
    const selectedMode = activeMode.id;
    gameModeSelect.replaceChildren();
    modeOptions.forEach(({ id, label }) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = label;
      option.disabled = id === 'character-selection' && activeMode.characterSelectionLocked;
      gameModeSelect.append(option);
    });
    gameModeSelect.value = selectedMode;
  };

  const renderModeDisplay = () => {
    const infoTitle = document.querySelector('#info-card-title');
    const infoFood = document.querySelector('#feeding-food');
    const aquarium = document.querySelector('#feeding-two-aquarium');
    const isFeedingTwo = activeMode.id === 'feeding-2' || activeMode.id === 'combat-1';
    if (infoTitle) {
      infoTitle.textContent = activeMode.id === 'character-selection'
        ? 'FISH GAME'
        : activeMode.label.toUpperCase();
      infoTitle.hidden = isFeedingTwo
        || (activeMode.id === 'feeding-1' && Boolean(currentFood));
    }
    if (infoFood) {
      infoFood.textContent = activeMode.id === 'feeding-1'
        ? currentFood?.name || 'No food items available.'
        : activeMode.infoText || '';
      infoFood.hidden = activeMode.id === 'character-selection' || isFeedingTwo;
    }
    if (aquarium) aquarium.hidden = !isFeedingTwo;

    if (isFeedingTwo) {
      const progress = activeMode.feedingTwoProgress || {};
      feedingStatus.textContent = feedingTwoExhausted || progress.complete
        ? 'No new foods available.'
        : progress.currentFoodSize === null
          ? 'No food sizes available.'
          : `Food size ${progress.currentFoodSize} · ${progress.clicksAtSize}/${progress.clicksPerSize}`;
    } else {
      feedingStatus.textContent = activeMode.id === 'feeding-1' && currentFood
        ? `${feedingProgress.index}/${feedingProgress.total}`
        : '';
    }
    feedingTimeButton.hidden = !activeMode.hasFeedingControl || !authenticated;
    feedingTimeButton.disabled = !authenticated
      || !activeMode.hasFeedingControl
      || (activeMode.id === 'feeding-1'
        && (feedingProgress.total === 0 || feedingProgress.index >= feedingProgress.total));
    gameModeSelect.value = activeMode.id;
    gameModeSelect.disabled = !authenticated;
    renderModeOptions();
  };

  gameModeSelect.addEventListener('change', () => {
    if (!authenticated || !gameModeSelect.value) return;

    const requestedModeId = gameModeSelect.value;
    gameModeSelect.disabled = true;
    socket.timeout(10000).emit(
      'dashboard:mode:set',
      { modeId: requestedModeId },
      (timeoutError, response) => {
        if (timeoutError || !response?.ok) {
          gameModeSelect.value = activeMode.id;
          feedingStatus.textContent = response?.error === 'character_selection_locked'
            ? 'Character Selection cannot be selected again during this game.'
            : 'Unable to change game mode.';
          gameModeSelect.disabled = !authenticated;
          return;
        }

        feedingStatus.textContent = '';
        renderModeState(response.mode);
        renderFeedingFood(response.food, response.progress);
      },
    );
  });

  // Ask the server to serve the next food in worksheet order.
  feedingTimeButton.addEventListener('click', () => {
    if (!authenticated) return;

    feedingTimeButton.disabled = true;
    feedingStatus.textContent = 'Choosing food...';
    socket.timeout(10000).emit('dashboard:feeding-time', (timeoutError, response) => {
      if (timeoutError || !response?.ok) {
        renderModeDisplay();
        if (response?.error === 'no_food_available') return;
        feedingStatus.textContent = response?.error === 'state_save_failed'
          ? 'Could not save the feeding selection.'
          : 'Unable to start feeding time.';
        return;
      }

      if (response.exhausted && !response.changed) {
        feedingTwoExhausted = true;
        renderModeDisplay();
        return;
      }
      feedingTwoExhausted = false;
      if (activeMode.id === 'feeding-2' || activeMode.id === 'combat-1') {
        renderModeDisplay();
        return;
      }
      renderFeedingFood(response.food, response.progress);
    });
  });

  stopEverythingButton.addEventListener('click', () => {
    if (!authenticated) return;

    stopEverythingPending = true;
    stopEverythingButton.disabled = true;
    stopEverythingStatus.textContent = stopEverythingHeld
      ? 'Resuming everyone...'
      : 'Moving everyone to Holding...';
    socket.timeout(5000).emit(
      'dashboard:stop-everything:set',
      { held: !stopEverythingHeld },
      (timeoutError, response) => {
        stopEverythingPending = false;
        if (timeoutError || !response?.ok) {
          if (typeof response?.held === 'boolean') renderStopEverything(response.held);
          else stopEverythingButton.disabled = !authenticated;
          stopEverythingStatus.textContent = 'Unable to change the stop-everything state.';
          return;
        }

        renderStopEverything(response.held);
        stopEverythingStatus.textContent = '';
      },
    );
  });

  const renderFeedingFood = (food, progress) => {
    currentFood = food ? { ...food } : null;
    if (progress
      && Number.isInteger(progress.index)
      && Number.isInteger(progress.total)
      && progress.index >= 0
      && progress.total >= 0
      && progress.index <= progress.total) {
      feedingProgress = { ...progress };
    } else if (!food) {
      feedingProgress = { index: 0, total: 0 };
    }
    renderModeDisplay();
  };

  function renderModeState(mode) {
    if (!mode || typeof mode.id !== 'string') return;
    if (activeMode.id !== mode.id) feedingTwoExhausted = false;
    activeMode = { ...mode };
    if (dashboardState) renderGames(dashboardState);
    renderModeDisplay();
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
  socket.on('dashboard:mode-options', (options) => {
    if (!Array.isArray(options)) return;
    modeOptions = options.filter((option) => (
      typeof option?.id === 'string' && typeof option.label === 'string'
    ));
    renderModeOptions();
  });
  socket.on('dashboard:mode-state', renderModeState);
  socket.on('dashboard:holding', (payload) => {
    if (typeof payload?.held !== 'boolean') return;
    renderStopEverything(payload.held);
    stopEverythingStatus.textContent = '';
  });
  socket.on('dashboard:feeding-food', (payload) => (
    renderFeedingFood(payload?.food, payload?.progress)
  ));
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
    stopEverythingPending = false;
    newGameButton.disabled = true;
    feedingTimeButton.disabled = true;
    stopEverythingButton.disabled = true;
    stopEverythingButton.hidden = true;
    feedingTimeButton.hidden = true;
    gameModeControl.hidden = true;
    gameModeSelect.disabled = true;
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
