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
        CLIENT: "1.317", // Pour index.html (Bouton Accueil Instantané & Silence Reconnexion v1.317)
        APP: "1.306",    // Pour mj.html (Gardien Présence Rapide & Anti-Fantômes v1.306)
        REMOTE: "1.166", // Pour remote.html (Correctif Blocage Équipe +1 On continue v1.166)
        SCORES: "1.188", // Pour scores.html
        GUIDE: "1.031"   // Pour guide.html
    }
};

/* ============================================================================
 * PATCH PRÉSENCE INSTANTANÉE & AUDIO RECONNEXION (v1.317 Joueurs / v1.306 MJ)
 * 1. Bouton Accueil Android (One UI) / iOS :
 *    - Arme onDisconnect().update({ active: false }) côté serveur Firebase dès
 *      l'entrée sur le buzzer (exécution serveur en ~30 ms dès fermeture socket).
 *    - Capte window.blur sur mobile (Activity.onPause, 300 ms AVANT le gel OS
 *      du bouton Accueil) + visibilitychange / pagehide / freeze.
 *    - Annule proprement onDisconnect() si suppression joueur ou clôture salle.
 * 2. Anti-faux son "Prise de main" (sound-win) au retour via QR / Reconnexion :
 *    - Bloque le déclenchement parasite de sound-win et de sa vibration lors de
 *      la synchronisation initiale de startBuzzer() ou quand le buzzer est en
 *      mode attente ("waiting" / "awarded") avec un ancien gagnant en mémoire.
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // 1. Neutralisation préventive de l'ancien listener visibilitychange (v1.306) dans index-core.js
    var origDocAddEvent = document.addEventListener.bind(document);
    document.addEventListener = function(type, listener, options) {
        if (type === 'visibilitychange' && typeof listener === 'function') {
            try {
                var fnSrc = Function.prototype.toString.call(listener);
                if (fnSrc.indexOf('reconnectTimer') !== -1) {
                    return; // Ignore l'ancien patch qui mettait active:false en file d'attente locale
                }
            } catch (e) {}
        }
        return origDocAddEvent(type, listener, options);
    };

    var HEARTBEAT_INTERVAL_MS = 3000;
    var INACTIVE_TIMEOUT_MS = 7000;

    // Détection smartphone / tablette (pour capter le bouton Accueil dès window.blur / onPause)
    var isMobileClient = false;
    try {
        isMobileClient = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
                         /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    } catch (e) {}

    // ------------------------------------------------------------------------
    // MOTEUR CÔTÉ JOUEUR (index.html)
    // ------------------------------------------------------------------------
    function initPlayerPresenceAndAudioPatch() {
        var cachedAuthToken = null;
        var isBackgrounded = false;
        var isFirebaseConnected = false;
        var onDisconnectArmedKey = "";
        var filePickerGraceUntil = 0;
        var dialogGraceUntil = 0;
        var leaveAbortCtrl = null;
        var heartbeatTimer = null;
        var watchedKey = "";
        var watchedPlayerRef = null;
        var watchedPlayerCb = null;

        // Suivi anti-son parasite à la reconnexion ("Retourner au buzzer")
        var lastStartBuzzerAt = 0;
        var lastRealBuzzClickAt = 0;

        var livePlayerSnap = {
            exists: false,
            hasName: false,
            banned: false,
            kickedByMj: false,
            recoveryRequest: null
        };

        // Protection contre les faux window.blur provoqués par alert / confirm / prompt / share
        ['alert', 'confirm', 'prompt'].forEach(function(fnName) {
            if (typeof window[fnName] === 'function') {
                var origDialog = window[fnName].bind(window);
                window[fnName] = function() {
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
                        p.then(function() { filePickerGraceUntil = Date.now() + 500; },
                               function() { filePickerGraceUntil = Date.now() + 500; });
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
            var recentlyClickedBuzz = (now - lastRealBuzzClickAt) < 4500;
            if (recentlyClickedBuzz) return false; // Vrai buzz du joueur : son autorisé à 100 %

            // Juste après startBuzzer() ("Retourner au buzzer"), on bloque le rejeu de l'ancien gagnant
            if ((now - lastStartBuzzerAt) < 1800) return true;

            // Si la manche n'est PAS en état "taken" (ex: buzzer rouge normal "waiting" / "awarded"), silence
            var gs = "waiting";
            try {
                if (typeof gameState !== 'undefined' && gameState) gs = gameState;
            } catch (e) {}
            if (gs !== 'taken') return true;

            return false;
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
                        return false; // Bloque uniquement la double vibration de victoire parasite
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
                    pseudo: (typeof player !== 'undefined' && player && player.pseudo) ? player.pseudo : "Un joueur"
                };
            } catch (e) {
                return null;
            }
        }

        function disarmServerOnDisconnect(ctx) {
            onDisconnectArmedKey = "";
            if (!ctx || !ctx.roomRef || !ctx.myUserID) return;
            try {
                ctx.roomRef.child('players/' + ctx.myUserID).onDisconnect().cancel();
            } catch (e) {}
        }

        function armServerOnDisconnect(ctx, force) {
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

        // Surveillance temps réel de l'état de connexion WebSocket Firebase
        var initialCtx = getCtx();
        if (initialCtx && initialCtx.db) {
            try {
                initialCtx.db.ref('.info/connected').on('value', function(snap) {
                    isFirebaseConnected = (snap.val() === true);
                    if (isFirebaseConnected) {
                        onDisconnectArmedKey = "";
                        var c = getCtx();
                        if (c && !isBackgrounded && !document.hidden) {
                            armServerOnDisconnect(c, true);
                        }
                    } else {
                        onDisconnectArmedKey = "";
                    }
                });
            } catch (e) {}
        }

        function ensurePlayerWatcher(ctx) {
            if (!ctx || !ctx.roomRef || !ctx.roomID || !ctx.myUserID) return;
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
                    livePlayerSnap.exists = true;
                    livePlayerSnap.hasName = true;
                    livePlayerSnap.banned = (d.banned === true);
                    livePlayerSnap.kickedByMj = (d.kickedByMj === true);
                    livePlayerSnap.recoveryRequest = d.recoveryRequest || null;

                    if (livePlayerSnap.banned || livePlayerSnap.kickedByMj) {
                        disarmServerOnDisconnect(c);
                    } else if (!isBackgrounded && !document.hidden) {
                        armServerOnDisconnect(c, false);
                    }
                } else {
                    livePlayerSnap.exists = false;
                    livePlayerSnap.hasName = false;
                    livePlayerSnap.banned = false;
                    livePlayerSnap.kickedByMj = false;
                    livePlayerSnap.recoveryRequest = null;
                    disarmServerOnDisconnect(c);
                }
            });
        }

        function isTrackableScreen(ctx) {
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
            if (isBackgrounded || document.hidden || document.visibilityState === 'hidden') return;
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
            if (isBackgrounded) return;
            var now = Date.now();
            if (now < filePickerGraceUntil || now < dialogGraceUntil) return;

            var ctx = getCtx();
            if (!ctx) return;
            ensurePlayerWatcher(ctx);
            if (!isTrackableScreen(ctx)) return;

            isBackgrounded = true;
            onDisconnectArmedKey = "";
            stopHeartbeatLoop();

            // 1. Ferme immédiatement le WebSocket : déclenche instantanément le onDisconnect({ active: false })
            //    pré-armé sur les serveurs Google en ~30 ms (zéro préflight CORS, zéro file locale bloquée !)
            try {
                if (ctx.db && typeof ctx.db.goOffline === 'function') {
                    ctx.db.goOffline();
                }
            } catch (e) {}

            // 2. Doublon HTTP hors-gel de secours (au cas où onDisconnect n'aurait pas encore été armé)
            sendKeepaliveInactive(ctx);
        }

        function onPlayerReturn() {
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

            // Lecture fraîche serveur puis remise en Actif immédiate + réarmement du onDisconnect
            ctx.roomRef.child('players/' + ctx.myUserID).once('value', function(snap) {
                if (isBackgrounded) return;
                var p = snap.val();
                if (!p || !p.name || p.banned || p.kickedByMj) return;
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

        // Désarmement propre lors de la clôture de salle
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

        // Accrochage automatique à l'entrée sur le Buzzer et l'écran Bon Retour
        if (typeof window.startBuzzer === 'function') {
            var origStartBuzzer = window.startBuzzer;
            window.startBuzzer = function() {
                lastStartBuzzerAt = Date.now();
                isBackgrounded = false;
                var ctx = getCtx();
                if (ctx && ctx.db && typeof ctx.db.goOnline === 'function') {
                    try { ctx.db.goOnline(); } catch (e) {}
                }
                var res = origStartBuzzer.apply(this, arguments);
                var ctxAfter = getCtx();
                ensurePlayerWatcher(ctxAfter);
                startHeartbeatLoop();
                setTimeout(function() {
                    var c = getCtx();
                    if (c && c.roomRef && c.myUserID && !c.isExiting && !c.isRoomClosing && !isBackgrounded) {
                        c.roomRef.child('players/' + c.myUserID).once('value', function(s) {
                            var d = s.val();
                            if (d && d.name && !d.banned && !d.kickedByMj && !isBackgrounded) {
                                armServerOnDisconnect(c, true);
                                c.roomRef.child('players/' + c.myUserID).update({
                                    active: true,
                                    lastSeen: firebase.database.ServerValue.TIMESTAMP,
                                    manualReactivated: null
                                });
                            }
                        });
                    }
                }, 50);
                return res;
            };
        }

        if (typeof window.showReconnectScreen === 'function') {
            var origShowReconnect = window.showReconnectScreen;
            window.showReconnectScreen = function() {
                isBackgrounded = false;
                var ctx = getCtx();
                if (ctx && ctx.db && typeof ctx.db.goOnline === 'function') {
                    try { ctx.db.goOnline(); } catch (e) {}
                }
                var res = origShowReconnect.apply(this, arguments);
                var ctxAfter = getCtx();
                ensurePlayerWatcher(ctxAfter);
                startHeartbeatLoop();
                setTimeout(function() {
                    var c = getCtx();
                    armServerOnDisconnect(c, true);
                    sendHeartbeat();
                }, 60);
                return res;
            };
        }

        // Capteurs multi-événements :
        // Sur mobile, window.blur capte instantanément le bouton Accueil (Activity.onPause) AVANT le gel OS !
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

        // Filet tactile : si l'utilisateur touche l'écran après avoir quitté la barre d'adresse Chrome
        origDocAddEvent('pointerdown', function() {
            if (isBackgrounded && !document.hidden && document.visibilityState === 'visible') {
                onPlayerReturn();
            }
        }, true);

        startHeartbeatLoop();
    }

    // ------------------------------------------------------------------------
    // MOTEUR GARDIEN CÔTÉ RÉGIE MJ (mj.html)
    // ------------------------------------------------------------------------
    function initMjPresenceWatchdog() {
        var mjServerOffset = 0;
        var mjConnected = true;
        var mjRoomOpenedAt = Date.now();
        var firstSeenByMj = {};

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
            window.launchDashboard = function() {
                mjRoomOpenedAt = Date.now();
                firstSeenByMj = {};
                return origLaunchDashboard.apply(this, arguments);
            };
        }

        // Respecte une réactivation manuelle voulue par le MJ dans le menu joueur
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

                    // Nettoyage automatique de tout résidu fantôme sans nom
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

    // Détection automatique de l'interface chargée une fois les scripts initialisés
    function bootPresenceSystem() {
        if (document.getElementById('step-game') && document.getElementById('btn-buzz') && typeof window.startBuzzer === 'function') {
            initPlayerPresenceAndAudioPatch();
        } else if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list') && typeof window.launchDashboard === 'function') {
            initMjPresenceWatchdog();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootPresenceSystem, false);
    } else {
        bootPresenceSystem();
    }
})();
