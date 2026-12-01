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
        CLIENT: "1.316", // Pour index.html (Correctif Présence Temps Réel One UI 9 / S24 v1.316)
        APP: "1.305",    // Pour mj.html (Gardien de Présence lastSeen Anti-Gel Mobile v1.305)
        REMOTE: "1.166", // Pour remote.html (Correctif Blocage Équipe +1 On continue v1.166)
        SCORES: "1.188", // Pour scores.html
        GUIDE: "1.031"   // Pour guide.html
    }
};

/* ============================================================================
 * PATCH PRÉSENCE TEMPS RÉEL (v1.316 Joueurs / v1.305 Console MJ)
 * Correction définitive du gel d'onglet One UI 9 (Samsung S24) & iOS Safari :
 * 1. Neutralise l'ancien écouteur v1.306 ("Micro-ondes" 2s + file WebSocket bloquée).
 * 2. Envoie le passage en inactif hors-gel (fetch keepalive) + pause socket propre.
 * 3. Réactive instantanément au retour sans faux clignotement Inactif -> Actif.
 * 4. Battement de coeur (lastSeen 4s) + Gardien Régie MJ (seuil 10s non bridé).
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
                    return; // Ignore l'ancien patch qui bloquait active:false dans la file Firebase
                }
            } catch (e) {}
        }
        return origDocAddEvent(type, listener, options);
    };

    var HEARTBEAT_INTERVAL_MS = 4000;
    var INACTIVE_TIMEOUT_MS = 10000;

    // ------------------------------------------------------------------------
    // MOTEUR CÔTÉ JOUEUR (index.html)
    // ------------------------------------------------------------------------
    function initPlayerPresencePatch() {
        var cachedAuthToken = null;
        var isBackgrounded = false;
        var filePickerGraceUntil = 0;
        var heartbeatTimer = null;
        var watchedKey = "";
        var watchedPlayerRef = null;
        var watchedPlayerCb = null;
        var livePlayerSnap = {
            exists: false,
            hasName: false,
            banned: false,
            kickedByMj: false,
            recoveryRequest: null
        };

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

        function ensurePlayerWatcher(ctx) {
            if (!ctx || !ctx.roomRef || !ctx.roomID || !ctx.myUserID) return;
            var key = ctx.roomID + "/" + ctx.myUserID;
            if (watchedKey === key && watchedPlayerRef) return;

            if (watchedPlayerRef && watchedPlayerCb) {
                try { watchedPlayerRef.off('value', watchedPlayerCb); } catch (e) {}
            }
            watchedKey = key;
            watchedPlayerRef = ctx.roomRef.child('players/' + ctx.myUserID);
            watchedPlayerCb = watchedPlayerRef.on('value', function(snap) {
                var d = snap.val();
                if (d && d.name && d.name !== "undefined" && String(d.name).trim() !== "") {
                    livePlayerSnap.exists = true;
                    livePlayerSnap.hasName = true;
                    livePlayerSnap.banned = (d.banned === true);
                    livePlayerSnap.kickedByMj = (d.kickedByMj === true);
                    livePlayerSnap.recoveryRequest = d.recoveryRequest || null;
                } else {
                    livePlayerSnap.exists = false;
                    livePlayerSnap.hasName = false;
                    livePlayerSnap.banned = false;
                    livePlayerSnap.kickedByMj = false;
                    livePlayerSnap.recoveryRequest = null;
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
                var url = dbUrl + '/rooms/' + encodeURIComponent(ctx.roomID) + '/players/' + encodeURIComponent(ctx.myUserID) + '.json';
                if (cachedAuthToken) {
                    url += '?auth=' + encodeURIComponent(cachedAuthToken);
                }
                var nowServer = Date.now() + (ctx.serverTimeOffset || 0);
                fetch(url, {
                    method: 'PATCH',
                    keepalive: true,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ active: false, lastSeen: nowServer })
                }).catch(function() {});
            } catch (e) {}
        }

        function sendHeartbeat() {
            if (isBackgrounded || document.hidden || document.visibilityState === 'hidden') return;
            var ctx = getCtx();
            if (!ctx) return;
            ensurePlayerWatcher(ctx);
            if (!isTrackableScreen(ctx)) return;
            if (livePlayerSnap.recoveryRequest && livePlayerSnap.recoveryRequest !== 'validated') return;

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
            if (Date.now() < filePickerGraceUntil) return; // Protection appareil photo / galerie selfie

            var ctx = getCtx();
            if (!ctx) return;
            ensurePlayerWatcher(ctx);
            if (!isTrackableScreen(ctx)) return;

            isBackgrounded = true;
            stopHeartbeatLoop();

            // 1. Requête réseau système hors-gel (passe même si One UI 9 fige l'onglet en <10ms)
            sendKeepaliveInactive(ctx);

            // 2. Coupe proprement le socket sans rien mettre en file d'attente locale Firebase
            try {
                if (ctx.db && typeof ctx.db.goOffline === 'function') {
                    ctx.db.goOffline();
                }
            } catch (e) {}
        }

        function onPlayerReturn() {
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
                sendHeartbeat();
                return;
            }

            isBackgrounded = false;

            if (ctx.isExiting || ctx.isRoomClosing || ctx.gameState === 'endGame' || ctx.gameState === 'closing') {
                return;
            }

            // Lecture fraîche serveur puis remise en Actif immédiate (0 délai, 0 clignotement)
            ctx.roomRef.child('players/' + ctx.myUserID).once('value', function(snap) {
                var p = snap.val();
                if (!p || !p.name || p.banned || p.kickedByMj) return;
                if (p.recoveryRequest && p.recoveryRequest !== 'validated') return;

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

        // Accrochage automatique à l'entrée sur le Buzzer et l'écran Bon Retour
        if (typeof window.startBuzzer === 'function') {
            var origStartBuzzer = window.startBuzzer;
            window.startBuzzer = function() {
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
                    if (c && c.roomRef && c.myUserID && !c.isExiting && !c.isRoomClosing) {
                        c.roomRef.child('players/' + c.myUserID).once('value', function(s) {
                            var d = s.val();
                            if (d && d.name && !d.banned && !d.kickedByMj) {
                                c.roomRef.child('players/' + c.myUserID).update({
                                    active: true,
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
                setTimeout(sendHeartbeat, 80);
                return res;
            };
        }

        // Capteurs multi-événements (Android One UI 9, Chrome Mobile, Samsung Internet, iOS Safari)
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
            if (isBackgrounded && !document.hidden && document.visibilityState === 'visible') {
                onPlayerReturn();
            }
        }, false);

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
                if (Date.now() - mjRoomOpenedAt < 8000) return;

                var playersMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
                var nowServer = Date.now() + mjServerOffset;

                Object.keys(playersMap).forEach(function(uid) {
                    var p = playersMap[uid];
                    if (!p || !p.name) return;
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
                var blob = new Blob(['setInterval(function(){postMessage(1);}, 3000);'], { type: 'application/javascript' });
                var worker = new Worker(URL.createObjectURL(blob));
                worker.onmessage = checkPlayersPresence;
                startedWorker = true;
            } catch (e) {}
        }
        if (!startedWorker) {
            setInterval(checkPlayersPresence, 3000);
        }
    }

    // Détection automatique de l'interface chargée une fois les scripts initialisés
    function bootPresenceSystem() {
        if (document.getElementById('step-game') && document.getElementById('btn-buzz') && typeof window.startBuzzer === 'function') {
            initPlayerPresencePatch();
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
