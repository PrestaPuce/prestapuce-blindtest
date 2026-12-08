/* ============================================================================
 * BOUCLIER RÉSEAU ANTI-SATURATION COMPLET — patch-net-guard.js
 * Corrige l'ensemble des 5 failles identifiées sur Wi-Fi saturé (Lots 1, 2 & 3)
 * + Pilotage direct du Zoom QR Code Écran 2 depuis la Remote Animateur (v1.168) :
 *
 * 1. FAILLE A (Joueurs v1.324) : Verrouillage local instantané au 1er clic sur
 *    le buzzer vert ("VÉRIFICATION..." maintenu sans retour parasite au vert ->
 *    1 seul clic par ouverture, fin de l'effet mitraillette, 1er chrono protégé).
 * 2. FAILLE B (Joueurs + MJ + Remote) : Suppression totale des images Base64
 *    (avatar & blason ~50-75 Ko) dans buzzAttempts ET dans buzzers (~95 octets).
 *    MJ, Scores et Remote utilisent les avatars déjà présents en mémoire locale.
 * 3. FAILLE C (MJ v1.322 + Remote v1.168) : Jeton d'ouverture monotone (openSeq)
 *    sur chaque ouverture/réouverture + Arbitre buzzAttempts triple barrière
 *    (rejet strict hors 'ready', purge des clics hors-ligne d'un ancien tour,
 *    et annulation immédiate de l'arbitrage 280 ms sur Reset / Fin de tour).
 * 4. FAILLE D (Présence & Capitaines) : Tolérance réseau portée à 28s face aux
 *    lags Wi-Fi (tout en gardant la veille bouton Accueil instantanée), délai
 *    de grâce anti-yo-yo de 12s avant destitution auto d'un capitaine en micro-
 *    coupure, et bannière Toast dorée non-bloquante sur mobile au lieu d'alert().
 * 5. FAILLE E (Mouchard debugLog) : Coupe-circuit sur BUZZ_PLAYER côté téléphones
 *    et anti-rafale sur les logs joueurs pour diviser par 2 les paquets Wi-Fi.
 * 6. REMOTE QR ÉCRAN 2 (Remote v1.168) : Bouton compact en haut à gauche de la
 *    zone joueur (symétrique à "Bonus Équipes") pour agrandir ou réduire en 1
 *    appui le QR Code géant sur l'Écran 2, synchronisé temps réel avec la régie.
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_NET_GUARD_LOADED) return;
    window.__BUZ_NET_GUARD_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);
    var rawSetInterval = window.__buzOrigSetInterval || window.setInterval.bind(window);

    function parseVerNum(v) {
        if (!v) return 0;
        var m = String(v).replace(/^v/i, '').trim().match(/^(\d+)\.(\d+)/);
        if (!m) return 0;
        return parseInt(m[1], 10) * 10000 + parseInt(m[2], 10);
    }

    // ========================================================================
    // VOLET 1 — BOUCLIER JOUEURS (index.html — Client v1.324)
    // ========================================================================
    function initPlayerNetGuard() {
        var localBuzzLocked = false;
        var lockedOpenKey = "";
        var liveOpenKey = "";
        var lastKnownStatus = "";
        var safetyUnlockTimer = null;
        var watchedRoomId = "";
        var gsWatchRef = null;
        var gsWatchCb = null;

        // Anti-spam debugLog côté téléphone joueur (Faille E)
        var lastLogByKey = {};
        var MIN_PLAYER_LOG_GAP_MS = 4000;

        // --- A. Bannière Toast Non-Bloquante pour notifications Capitaine (Faille D bis) ---
        var capToastTimer = null;
        function injectPlayerToastStyles() {
            if (document.getElementById('buz-netguard-toast-styles')) return;
            var st = document.createElement('style');
            st.id = 'buz-netguard-toast-styles';
            st.textContent = [
                '#buz-captain-toast {',
                '  position: fixed; top: 64px; left: 50%; transform: translateX(-50%) translateY(-16px);',
                '  width: calc(100% - 24px); max-width: 390px; z-index: 9500;',
                '  background: linear-gradient(135deg, rgba(15, 23, 42, 0.96), rgba(30, 41, 59, 0.96));',
                '  border: 2px solid #facc15; border-radius: 14px; padding: 10px 14px;',
                '  color: #ffffff; font-size: 0.86rem; line-height: 1.35; font-weight: 600;',
                '  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65), 0 0 16px rgba(250, 204, 21, 0.28);',
                '  display: none; align-items: center; gap: 10px; box-sizing: border-box;',
                '  pointer-events: none; opacity: 0; transition: opacity 0.22s ease, transform 0.22s ease;',
                '}',
                '#buz-captain-toast.visible {',
                '  opacity: 1; transform: translateX(-50%) translateY(0);',
                '}',
                'body.day-mode #buz-captain-toast {',
                '  background: rgba(255, 255, 255, 0.97); color: #0f172a; border-color: #eab308;',
                '}',
                '#buz-captain-toast-close {',
                '  margin-left: auto; pointer-events: auto; background: rgba(255,255,255,0.12);',
                '  border: none; color: inherit; border-radius: 50%; width: 26px; height: 26px;',
                '  font-size: 0.85rem; font-weight: 900; cursor: pointer; flex-shrink: 0;',
                '  display: flex; align-items: center; justify-content: center;',
                '}'
            ].join('\n');
            document.head.appendChild(st);
        }

        function showNonBlockingCaptainToast(rawMsg) {
            injectPlayerToastStyles();
            var toast = document.getElementById('buz-captain-toast');
            if (!toast) {
                toast = document.createElement('div');
                toast.id = 'buz-captain-toast';
                toast.innerHTML = '<div id="buz-captain-toast-txt" style="flex:1;"></div><button type="button" id="buz-captain-toast-close" title="Fermer">✕</button>';
                document.body.appendChild(toast);
                document.getElementById('buz-captain-toast-close').onclick = function(ev) {
                    if (ev) ev.stopPropagation();
                    toast.classList.remove('visible');
                    setTimeout(function() { toast.style.display = 'none'; }, 220);
                };
            }
            var cleanTxt = String(rawMsg || '').replace(/\n\n💡[\s\S]*$/, '').replace(/\n+/g, ' ').trim();
            var txtNode = document.getElementById('buz-captain-toast-txt');
            if (txtNode) txtNode.innerText = cleanTxt;

            if (capToastTimer) clearTimeout(capToastTimer);
            toast.style.display = 'flex';
            requestAnimationFrame(function() {
                toast.classList.add('visible');
            });
            capToastTimer = setTimeout(function() {
                toast.classList.remove('visible');
                setTimeout(function() { toast.style.display = 'none'; }, 230);
            }, 4600);
        }

        // Intercepte uniquement les alert() de capitanat pour ne JAMAIS figer le buzzer du joueur
        if (typeof window.alert === 'function') {
            var prevAlert = window.alert;
            window.alert = function(msg) {
                if (typeof msg === 'string' && (msg.indexOf('Capitaine') !== -1 || msg.indexOf('capitaine') !== -1)) {
                    var isCapNotif = (msg.indexOf('promu Capitaine') !== -1) ||
                                     (msg.indexOf('nommé capitaine') !== -1) ||
                                     (msg.indexOf('nouveau capitaine') !== -1) ||
                                     (msg.indexOf('plus capitaine') !== -1) ||
                                     (msg.indexOf('destitué du rôle de capitaine') !== -1) ||
                                     (msg.indexOf('rôle de Capitaine a été réattribué') !== -1);
                    if (isCapNotif) {
                        showNonBlockingCaptainToast(msg);
                        return;
                    }
                }
                return prevAlert.apply(window, arguments);
            };
        }

        // --- B. Gestion du Jeton d'Ouverture openSeq & Verrou Anti-Mitraillette (Faille A) ---
        function clearSafetyUnlockTimer() {
            if (safetyUnlockTimer) {
                clearTimeout(safetyUnlockTimer);
                safetyUnlockTimer = null;
            }
        }

        function releaseLocalBuzzLock() {
            localBuzzLocked = false;
            lockedOpenKey = "";
            clearSafetyUnlockTimer();
        }

        function computeOpenKeyFromStateObj(stObj) {
            if (!stObj || stObj.status !== 'ready') return "";
            if (stObj.openSeq !== undefined && stObj.openSeq !== null && Number(stObj.openSeq) > 0) {
                return "seq_" + String(stObj.openSeq);
            }
            if (stObj.openedAt !== undefined && stObj.openedAt !== null) {
                return "ts_" + String(stObj.openedAt);
            }
            return "";
        }

        function detachGameStateTokenWatcher() {
            if (gsWatchRef && gsWatchCb) {
                try { gsWatchRef.off('value', gsWatchCb); } catch (e) {}
            }
            gsWatchRef = null;
            gsWatchCb = null;
            watchedRoomId = "";
        }

        function ensureGameStateTokenWatcher(forceRebind) {
            var rId = "";
            var rRef = null;
            try {
                rId = (typeof roomID !== 'undefined' && roomID) ? String(roomID) : "";
                rRef = (typeof roomRef !== 'undefined' && roomRef) ? roomRef : null;
            } catch (e) {}

            if (!rId || !rRef) return;
            if (!forceRebind && watchedRoomId === rId && gsWatchRef) return;

            detachGameStateTokenWatcher();
            watchedRoomId = rId;

            gsWatchRef = rRef.child('gameState');
            gsWatchCb = gsWatchRef.on('value', function(snap) {
                var stObj = snap.val() || { status: 'waiting' };
                var st = stObj.status || 'waiting';
                var nextToken = computeOpenKeyFromStateObj(stObj);

                if (st !== 'ready') {
                    lastKnownStatus = st;
                    liveOpenKey = "";
                    if (localBuzzLocked) {
                        releaseLocalBuzzLock();
                    }
                    return;
                }

                var isFreshReady = (lastKnownStatus !== 'ready') || (nextToken && liveOpenKey && nextToken !== liveOpenKey);
                lastKnownStatus = 'ready';
                if (nextToken) {
                    liveOpenKey = nextToken;
                } else if (isFreshReady || !liveOpenKey) {
                    liveOpenKey = "local_" + Date.now();
                }

                // Si une NOUVELLE ouverture arrive (ex: réouverture après Erreur ou +1 On continue d'un autre joueur),
                // on libère immédiatement le verrou du tour précédent et on rafraîchit le bouton en VERT !
                if (localBuzzLocked && lockedOpenKey && liveOpenKey && lockedOpenKey !== liveOpenKey) {
                    releaseLocalBuzzLock();
                    if (typeof window.updateUI === 'function') {
                        try { window.updateUI(); } catch (e) {}
                    }
                }
            });
        }

        function applyImmediatePendingBuzzUI() {
            var c = document.getElementById('btn-buzz');
            var l = document.getElementById('label');
            var msg = document.getElementById('status-msg');
            if (!c || !l) return;
            var box = (c.parentElement && c.parentElement.parentElement) ? c.parentElement.parentElement : null;
            c.classList.remove('ready');
            if (box) {
                box.className = "step-screen active blocked";
            }
            l.innerText = "VÉRIFICATION...";
            if (msg) {
                msg.innerText = "Signal envoyé à la régie...";
            }
        }

        // Faille E : Coupe-circuit sur window.logEvent côté joueur
        if (typeof window.logEvent === 'function') {
            var origPlayerLogEvent = window.logEvent;
            window.logEvent = function(actionType) {
                if (actionType === 'BUZZ_PLAYER') {
                    return;
                }
                var now = Date.now();
                var key = String(actionType || 'GEN');
                if (lastLogByKey[key] && (now - lastLogByKey[key]) < MIN_PLAYER_LOG_GAP_MS) {
                    return;
                }
                lastLogByKey[key] = now;
                return origPlayerLogEvent.apply(this, arguments);
            };
        }

        // Faille A : Maintien strict de "VÉRIFICATION..." dans updateUI() après le 1er appui
        if (typeof window.updateUI === 'function') {
            var origUpdateUI = window.updateUI;
            window.updateUI = function() {
                ensureGameStateTokenWatcher(false);
                var gs = (typeof gameState !== 'undefined') ? gameState : 'waiting';
                var blk = (typeof isBlocked !== 'undefined') ? isBlocked : false;

                if (gs !== 'ready' && localBuzzLocked) {
                    releaseLocalBuzzLock();
                }

                if (localBuzzLocked && gs === 'ready' && !blk) {
                    applyImmediatePendingBuzzUI();
                    return;
                }

                return origUpdateUI.apply(this, arguments);
            };
        }

        // Faille A : Bloque vibrations et pressions multiples tant que le clic est déjà verrouillé
        if (typeof window.handlePress === 'function') {
            var origHandlePress = window.handlePress;
            window.handlePress = function(e) {
                var gs = (typeof gameState !== 'undefined') ? gameState : 'waiting';
                if (gs === 'ready' && localBuzzLocked) {
                    if (e && e.cancelable) e.preventDefault();
                    return;
                }
                return origHandlePress.apply(this, arguments);
            };
        }

        // Failles A & B : Envoi unique ultra-léger (~95 octets, ZÉRO photo Base64) + jeton openSeq
        var prevOnBuzzerClick = (typeof window.onBuzzerClick === 'function') ? window.onBuzzerClick : null;
        window.onBuzzerClick = function() {
            ensureGameStateTokenWatcher(false);

            var gs = (typeof gameState !== 'undefined') ? gameState : 'waiting';
            var blk = (typeof isBlocked !== 'undefined') ? isBlocked : false;
            if (gs !== 'ready' || blk) return;

            if (localBuzzLocked) {
                applyImmediatePendingBuzzUI();
                return;
            }

            var rRef = (typeof roomRef !== 'undefined') ? roomRef : null;
            var uid = (typeof myUserID !== 'undefined') ? myUserID : "";
            if (!rRef || !uid) {
                if (prevOnBuzzerClick) return prevOnBuzzerClick.apply(this, arguments);
                return;
            }

            localBuzzLocked = true;
            lockedOpenKey = liveOpenKey || ("local_" + Date.now());
            if (!liveOpenKey) liveOpenKey = lockedOpenKey;

            window.__buzLastRealBuzzClickAt = Date.now();

            applyImmediatePendingBuzzUI();

            var sClick = document.getElementById('sound-click');
            if (sClick) {
                try { sClick.play().catch(function() {}); } catch (err) {}
            }

            var srvOffset = (typeof serverTimeOffset === 'number') ? serverTimeOffset : 0;
            var clientServerTs = Date.now() + srvOffset;
            var rdyTime = (typeof buzzerReadyTime === 'number' && buzzerReadyTime > 0) ? buzzerReadyTime : Date.now();
            var reactionMs = Math.max(0, Date.now() - rdyTime);

            var pPseudo = (typeof player !== 'undefined' && player && player.pseudo) ? player.pseudo : "Joueur";
            var pTeam = (typeof player !== 'undefined' && player && player.team) ? player.team : "Solo";

            var payload = {
                id: uid,
                pseudo: pPseudo,
                teamName: pTeam,
                timestamp: firebase.database.ServerValue.TIMESTAMP,
                clientTs: clientServerTs,
                reactionMs: reactionMs
            };
            if (liveOpenKey && liveOpenKey.indexOf('seq_') === 0) {
                var parsedSeq = parseInt(liveOpenKey.slice(4), 10);
                if (!isNaN(parsedSeq) && parsedSeq > 0) {
                    payload.openSeq = parsedSeq;
                }
            }

            // Auto-réveil garanti : si le serveur voyait par erreur ce joueur inactif alors qu'il buzze en direct,
            // on restaure active:true + lastSeen immédiatement pour l'Écran Géant et la Console MJ !
            try {
                if (!document.hidden && document.visibilityState === 'visible' && !window.__buzIsWaitlistedMode) {
                    rRef.child('players/' + uid).update({
                        active: true,
                        lastSeen: firebase.database.ServerValue.TIMESTAMP,
                        manualReactivated: null
                    }).catch(function() {});
                }
            } catch (e) {}

            try {
                rRef.child('buzzAttempts/' + uid).set(payload).catch(function() {
                    releaseLocalBuzzLock();
                    if (typeof window.updateUI === 'function') {
                        try { window.updateUI(); } catch (e) {}
                    }
                });
            } catch (err) {
                releaseLocalBuzzLock();
            }

            // Parachute 12s : uniquement si coupure réseau totale et salle restée en 'ready' sans gagnant
            clearSafetyUnlockTimer();
            var lockKeySnapshot = lockedOpenKey;
            safetyUnlockTimer = setTimeout(function() {
                safetyUnlockTimer = null;
                var curGs = (typeof gameState !== 'undefined') ? gameState : 'waiting';
                var curWin = (typeof currentWinner !== 'undefined') ? currentWinner : null;
                if (localBuzzLocked && lockedOpenKey === lockKeySnapshot && curGs === 'ready' && !curWin) {
                    releaseLocalBuzzLock();
                    if (typeof window.updateUI === 'function') {
                        try { window.updateUI(); } catch (e) {}
                    }
                }
            }, 12000);
        };

        // Ré-attache systématiquement gsWatchRef APRÈS roomRef.child('gameState').off() de index-game.js
        if (typeof window.startBuzzer === 'function') {
            var origStartBuzzer = window.startBuzzer;
            window.startBuzzer = function() {
                releaseLocalBuzzLock();
                detachGameStateTokenWatcher();
                var res = origStartBuzzer.apply(this, arguments);
                ensureGameStateTokenWatcher(true);
                return res;
            };
        }

        ensureGameStateTokenWatcher(false);
    }

    // ========================================================================
    // VOLET 2 — BOUCLIER CONSOLE MJ (mj.html — Console MJ Pro v1.322)
    // ========================================================================
    function initMjNetGuard() {
        var REAL_INACTIVE_TIMEOUT_MS = 28000; // Tolérance 28s aux pics de latence Wi-Fi (heartbeat joueur = 10s)
        var CAPTAIN_GRACE_MS = 12000;         // Grâce 12s avant destitution auto d'un capitaine en micro-coupure
        var ARB_WINDOW_MS = 280;              // Fenêtre équitable de collecte des buzz simultanés

        var mjSrvOffset = 0;
        var liveStatus = "waiting";
        var liveOpenSeq = 0;
        var liveOpenedAt = 0;
        var lastGeneratedSeq = 0;

        var arbSessionCounter = 0;
        var arbTimer = null;

        var realLastSeenMap = {};
        var captainGraceTimers = {};
        var boundRoomId = "";

        try {
            if (typeof db !== 'undefined' && db) {
                db.ref('.info/serverTimeOffset').on('value', function(snap) {
                    mjSrvOffset = snap.val() || 0;
                });
            }
        } catch (e) {}

        function nowMjServerMs() {
            return Math.floor(Date.now() + mjSrvOffset);
        }

        function generateNextOpenSeq() {
            var candidate = Math.max(liveOpenSeq + 1, lastGeneratedSeq + 1, nowMjServerMs());
            lastGeneratedSeq = candidate;
            liveOpenSeq = candidate;
            liveOpenedAt = candidate;
            return candidate;
        }

        function cancelPendingArbitration() {
            arbSessionCounter++;
            if (arbTimer) {
                clearTimeout(arbTimer);
                arbTimer = null;
            }
            try {
                if (typeof buzzProcessing !== 'undefined') {
                    buzzProcessing = false;
                }
            } catch (e) {}
        }

        function clearAllCaptainGraceTimers() {
            Object.keys(captainGraceTimers).forEach(function(tKey) {
                if (captainGraceTimers[tKey]) {
                    clearTimeout(captainGraceTimers[tKey]);
                }
            });
            captainGraceTimers = {};
        }

        // --- A. Pont mémoire 28s sur p.lastSeen (protège checkPlayersPresence 7s & waitlist 9.5s contre les lags Wi-Fi) ---
        function syncProtectedLastSeenInMemory() {
            try {
                if (window.isSandboxMode) return;
                if (typeof allPlayersData === 'undefined' || !allPlayersData) return;
                var nowSrv = nowMjServerMs();

                Object.keys(allPlayersData).forEach(function(uid) {
                    var p = allPlayersData[uid];
                    if (!p || (p.active === false && p.waitlisted !== true) || p.banned === true) {
                        delete realLastSeenMap[uid];
                        return;
                    }

                    var incomingBeat = (typeof p.lastSeen === 'number' && !p.__syntheticBeat) ? p.lastSeen : 0;
                    var rec = realLastSeenMap[uid];

                    if (!rec) {
                        var initRef = (incomingBeat > 0 && Math.abs(nowSrv - incomingBeat) < 120000) ? incomingBeat : nowSrv;
                        rec = { rawBeat: incomingBeat, seenAt: initRef };
                        realLastSeenMap[uid] = rec;
                    } else if (incomingBeat > 0 && incomingBeat !== rec.rawBeat && incomingBeat > rec.rawBeat) {
                        rec.rawBeat = incomingBeat;
                        rec.seenAt = Math.max(incomingBeat, nowSrv);
                    }

                    var elapsed = nowSrv - rec.seenAt;
                    if (elapsed < REAL_INACTIVE_TIMEOUT_MS) {
                        // Maintient p.lastSeen frais en mémoire locale tant que le joueur a donné signe de vie < 28s
                        p.lastSeen = nowSrv - 1500;
                        p.__syntheticBeat = true;
                    } else {
                        // 28s écoulées sans aucun signal : restaure la vraie date pour laisser le gardien le passer en inactif
                        p.lastSeen = rec.seenAt;
                        p.__syntheticBeat = true;
                    }
                });
            } catch (e) {}
        }

        // Web Worker dédié non bridé sous Virtual DJ (rafraîchit le bouclier mémoire toutes les 1.5s)
        var workerStarted = false;
        if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
            try {
                var wBlob = new Blob(['setInterval(function(){postMessage(1);}, 1500);'], { type: 'application/javascript' });
                var wInstance = new Worker(URL.createObjectURL(wBlob));
                wInstance.onmessage = syncProtectedLastSeenInMemory;
                workerStarted = true;
            } catch (e) {}
        }
        if (!workerStarted) {
            rawSetInterval(syncProtectedLastSeenInMemory, 1500);
        }

        // --- B. Succession Capitaine Anti-Yo-Yo (grâce de 12s sur micro-coupure + silence pendant un buzz) ---
        function executeImmediateCaptainCrown(teamName) {
            if (window.isSandboxMode) return;
            if (typeof roomRef === 'undefined' || !roomRef || typeof allPlayersData === 'undefined' || !allPlayersData) return;

            var members = Object.keys(allPlayersData)
                .map(function(uid) { return Object.assign({ uid: uid }, allPlayersData[uid]); })
                .filter(function(p) { return p && p.teamName === teamName && !p.banned; });

            var currentCap = null;
            for (var i = 0; i < members.length; i++) {
                if (members[i].isCaptain === true) {
                    currentCap = members[i];
                    break;
                }
            }

            // Si le capitaine est revenu actif entre-temps, on ne touche à rien !
            if (currentCap && currentCap.active !== false && currentCap.waitlisted !== true) {
                return;
            }

            var activeMembers = members
                .filter(function(p) { return p.active !== false && p.waitlisted !== true; })
                .sort(function(a, b) { return (a.joinTimestamp || 0) - (b.joinTimestamp || 0); });

            if (activeMembers.length === 0) return;

            var nextId = activeMembers[0].uid;
            var nextName = activeMembers[0].name || "Inconnu";
            if (currentCap && currentCap.uid === nextId) return;

            var updates = {};
            var quietDuringBuzz = (liveStatus === 'ready' || liveStatus === 'processing' || liveStatus === 'taken');

            if (currentCap) {
                var oldId = currentCap.uid;
                var oldName = currentCap.name || "L'ancien capitaine";
                updates[oldId + '/isCaptain'] = false;
                if (!quietDuringBuzz) {
                    updates[oldId + '/captainMessage'] = "ℹ️ Vous n'êtes plus capitaine de l'équipe " + teamName + ". " + nextName + " est le nouveau capitaine.";
                    updates[nextId + '/captainMessage'] = "👑 " + oldName + " n'est plus actif. Vous êtes le nouveau capitaine de l'équipe " + teamName + " !";
                }
            } else if (!quietDuringBuzz) {
                updates[nextId + '/captainMessage'] = "👑 Vous êtes désormais le Capitaine de l'équipe " + teamName + " !";
            }

            updates[nextId + '/isCaptain'] = true;
            if (typeof window.logEvent === 'function') {
                window.logEvent('SYSTEM', "👑 Succession auto : " + nextName + " devient Capitaine de l'équipe " + teamName);
            }
            roomRef.child('players').update(updates).catch(function() {});
        }

        if (typeof window.handleCaptainSuccession === 'function') {
            var origHandleCapSuccession = window.handleCaptainSuccession;
            window.handleCaptainSuccession = function(teamName) {
                if (window.isSandboxMode) {
                    return origHandleCapSuccession.apply(this, arguments);
                }
                if (!teamName || teamName === 'Solo' || typeof allPlayersData === 'undefined' || !allPlayersData) return;

                var members = Object.keys(allPlayersData)
                    .map(function(uid) { return Object.assign({ uid: uid }, allPlayersData[uid]); })
                    .filter(function(p) { return p && p.teamName === teamName && !p.banned; });

                var currentCap = null;
                for (var i = 0; i < members.length; i++) {
                    if (members[i].isCaptain === true) {
                        currentCap = members[i];
                        break;
                    }
                }

                // 1. Capitaine actif : annule tout timer de destitution en attente
                if (currentCap && currentCap.active !== false && currentCap.waitlisted !== true) {
                    if (captainGraceTimers[teamName]) {
                        clearTimeout(captainGraceTimers[teamName]);
                        delete captainGraceTimers[teamName];
                    }
                    return;
                }

                var hasActiveSuccessor = members.some(function(p) {
                    return p.active !== false && p.waitlisted !== true && (!currentCap || p.uid !== currentCap.uid);
                });
                if (!hasActiveSuccessor) return;

                // 2. Trône totalement vide (départ volontaire / passage en Solo / expulsion) -> succession immédiate
                if (!currentCap) {
                    if (captainGraceTimers[teamName]) {
                        clearTimeout(captainGraceTimers[teamName]);
                        delete captainGraceTimers[teamName];
                    }
                    executeImmediateCaptainCrown(teamName);
                    return;
                }

                // 3. Capitaine passé en inactif (veille brève / micro-lag) -> délai de grâce de 12s anti-yo-yo
                if (!captainGraceTimers[teamName]) {
                    captainGraceTimers[teamName] = setTimeout(function() {
                        delete captainGraceTimers[teamName];
                        executeImmediateCaptainCrown(teamName);
                    }, CAPTAIN_GRACE_MS);
                }
            };
        }

        // --- C. Arbitre Blindé buzzAttempts (Barrières ready + openSeq + 0 Base64) ---
        function isAttemptEligibleForCurrentRound(attKey, att, expectedSeq, openedAtTs) {
            if (!att || typeof att !== 'object') return { valid: false, stale: true };
            var uid = att.id || attKey;
            var p = (typeof allPlayersData !== 'undefined' && allPlayersData && uid) ? allPlayersData[uid] : null;

            // Vérification du jeton d'ouverture openSeq (rejette tout clic hors-ligne d'une ouverture précédente)
            if (expectedSeq > 0) {
                if (att.openSeq !== undefined && att.openSeq !== null) {
                    if (Number(att.openSeq) !== Number(expectedSeq)) {
                        return { valid: false, stale: true };
                    }
                } else if (openedAtTs > 0 && typeof att.timestamp === 'number' && att.timestamp < (openedAtTs - 1500)) {
                    return { valid: false, stale: true };
                }
            }

            if (p && (p.banned === true || p.waitlisted === true)) {
                return { valid: false, stale: true };
            }

            var pName = (p && p.name) ? p.name : (att.pseudo || "");
            var blkMap = (typeof currentBlocked !== 'undefined' && currentBlocked) ? currentBlocked : {};
            if ((pName && blkMap[pName]) || (att.pseudo && blkMap[att.pseudo])) {
                return { valid: false, stale: false };
            }

            // Preuve de vie absolue : un joueur qui buzze sur le tour actif est présent devant son écran !
            // S'il était marqué inactif (grisé sur l'écran), la régie le rallume instantanément.
            if (p && p.active === false && !p.banned && !p.waitlisted) {
                var nowWake = nowMjServerMs();
                p.active = true;
                p.lastSeen = nowWake;
                p.__syntheticBeat = true;
                realLastSeenMap[uid] = { rawBeat: nowWake, seenAt: nowWake };
                if (typeof roomRef !== 'undefined' && roomRef) {
                    var wakeUpd = {};
                    wakeUpd['players/' + uid + '/active'] = true;
                    wakeUpd['players/' + uid + '/lastSeen'] = firebase.database.ServerValue.TIMESTAMP;
                    wakeUpd['players/' + uid + '/manualReactivated'] = null;
                    if (p.teamName && p.teamName !== 'Solo') {
                        wakeUpd['teams/' + p.teamName + '/active'] = true;
                        wakeUpd['teams/' + p.teamName + '/autoSleeping'] = null;
                    }
                    roomRef.update(wakeUpd).catch(function() {});
                }
            }

            return { valid: true, stale: false, uid: uid, pseudo: pName || "Joueur", teamName: (p && p.teamName) ? p.teamName : (att.teamName || "Solo") };
        }

        function attachHardenedMjRoomListeners(rRef, rId) {
            if (!rRef) return;
            boundRoomId = String(rId || "");
            realLastSeenMap = {};
            clearAllCaptainGraceTimers();
            cancelPendingArbitration();

            // 1. Suivi temps réel du statut et du jeton openSeq (synchronisé entre Console MJ et Remote)
            rRef.child('gameState').on('value', function(snap) {
                if (window.isSandboxMode) return;
                var val = snap.val() || { status: 'waiting' };
                var st = val.status || 'waiting';
                liveStatus = st;

                if (typeof val.openSeq === 'number' && val.openSeq > 0) {
                    liveOpenSeq = val.openSeq;
                    if (val.openSeq > lastGeneratedSeq) lastGeneratedSeq = val.openSeq;
                } else if (st !== 'ready' && st !== 'processing' && st !== 'taken') {
                    liveOpenSeq = 0;
                }

                if (typeof val.openedAt === 'number' && val.openedAt > 0) {
                    liveOpenedAt = val.openedAt;
                }

                // Si l'état quitte 'ready'/'processing' (ex: Reset depuis la Remote), coupe net tout arbitrage en vol !
                if (st !== 'ready' && st !== 'processing') {
                    cancelPendingArbitration();
                }
            });

            // 2. Protection mémoire 28s dès chaque snapshot players
            rRef.child('players').on('value', function() {
                syncProtectedLastSeenInMemory();
            });

            // 3. Remplacement total de l'ancien listener buzzAttempts de mj-room.js
            try { rRef.child('buzzAttempts').off('value'); } catch (e) {}

            rRef.child('buzzAttempts').on('value', function(snap) {
                if (window.isSandboxMode) return;
                var dash = document.getElementById('screen-dashboard');
                if (dash && dash.classList.contains('readonly-mode')) return;

                var attempts = snap.val();
                if (!attempts) return;

                // BARRIÈRE 1 : Hors état 'ready' (ou gagnant déjà affiché), purge silencieuse immédiate !
                if (liveStatus !== 'ready') {
                    if (liveStatus === 'processing') {
                        // Collecte en cours pour ce même tour : le timer de 280 ms tranchera
                        return;
                    }
                    rRef.child('buzzAttempts').remove().catch(function() {});
                    return;
                }

                if (typeof currentPlayer !== 'undefined' && currentPlayer) {
                    rRef.child('buzzAttempts').remove().catch(function() {});
                    return;
                }

                // BARRIÈRE 2 : Filtrage préalable des clics fantômes/périmés AVANT de passer en 'processing'
                var hasValidCandidate = false;
                var staleUpdates = {};
                var hasStale = false;

                Object.keys(attempts).forEach(function(attKey) {
                    var check = isAttemptEligibleForCurrentRound(attKey, attempts[attKey], liveOpenSeq, liveOpenedAt);
                    if (check.valid) {
                        hasValidCandidate = true;
                    } else if (check.stale) {
                        staleUpdates[attKey] = null;
                        hasStale = true;
                    }
                });

                if (!hasValidCandidate) {
                    if (hasStale) {
                        rRef.child('buzzAttempts').update(staleUpdates).catch(function() {});
                    }
                    return;
                }

                // BARRIÈRE 3 : Fenêtre équitable 280 ms verrouillée par session annulable
                var isProc = (typeof buzzProcessing !== 'undefined') ? buzzProcessing : false;
                if (isProc) return;

                try { buzzProcessing = true; } catch (e) {}
                var mySession = ++arbSessionCounter;
                var roundSeq = liveOpenSeq;
                var roundOpenedAt = liveOpenedAt;

                rRef.child('gameState').set({
                    status: 'processing',
                    openSeq: roundSeq,
                    openedAt: roundOpenedAt || firebase.database.ServerValue.TIMESTAMP
                }).catch(function() {});

                arbTimer = setTimeout(function() {
                    arbTimer = null;
                    if (mySession !== arbSessionCounter) return;

                    rRef.child('buzzAttempts').once('value').then(function(finalSnap) {
                        // Vérifie qu'aucun Reset ou changement d'état n'a eu lieu pendant la requête réseau !
                        if (mySession !== arbSessionCounter || (liveStatus !== 'processing' && liveStatus !== 'ready')) {
                            try { buzzProcessing = false; } catch (e) {}
                            return;
                        }

                        var finalAttempts = finalSnap.val();
                        if (!finalAttempts) {
                            try { buzzProcessing = false; } catch (e) {}
                            rRef.child('gameState').set({
                                status: 'ready',
                                openSeq: roundSeq,
                                openedAt: roundOpenedAt || nowMjServerMs()
                            }).catch(function() {});
                            return;
                        }

                        var bestWinner = null;
                        var bestTs = Infinity;
                        var bestReaction = Infinity;

                        Object.keys(finalAttempts).forEach(function(k) {
                            var att = finalAttempts[k];
                            var chk = isAttemptEligibleForCurrentRound(k, att, roundSeq, roundOpenedAt);
                            if (!chk.valid) return;

                            var ts = (typeof att.timestamp === 'number') ? att.timestamp : ((typeof att.clientTs === 'number') ? att.clientTs : Infinity);
                            var reac = (typeof att.reactionMs === 'number') ? att.reactionMs : Infinity;

                            if (ts < bestTs || (ts === bestTs && reac < bestReaction)) {
                                bestTs = ts;
                                bestReaction = reac;
                                bestWinner = {
                                    id: chk.uid,
                                    pseudo: chk.pseudo,
                                    teamName: chk.teamName,
                                    reactionMs: (typeof att.reactionMs === 'number') ? att.reactionMs : null
                                };
                            }
                        });

                        try { buzzProcessing = false; } catch (e) {}

                        if (bestWinner) {
                            var reacInfo = (bestWinner.reactionMs !== null) ? (" (" + bestWinner.reactionMs + " ms)") : "";
                            if (typeof window.logEvent === 'function') {
                                window.logEvent('BUZZ', "⚡ " + bestWinner.pseudo + " a pris la main !" + reacInfo);
                            }
                            // Ordre FIFO garanti : 'taken' précède 'buzzers' (active sound-win/vibration mobile & encart TV), ZÉRO photo Base64 (~95 octets)
                            rRef.child('gameState').set({
                                status: 'taken',
                                openSeq: roundSeq
                            }).catch(function() {});
                            rRef.update({
                                'buzzers': {
                                    id: bestWinner.id,
                                    pseudo: bestWinner.pseudo,
                                    teamName: bestWinner.teamName,
                                    openSeq: roundSeq
                                },
                                'buzzAttempts': null
                            }).catch(function() {});
                        } else {
                            // Tous les clics reçus étaient bloqués/périmés : réouvre proprement sur le MÊME openSeq
                            rRef.update({
                                'gameState': {
                                    status: 'ready',
                                    openSeq: roundSeq,
                                    openedAt: roundOpenedAt || nowMjServerMs()
                                },
                                'buzzAttempts': null
                            }).catch(function() {});
                        }
                    }).catch(function() {
                        try { buzzProcessing = false; } catch (e) {}
                    });
                }, ARB_WINDOW_MS);
            });
        }

        // Hook initMJLogic pour installer automatiquement l'arbitre blindé à chaque ouverture de salle
        if (typeof window.initMJLogic === 'function') {
            var origInitMJLogic = window.initMJLogic;
            window.initMJLogic = function() {
                var res = origInitMJLogic.apply(this, arguments);
                if (typeof roomRef !== 'undefined' && roomRef) {
                    var curId = (typeof roomID !== 'undefined') ? roomID : "";
                    attachHardenedMjRoomListeners(roomRef, curId);
                }
                return res;
            };
        }

        // --- D. Surcharge atomique avec openSeq des commandes MJ (mj-actions.js) ---
        if (typeof window.openNextQuestion === 'function') {
            var origOpenNextQuestion = window.openNextQuestion;
            window.openNextQuestion = function() {
                if (window.isSandboxMode) {
                    return origOpenNextQuestion.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef) return;
                cancelPendingArbitration();
                var seq = generateNextOpenSeq();
                try { currentPlayer = null; currentBuzzerId = null; } catch (e) {}
                var pBox = document.getElementById('player-box');
                if (pBox) pBox.style.display = 'none';

                if (typeof window.logEvent === 'function') {
                    window.logEvent('SYSTEM', "Ouverture des buzzers");
                }
                roomRef.update({
                    'buzzers': null,
                    'buzzAttempts': null,
                    'blockedPlayers': null,
                    'gameState': {
                        status: 'ready',
                        openSeq: seq,
                        openedAt: firebase.database.ServerValue.TIMESTAMP
                    }
                });
            };
        }

        if (typeof window.statusUpdate === 'function') {
            var origStatusUpdate = window.statusUpdate;
            window.statusUpdate = function(st) {
                if (window.isSandboxMode) {
                    return origStatusUpdate.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef) return;
                cancelPendingArbitration();

                if (st === 'ready') {
                    var seq = generateNextOpenSeq();
                    try { currentPlayer = null; currentBuzzerId = null; } catch (e) {}
                    if (typeof window.logEvent === 'function') {
                        window.logEvent('SYSTEM', "Ouverture des buzzers");
                    }
                    roomRef.update({
                        'buzzers': null,
                        'buzzAttempts': null,
                        'gameState': {
                            status: 'ready',
                            openSeq: seq,
                            openedAt: firebase.database.ServerValue.TIMESTAMP
                        }
                    });
                } else if (st === 'waiting') {
                    liveOpenSeq = 0;
                    roomRef.update({
                        'buzzAttempts': null,
                        'gameState': {
                            status: 'waiting',
                            openSeq: 0
                        }
                    });
                } else {
                    roomRef.child('gameState').set({ status: st, openSeq: liveOpenSeq || 0 });
                }
            };
        }

        if (typeof window.fullReset === 'function') {
            var origFullReset = window.fullReset;
            window.fullReset = function() {
                if (window.isSandboxMode) {
                    return origFullReset.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef) return;
                cancelPendingArbitration();
                liveOpenSeq = 0;
                try { currentPlayer = null; currentBuzzerId = null; } catch (e) {}
                var pBox = document.getElementById('player-box');
                if (pBox) pBox.style.display = 'none';

                if (typeof window.logEvent === 'function') {
                    window.logEvent('SYSTEM', "Reset global (Nettoyage des buzzers et blocages)");
                }
                roomRef.update({
                    'blockedPlayers': null,
                    'buzzers': null,
                    'buzzAttempts': null,
                    'gameState': {
                        status: 'waiting',
                        openSeq: 0
                    }
                });
            };
        }

        if (typeof window.handleError === 'function') {
            var origHandleError = window.handleError;
            window.handleError = function() {
                if (window.isSandboxMode) {
                    return origHandleError.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef) return;
                if (typeof currentPlayer === 'undefined' || !currentPlayer || (!currentPlayer.name && !currentPlayer.id)) return;

                cancelPendingArbitration();
                var uid = currentPlayer.id;
                var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
                var pObj = (uid && pMap[uid]) ? pMap[uid] : currentPlayer;
                var pName = pObj.name || currentPlayer.name || currentPlayer.pseudo;
                var pTeam = pObj.teamName || currentPlayer.teamName || "Solo";

                roomRef.child('settings/teamLock').once('value').then(function(snap) {
                    cancelPendingArbitration();
                    var seq = generateNextOpenSeq();
                    var isTeamLock = (snap.val() === 'team') && pTeam && pTeam !== "Solo";
                    var updates = {
                        'buzzers': null,
                        'buzzAttempts': null,
                        'gameState': {
                            status: 'ready',
                            openSeq: seq,
                            openedAt: firebase.database.ServerValue.TIMESTAMP
                        }
                    };

                    if (isTeamLock) {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('PUNISH', "Erreur : L'équipe entière " + pTeam + " est bloquée");
                        }
                        Object.keys(pMap).forEach(function(k) {
                            var p = pMap[k];
                            if (p && p.teamName === pTeam && !p.banned && p.name) {
                                updates['blockedPlayers/' + p.name] = true;
                            }
                        });
                        if (pName) updates['blockedPlayers/' + pName] = true;
                    } else {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('PUNISH', "Erreur : " + pName + " bloqué(e) en individuel");
                        }
                        if (pName) updates['blockedPlayers/' + pName] = true;
                    }

                    roomRef.update(updates);
                });
            };
        }

        if (typeof window.handleReward === 'function') {
            var origHandleReward = window.handleReward;
            window.handleReward = function(pts, m) {
                if (window.isSandboxMode) {
                    return origHandleReward.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef) return;
                if (typeof currentPlayer === 'undefined' || !currentPlayer || !currentPlayer.id) return;

                cancelPendingArbitration();
                var uid = currentPlayer.id;
                var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
                var pObj = pMap[uid] || currentPlayer;
                var pName = pObj.name || currentPlayer.name || currentPlayer.pseudo;
                var pTeam = pObj.teamName || currentPlayer.teamName || "Solo";

                if (uid.indexOf('u_') !== 0 && typeof db !== 'undefined' && db) {
                    db.ref('users_crm/' + uid).once('value').then(function(snap) {
                        if (snap.exists()) {
                            db.ref('users_crm/' + uid + '/stats/totalPoints').transaction(function(curr) {
                                return (curr || 0) + pts;
                            });
                        }
                    });
                }

                roomRef.child('players/' + uid + '/pts').transaction(function(curr) {
                    return (curr || 0) + pts;
                }, function(err, committed, snap) {
                    if (committed && snap && typeof window.logEvent === 'function') {
                        window.logEvent('SCORE', "➕ " + pName + " gagne " + pts + " pts (Total: " + snap.val() + ")");
                    }
                });

                if (m === 'finish') {
                    liveOpenSeq = 0;
                    // Conserve buzzers intact pour l'animation +3/+1 sur l'Écran Géant TV, mais purge buzzAttempts et ferme le tour
                    roomRef.update({
                        'buzzAttempts': null,
                        'gameState': {
                            status: 'waiting',
                            openSeq: 0
                        }
                    });
                } else {
                    roomRef.child('settings/teamLock').once('value').then(function(snap) {
                        cancelPendingArbitration();
                        var seq = generateNextOpenSeq();
                        var isTeamLock = (snap.val() === 'team') && pTeam && pTeam !== "Solo";
                        var updates = {
                            'buzzers': null,
                            'buzzAttempts': null,
                            'gameState': {
                                status: 'ready',
                                openSeq: seq,
                                openedAt: firebase.database.ServerValue.TIMESTAMP
                            }
                        };

                        if (isTeamLock) {
                            if (typeof window.logEvent === 'function') {
                                window.logEvent('SYSTEM', "+" + pts + " (On continue) : L'équipe entière " + pTeam + " est bloquée pour la suite du titre");
                            }
                            Object.keys(pMap).forEach(function(k) {
                                var p = pMap[k];
                                if (p && p.teamName === pTeam && !p.banned && p.name) {
                                    updates['blockedPlayers/' + p.name] = true;
                                }
                            });
                            if (pName) updates['blockedPlayers/' + pName] = true;
                        } else {
                            if (typeof window.logEvent === 'function') {
                                window.logEvent('SYSTEM', "+" + pts + " (On continue) : " + pName + " bloqué(e) en individuel pour la suite du titre");
                            }
                            if (pName) updates['blockedPlayers/' + pName] = true;
                        }

                        roomRef.update(updates);
                    });
                }
            };
        }

        // Faille B côté MJ : forceBuzzer sans envoyer 75 Ko d'images Base64 dans buzzers
        if (typeof window.forceBuzzer === 'function') {
            var origForceBuzzer = window.forceBuzzer;
            window.forceBuzzer = function(u) {
                if (window.isSandboxMode) {
                    return origForceBuzzer.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef || typeof allPlayersData === 'undefined') return;
                var p = allPlayersData[u];
                if (!p) return;
                cancelPendingArbitration();
                if (typeof window.logEvent === 'function') {
                    window.logEvent('SYSTEM', "MJ a FORCÉ LE BUZZER pour " + p.name);
                }
                var fSeq = liveOpenSeq || nowMjServerMs();
                roomRef.child('gameState').set({
                    status: 'taken',
                    openSeq: fSeq
                });
                roomRef.update({
                    'buzzAttempts': null,
                    'buzzers': {
                        id: u,
                        pseudo: p.name,
                        teamName: p.teamName || "Solo",
                        openSeq: fSeq
                    }
                });
            };
        }

        // Nettoyage des timers à la sortie de salle
        if (typeof window.executeQuitRoom === 'function') {
            var origExecQuitMj = window.executeQuitRoom;
            window.executeQuitRoom = function() {
                cancelPendingArbitration();
                clearAllCaptainGraceTimers();
                realLastSeenMap = {};
                return origExecQuitMj.apply(this, arguments);
            };
        }

        // Si une salle était déjà active avant l'initialisation du patch
        if (typeof roomRef !== 'undefined' && roomRef && typeof roomID !== 'undefined' && roomID && !boundRoomId) {
            attachHardenedMjRoomListeners(roomRef, roomID);
        }
    }

    // ========================================================================
    // VOLET 3 — BOUCLIER REMOTE ANIMATEUR + BOUTON QR ÉCRAN 2 (Remote v1.168)
    // ========================================================================
    function initRemoteNetGuard() {
        var remoteSrvOffset = 0;
        var remoteLiveSeq = 0;
        var remoteLastGenSeq = 0;
        var watchedRemoteRoom = "";
        var remoteQrZoomed = false;
        var remoteEndGame = false;

        function enforceRemoteVersionDisplay() {
            if (typeof APP_CONFIG === 'undefined' || !APP_CONFIG.VERSIONS || !APP_CONFIG.VERSIONS.REMOTE) return;
            var targetRaw = String(APP_CONFIG.VERSIONS.REMOTE).replace(/^v/i, '').trim();
            var targetNum = parseVerNum(targetRaw);
            var vDisp = document.getElementById('app-version-display');
            if (vDisp && parseVerNum(vDisp.innerText) < targetNum) {
                vDisp.innerText = 'v' + targetRaw;
                document.title = "Remote MJ - Presta'Puce (v" + targetRaw + ")";
            }
        }
        enforceRemoteVersionDisplay();
        var remVerNode = document.getElementById('app-version-display');
        if (remVerNode && typeof MutationObserver !== 'undefined') {
            new MutationObserver(enforceRemoteVersionDisplay).observe(remVerNode, { childList: true, characterData: true, subtree: true });
        }

        // --- A. Styles & Bouton compact "🔍 QR Écran" en haut à gauche de #zone-player ---
        function injectRemoteQrButtonStyles() {
            if (document.getElementById('buz-remote-qr-styles')) return;
            var st = document.createElement('style');
            st.id = 'buz-remote-qr-styles';
            st.textContent = [
                '.btn-remote-qr {',
                '  position: absolute; top: 10px; left: 10px; z-index: 20;',
                '  background: rgba(15, 23, 42, 0.72); color: #38bdf8;',
                '  border: 1px solid #38bdf8; padding: 5px 10px; border-radius: 6px;',
                '  font-size: 0.8rem; font-weight: 700; cursor: pointer;',
                '  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);',
                '  display: flex; align-items: center; gap: 5px;',
                '  transition: all 0.16s ease; user-select: none;',
                '}',
                '.btn-remote-qr:active { transform: scale(0.95); }',
                '.btn-remote-qr.is-zoomed {',
                '  background: linear-gradient(135deg, #facc15, #eab308);',
                '  color: #0f172a; border-color: #fef08a;',
                '  box-shadow: 0 0 14px rgba(250, 204, 21, 0.55), 0 2px 6px rgba(0, 0, 0, 0.45);',
                '}',
                '.btn-remote-qr:disabled {',
                '  background: #64748b !important; border-color: #94a3b8 !important;',
                '  color: #cbd5e1 !important; opacity: 0.65 !important;',
                '  box-shadow: none !important; cursor: not-allowed !important; transform: none !important;',
                '}',
                'body.day-mode .btn-remote-qr:not(.is-zoomed):not(:disabled) {',
                '  background: #eff6ff; color: #1d4ed8; border-color: #2563eb;',
                '}'
            ].join('\n');
            document.head.appendChild(st);
        }

        function refreshRemoteQrButtonUI() {
            injectRemoteQrButtonStyles();
            var zone = document.getElementById('zone-player');
            if (!zone) return;

            var btn = document.getElementById('btn-remote-qr-zoom');
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.id = 'btn-remote-qr-zoom';
                btn.className = 'btn-remote-qr';
                btn.onclick = function(ev) {
                    if (ev) ev.stopPropagation();
                    window.toggleRemoteQrZoom();
                };
                zone.appendChild(btn);
            }

            if (remoteEndGame) {
                btn.disabled = true;
                btn.classList.remove('is-zoomed');
                btn.innerHTML = '🔍 QR Écran';
                btn.title = "Indisponible pendant le Podium de fin de partie";
                return;
            }

            btn.disabled = false;
            if (remoteQrZoomed) {
                btn.classList.add('is-zoomed');
                btn.innerHTML = '🔍 Réduire QR';
                btn.title = "Réduire le QR Code géant sur l'Écran 2";
            } else {
                btn.classList.remove('is-zoomed');
                btn.innerHTML = '🔍 QR Écran';
                btn.title = "Agrandir le QR Code en plein centre sur l'Écran 2";
            }
        }

        window.toggleRemoteQrZoom = function() {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            if (remoteEndGame) return;
            attachRemoteStateSeqWatcher();
            var nextZ = !remoteQrZoomed;
            remoteQrZoomed = nextZ;
            refreshRemoteQrButtonUI();

            roomRef.child('screenControl').update({
                qrZoomed: nextZ,
                updatedAt: firebase.database.ServerValue.TIMESTAMP
            }).catch(function() {});

            if (typeof window.logEvent === 'function') {
                window.logEvent('SYSTEM', nextZ ? "Zoom QR Code Écran 2 activé" : "Zoom QR Code Écran 2 réduit");
            }
        };

        try {
            if (typeof db !== 'undefined' && db) {
                db.ref('.info/serverTimeOffset').on('value', function(snap) {
                    remoteSrvOffset = snap.val() || 0;
                });
            }
        } catch (e) {}

        function nextRemoteOpenSeq() {
            var nowSrv = Math.floor(Date.now() + remoteSrvOffset);
            var seq = Math.max(remoteLiveSeq + 1, remoteLastGenSeq + 1, nowSrv);
            remoteLastGenSeq = seq;
            remoteLiveSeq = seq;
            return seq;
        }

        function attachRemoteStateSeqWatcher() {
            if (typeof roomRef === 'undefined' || !roomRef || typeof roomID === 'undefined' || !roomID) return;
            if (watchedRemoteRoom === String(roomID)) return;
            watchedRemoteRoom = String(roomID);

            roomRef.child('gameState').on('value', function(snap) {
                var val = snap.val();
                var st = (val && val.status) ? val.status : 'waiting';
                remoteEndGame = (st === 'endGame');
                if (val && typeof val.openSeq === 'number' && val.openSeq > 0) {
                    remoteLiveSeq = val.openSeq;
                    if (val.openSeq > remoteLastGenSeq) remoteLastGenSeq = val.openSeq;
                } else if (!val || (st !== 'ready' && st !== 'processing' && st !== 'taken')) {
                    remoteLiveSeq = 0;
                }
                refreshRemoteQrButtonUI();
            });

            // Synchro bidirectionnelle temps réel avec la Console MJ et l'Écran 2 (scores.html)
            roomRef.child('screenControl/qrZoomed').on('value', function(snap) {
                remoteQrZoomed = (snap.val() === true);
                refreshRemoteQrButtonUI();
            });
        }

        if (typeof window.launchRemote === 'function') {
            var origLaunchRemote = window.launchRemote;
            window.launchRemote = function() {
                var res = origLaunchRemote.apply(this, arguments);
                attachRemoteStateSeqWatcher();
                enforceRemoteVersionDisplay();
                refreshRemoteQrButtonUI();
                return res;
            };
        }

        // Faille B côté Remote + Ré-injection automatique du bouton QR à chaque rafraîchissement de #zone-player
        if (typeof window.updatePlayerZone === 'function') {
            var origUpdatePlayerZone = window.updatePlayerZone;
            window.updatePlayerZone = function(b) {
                if (b && b.id && typeof allPlayersData !== 'undefined' && allPlayersData && allPlayersData[b.id]) {
                    var p = allPlayersData[b.id];
                    b = {
                        id: b.id,
                        pseudo: p.name || b.pseudo || "Joueur",
                        avatar: p.avatar || b.avatar || "👤",
                        teamName: p.teamName || b.teamName || "Solo"
                    };
                }
                var res = origUpdatePlayerZone.call(this, b);
                refreshRemoteQrButtonUI();
                return res;
            };
        }

        // Bonus Fin de Partie Remote : connecte aussi relaunchPodium() au canal screenControl de patch-scores.js !
        if (typeof window.relaunchPodium === 'function') {
            var origRelaunchPodium = window.relaunchPodium;
            window.relaunchPodium = function() {
                if (typeof roomRef !== 'undefined' && roomRef) {
                    roomRef.child('screenControl').update({
                        podiumView: 'podium',
                        relaunchSeq: Date.now(),
                        updatedAt: firebase.database.ServerValue.TIMESTAMP
                    }).catch(function() {});
                }
                return origRelaunchPodium.apply(this, arguments);
            };
        }

        // Faille C côté Remote : jeton openSeq monotone + mises à jour atomiques en 1 seul paquet Firebase
        window.openBuzzers = function() {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            attachRemoteStateSeqWatcher();
            var seq = nextRemoteOpenSeq();
            if (typeof window.logEvent === 'function') {
                window.logEvent('SYSTEM', "Ouverture des buzzers");
            }
            roomRef.update({
                'buzzers': null,
                'buzzAttempts': null,
                'blockedPlayers': null,
                'gameState': {
                    status: 'ready',
                    openSeq: seq,
                    openedAt: firebase.database.ServerValue.TIMESTAMP
                }
            });
        };

        window.reopenBuzzersKeepBlocked = function() {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            attachRemoteStateSeqWatcher();
            var seq = nextRemoteOpenSeq();
            roomRef.update({
                'buzzers': null,
                'buzzAttempts': null,
                'gameState': {
                    status: 'ready',
                    openSeq: seq,
                    openedAt: firebase.database.ServerValue.TIMESTAMP
                }
            });
        };

        window.statusUpdate = function(st) {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            attachRemoteStateSeqWatcher();
            if (st === 'ready') {
                var seq = nextRemoteOpenSeq();
                roomRef.update({
                    'buzzers': null,
                    'buzzAttempts': null,
                    'gameState': {
                        status: 'ready',
                        openSeq: seq,
                        openedAt: firebase.database.ServerValue.TIMESTAMP
                    }
                });
            } else if (st === 'waiting') {
                remoteLiveSeq = 0;
                roomRef.update({
                    'buzzAttempts': null,
                    'gameState': {
                        status: 'waiting',
                        openSeq: 0
                    }
                });
            } else {
                roomRef.child('gameState').set({ status: st, openSeq: remoteLiveSeq || 0 });
            }
        };

        window.fullReset = function() {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            attachRemoteStateSeqWatcher();
            remoteLiveSeq = 0;
            if (typeof window.logEvent === 'function') {
                window.logEvent('SYSTEM', "Reset global des buzzers et blocages");
            }
            roomRef.update({
                'blockedPlayers': null,
                'buzzers': null,
                'buzzAttempts': null,
                'gameState': {
                    status: 'waiting',
                    openSeq: 0
                }
            });
        };

        window.handleError = function() {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            if (typeof currentPlayer === 'undefined' || !currentPlayer || (!currentPlayer.pseudo && !currentPlayer.id)) return;
            attachRemoteStateSeqWatcher();

            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var pData = (currentPlayer.id && pMap[currentPlayer.id]) ? pMap[currentPlayer.id] : {};
            var pseudo = pData.name || currentPlayer.pseudo;
            var pTeam = pData.teamName || currentPlayer.teamName || "Solo";

            roomRef.child('settings/teamLock').once('value').then(function(snap) {
                var seq = nextRemoteOpenSeq();
                var isTeamLock = (snap.val() === 'team') && pTeam && pTeam !== "Solo";
                var updates = {
                    'buzzers': null,
                    'buzzAttempts': null,
                    'gameState': {
                        status: 'ready',
                        openSeq: seq,
                        openedAt: firebase.database.ServerValue.TIMESTAMP
                    }
                };

                if (isTeamLock) {
                    if (typeof window.logEvent === 'function') {
                        window.logEvent('PUNISH', "Erreur : L'équipe entière " + pTeam + " est bloquée");
                    }
                    Object.keys(pMap).forEach(function(k) {
                        var p = pMap[k];
                        if (p && p.teamName === pTeam && !p.banned && p.name) {
                            updates['blockedPlayers/' + p.name] = true;
                        }
                    });
                    if (pseudo) updates['blockedPlayers/' + pseudo] = true;
                } else {
                    if (typeof window.logEvent === 'function') {
                        window.logEvent('PUNISH', "Erreur : " + pseudo + " bloqué(e) en individuel");
                    }
                    if (pseudo) updates['blockedPlayers/' + pseudo] = true;
                }

                roomRef.update(updates);
            });
        };

        window.handleReward = function(pts, mode) {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            if (typeof currentPlayer === 'undefined' || !currentPlayer || !currentPlayer.id) return;
            attachRemoteStateSeqWatcher();

            var uid = currentPlayer.id;
            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var pData = pMap[uid] || {};
            var pseudo = pData.name || currentPlayer.pseudo;
            var pTeam = pData.teamName || currentPlayer.teamName || "Solo";

            if (uid.indexOf('u_') !== 0 && typeof db !== 'undefined' && db) {
                db.ref('users_crm/' + uid).once('value').then(function(snap) {
                    if (snap.exists()) {
                        db.ref('users_crm/' + uid + '/stats/totalPoints').transaction(function(curr) {
                            return (curr || 0) + pts;
                        });
                    }
                });
            }

            roomRef.child('players/' + uid + '/pts').transaction(function(x) {
                return (x || 0) + pts;
            }, function(err, committed, snap) {
                if (committed && snap && typeof window.logEvent === 'function') {
                    window.logEvent('SCORE', "➕ " + pseudo + " gagne " + pts + " pts (Total: " + snap.val() + ")");
                }
            });

            if (mode === 'partial') {
                roomRef.child('settings/teamLock').once('value').then(function(snap) {
                    var seq = nextRemoteOpenSeq();
                    var isTeamLock = (snap.val() === 'team') && pTeam && pTeam !== "Solo";
                    var updates = {
                        'buzzers': null,
                        'buzzAttempts': null,
                        'gameState': {
                            status: 'ready',
                            openSeq: seq,
                            openedAt: firebase.database.ServerValue.TIMESTAMP
                        }
                    };

                    if (isTeamLock) {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('SYSTEM', "+" + pts + " (On continue) : L'équipe entière " + pTeam + " est bloquée pour la suite du titre");
                        }
                        Object.keys(pMap).forEach(function(k) {
                            var p = pMap[k];
                            if (p && p.teamName === pTeam && !p.banned && p.name) {
                                updates['blockedPlayers/' + p.name] = true;
                            }
                        });
                        if (pseudo) updates['blockedPlayers/' + pseudo] = true;
                    } else {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('SYSTEM', "+" + pts + " (On continue) : " + pseudo + " bloqué(e) en individuel pour la suite du titre");
                        }
                        if (pseudo) updates['blockedPlayers/' + pseudo] = true;
                    }

                    roomRef.update(updates);
                });
            } else {
                remoteLiveSeq = 0;
                roomRef.update({
                    'buzzAttempts': null,
                    'gameState': {
                        status: 'waiting',
                        openSeq: 0
                    }
                });
            }
        };

        attachRemoteStateSeqWatcher();
        refreshRemoteQrButtonUI();
    }

    // ========================================================================
    // ROUTAGE AUTOMATIQUE SELON L'INTERFACE ACTIVE
    // ========================================================================
    function bootNetGuard() {
        if (document.getElementById('step-game') && document.getElementById('btn-buzz')) {
            initPlayerNetGuard();
        } else if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list')) {
            initMjNetGuard();
        } else if (document.getElementById('screen-remote') && document.getElementById('zone-controls')) {
            initRemoteNetGuard();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootNetGuard, false);
    } else {
        bootNetGuard();
    }
})();
