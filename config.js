const APP_CONFIG = {
    // 🖼️ IMAGES ET LOGOS
    LOGO_URL: "https://static.wixstatic.com/media/eda9e4_e7ab6af2d5a7428f9bc7e4af454e20ef~mv2.png",
    LOGO_BUZTAPUCE: "https://static.wixstatic.com/media/eda9e4_ba7ddde3d7d14701972c4f877200d29c~mv2.png",

    // 🎵 SONS
    SOUND_BUZZ: "https://static.wixstatic.com/mp3/eda9e4_b0c741f047f549a28051b8a2a2264f37.wav",
    SOUND_CHAMPION: "https://static.wixstatic.com/mp3/eda9e4_f7bb386482f54a2fb8f00a0c4ebe990d.mp3",
    SOUND_APPLAUSE: "https://static.wixstatic.com/mp3/eda9e4_a38a05892581432e9304fa03888211e3.mp3",

    // 🚀 CENTRALISATION DES VERSIONS
    VERSIONS: {
        CLIENT: "1.318", // Pour index.html (Blindage 5 Scénarios Reconnexion & Présence Instantanée v1.318)
        APP: "1.307",    // Pour mj.html (Jingle Champion Prise de Main + Flash Écran Régie v1.307)
        REMOTE: "1.166", // Pour remote.html (Correctif Blocage Équipe +1 On continue v1.166)
        SCORES: "1.188", // Pour scores.html
        GUIDE: "1.031"   // Pour guide.html
    }
};

/* ============================================================================
 * PATCH GLOBAL BUZ'TA PUCE (v1.318 Joueurs / v1.307 Console MJ)
 * ----------------------------------------------------------------------------
 * CÔTÉ JOUEURS (index.html) :
 * 1. Bouton Accueil Android (One UI 9) / iOS : armement serveur onDisconnect()
 *    + détection anticipée window.blur mobile + fetch keepalive de secours.
 * 2. Silence au retour via QR / Reconnexion : bloque le faux son "sound-win"
 *    et sa double vibration tant que la manche n'est pas réellement en "taken".
 * 3. Blindage des 5 scénarios limites de reconnexion :
 *    - Micro-coupure 4G/Wi-Fi sans quitter l'écran : auto-guérison active:true.
 *    - Capitaine qui revient : hydratation préalable de isCaptain (zéro faux
 *      pop-up "Promu Capitaine").
 *    - Détour par "Modifier mon Profil" depuis l'écran "Te revoilà !" :
 *      démarrage automatique de startBuzzer() dès l'affichage de #step-game.
 *    - Récupération d'un profil Invité (u_...) ou CRM sur un 2e téléphone :
 *      jeton sessionID par salle qui désarme onDisconnect et éjecte proprement
 *      l'ancien appareil sans repasser le nouveau en inactif.
 *    - Reconnexion Google / E-mail en mode "100 % Équipes" : restauration de
 *      l'équipe déjà rejointe avant launchGame(true).
 *
 * CÔTÉ CONSOLE MJ (mj.html uniquement — zéro écho sur scores.html) :
 * 1. Jingle SOUND_CHAMPION uniquement (sans le son sec du buzzer) joué
 *    instantanément dès qu'un joueur prend la main (réel, forcé ou Bac à Sable),
 *    coupé net dès l'arbitrage (+3, +1, Erreur, Reset).
 * 2. Déverrouillage audio automatique Chrome/Windows dès le 1er clic MJ.
 * 3. Flash lumineux plein écran traversable (pointer-events: none) + halo
 *    pulsant sur #player-box tant que le joueur garde la main.
 * 4. Bouton rapide "🔊 Son Buzz : ON / OFF" dans #top-right-tools.
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // Neutralisation préventive de l'ancien listener visibilitychange (v1.306) dans index-core.js
    var origDocAddEvent = document.addEventListener.bind(document);
    document.addEventListener = function(type, listener, options) {
        if (type === 'visibilitychange' && typeof listener === 'function') {
            try {
                var fnSrc = Function.prototype.toString.call(listener);
                if (fnSrc.indexOf('reconnectTimer') !== -1) {
                    return;
                }
            } catch (e) {}
        }
        return origDocAddEvent(type, listener, options);
    };

    var HEARTBEAT_INTERVAL_MS = 3000;
    var INACTIVE_TIMEOUT_MS = 7000;

    var isMobileClient = false;
    try {
        isMobileClient = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
                         /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    } catch (e) {}

    // ========================================================================
    // 1. MOTEUR CÔTÉ JOUEUR (index.html)
    // ========================================================================
    function initPlayerPresenceAndReconnectPatch() {
        var cachedAuthToken = null;
        var isBackgrounded = false;
        var isFirebaseConnected = false;
        var wasDisconnectedWhileVisible = false;
        var onDisconnectArmedKey = "";
        var buzzerStartedForKey = "";
        var claimedSessionKey = "";
        var isSessionReplaced = false;
        var selfHealTimer = null;
        var lastLeaveAt = 0;
        var filePickerGraceUntil = 0;
        var dialogGraceUntil = 0;
        var leaveAbortCtrl = null;
        var heartbeatTimer = null;
        var watchedKey = "";
        var watchedPlayerRef = null;
        var watchedPlayerCb = null;

        // Suivi anti-son parasite à la reconnexion
        var lastStartBuzzerAt = 0;
        var lastRealBuzzClickAt = 0;

        var livePlayerSnap = {
            exists: false,
            hasName: false,
            active: true,
            banned: false,
            kickedByMj: false,
            recoveryRequest: null,
            sessionID: null
        };

        if (!window.mySessionID) {
            window.mySessionID = Math.random().toString(36).substring(2, 15);
        }

        // Protection contre les faux window.blur provoqués par alert / confirm / prompt / share
        ['alert', 'confirm', 'prompt'].forEach(function(fnName) {
            if (typeof window[fnName] === 'function') {
                var origDialog = window[fnName].bind(window);
                window[fnName] = function(msg) {
                    if (fnName === 'alert' && typeof msg === 'string' && msg.indexOf('SESSION TRANSFÉRÉE') !== -1) {
                        isSessionReplaced = true;
                        disarmServerOnDisconnect(getCtx());
                        stopHeartbeatLoop();
                    }
                    dialogGraceUntil = Date.now() + 60000;
                    try {
                        return origDialog.apply(window, arguments);
                    } finally {
                        dialogGraceUntil = Date.now() + 800;
                    }
                };
            }
        });

        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            var origShare = navigator.share.bind(navigator);
            navigator.share = function() {
                filePickerGraceUntil = Date.now() + 25000;
                try {
                    var p = origShare.apply(navigator, arguments);
                    if (p && typeof p.then === 'function') {
                        p.then(
                            function() { filePickerGraceUntil = Date.now() + 500; },
                            function() { filePickerGraceUntil = Date.now() + 500; }
                        );
                    }
                    return p;
                } catch (e) {
                    filePickerGraceUntil = 0;
                    throw e;
                }
            };
        }

        // Protection anti-son "Prise de main" (sound-win) lors du retour au buzzer en mode attente
        function shouldSuppressWinEffect() {
            var now = Date.now();
            if ((now - lastRealBuzzClickAt) < 4500) return false;
            if ((now - lastStartBuzzerAt) < 1800) return true;
            var gs = "waiting";
            try {
                if (typeof gameState !== 'undefined' && gameState) gs = gameState;
            } catch (e) {}
            return gs !== 'taken';
        }

        if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype && typeof HTMLMediaElement.prototype.play === 'function') {
            var origMediaPlay = HTMLMediaElement.prototype.play;
            HTMLMediaElement.prototype.play = function() {
                try {
                    if (this && this.id === 'sound-win' && shouldSuppressWinEffect()) {
                        return Promise.resolve();
                    }
                } catch (e) {}
                return origMediaPlay.apply(this, arguments);
            };
        }

        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            var origVibrate = navigator.vibrate.bind(navigator);
            navigator.vibrate = function(pattern) {
                try {
                    if (Array.isArray(pattern) && pattern.length >= 2 && shouldSuppressWinEffect()) {
                        return false;
                    }
                } catch (e) {}
                return origVibrate(pattern);
            };
        }

        if (typeof window.onBuzzerClick === 'function') {
            var origOnBuzzerClick = window.onBuzzerClick;
            window.onBuzzerClick = function() {
                try {
                    var gs = (typeof gameState !== 'undefined') ? gameState : '';
                    if (gs === 'ready') {
                        lastRealBuzzClickAt = Date.now();
                    }
                } catch (e) {
                    lastRealBuzzClickAt = Date.now();
                }
                return origOnBuzzerClick.apply(this, arguments);
            };
        }

        if (typeof firebase !== 'undefined' && firebase.auth) {
            try {
                firebase.auth().onIdTokenChanged(function(user) {
                    if (user) {
                        user.getIdToken().then(function(tok) { cachedAuthToken = tok; }).catch(function() {});
                    } else {
                        cachedAuthToken = null;
                    }
                });
            } catch (e) {}
        }

        function getCtx() {
            try {
                return {
                    db: (typeof db !== 'undefined') ? db : (typeof firebase !== 'undefined' ? firebase.database() : null),
                    roomID: (typeof roomID !== 'undefined') ? roomID : "",
                    roomRef: (typeof roomRef !== 'undefined') ? roomRef : null,
                    myUserID: (typeof myUserID !== 'undefined') ? myUserID : "",
                    gameState: (typeof gameState !== 'undefined') ? gameState : "waiting",
                    isExiting: (typeof isExiting !== 'undefined') ? isExiting : false,
                    isRoomClosing: (typeof isRoomClosing !== 'undefined') ? isRoomClosing : false,
                    isEditing: (typeof isEditing !== 'undefined') ? isEditing : false,
                    serverTimeOffset: (typeof serverTimeOffset === 'number') ? serverTimeOffset : 0,
                    mjLink: (typeof mjLink !== 'undefined' && mjLink) ? mjLink : "",
                    pseudo: (typeof player !== 'undefined' && player && player.pseudo) ? player.pseudo : "Un joueur"
                };
            } catch (e) {
                return null;
            }
        }

        // Hydrate player (équipe, blason, pseudo, avatar) et isCaptain depuis la BDD avant launchGame / startBuzzer
        function hydrateLocalPlayerStateFromRoomData(d) {
            if (!d) return;
            try {
                if (typeof isCaptain !== 'undefined') {
                    isCaptain = (d.isCaptain === true);
                }
                if (typeof player !== 'undefined' && player) {
                    if (d.name && d.name !== "undefined") player.pseudo = d.name;
                    if (d.avatar) player.avatar = d.avatar;
                    player.team = d.teamName || "Solo";
                    player.teamIcon = d.teamIcon || "";
                    player.hasBeenWarned = (d.hasBeenWarned === true);
                }
                var recPseudo = document.getElementById('reconnect-pseudo-display');
                if (recPseudo && d.name && d.name !== "undefined") recPseudo.innerText = d.name;
                var recAv = document.getElementById('reconnect-avatar-preview');
                if (recAv && d.avatar) {
                    if (d.avatar.length > 20) {
                        recAv.src = d.avatar;
                        recAv.style.display = 'block';
                    } else {
                        recAv.style.display = 'none';
                    }
                }
            } catch (e) {}
        }

        function disarmServerOnDisconnect(ctx) {
            onDisconnectArmedKey = "";
            if (!ctx || !ctx.roomRef || !ctx.myUserID) return;
            try {
                ctx.roomRef.child('players/' + ctx.myUserID).onDisconnect().cancel();
            } catch (e) {}
        }

        function armServerOnDisconnect(ctx, force) {
            if (isSessionReplaced) return;
            if (!ctx || !ctx.roomRef || !ctx.roomID || !ctx.myUserID) return;
            if (!isFirebaseConnected || isBackgrounded) return;
            if (!isTrackableScreen(ctx)) {
                if (onDisconnectArmedKey) disarmServerOnDisconnect(ctx);
                return;
            }
            var key = ctx.roomID + "/" + ctx.myUserID;
            if (!force && onDisconnectArmedKey === key) return;
            try {
                ctx.roomRef.child('players/' + ctx.myUserID).onDisconnect().update({
                    active: false
                });
                onDisconnectArmedKey = key;
            } catch (e) {}
        }

        // Éjection propre de l'ancien appareil (Invité u_... ET Compte CRM) sans désactiver le nouvel appareil
        function handleRoomSessionReplaced(ctx) {
            if (isSessionReplaced) return;
            isSessionReplaced = true;
            if (selfHealTimer) { clearTimeout(selfHealTimer); selfHealTimer = null; }
            disarmServerOnDisconnect(ctx);
            stopHeartbeatLoop();
            if (watchedPlayerRef && watchedPlayerCb) {
                try { watchedPlayerRef.off('value', watchedPlayerCb); } catch (e) {}
            }
            var targetUrl = (ctx && ctx.mjLink && ctx.mjLink.indexOf('http') === 0) ? ctx.mjLink : "https://tapni.com/app/djcedrik";
            var isGuest = ctx && ctx.myUserID && ctx.myUserID.indexOf('u_') === 0;

            if (ctx && ctx.roomRef) {
                try { ctx.roomRef.off(); } catch (e) {}
            }

            if (isGuest) {
                try {
                    var freshGuestId = 'u_' + Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
                    localStorage.setItem('buzz_userId', freshGuestId);
                    localStorage.removeItem('presta_player_session');
                    localStorage.removeItem('buzz_lastProfile');
                } catch (e) {}
                alert("⚠️ SESSION TRANSFÉRÉE\n\nTon profil est désormais utilisé sur un autre appareil.\nRedirection vers la page de ton animateur...");
                window.location.href = targetUrl;
            } else {
                // Pour un compte CRM, laisse l'alerte CRM native ou redirige proprement sans toucher à active:false
                setTimeout(function() {
                    try {
                        if (typeof firebase !== 'undefined' && firebase.auth) {
                            firebase.auth().signOut().catch(function() {});
                        }
                        localStorage.removeItem('buzz_userId');
                        localStorage.removeItem('buzz_lastProfile');
                        localStorage.removeItem('presta_player_session');
                    } catch (e) {}
                    window.location.href = targetUrl;
                }, 400);
            }
        }

        // Surveillance temps réel de l'état WebSocket Firebase (corrige aussi les micro-coupures 4G/Wi-Fi écran allumé)
        var initialCtx = getCtx();
        if (initialCtx && initialCtx.db) {
            try {
                initialCtx.db.ref('.info/connected').on('value', function(snap) {
                    var connectedNow = (snap.val() === true);
                    isFirebaseConnected = connectedNow;
                    onDisconnectArmedKey = "";

                    if (!connectedNow) {
                        if (!isBackgrounded && !document.hidden && document.visibilityState === 'visible') {
                            wasDisconnectedWhileVisible = true;
                        }
                        return;
                    }

                    var c = getCtx();
                    if (!c || isSessionReplaced || isBackgrounded || document.hidden || document.visibilityState === 'hidden') {
                        return;
                    }

                    armServerOnDisconnect(c, true);

                    // Scénario 1 : Retour automatique de la 4G/Wi-Fi sans avoir quitté l'écran
                    if (wasDisconnectedWhileVisible && isTrackableScreen(c)) {
                        wasDisconnectedWhileVisible = false;
                        c.roomRef.child('players/' + c.myUserID).once('value', function(pSnap) {
                            if (isBackgrounded || isSessionReplaced) return;
                            var p = pSnap.val();
                            if (!p || !p.name || p.banned || p.kickedByMj) return;
                            if (p.sessionID && claimedSessionKey === (c.roomID + "/" + c.myUserID) && p.sessionID !== window.mySessionID) {
                                handleRoomSessionReplaced(c);
                                return;
                            }
                            if (p.recoveryRequest && p.recoveryRequest !== 'validated') return;
                            armServerOnDisconnect(c, true);
                            c.roomRef.child('players/' + c.myUserID).update({
                                active: true,
                                lastSeen: firebase.database.ServerValue.TIMESTAMP,
                                manualReactivated: null,
                                reconnectedAt: firebase.database.ServerValue.TIMESTAMP
                            });
                        });
                    }
                });
            } catch (e) {}
        }

        function scheduleVisibleSelfHeal(ctx) {
            if (selfHealTimer) clearTimeout(selfHealTimer);
            selfHealTimer = setTimeout(function() {
                selfHealTimer = null;
                if (isSessionReplaced || isBackgrounded || document.hidden || document.visibilityState !== 'visible') return;
                if (Date.now() - lastLeaveAt < 1200) return;
                var c = getCtx();
                if (!c || !isTrackableScreen(c)) return;
                if (livePlayerSnap.recoveryRequest && livePlayerSnap.recoveryRequest !== 'validated') return;
                armServerOnDisconnect(c, true);
                try {
                    c.roomRef.child('players/' + c.myUserID).update({
                        active: true,
                        lastSeen: firebase.database.ServerValue.TIMESTAMP,
                        manualReactivated: null
                    });
                } catch (e) {}
            }, 350);
        }

        function ensurePlayerWatcher(ctx) {
            if (!ctx || !ctx.roomRef || !ctx.roomID || !ctx.myUserID || isSessionReplaced) return;
            var key = ctx.roomID + "/" + ctx.myUserID;
            if (watchedKey === key && watchedPlayerRef) return;

            if (watchedPlayerRef && watchedPlayerCb) {
                try { watchedPlayerRef.off('value', watchedPlayerCb); } catch (e) {}
            }
            watchedKey = key;
            onDisconnectArmedKey = "";
            watchedPlayerRef = ctx.roomRef.child('players/' + ctx.myUserID);
            watchedPlayerCb = watchedPlayerRef.on('value', function(snap) {
                var d = snap.val();
                var c = getCtx();
                if (d && d.name && d.name !== "undefined" && String(d.name).trim() !== "") {
                    // Scénario 4 : Détection immédiate de récupération sur un autre téléphone (Invité ou CRM)
                    if (d.sessionID && claimedSessionKey === key && d.sessionID !== window.mySessionID) {
                        handleRoomSessionReplaced(c);
                        return;
                    }

                    livePlayerSnap.exists = true;
                    livePlayerSnap.hasName = true;
                    livePlayerSnap.active = (d.active !== false);
                    livePlayerSnap.banned = (d.banned === true);
                    livePlayerSnap.kickedByMj = (d.kickedByMj === true);
                    livePlayerSnap.recoveryRequest = d.recoveryRequest || null;
                    livePlayerSnap.sessionID = d.sessionID || null;

                    if (livePlayerSnap.banned || livePlayerSnap.kickedByMj) {
                        disarmServerOnDisconnect(c);
                    } else if (!isBackgrounded && !document.hidden && document.visibilityState === 'visible') {
                        armServerOnDisconnect(c, false);
                        // Si une micro-coupure avait basculé le joueur en inactif alors que l'écran est grand ouvert
                        if (d.active === false && isTrackableScreen(c) && !(d.recoveryRequest && d.recoveryRequest !== 'validated')) {
                            scheduleVisibleSelfHeal(c);
                        }
                    }
                } else {
                    livePlayerSnap.exists = false;
                    livePlayerSnap.hasName = false;
                    livePlayerSnap.active = false;
                    livePlayerSnap.banned = false;
                    livePlayerSnap.kickedByMj = false;
                    livePlayerSnap.recoveryRequest = null;
                    livePlayerSnap.sessionID = null;
                    disarmServerOnDisconnect(c);
                }
            });
        }

        function isTrackableScreen(ctx) {
            if (isSessionReplaced) return false;
            if (!ctx || !ctx.roomRef || !ctx.roomID || !ctx.myUserID) return false;
            if (ctx.isExiting || ctx.isRoomClosing) return false;
            if (ctx.gameState === 'endGame' || ctx.gameState === 'closing') return false;

            var stepGame = document.getElementById('step-game');
            var stepReconnect = document.getElementById('step-reconnect');
            var onGameScreen = (stepGame && stepGame.classList.contains('active')) ||
                               (stepReconnect && stepReconnect.classList.contains('active')) ||
                               (ctx.isEditing === true);
            if (!onGameScreen) return false;

            return livePlayerSnap.exists && livePlayerSnap.hasName && !livePlayerSnap.banned && !livePlayerSnap.kickedByMj;
        }

        function sendKeepaliveInactive(ctx) {
            if (isSessionReplaced) return;
            try {
                if (typeof firebase === 'undefined' || !firebase.app) return;
                var dbUrl = firebase.app().options.databaseURL;
                if (!dbUrl) return;
                dbUrl = dbUrl.replace(/\/$/, '');
                var url = dbUrl + '/rooms/' + encodeURIComponent(ctx.roomID) + '/players/' + encodeURIComponent(ctx.myUserID) + '/active.json';
                if (cachedAuthToken) {
                    url += '?auth=' + encodeURIComponent(cachedAuthToken);
                }
                if (leaveAbortCtrl) {
                    try { leaveAbortCtrl.abort(); } catch (e) {}
                }
                leaveAbortCtrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
                var opts = {
                    method: 'PUT',
                    keepalive: true,
                    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
                    body: 'false'
                };
                if (leaveAbortCtrl) opts.signal = leaveAbortCtrl.signal;
                fetch(url, opts).catch(function() {});
            } catch (e) {}
        }

        function sendHeartbeat() {
            if (isSessionReplaced || isBackgrounded || document.hidden || document.visibilityState === 'hidden') return;
            var ctx = getCtx();
            if (!ctx) return;
            ensurePlayerWatcher(ctx);
            if (!isTrackableScreen(ctx)) return;
            if (livePlayerSnap.recoveryRequest && livePlayerSnap.recoveryRequest !== 'validated') return;

            armServerOnDisconnect(ctx, false);

            try {
                ctx.roomRef.child('players/' + ctx.myUserID).update({
                    lastSeen: firebase.database.ServerValue.TIMESTAMP
                });
            } catch (e) {}
        }

        function startHeartbeatLoop() {
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
        }

        function stopHeartbeatLoop() {
            if (heartbeatTimer) {
                clearInterval(heartbeatTimer);
                heartbeatTimer = null;
            }
        }

        function onPlayerLeave() {
            if (isBackgrounded || isSessionReplaced) return;
            var now = Date.now();
            if (now < filePickerGraceUntil || now < dialogGraceUntil) return;

            var ctx = getCtx();
            if (!ctx) return;
            ensurePlayerWatcher(ctx);
            if (!isTrackableScreen(ctx)) return;

            isBackgrounded = true;
            lastLeaveAt = now;
            onDisconnectArmedKey = "";
            if (selfHealTimer) { clearTimeout(selfHealTimer); selfHealTimer = null; }
            stopHeartbeatLoop();

            // 1. Ferme immédiatement le WebSocket -> déclenche onDisconnect({ active: false }) côté serveur (~30 ms)
            try {
                if (ctx.db && typeof ctx.db.goOffline === 'function') {
                    ctx.db.goOffline();
                }
            } catch (e) {}

            // 2. Doublon HTTP hors-gel de secours
            sendKeepaliveInactive(ctx);
        }

        function onPlayerReturn() {
            if (isSessionReplaced) return;
            if (leaveAbortCtrl) {
                try { leaveAbortCtrl.abort(); } catch (e) {}
                leaveAbortCtrl = null;
            }

            var ctx = getCtx();
            if (ctx && ctx.db && typeof ctx.db.goOnline === 'function') {
                try { ctx.db.goOnline(); } catch (e) {}
            }

            filePickerGraceUntil = 0;

            var stepGame = document.getElementById('step-game');
            if (stepGame && stepGame.classList.contains('active') && typeof window.requestWakeLock === 'function') {
                try { window.requestWakeLock(); } catch (e) {}
            }

            if (!ctx || !ctx.roomRef || !ctx.roomID || !ctx.myUserID) {
                isBackgrounded = false;
                return;
            }

            ensurePlayerWatcher(ctx);
            startHeartbeatLoop();

            if (!isBackgrounded) {
                armServerOnDisconnect(ctx, false);
                sendHeartbeat();
                return;
            }

            isBackgrounded = false;

            if (ctx.isExiting || ctx.isRoomClosing || ctx.gameState === 'endGame' || ctx.gameState === 'closing') {
                disarmServerOnDisconnect(ctx);
                return;
            }

            ctx.roomRef.child('players/' + ctx.myUserID).once('value', function(snap) {
                if (isBackgrounded || isSessionReplaced) return;
                var p = snap.val();
                if (!p || !p.name || p.banned || p.kickedByMj) return;
                if (p.sessionID && claimedSessionKey === (ctx.roomID + "/" + ctx.myUserID) && p.sessionID !== window.mySessionID) {
                    handleRoomSessionReplaced(ctx);
                    return;
                }
                if (p.recoveryRequest && p.recoveryRequest !== 'validated') return;

                var cNow = getCtx();
                armServerOnDisconnect(cNow, true);

                ctx.roomRef.child('players/' + ctx.myUserID).update({
                    active: true,
                    lastSeen: firebase.database.ServerValue.TIMESTAMP,
                    manualReactivated: null,
                    reconnectedAt: firebase.database.ServerValue.TIMESTAMP
                });

                if (typeof window.logEvent === 'function') {
                    try { window.logEvent('NETWORK', '📈 ' + (p.name || ctx.pseudo) + ' est revenu sur la page du jeu'); } catch (e) {}
                }
            });
        }

        // Protection lors de l'ouverture de l'appareil photo / galerie (Selfie avatar ou blason)
        origDocAddEvent('click', function(e) {
            var t = e.target;
            if (t && t.tagName === 'INPUT' && t.type === 'file') {
                var ctx = getCtx();
                filePickerGraceUntil = Date.now() + 45000;
                if (ctx && ctx.roomRef && ctx.myUserID && livePlayerSnap.exists) {
                    var futureBeat = Date.now() + (ctx.serverTimeOffset || 0) + 40000;
                    try { ctx.roomRef.child('players/' + ctx.myUserID).update({ lastSeen: futureBeat }); } catch (err) {}
                }
            }
        }, true);

        origDocAddEvent('change', function(e) {
            var t = e.target;
            if (t && t.tagName === 'INPUT' && t.type === 'file') {
                filePickerGraceUntil = 0;
                var ctx = getCtx();
                if (ctx && ctx.db && typeof ctx.db.goOnline === 'function') {
                    try { ctx.db.goOnline(); } catch (err) {}
                }
            }
        }, true);

        // Désarmement propre lors de la clôture ou sortie volontaire de salle
        if (typeof window.showClosingScreen === 'function') {
            var origShowClosing = window.showClosingScreen;
            window.showClosingScreen = function() {
                disarmServerOnDisconnect(getCtx());
                return origShowClosing.apply(this, arguments);
            };
        }

        if (typeof window.showEndGame === 'function') {
            var origShowEndGame = window.showEndGame;
            window.showEndGame = function() {
                disarmServerOnDisconnect(getCtx());
                return origShowEndGame.apply(this, arguments);
            };
        }

        if (typeof window.setInactiveAndAction === 'function') {
            var origSetInactive = window.setInactiveAndAction;
            window.setInactiveAndAction = function() {
                disarmServerOnDisconnect(getCtx());
                stopHeartbeatLoop();
                return origSetInactive.apply(this, arguments);
            };
        }

        // Scénarios 2, 4 & 5 : Hydratation complète (isCaptain, team, sessionID) dès showReconnectScreen & resumeGame
        if (typeof window.showReconnectScreen === 'function') {
            var origShowReconnect = window.showReconnectScreen;
            window.showReconnectScreen = function() {
                isBackgrounded = false;
                isSessionReplaced = false;
                var ctx = getCtx();
                if (ctx && ctx.db && typeof ctx.db.goOnline === 'function') {
                    try { ctx.db.goOnline(); } catch (e) {}
                }

                // Pré-lecture immédiate du profil en salle (restaure l'équipe en mode 100% Équipes & isCaptain)
                if (ctx && ctx.roomRef && ctx.roomID && ctx.myUserID) {
                    var claimKey = ctx.roomID + "/" + ctx.myUserID;
                    ctx.roomRef.child('players/' + ctx.myUserID).once('value', function(s) {
                        var d = s.val();
                        if (d && d.name && d.name !== "undefined") {
                            hydrateLocalPlayerStateFromRoomData(d);
                            claimedSessionKey = claimKey;
                            ctx.roomRef.child('players/' + ctx.myUserID).update({
                                active: true,
                                sessionID: window.mySessionID,
                                lastSeen: firebase.database.ServerValue.TIMESTAMP,
                                recoveryRequest: null
                            });
                        }
                    });
                }

                var res = origShowReconnect.apply(this, arguments);
                var ctxAfter = getCtx();
                ensurePlayerWatcher(ctxAfter);
                startHeartbeatLoop();
                setTimeout(function() {
                    var c = getCtx();
                    armServerOnDisconnect(c, true);
                    sendHeartbeat();
                }, 80);
                return res;
            };
        }

        if (typeof window.resumeGame === 'function') {
            var origResumeGame = window.resumeGame;
            window.resumeGame = function() {
                var ctx = getCtx();
                if (ctx && ctx.roomRef && ctx.roomID && ctx.myUserID) {
                    ctx.roomRef.child('players/' + ctx.myUserID).once('value', function(snap) {
                        var d = snap.val();
                        if (d && d.name && d.name !== "undefined") {
                            // Scénarios 2 & 5 : garantit que player.team et isCaptain sont exacts AVANT launchGame(true)
                            hydrateLocalPlayerStateFromRoomData(d);
                            claimedSessionKey = ctx.roomID + "/" + ctx.myUserID;
                            try {
                                snap.ref.update({
                                    active: true,
                                    sessionID: window.mySessionID,
                                    lastSeen: firebase.database.ServerValue.TIMESTAMP
                                });
                            } catch (e) {}
                        }
                        origResumeGame.call(window);
                    });
                    return;
                }
                return origResumeGame.apply(this, arguments);
            };
        }

        // Entrée initiale ou reconnexion sur le Buzzer
        if (typeof window.startBuzzer === 'function') {
            var origStartBuzzer = window.startBuzzer;
            window.startBuzzer = function() {
                lastStartBuzzerAt = Date.now();
                isBackgrounded = false;
                isSessionReplaced = false;
                var ctx = getCtx();
                if (ctx && ctx.roomID && ctx.myUserID) {
                    buzzerStartedForKey = ctx.roomID + "/" + ctx.myUserID;
                    claimedSessionKey = buzzerStartedForKey;
                }
                if (ctx && ctx.db && typeof ctx.db.goOnline === 'function') {
                    try { ctx.db.goOnline(); } catch (e) {}
                }
                var res = origStartBuzzer.apply(this, arguments);
                var ctxAfter = getCtx();
                ensurePlayerWatcher(ctxAfter);
                startHeartbeatLoop();
                setTimeout(function() {
                    var c = getCtx();
                    if (c && c.roomRef && c.roomID && c.myUserID && !c.isExiting && !c.isRoomClosing && !isBackgrounded && !isSessionReplaced) {
                        c.roomRef.child('players/' + c.myUserID).once('value', function(s) {
                            var d = s.val();
                            if (d && d.name && !d.banned && !d.kickedByMj && !isBackgrounded && !isSessionReplaced) {
                                claimedSessionKey = c.roomID + "/" + c.myUserID;
                                armServerOnDisconnect(c, true);
                                c.roomRef.child('players/' + c.myUserID).update({
                                    active: true,
                                    sessionID: window.mySessionID,
                                    lastSeen: firebase.database.ServerValue.TIMESTAMP,
                                    manualReactivated: null
                                });
                            }
                        });
                    }
                }, 60);
                return res;
            };
        }

        // Scénario 3 : Détour par "Modifier mon Profil" / Galerie depuis l'écran "Te revoilà !" (#step-reconnect)
        function ensureBuzzerBootedIfGameActive() {
            var stepGame = document.getElementById('step-game');
            if (!stepGame || !stepGame.classList.contains('active')) return;
            var c = getCtx();
            if (!c || !c.roomRef || !c.roomID || !c.myUserID) return;
            var key = c.roomID + "/" + c.myUserID;
            if (buzzerStartedForKey === key) return;

            c.roomRef.child('players/' + c.myUserID).once('value', function(snap) {
                var d = snap.val();
                if (d) hydrateLocalPlayerStateFromRoomData(d);
                if (typeof window.updateGameHeader === 'function') {
                    try { window.updateGameHeader(); } catch (e) {}
                }
                if (typeof window.requestWakeLock === 'function') {
                    try { window.requestWakeLock(); } catch (e) {}
                }
                if (typeof window.startBuzzer === 'function' && buzzerStartedForKey !== key) {
                    window.startBuzzer();
                }
            });
        }

        if (typeof window.finishEdit === 'function') {
            var origFinishEdit = window.finishEdit;
            window.finishEdit = function() {
                var res = origFinishEdit.apply(this, arguments);
                ensureBuzzerBootedIfGameActive();
                return res;
            };
        }

        var stepGameEl = document.getElementById('step-game');
        if (stepGameEl && typeof MutationObserver !== 'undefined') {
            new MutationObserver(function() {
                if (stepGameEl.classList.contains('active')) {
                    ensureBuzzerBootedIfGameActive();
                }
            }).observe(stepGameEl, { attributes: true, attributeFilter: ['class'] });
        }

        // Capteurs multi-événements (Bouton Accueil One UI 9 via window.blur + cycle de vie onglet)
        if (isMobileClient) {
            window.addEventListener('blur', function() {
                onPlayerLeave();
            }, false);
        }

        origDocAddEvent('visibilitychange', function() {
            if (document.hidden || document.visibilityState === 'hidden') {
                onPlayerLeave();
            } else if (document.visibilityState === 'visible') {
                onPlayerReturn();
            }
        }, false);

        origDocAddEvent('freeze', function() {
            onPlayerLeave();
        }, false);

        origDocAddEvent('resume', function() {
            if (!document.hidden && document.visibilityState === 'visible') {
                onPlayerReturn();
            }
        }, false);

        window.addEventListener('pagehide', function() {
            onPlayerLeave();
        }, false);

        window.addEventListener('pageshow', function() {
            if (!document.hidden && document.visibilityState === 'visible') {
                onPlayerReturn();
            }
        }, false);

        window.addEventListener('focus', function() {
            if (!document.hidden && document.visibilityState === 'visible') {
                onPlayerReturn();
            }
        }, false);

        origDocAddEvent('pointerdown', function() {
            if (isBackgrounded && !document.hidden && document.visibilityState === 'visible') {
                onPlayerReturn();
            }
        }, true);

        startHeartbeatLoop();
    }

    // ========================================================================
    // 2. MOTEUR CÔTÉ RÉGIE MJ (mj.html : Gardien Présence + Jingle Champion + Flash)
    // ========================================================================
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

        // Déverrouillage silencieux Chrome / Windows dès la toute première interaction du MJ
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

        // Injection CSS du Flash Écran Régie + Halo #player-box + Bouton Son ON/OFF (Zéro gris sur bouton actif)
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
            void flashEl.offsetWidth; // Force reflow pour rejouer l'animation proprement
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

        // --- B. Surveillance Temps Réel de la Prise de Main (Salle Réelle Firebase) ---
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
            if (!rRef || isArchived) return;
            alertWatchedRoomRef = rRef;

            alertStateCb = rRef.child('gameState').on('value', function(snap) {
                var val = snap.val();
                var st = (val && val.status) ? val.status : 'waiting';
                var wasHydrated = initialStateHydrated;
                observedStatus = st;
                initialStateHydrated = true;

                // Si la salle était déjà en "taken" au chargement initial de la page, on n'envoie pas de coup de jingle retardé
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
                evaluateLiveTakeControl();
            });
        }

        // --- C. Hooks Bac à Sable (5 téléphones virtuels + Forcer le buzzer + Arbitrage) ---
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
                return origEndTuto.apply(this, arguments);
            };
        }

        if (typeof window.executeQuitRoom === 'function') {
            var origExecQuit = window.executeQuitRoom;
            window.executeQuitRoom = function() {
                detachMjRoomAlertListeners();
                return origExecQuit.apply(this, arguments);
            };
        }

        // --- D. Gardien de Présence (lastSeen) & Cycle de vie Salle MJ ---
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

        // Timer Web Worker non bridé par Windows/Chrome quand Virtual DJ est au premier plan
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

    // Détection automatique de l'interface chargée (index.html vs mj.html uniquement)
    function bootBuzTaPuceSystem() {
        if (document.getElementById('step-game') && document.getElementById('btn-buzz') && typeof window.startBuzzer === 'function') {
            initPlayerPresenceAndReconnectPatch();
        } else if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list') && typeof window.launchDashboard === 'function') {
            initMjConsoleEnhancements();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootBuzTaPuceSystem, false);
    } else {
        bootBuzTaPuceSystem();
    }
})();
