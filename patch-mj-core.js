/* ============================================================================
 * MODULE RÉGIE MJ (COEUR) — patch-mj-core.js (v1.318)
 * - Gardien de présence lastSeen (Web Worker non bridé sous Virtual DJ)
 * - Jingle SOUND_CHAMPION à la prise de main + Flash écran + Halo joueur
 * - Option « 📸 Photo obligatoire » (<select> Nouvelle Salle & Règles + Censure)
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_MJ_CORE_PATCH_LOADED) return;
    window.__BUZ_MJ_CORE_PATCH_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);
    var INACTIVE_TIMEOUT_MS = 7000;

    function initMjConsoleEnhancements() {
        var mjServerOffset = 0;
        var mjConnected = true;
        var mjRoomOpenedAt = Date.now();
        var firstSeenByMj = {};

        // --- A. État Audio & Visuel Prise de Main (SOUND_CHAMPION uniquement) ---
        var SOUND_PREF_KEY = 'presta_mj_champion_muted';
        var mjSoundMuted = false;
        try {
            mjSoundMuted = (localStorage.getItem(SOUND_PREF_KEY) === 'true');
        } catch (e) {}

        var mjChampionAudio = null;
        var audioUnlocked = false;
        try {
            mjChampionAudio = new Audio(APP_CONFIG.SOUND_CHAMPION);
            mjChampionAudio.preload = 'auto';
            mjChampionAudio.volume = 1.0;
        } catch (e) {}

        function unlockMjAudioOnGesture() {
            if (audioUnlocked || !mjChampionAudio) return;
            audioUnlocked = true;
            try {
                var prevMuted = mjChampionAudio.muted;
                mjChampionAudio.muted = true;
                var p = mjChampionAudio.play();
                if (p && typeof p.then === 'function') {
                    p.then(function() {
                        mjChampionAudio.pause();
                        mjChampionAudio.currentTime = 0;
                        mjChampionAudio.muted = prevMuted;
                    }).catch(function() {
                        mjChampionAudio.muted = prevMuted;
                        audioUnlocked = false;
                    });
                } else {
                    mjChampionAudio.pause();
                    mjChampionAudio.currentTime = 0;
                    mjChampionAudio.muted = prevMuted;
                }
            } catch (e) {
                audioUnlocked = false;
            }
        }
        origDocAddEvent('pointerdown', unlockMjAudioOnGesture, true);
        origDocAddEvent('keydown', unlockMjAudioOnGesture, true);

        // --- ÉTAPE 1 (MJ) : Interrupteur "📸 Photo obligatoire" (Nouvelle Salle & Règles du jeu) ---
        var pendingNewRoomRequirePhoto = null;
        var mjModalCensored = false;
        var settingsPhotoRef = null;
        var settingsPhotoCb = null;

        function setRequirePhotoToggleState(prefix, required, isDisabled) {
            var sel = document.getElementById(prefix + '-room-require-photo');
            if (!sel) return;
            sel.value = required ? 'required' : 'free';
            sel.disabled = !!isDisabled;
        }

        function getRequirePhotoToggleState(prefix) {
            var sel = document.getElementById(prefix + '-room-require-photo');
            return !!(sel && sel.value === 'required');
        }

        function updateLiveRequirePhotoBadge(required) {
            var badge = document.getElementById('badge-require-photo');
            if (!badge) return;
            badge.style.display = required ? 'inline-block' : 'none';
        }

        // Point 1 : Renommage automatique de « 🧹 Reset Titre » en « 🧹 Reset Tour »
        function applyResetTourButtonLabel() {
            var resetBtn = document.querySelector('button[onclick*="fullReset"]');
            if (resetBtn) {
                if (resetBtn.innerText.indexOf('Reset Titre') !== -1) {
                    resetBtn.innerHTML = '🧹 Reset Tour';
                }
                resetBtn.title = 'Réinitialiser tous les buzzers et débloquer tout le monde pour un nouveau tour';
            }
        }

        // Point 2A : Masquage automatique de « Solo » sous le pseudo dans #player-box en mode 100 % Solo
        function syncMjWinnerSoloTag() {
            var pTeamEl = document.getElementById('p-team');
            if (!pTeamEl) return;
            var isSoloOnly = !!(window.roomSettings && window.roomSettings.gameMode === 'solo_only');
            if (isSoloOnly) {
                pTeamEl.style.display = 'none';
            } else {
                var txt = (pTeamEl.innerText || '').trim();
                var hasImg = !!pTeamEl.querySelector('img');
                if (!txt && !hasImg && typeof currentPlayer !== 'undefined' && currentPlayer) {
                    pTeamEl.innerHTML = 'Solo';
                }
                pTeamEl.style.display = 'flex';
            }
        }

        // Point 3 : Nettoyage intégral de toutes les modales, menus déroulants et panneaux ouverts lors d'un retour à l'accueil / suppression de salle
        function closeAllOpenMjModalsAndPanels() {
            var modalIds = [
                'modal-room-settings', 'modal-team-edit', 'modal-edit-player',
                'modal-restore-team', 'modal-library', 'modal-bg-library',
                'modal-about', 'modal-mj-confirm', 'overlay-remote-qr',
                'overlay-guide', 'univ-lightbox'
            ];
            modalIds.forEach(function(id) {
                var el = document.getElementById(id);
                if (el) el.style.display = 'none';
            });
            var gdd = document.getElementById('global-dropdown');
            if (gdd) gdd.style.display = 'none';
            if (typeof window.closeGlobalDropdown === 'function') {
                try { window.closeGlobalDropdown(); } catch (e) {}
            }
            if (typeof window.__closeAllScreen2Overlays === 'function') {
                try { window.__closeAllScreen2Overlays(); } catch (e) {}
            }
        }
        window.__closeAllOpenMjModalsAndPanels = closeAllOpenMjModalsAndPanels;

        function injectRequirePhotoControl(prefix, anchorContainerId, labelSize) {
            if (document.getElementById(prefix + '-require-photo-block')) return;
            var anchor = document.getElementById(anchorContainerId);
            if (!anchor || !anchor.parentNode) return;

            var wrap = document.createElement('div');
            wrap.id = prefix + '-require-photo-block';
            wrap.style.marginTop = (prefix === 'new') ? '10px' : '15px';

            var lbl = document.createElement('div');
            lbl.style.cssText = 'text-align: left; font-size: ' + labelSize + '; color: #bdc3c7; margin-bottom: 5px; font-weight: bold;';
            lbl.innerText = 'PHOTO DES JOUEURS (TABLEAU SCORES)';

            var sel = document.createElement('select');
            sel.id = prefix + '-room-require-photo';
            sel.style.cssText = (prefix === 'new')
                ? 'font-size: 0.9rem; padding: 8px; margin-bottom: 0;'
                : 'font-size: 1rem; padding: 10px; margin-bottom: 0;';
            sel.innerHTML = [
                '<option value="free">Libre (Photos & Émojis autorisés)</option>',
                '<option value="required">Photo obligatoire (Selfie ou Galerie)</option>'
            ].join('');
            sel.addEventListener('keypress', function(ev) {
                if (ev.key === 'Enter') {
                    if (prefix === 'new' && typeof window.confirmCreateRoom === 'function') window.confirmCreateRoom();
                    if (prefix === 'edit' && typeof window.saveRoomSettings === 'function') window.saveRoomSettings();
                }
            });

            wrap.appendChild(lbl);
            wrap.appendChild(sel);
            var autoS2Block = (prefix === 'new') ? document.getElementById('new-auto-screen2-block') : null;
            if (autoS2Block && autoS2Block.parentNode === anchor.parentNode) {
                anchor.parentNode.insertBefore(wrap, autoS2Block);
            } else {
                anchor.parentNode.appendChild(wrap);
            }
            setRequirePhotoToggleState(prefix, false, false);
        }


        function injectMjAlertStylesAndUI() {
            if (!document.getElementById('mj-buzz-alert-styles')) {
                var st = document.createElement('style');
                st.id = 'mj-buzz-alert-styles';
                st.textContent = [
                    '@keyframes mjBuzzScreenFlash {',
                    '  0% { opacity: 0; }',
                    '  12% { opacity: 1; }',
                    '  30% { opacity: 0.32; }',
                    '  48% { opacity: 0.92; }',
                    '  100% { opacity: 0; }',
                    '}',
                    '#mj-buzz-flash-overlay {',
                    '  position: fixed;',
                    '  top: 0; left: 0; right: 0; bottom: 0;',
                    '  width: 100vw; height: 100vh;',
                    '  pointer-events: none !important;',
                    '  z-index: 2100000;',
                    '  opacity: 0;',
                    '  background: radial-gradient(circle at 50% 42%, rgba(250, 204, 21, 0.28) 0%, rgba(34, 197, 94, 0.38) 52%, rgba(16, 185, 129, 0.74) 100%);',
                    '  box-shadow: inset 0 0 115px 34px rgba(34, 197, 94, 0.95), inset 0 0 38px 10px rgba(250, 204, 21, 0.9);',
                    '}',
                    '#mj-buzz-flash-overlay.flash-active {',
                    '  animation: mjBuzzScreenFlash 0.72s cubic-bezier(0.22, 1, 0.36, 1) forwards;',
                    '}',
                    '@keyframes mjWinnerBoxPulse {',
                    '  0%, 100% {',
                    '    box-shadow: 0 0 0 3px #22c55e, 0 0 28px rgba(34, 197, 94, 0.8), 0 12px 30px rgba(0, 0, 0, 0.6);',
                    '    border-color: #22c55e !important;',
                    '  }',
                    '  50% {',
                    '    box-shadow: 0 0 0 5px #facc15, 0 0 52px rgba(250, 204, 21, 0.95), 0 14px 36px rgba(0, 0, 0, 0.7);',
                    '    border-color: #facc15 !important;',
                    '  }',
                    '}',
                    '#player-box.mj-winner-live-glow:not(.tuto-highlight) {',
                    '  animation: mjWinnerBoxPulse 1.2s infinite ease-in-out;',
                    '}',
                    '#top-right-tools .top-right-btn.btn-mj-sound-on {',
                    '  background: linear-gradient(135deg, rgba(34, 197, 94, 0.28), rgba(21, 128, 61, 0.14));',
                    '  border: 1px solid rgba(74, 222, 128, 0.65);',
                    '  color: #bbf7d0;',
                    '}',
                    '#top-right-tools .top-right-btn.btn-mj-sound-on:hover {',
                    '  background: linear-gradient(135deg, rgba(34, 197, 94, 0.42), rgba(21, 128, 61, 0.25));',
                    '  border-color: #4ade80;',
                    '  color: #ffffff;',
                    '}',
                    '#top-right-tools .top-right-btn.btn-mj-sound-off {',
                    '  background: linear-gradient(135deg, rgba(239, 68, 68, 0.28), rgba(185, 28, 28, 0.14));',
                    '  border: 1px solid rgba(248, 113, 113, 0.65);',
                    '  color: #fecaca;',
                    '}',
                    '#top-right-tools .top-right-btn.btn-mj-sound-off:hover {',
                    '  background: linear-gradient(135deg, rgba(239, 68, 68, 0.42), rgba(185, 28, 28, 0.25));',
                    '  border-color: #f87171;',
                    '  color: #ffffff;',
                    '}',
                    'body.day-mode #top-right-tools .top-right-btn.btn-mj-sound-on {',
                    '  background: #dcfce7 !important;',
                    '  border-color: #16a34a !important;',
                    '  color: #14532d !important;',
                    '}',
                    'body.day-mode #top-right-tools .top-right-btn.btn-mj-sound-off {',
                    '  background: #fee2e2 !important;',
                    '  border-color: #dc2626 !important;',
                    '  color: #7f1d1d !important;',
                    '}',
                    '#modal-create-room .modal-box, #modal-room-settings .modal-box {',
                    '  overflow-y: auto;',
                    '}',
                    '#modal-create-room select, #modal-room-settings select, .s2-dd-select {',
                    '  cursor: pointer;',
                    '}',
                    '#modal-create-room select:disabled, #modal-room-settings select:disabled {',
                    '  background: #7f8c8d !important;',
                    '  color: #dcdde1 !important;',
                    '  opacity: 0.65;',
                    '  cursor: not-allowed;',
                    '}',
                    'body:not(.day-mode) #modal-create-room select option,',
                    'body:not(.day-mode) #modal-room-settings select option,',
                    'body:not(.day-mode) #mj-screen2-dropdown select option {',
                    '  background: #1e293b;',
                    '  color: #ffffff;',
                    '}'
                ].join('\n');
                document.head.appendChild(st);
            }

            if (!document.getElementById('mj-buzz-flash-overlay')) {
                var flashDiv = document.createElement('div');
                flashDiv.id = 'mj-buzz-flash-overlay';
                document.body.appendChild(flashDiv);
            }

            var tools = document.getElementById('top-right-tools');
            if (tools && !document.getElementById('btn-mj-sound-toggle')) {
                var btn = document.createElement('button');
                btn.id = 'btn-mj-sound-toggle';
                btn.type = 'button';
                btn.onclick = function() {
                    mjSoundMuted = !mjSoundMuted;
                    try { localStorage.setItem(SOUND_PREF_KEY, mjSoundMuted ? 'true' : 'false'); } catch (e) {}
                    if (mjSoundMuted) {
                        stopMjChampionSound();
                    } else {
                        unlockMjAudioOnGesture();
                    }
                    syncSoundToggleButtonUI();
                };
                var sandboxBtn = document.getElementById('btn-top-sandbox');
                if (sandboxBtn && sandboxBtn.parentNode === tools) {
                    tools.insertBefore(btn, sandboxBtn);
                } else {
                    tools.appendChild(btn);
                }
                syncSoundToggleButtonUI();
            }

            injectRequirePhotoControl('new', 'new-team-lock-container', '0.8rem');
            injectRequirePhotoControl('edit', 'edit-team-lock-container', '0.9rem');

            var liveRules = document.getElementById('live-rules-display');
            if (liveRules && !document.getElementById('badge-require-photo')) {
                var bPhoto = document.createElement('span');
                bPhoto.id = 'badge-require-photo';
                bPhoto.style.cssText = 'display:none; background:#e11d48; color:white; font-size:0.7rem; padding:4px 8px; border-radius:12px; font-weight:bold; text-transform:uppercase; box-shadow:0 2px 4px rgba(0,0,0,0.25);';
                bPhoto.innerText = '📸 Photo Oblig.';
                liveRules.appendChild(bPhoto);
            }

            applyResetTourButtonLabel();
            syncMjWinnerSoloTag();
        }

        function syncSoundToggleButtonUI() {
            var btn = document.getElementById('btn-mj-sound-toggle');
            if (!btn) return;
            if (mjSoundMuted) {
                btn.className = 'top-right-btn btn-mj-sound-off';
                btn.innerHTML = '<span>🔇</span><span>Son Buzz : OFF</span>';
                btn.title = 'Jingle sonore coupé sur cet ordinateur — Cliquez pour réactiver le son Champion';
            } else {
                btn.className = 'top-right-btn btn-mj-sound-on';
                btn.innerHTML = '<span>🔊</span><span>Son Buzz : ON</span>';
                btn.title = 'Jingle Champion actif sur cet ordinateur lorsqu\'un joueur prend la main — Cliquez pour couper';
            }
        }

        function stopMjChampionSound() {
            if (!mjChampionAudio) return;
            try {
                mjChampionAudio.pause();
                mjChampionAudio.currentTime = 0;
            } catch (e) {}
        }

        function setWinnerBoxGlow(active) {
            var pBox = document.getElementById('player-box');
            if (!pBox) return;
            if (active) pBox.classList.add('mj-winner-live-glow');
            else pBox.classList.remove('mj-winner-live-glow');
        }

        function triggerMjScreenFlash() {
            var flashEl = document.getElementById('mj-buzz-flash-overlay');
            if (!flashEl) return;
            flashEl.classList.remove('flash-active');
            void flashEl.offsetWidth;
            flashEl.classList.add('flash-active');
        }

        function playMjChampionJingle() {
            if (mjSoundMuted || !mjChampionAudio) return;
            try {
                mjChampionAudio.pause();
                mjChampionAudio.currentTime = 0;
                mjChampionAudio.muted = false;
                mjChampionAudio.play().catch(function() {});
            } catch (e) {}
        }

        function triggerMjTakeControlAlert() {
            triggerMjScreenFlash();
            setWinnerBoxGlow(true);
            playMjChampionJingle();
        }

        function clearMjTakeControlAlert() {
            stopMjChampionSound();
            setWinnerBoxGlow(false);
        }

        // --- B. Surveillance Temps Réel de la Prise de Main & Règle Photo (Salle Réelle Firebase) ---
        var alertWatchedRoomRef = null;
        var alertStateCb = null;
        var alertBuzzerCb = null;
        var initialStateHydrated = false;
        var initialBuzzerHydrated = false;
        var observedStatus = 'waiting';
        var observedWinnerKey = '';
        var announcedWinnerKey = '';

        function detachMjRoomAlertListeners() {
            if (alertWatchedRoomRef) {
                try {
                    if (alertStateCb) alertWatchedRoomRef.child('gameState').off('value', alertStateCb);
                    if (alertBuzzerCb) alertWatchedRoomRef.child('buzzers').off('value', alertBuzzerCb);
                } catch (e) {}
            }
            if (settingsPhotoRef && settingsPhotoCb) {
                try { settingsPhotoRef.off('value', settingsPhotoCb); } catch (e) {}
            }
            settingsPhotoRef = null;
            settingsPhotoCb = null;
            alertWatchedRoomRef = null;
            alertStateCb = null;
            alertBuzzerCb = null;
            initialStateHydrated = false;
            initialBuzzerHydrated = false;
            observedStatus = 'waiting';
            observedWinnerKey = '';
            announcedWinnerKey = '';
            clearMjTakeControlAlert();
        }

        function evaluateLiveTakeControl() {
            if (window.isSandboxMode) return;
            var dash = document.getElementById('screen-dashboard');
            if (!dash || dash.style.display === 'none' || dash.classList.contains('readonly-mode')) {
                clearMjTakeControlAlert();
                return;
            }
            if (!initialStateHydrated || !initialBuzzerHydrated) return;

            if (observedStatus === 'taken' && observedWinnerKey) {
                setWinnerBoxGlow(true);
                if (announcedWinnerKey !== observedWinnerKey) {
                    announcedWinnerKey = observedWinnerKey;
                    triggerMjTakeControlAlert();
                }
            } else if (observedStatus !== 'taken') {
                announcedWinnerKey = '';
                clearMjTakeControlAlert();
            }
        }

        function attachMjRoomAlertListeners(rRef, isArchived) {
            detachMjRoomAlertListeners();
            if (!rRef) return;

            // Synchronisation temps réel des règles (Photo Obligatoire + Masquage Solo en 100% Solo)
            settingsPhotoRef = rRef.child('settings');
            settingsPhotoCb = settingsPhotoRef.on('value', function(snap) {
                if (window.isSandboxMode) return;
                var sVal = snap.val() || {};
                var req = (sVal.requirePhoto === true);
                if (!window.roomSettings) window.roomSettings = {};
                window.roomSettings.requirePhoto = req;
                if (sVal.gameMode) window.roomSettings.gameMode = sVal.gameMode;
                updateLiveRequirePhotoBadge(req);
                syncMjWinnerSoloTag();
            });

            if (isArchived) return;
            alertWatchedRoomRef = rRef;

            alertStateCb = rRef.child('gameState').on('value', function(snap) {
                var val = snap.val();
                var st = (val && val.status) ? val.status : 'waiting';
                var wasHydrated = initialStateHydrated;
                observedStatus = st;
                initialStateHydrated = true;

                if (!wasHydrated && initialBuzzerHydrated && st === 'taken' && observedWinnerKey) {
                    announcedWinnerKey = observedWinnerKey;
                    setWinnerBoxGlow(true);
                    return;
                }
                evaluateLiveTakeControl();
            });

            alertBuzzerCb = rRef.child('buzzers').on('value', function(snap) {
                var b = snap.val();
                var wKey = (b && (b.id || b.pseudo)) ? String(b.id || b.pseudo) : '';
                var wasHydrated = initialBuzzerHydrated;
                observedWinnerKey = wKey;
                initialBuzzerHydrated = true;

                if (!wasHydrated && initialStateHydrated && observedStatus === 'taken' && wKey) {
                    announcedWinnerKey = wKey;
                    setWinnerBoxGlow(true);
                    return;
                }
                syncMjWinnerSoloTag();
                evaluateLiveTakeControl();
            });
        }

        // --- C. Hooks Création de Salle, Règles du jeu & Censure MJ ---
        if (typeof window.askMjNameAndCreate === 'function') {
            var origAskMjName = window.askMjNameAndCreate;
            window.askMjNameAndCreate = function() {
                injectMjAlertStylesAndUI();
                var res = origAskMjName.apply(this, arguments);
                setRequirePhotoToggleState('new', false, !!window.isTutoRunning);
                return res;
            };
        }

        if (typeof window.confirmCreateRoom === 'function') {
            var origConfirmCreateRoom = window.confirmCreateRoom;
            window.confirmCreateRoom = function() {
                pendingNewRoomRequirePhoto = window.isTutoRunning ? false : getRequirePhotoToggleState('new');
                return origConfirmCreateRoom.apply(this, arguments);
            };
        }

        if (typeof window.openRoomSettings === 'function') {
            var origOpenRoomSettings = window.openRoomSettings;
            window.openRoomSettings = function() {
                injectMjAlertStylesAndUI();
                var res = origOpenRoomSettings.apply(this, arguments);
                var reqNow = !!(window.roomSettings && window.roomSettings.requirePhoto === true);
                setRequirePhotoToggleState('edit', reqNow, false);
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    roomRef.child('settings/requirePhoto').once('value').then(function(snap) {
                        setRequirePhotoToggleState('edit', snap.val() === true, false);
                    }).catch(function() {});
                }
                return res;
            };
        }

        if (typeof window.saveRoomSettings === 'function') {
            var origSaveRoomSettings = window.saveRoomSettings;
            window.saveRoomSettings = function() {
                var reqPhoto = getRequirePhotoToggleState('edit');
                var res = origSaveRoomSettings.apply(this, arguments);
                if (!window.roomSettings) window.roomSettings = {};
                window.roomSettings.requirePhoto = reqPhoto;
                updateLiveRequirePhotoBadge(reqPhoto);
                syncMjWinnerSoloTag();
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    try {
                        roomRef.child('settings/requirePhoto').set(reqPhoto);
                    } catch (e) {}
                }
                return res;
            };
        }

        // Exception Modération MJ ("🚫 Censurer")
        if (typeof window.openEditModal === 'function') {
            var origOpenEditModal = window.openEditModal;
            window.openEditModal = function(uid) {
                mjModalCensored = !!(typeof allPlayersData !== 'undefined' && allPlayersData[uid] && allPlayersData[uid].avatarCensored === true);
                var res = origOpenEditModal.apply(this, arguments);
                var gal = document.getElementById('edit-avatar-gallery');
                if (gal) {
                    Array.prototype.forEach.call(gal.children, function(item) {
                        item.addEventListener('click', function() { mjModalCensored = false; }, false);
                    });
                }
                return res;
            };
        }

        if (typeof window.censorPlayerAvatar === 'function') {
            var origCensorAvatar = window.censorPlayerAvatar;
            window.censorPlayerAvatar = function() {
                mjModalCensored = true;
                return origCensorAvatar.apply(this, arguments);
            };
        }

        if (typeof window.savePlayerEdit === 'function') {
            var origSavePlayerEdit = window.savePlayerEdit;
            window.savePlayerEdit = function() {
                var targetUid = (typeof editingPlayerUid !== 'undefined') ? editingPlayerUid : null;
                var censoredFlag = mjModalCensored;
                var res = origSavePlayerEdit.apply(this, arguments);
                if (targetUid && !window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    try {
                        roomRef.child('players/' + targetUid + '/avatarCensored').set(censoredFlag ? true : null);
                    } catch (e) {}
                }
                return res;
            };
        }

        // --- D. Hooks Bac à Sable ---
        var sandboxAnnouncedWinner = '';

        function syncSandboxAlertState() {
            if (!window.isSandboxMode) return;
            var st = (typeof currentGameState !== 'undefined') ? currentGameState : 'waiting';
            var bzId = (typeof currentBuzzerId !== 'undefined' && currentBuzzerId) ? String(currentBuzzerId) : '';
            if (st === 'taken' && bzId) {
                if (sandboxAnnouncedWinner !== bzId) {
                    sandboxAnnouncedWinner = bzId;
                    triggerMjTakeControlAlert();
                }
            } else {
                sandboxAnnouncedWinner = '';
                clearMjTakeControlAlert();
            }
        }

        if (typeof window.simuClickBuzzer === 'function') {
            var origSimuClick = window.simuClickBuzzer;
            window.simuClickBuzzer = function() {
                var res = origSimuClick.apply(this, arguments);
                syncMjWinnerSoloTag();
                syncSandboxAlertState();
                return res;
            };
        }

        if (typeof window.forceBuzzer === 'function') {
            var origForceBuzzer = window.forceBuzzer;
            window.forceBuzzer = function() {
                var res = origForceBuzzer.apply(this, arguments);
                if (window.isSandboxMode) syncSandboxAlertState();
                return res;
            };
        }

        ['statusUpdate', 'openNextQuestion', 'fullReset', 'handleReward', 'handleError'].forEach(function(fnName) {
            if (typeof window[fnName] === 'function') {
                var origFn = window[fnName];
                window[fnName] = function() {
                    var res = origFn.apply(this, arguments);
                    if (window.isSandboxMode) {
                        syncSandboxAlertState();
                    } else if (fnName !== 'statusUpdate' || (arguments[0] !== 'taken')) {
                        clearMjTakeControlAlert();
                    }
                    return res;
                };
            }
        });

        if (typeof window.endTuto === 'function') {
            var origEndTuto = window.endTuto;
            window.endTuto = function() {
                sandboxAnnouncedWinner = '';
                clearMjTakeControlAlert();
                updateLiveRequirePhotoBadge(!!(window.roomSettings && window.roomSettings.requirePhoto === true));
                return origEndTuto.apply(this, arguments);
            };
        }

        var pTeamNode = document.getElementById('p-team');
        if (pTeamNode && typeof MutationObserver !== 'undefined') {
            new MutationObserver(function() {
                syncMjWinnerSoloTag();
            }).observe(pTeamNode, { childList: true, characterData: true, subtree: true });
        }

        if (typeof window.executeQuitRoom === 'function') {
            var origExecQuit = window.executeQuitRoom;
            window.executeQuitRoom = function() {
                detachMjRoomAlertListeners();
                updateLiveRequirePhotoBadge(false);
                closeAllOpenMjModalsAndPanels();
                return origExecQuit.apply(this, arguments);
            };
        }

        if (typeof window.backupAndDestroyRoom === 'function') {
            var origBackupDestroy = window.backupAndDestroyRoom;
            window.backupAndDestroyRoom = function(targetRoomID) {
                if (typeof roomID !== 'undefined' && String(targetRoomID) === String(roomID)) {
                    detachMjRoomAlertListeners();
                    updateLiveRequirePhotoBadge(false);
                    closeAllOpenMjModalsAndPanels();
                    if (typeof window.__cleanupScreen2OnRoomDestroy === 'function') {
                        try { window.__cleanupScreen2OnRoomDestroy(); } catch (e) {}
                    }
                }
                return origBackupDestroy.apply(this, arguments);
            };
        }

        if (typeof window.checkUserRoom === 'function') {
            var origCheckUserRoom = window.checkUserRoom;
            window.checkUserRoom = function() {
                detachMjRoomAlertListeners();
                updateLiveRequirePhotoBadge(false);
                closeAllOpenMjModalsAndPanels();
                return origCheckUserRoom.apply(this, arguments);
            };
        }

        try {
            if (typeof db !== 'undefined' && db) {
                db.ref('.info/serverTimeOffset').on('value', function(snap) {
                    mjServerOffset = snap.val() || 0;
                });
                db.ref('.info/connected').on('value', function(snap) {
                    mjConnected = (snap.val() === true);
                });
            }
        } catch (e) {}

        if (typeof window.launchDashboard === 'function') {
            var origLaunchDashboard = window.launchDashboard;
            window.launchDashboard = function(id, mjNameArg, eventNameArg, isArchivedArg) {
                mjRoomOpenedAt = Date.now();
                firstSeenByMj = {};
                injectMjAlertStylesAndUI();
                var res = origLaunchDashboard.apply(this, arguments);
                if (typeof roomRef !== 'undefined' && roomRef) {
                    if (pendingNewRoomRequirePhoto !== null && !isArchivedArg) {
                        var reqInit = pendingNewRoomRequirePhoto;
                        pendingNewRoomRequirePhoto = null;
                        if (!window.roomSettings) window.roomSettings = {};
                        window.roomSettings.requirePhoto = reqInit;
                        updateLiveRequirePhotoBadge(reqInit);
                        try {
                            roomRef.child('settings/requirePhoto').set(reqInit);
                        } catch (e) {}
                    }
                    attachMjRoomAlertListeners(roomRef, isArchivedArg === true);
                }
                return res;
            };
        }

        if (typeof window.restoreInactivePlayer === 'function') {
            var origRestore = window.restoreInactivePlayer;
            window.restoreInactivePlayer = function(u) {
                var res = origRestore.apply(this, arguments);
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef && u) {
                    try {
                        roomRef.child('players/' + u).update({
                            manualReactivated: true,
                            lastSeen: firebase.database.ServerValue.TIMESTAMP
                        });
                    } catch (e) {}
                }
                return res;
            };
        }

        if (typeof window.unkickPlayer === 'function') {
            var origUnkick = window.unkickPlayer;
            window.unkickPlayer = function(u) {
                var res = origUnkick.apply(this, arguments);
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef && u) {
                    try {
                        roomRef.child('players/' + u).update({
                            manualReactivated: true,
                            lastSeen: firebase.database.ServerValue.TIMESTAMP
                        });
                    } catch (e) {}
                }
                return res;
            };
        }

        function checkPlayersPresence() {
            try {
                if (window.isSandboxMode) return;
                if (!mjConnected) return;
                if (typeof roomID === 'undefined' || !roomID) return;
                if (typeof roomRef === 'undefined' || !roomRef) return;

                var dash = document.getElementById('screen-dashboard');
                if (!dash || dash.style.display === 'none' || dash.classList.contains('readonly-mode')) return;

                if (typeof currentGameState !== 'undefined' && (currentGameState === 'endGame' || currentGameState === 'closing')) return;
                if (Date.now() - mjRoomOpenedAt < 6000) return;

                var playersMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
                var nowServer = Date.now() + mjServerOffset;

                Object.keys(playersMap).forEach(function(uid) {
                    var p = playersMap[uid];
                    if (!p) return;

                    if (!p.name || p.name === "undefined" || String(p.name).trim() === "") {
                        delete firstSeenByMj[uid];
                        roomRef.child('players/' + uid).remove();
                        return;
                    }

                    if (p.active === false || p.banned === true) {
                        delete firstSeenByMj[uid];
                        return;
                    }
                    if (p.manualReactivated === true) return;
                    if (p.recoveryRequest && p.recoveryRequest !== 'validated') return;

                    var lastBeat = (typeof p.lastSeen === 'number') ? p.lastSeen : 0;
                    if (!lastBeat) {
                        if (!firstSeenByMj[uid]) {
                            firstSeenByMj[uid] = nowServer;
                        }
                        lastBeat = firstSeenByMj[uid];
                    } else {
                        firstSeenByMj[uid] = lastBeat;
                    }

                    if ((nowServer - lastBeat) > INACTIVE_TIMEOUT_MS) {
                        p.active = false;
                        delete firstSeenByMj[uid];
                        roomRef.child('players/' + uid).update({ active: false });
                        if (typeof logEvent === 'function') {
                            logEvent('NETWORK', '⏱️ ' + p.name + ' passé automatiquement en inactif (absence de signal)');
                        }
                    }
                });
            } catch (e) {}
        }

        injectMjAlertStylesAndUI();

        // Synchronisation automatique des versions APP_CONFIG -> Affichage Profil & Firebase (SuperAdmin)
        function parseMjVerNum(v) {
            if (!v) return 0;
            var m = String(v).replace(/^v/i, '').trim().match(/^(\d+)\.(\d+)/);
            if (!m) return 0;
            return parseInt(m[1], 10) * 10000 + parseInt(m[2], 10);
        }

        function syncConfigVersionsToUiAndFirebase() {
            if (typeof APP_CONFIG === 'undefined' || !APP_CONFIG.VERSIONS) return;
            var map = {
                index: 'v' + String(APP_CONFIG.VERSIONS.CLIENT).replace(/^v/i, ''),
                mj: 'v' + String(APP_CONFIG.VERSIONS.APP).replace(/^v/i, ''),
                remote: 'v' + String(APP_CONFIG.VERSIONS.REMOTE).replace(/^v/i, ''),
                scores: 'v' + String(APP_CONFIG.VERSIONS.SCORES).replace(/^v/i, ''),
                guide: 'v' + String(APP_CONFIG.VERSIONS.GUIDE).replace(/^v/i, '')
            };
            var appV = document.getElementById('app-version-display');
            if (appV) appV.innerText = map.mj;

            ['index', 'mj', 'remote', 'scores', 'guide'].forEach(function(k) {
                var dEl = document.getElementById('disp-v-' + k);
                var iEl = document.getElementById('inp-v-' + k);
                if (dEl && parseMjVerNum(dEl.innerText) < parseMjVerNum(map[k])) dEl.innerText = map[k];
                if (iEl && document.activeElement !== iEl && parseMjVerNum(iEl.value) < parseMjVerNum(map[k])) iEl.value = map[k];
            });

            if (typeof db !== 'undefined' && db && typeof auth !== 'undefined' && auth) {
                auth.onAuthStateChanged(function(user) {
                    if (user && user.email === 'contact@prestapuce.com') {
                        db.ref('config/versions').once('value').then(function(snap) {
                            var cur = snap.val() || {};
                            var needUpdate = false;
                            var nextObj = {
                                index: cur.index || map.index,
                                mj: cur.mj || map.mj,
                                remote: cur.remote || map.remote,
                                scores: cur.scores || map.scores,
                                guide: cur.guide || map.guide
                            };
                            Object.keys(map).forEach(function(k) {
                                if (parseMjVerNum(cur[k]) < parseMjVerNum(map[k])) {
                                    nextObj[k] = map[k];
                                    needUpdate = true;
                                }
                            });
                            if (needUpdate) {
                                db.ref('config/versions').update(nextObj).catch(function() {});
                            }
                        }).catch(function() {});
                    }
                });
            }
        }
        setTimeout(syncConfigVersionsToUiAndFirebase, 400);
        setTimeout(syncConfigVersionsToUiAndFirebase, 1800);

        var startedWorker = false;
        if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
            try {
                var blob = new Blob(['setInterval(function(){postMessage(1);}, 2000);'], { type: 'application/javascript' });
                var worker = new Worker(URL.createObjectURL(blob));
                worker.onmessage = checkPlayersPresence;
                startedWorker = true;
            } catch (e) {}
        }
        if (!startedWorker) {
            setInterval(checkPlayersPresence, 2000);
        }
    }


    function bootMjCorePatch() {
        if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list') && typeof window.launchDashboard === 'function') {
            initMjConsoleEnhancements();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootMjCorePatch, false);
    } else {
        bootMjCorePatch();
    }
})();
