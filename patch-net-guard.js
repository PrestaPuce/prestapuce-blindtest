/* ============================================================================
 * BOUCLIER RÉSEAU ANTI-SATURATION + HÉRITAGE D'ÉTAT ÉQUIPE & VISUEL BLOCAGES
 * Fichier : patch-net-guard.js
 * Versions : Client Joueurs v1.325 | Console MJ Pro v1.323 | Remote MJ v1.169
 *
 * 1. FAILLE A (Joueurs v1.325) : Verrouillage local instantané au 1er clic sur
 *    le buzzer vert ("VÉRIFICATION..." maintenu sans retour parasite au vert ->
 *    1 seul clic par ouverture, fin de l'effet mitraillette, 1er chrono protégé).
 * 2. FAILLE B (Joueurs + MJ + Remote) : Suppression totale des images Base64
 *    (avatar & blason ~50-75 Ko) dans buzzAttempts ET dans buzzers (~95 octets).
 *    MJ, Scores et Remote utilisent les avatars déjà présents en mémoire locale.
 * 3. FAILLE C (MJ v1.323 + Remote v1.169) : Jeton d'ouverture monotone (openSeq)
 *    sur chaque ouverture/réouverture + Arbitre buzzAttempts triple barrière
 *    (rejet strict hors 'ready', purge des clics hors-ligne d'un ancien tour,
 *    et annulation immédiate de l'arbitrage 280 ms sur Reset / Fin de tour).
 * 4. FAILLE D (Présence & Capitaines) : Tolérance réseau portée à 28s face aux
 *    lags Wi-Fi (tout en gardant la veille bouton Accueil instantanée), délai
 *    de grâce anti-yo-yo de 12s avant destitution auto d'un capitaine en micro-
 *    coupure, et bannière Toast dorée non-bloquante sur mobile au lieu d'alert().
 * 5. FAILLE E (Mouchard debugLog) : Coupe-circuit sur BUZZ_PLAYER côté téléphones
 *    et anti-rafale sur les logs joueurs pour diviser par 2 les paquets Wi-Fi.
 * 6. REMOTE QR ÉCRAN 2 (Remote v1.169) : Bouton compact en haut à gauche de la
 *    zone joueur pour agrandir ou réduire en 1 appui le QR Code géant Écran 2.
 * 7. HÉRITAGE D'ÉTAT ÉQUIPE & ANTI-TRICHE (Joueurs v1.325 / MJ v1.323 / Remote v1.169) :
 *    - Verrou d'équipe temps réel `blockedTeams/<NomÉquipe>` + verrou personnel
 *      par `uid` (`__uid__<uid>`) et par `pseudo` + exception `unblockedPlayerUids`.
 *    - Tout joueur rejoignant ou déplacé dans une équipe épouse immédiatement
 *      l'état exact de l'équipe (Bloqué, Vert, Attendez, Occupé/Bien joué, Attente).
 *    - Anti-blanchiment : un joueur personnellement grillé sur le tour garde son
 *      blocage s'il change d'équipe ou de pseudo ; migration auto si équipe renommée.
 * 8. VISUEL BLOCAGES TOUR SUR CONSOLE MJ (MJ v1.323 — Solo, Équipes, Mixte & Tuto) :
 *    - Lobby Équipes : pastille ⛔ + badge "⛔ BLOQUÉE CE TOUR" ou "(⛔ X/Y bloqués)".
 *    - Lobby Joueurs & Accordéon Équipe : pastille ⛔ + badge "BLOQUÉ".
 *    - Bandeau supérieur : compteur dynamique "🎯 En lice ce tour : ..." adapté
 *      automatiquement aux modes 100% Solo, 100% Équipes et Mode Mixte.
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

    function isSafeFbKey(k) {
        return !!(k && typeof k === 'string' && !/[.#$\[\]\/]/.test(k));
    }

    // ========================================================================
    // VOLET 1 — BOUCLIER JOUEURS & HÉRITAGE D'ÉTAT ÉQUIPE (Client v1.325)
    // ========================================================================
    function initPlayerNetGuard() {
        var localBuzzLocked = false;
        var lockedOpenKey = "";
        var liveOpenKey = "";
        var lastKnownStatus = "";
        var safetyUnlockTimer = null;

        var watchedRoomId = "";
        var gsWatchRef = null, gsWatchCb = null;
        var bpWatchRef = null, bpWatchCb = null;
        var btWatchRef = null, btWatchCb = null;
        var ubWatchRef = null, ubWatchCb = null;
        var stWatchRef = null, stWatchCb = null;
        var meTeamWatchRef = null, meTeamWatchCb = null;

        var clientBlockedPlayers = {};
        var clientBlockedTeams = {};
        var clientUnblockedUids = {};
        var clientGameMode = "mixed";
        var lastSeenPlayerTeam = "";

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

        // --- B. Calcul centralisé de l'état de blocage (Individuel + Héritage Équipe + Anti-blanchiment) ---
        function computeEffectiveClientBlocked() {
            var uid = (typeof myUserID !== 'undefined' && myUserID) ? String(myUserID) : "";
            var pPseudo = (typeof player !== 'undefined' && player && player.pseudo) ? String(player.pseudo) : "";
            var pTeam = (typeof player !== 'undefined' && player && player.team) ? String(player.team) : "Solo";
            var gMode = (typeof roomSettings !== 'undefined' && roomSettings && roomSettings.gameMode) ? roomSettings.gameMode : clientGameMode;

            // 1. Blocage personnel (par UID anti-changement de pseudo/équipe, ou par pseudo)
            if (uid && clientBlockedPlayers['__uid__' + uid] === true) return true;
            if (pPseudo && clientBlockedPlayers[pPseudo] === true) return true;

            // 2. Héritage automatique de l'état de l'équipe rejointe / assignée (sauf mode 100% Solo ou grâce individuelle MJ)
            if (gMode !== 'solo_only' && pTeam && pTeam !== 'Solo' && clientBlockedTeams[pTeam] === true) {
                if (uid && clientUnblockedUids[uid] === true) {
                    return false;
                }
                return true;
            }
            return false;
        }

        function syncClientBlockFlagAndRefresh(triggerUi) {
            var effective = computeEffectiveClientBlocked();
            try {
                isBlocked = effective;
            } catch (e) {}
            if (effective && localBuzzLocked) {
                releaseLocalBuzzLock();
            }
            if (triggerUi && typeof window.updateUI === 'function') {
                try { window.updateUI(); } catch (e) {}
            }
            return effective;
        }

        // --- C. Gestion du Jeton d'Ouverture openSeq & Verrou Anti-Mitraillette (Faille A) ---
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

        function detachAllPlayerNetWatchers() {
            if (gsWatchRef && gsWatchCb) { try { gsWatchRef.off('value', gsWatchCb); } catch (e) {} }
            if (bpWatchRef && bpWatchCb) { try { bpWatchRef.off('value', bpWatchCb); } catch (e) {} }
            if (btWatchRef && btWatchCb) { try { btWatchRef.off('value', btWatchCb); } catch (e) {} }
            if (ubWatchRef && ubWatchCb) { try { ubWatchRef.off('value', ubWatchCb); } catch (e) {} }
            if (stWatchRef && stWatchCb) { try { stWatchRef.off('value', stWatchCb); } catch (e) {} }
            if (meTeamWatchRef && meTeamWatchCb) { try { meTeamWatchRef.off('value', meTeamWatchCb); } catch (e) {} }
            gsWatchRef = gsWatchCb = null;
            bpWatchRef = bpWatchCb = null;
            btWatchRef = btWatchCb = null;
            ubWatchRef = ubWatchCb = null;
            stWatchRef = stWatchCb = null;
            meTeamWatchRef = meTeamWatchCb = null;
            watchedRoomId = "";
        }

        function ensurePlayerNetWatchers(forceRebind) {
            var rId = "";
            var rRef = null;
            var uid = "";
            try {
                rId = (typeof roomID !== 'undefined' && roomID) ? String(roomID) : "";
                rRef = (typeof roomRef !== 'undefined' && roomRef) ? roomRef : null;
                uid = (typeof myUserID !== 'undefined' && myUserID) ? String(myUserID) : "";
            } catch (e) {}

            if (!rId || !rRef) return;
            if (!forceRebind && watchedRoomId === rId && gsWatchRef) return;

            detachAllPlayerNetWatchers();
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
                    syncClientBlockFlagAndRefresh(false);
                    return;
                }

                var isFreshReady = (lastKnownStatus !== 'ready') || (nextToken && liveOpenKey && nextToken !== liveOpenKey);
                lastKnownStatus = 'ready';
                if (nextToken) {
                    liveOpenKey = nextToken;
                } else if (isFreshReady || !liveOpenKey) {
                    liveOpenKey = "local_" + Date.now();
                }

                if (localBuzzLocked && lockedOpenKey && liveOpenKey && lockedOpenKey !== liveOpenKey) {
                    releaseLocalBuzzLock();
                }
                syncClientBlockFlagAndRefresh(true);
            });

            bpWatchRef = rRef.child('blockedPlayers');
            bpWatchCb = bpWatchRef.on('value', function(snap) {
                clientBlockedPlayers = snap.val() || {};
                syncClientBlockFlagAndRefresh(true);
            });

            btWatchRef = rRef.child('blockedTeams');
            btWatchCb = btWatchRef.on('value', function(snap) {
                clientBlockedTeams = snap.val() || {};
                syncClientBlockFlagAndRefresh(true);
            });

            ubWatchRef = rRef.child('unblockedPlayerUids');
            ubWatchCb = ubWatchRef.on('value', function(snap) {
                clientUnblockedUids = snap.val() || {};
                syncClientBlockFlagAndRefresh(true);
            });

            stWatchRef = rRef.child('settings/gameMode');
            stWatchCb = stWatchRef.on('value', function(snap) {
                clientGameMode = snap.val() || 'mixed';
                syncClientBlockFlagAndRefresh(true);
            });

            if (uid) {
                meTeamWatchRef = rRef.child('players/' + uid);
                meTeamWatchCb = meTeamWatchRef.on('value', function(snap) {
                    var d = snap.val();
                    if (!d) return;
                    var newT = d.teamName || "Solo";
                    if (typeof player !== 'undefined' && player) {
                        if (d.name) player.pseudo = d.name;
                        player.team = newT;
                    }
                    if (newT !== lastSeenPlayerTeam) {
                        lastSeenPlayerTeam = newT;
                        // Dès que le joueur change d'équipe (par lui-même ou par le MJ), recalcule immédiatement
                        // son héritage d'état (Bloqué, Vert, Attendez, Bien joué / Occupé) !
                        syncClientBlockFlagAndRefresh(true);
                    } else {
                        syncClientBlockFlagAndRefresh(false);
                    }
                });
            }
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

        // Faille A + Héritage Équipe : force toujours le vrai calcul isBlocked avant l'affichage du buzzer
        if (typeof window.updateUI === 'function') {
            var origUpdateUI = window.updateUI;
            window.updateUI = function() {
                ensurePlayerNetWatchers(false);
                var effectiveBlk = computeEffectiveClientBlocked();
                try { isBlocked = effectiveBlk; } catch (e) {}

                var gs = (typeof gameState !== 'undefined') ? gameState : 'waiting';
                if ((gs !== 'ready' || effectiveBlk) && localBuzzLocked) {
                    releaseLocalBuzzLock();
                }

                if (localBuzzLocked && gs === 'ready' && !effectiveBlk) {
                    applyImmediatePendingBuzzUI();
                    return;
                }

                return origUpdateUI.apply(this, arguments);
            };
        }

        if (typeof window.handlePress === 'function') {
            var origHandlePress = window.handlePress;
            window.handlePress = function(e) {
                var effectiveBlk = computeEffectiveClientBlocked();
                try { isBlocked = effectiveBlk; } catch (err) {}
                var gs = (typeof gameState !== 'undefined') ? gameState : 'waiting';
                if (effectiveBlk) {
                    if (e && e.cancelable) e.preventDefault();
                    return;
                }
                if (gs === 'ready' && localBuzzLocked) {
                    if (e && e.cancelable) e.preventDefault();
                    return;
                }
                return origHandlePress.apply(this, arguments);
            };
        }

        // Anti-contournement par renommage d'équipe depuis le téléphone du Capitaine :
        // migre aussi `blockedTeams/<AncienNom>` vers `blockedTeams/<NouveauNom>` et `buzzers/teamName` !
        if (typeof window.renameTeamFromManage === 'function') {
            var origRenameTeamFromManage = window.renameTeamFromManage;
            window.renameTeamFromManage = function() {
                var inp = document.getElementById('manage-team-name');
                var nextName = inp ? inp.value.trim() : "";
                var prevName = (typeof player !== 'undefined' && player && player.team) ? player.team : "";
                var rRef = (typeof roomRef !== 'undefined') ? roomRef : null;
                var wasTeamBlocked = !!(prevName && prevName !== 'Solo' && clientBlockedTeams[prevName] === true);
                var wasWinnerTeam = !!(prevName && prevName !== 'Solo' && window.globalCurrentWinnerTeam === prevName);

                var res = origRenameTeamFromManage.apply(this, arguments);

                if (rRef && isSafeFbKey(nextName) && prevName && nextName !== prevName && nextName.length >= 2) {
                    setTimeout(function() {
                        rRef.child('teams/' + nextName).once('value').then(function(sn) {
                            if (!sn.exists()) return;
                            var mig = {};
                            var needMig = false;
                            if (wasTeamBlocked) {
                                mig['blockedTeams/' + nextName] = true;
                                mig['blockedTeams/' + prevName] = null;
                                needMig = true;
                            }
                            if (wasWinnerTeam) {
                                mig['buzzers/teamName'] = nextName;
                                needMig = true;
                            }
                            if (needMig) rRef.update(mig).catch(function() {});
                        }).catch(function() {});
                    }, 350);
                }
                return res;
            };
        }

        // Failles A & B + Contrôle d'héritage équipe avant envoi du buzz
        var prevOnBuzzerClick = (typeof window.onBuzzerClick === 'function') ? window.onBuzzerClick : null;
        window.onBuzzerClick = function() {
            ensurePlayerNetWatchers(false);

            var gs = (typeof gameState !== 'undefined') ? gameState : 'waiting';
            var blk = syncClientBlockFlagAndRefresh(false);
            if (gs !== 'ready' || blk) {
                if (blk && typeof window.updateUI === 'function') {
                    try { window.updateUI(); } catch (e) {}
                }
                return;
            }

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

            // Auto-réveil garanti si le serveur voyait ce joueur inactif alors qu'il buzze en direct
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

        if (typeof window.startBuzzer === 'function') {
            var origStartBuzzer = window.startBuzzer;
            window.startBuzzer = function() {
                releaseLocalBuzzLock();
                detachAllPlayerNetWatchers();
                var res = origStartBuzzer.apply(this, arguments);
                // Remplace le listener natif blockedPlayers d'index-game.js pour éviter qu'il n'écrase
                // l'héritage `blockedTeams` avec un simple `blockedList[player.pseudo]` !
                try {
                    if (typeof roomRef !== 'undefined' && roomRef) {
                        roomRef.child('blockedPlayers').off('value');
                    }
                } catch (e) {}
                ensurePlayerNetWatchers(true);
                syncClientBlockFlagAndRefresh(true);
                return res;
            };
        }

        ensurePlayerNetWatchers(false);
    }

    // ========================================================================
    // VOLET 2 — CONSOLE MJ : ARBITRE + HÉRITAGE ÉQUIPE + VISUEL BLOCAGES (v1.323)
    // ========================================================================
    function initMjNetGuard() {
        var REAL_INACTIVE_TIMEOUT_MS = 28000;
        var CAPTAIN_GRACE_MS = 12000;
        var ARB_WINDOW_MS = 280;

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

        // État temps réel des blocages de tour (réel + Bac à Sable)
        var liveBlockedTeams = {};
        var liveUnblockedUids = {};
        var sandboxBlockedTeams = {};
        var sandboxUnblockedUids = {};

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

        function getActiveBlockedTeamsMap() {
            return window.isSandboxMode ? sandboxBlockedTeams : liveBlockedTeams;
        }

        function getActiveUnblockedUidsMap() {
            return window.isSandboxMode ? sandboxUnblockedUids : liveUnblockedUids;
        }

        function getActiveGameMode() {
            var s = (typeof window.roomSettings !== 'undefined' && window.roomSettings) ? window.roomSettings : {};
            return s.gameMode || 'mixed';
        }

        // Détermine avec certitude si un joueur est bloqué sur le tour en cours (Solo, Équipe ou Mixte)
        function isPlayerBlockedOnThisTurn(uid, pObj) {
            if (!pObj && typeof allPlayersData !== 'undefined' && allPlayersData && uid) {
                pObj = allPlayersData[uid];
            }
            var blkP = (typeof currentBlocked !== 'undefined' && currentBlocked) ? currentBlocked : {};
            var blkT = getActiveBlockedTeamsMap();
            var unblkU = getActiveUnblockedUidsMap();
            var gMode = getActiveGameMode();

            var pName = (pObj && pObj.name) ? String(pObj.name) : "";
            var pTeam = (gMode !== 'solo_only' && pObj && pObj.teamName && pObj.teamName !== 'Solo') ? String(pObj.teamName) : 'Solo';

            if (uid && blkP['__uid__' + uid] === true) return true;
            if (pName && blkP[pName] === true) return true;
            if (pTeam !== 'Solo' && blkT[pTeam] === true) {
                if (uid && unblkU[uid] === true) return false;
                return true;
            }
            return false;
        }

        // Calcule l'état exact de blocage d'une équipe sur le tour en cours
        function getTeamTurnBlockSummary(teamName) {
            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var blkT = getActiveBlockedTeamsMap();
            var gMode = getActiveGameMode();
            if (gMode === 'solo_only' || !teamName || teamName === 'Solo') {
                return { activeCount: 0, blockedCount: 0, freeCount: 0, isFullyBlocked: false, isPartiallyBlocked: false, teamFlagBlocked: false };
            }

            var activeCount = 0;
            var blockedCount = 0;
            Object.keys(pMap).forEach(function(uid) {
                var p = pMap[uid];
                if (!p || !p.name || p.name === 'undefined' || p.banned === true || p.waitlisted === true || p.active === false) return;
                if (p.teamName !== teamName) return;
                activeCount++;
                if (isPlayerBlockedOnThisTurn(uid, p)) {
                    blockedCount++;
                }
            });

            var freeCount = Math.max(0, activeCount - blockedCount);
            var teamFlag = (blkT[teamName] === true);
            var isFullyBlocked = (activeCount > 0 && blockedCount >= activeCount) || (activeCount === 0 && teamFlag);
            var isPartiallyBlocked = (!isFullyBlocked && blockedCount > 0 && activeCount > 0);

            return {
                activeCount: activeCount,
                blockedCount: blockedCount,
                freeCount: freeCount,
                isFullyBlocked: isFullyBlocked,
                isPartiallyBlocked: isPartiallyBlocked,
                teamFlagBlocked: teamFlag
            };
        }

        // --- VISUEL CONSOLE MJ : Styles, Lobbies Équipes/Joueurs/Accordéon & Compteur "En lice ce tour" ---
        function injectMjTurnBlockStyles() {
            if (document.getElementById('mj-turn-block-styles')) return;
            var st = document.createElement('style');
            st.id = 'mj-turn-block-styles';
            st.textContent = [
                '.mj-turn-blocked-pill {',
                '  display: inline-flex; align-items: center; gap: 3px;',
                '  background: rgba(239, 68, 68, 0.22); color: #fca5a5;',
                '  border: 1px solid rgba(248, 113, 113, 0.65); border-radius: 6px;',
                '  font-size: 0.66rem; font-weight: 900; padding: 1px 6px;',
                '  margin-left: 6px; letter-spacing: 0.3px; text-transform: uppercase;',
                '  flex-shrink: 0; white-space: nowrap;',
                '}',
                'body.day-mode .mj-turn-blocked-pill {',
                '  background: #fee2e2; color: #b91c1c; border-color: #ef4444;',
                '}',
                '.mj-turn-partial-pill {',
                '  display: inline-flex; align-items: center; gap: 3px;',
                '  background: rgba(249, 115, 22, 0.20); color: #fdba74;',
                '  border: 1px solid rgba(251, 146, 60, 0.55); border-radius: 6px;',
                '  font-size: 0.66rem; font-weight: 800; padding: 1px 6px;',
                '  margin-left: 6px; flex-shrink: 0; white-space: nowrap;',
                '}',
                'body.day-mode .mj-turn-partial-pill {',
                '  background: #ffedd5; color: #c2410c; border-color: #f97316;',
                '}',
                '.score-row.mj-row-turn-blocked {',
                '  background: rgba(239, 68, 68, 0.11) !important;',
                '  border-left: 3px solid #ef4444 !important;',
                '}',
                'body.day-mode .score-row.mj-row-turn-blocked {',
                '  background: rgba(254, 226, 226, 0.78) !important;',
                '}',
                '.hub-line.mj-team-turn-blocked {',
                '  background: rgba(239, 68, 68, 0.13) !important;',
                '  border: 1px solid rgba(239, 68, 68, 0.55) !important;',
                '}',
                'body.day-mode .hub-line.mj-team-turn-blocked {',
                '  background: rgba(254, 226, 226, 0.85) !important;',
                '  border-color: #ef4444 !important;',
                '}',
                '.hub-line.mj-team-turn-partial {',
                '  border-left: 3px solid #f97316 !important;',
                '}',
                '#badge-turn-remaining {',
                '  font-size: 0.72rem; padding: 4px 10px; border-radius: 12px; font-weight: 900;',
                '  text-transform: uppercase; box-shadow: 0 2px 6px rgba(0,0,0,0.3); white-space: nowrap;',
                '  background: linear-gradient(135deg, #ea580c, #b91c1c); color: #ffffff;',
                '  border: 1px solid #fdba74; display: none;',
                '}',
                '#badge-turn-remaining.all-blocked {',
                '  background: linear-gradient(135deg, #991b1b, #450a0a); border-color: #fca5a5;',
                '}'
            ].join('\n');
            document.head.appendChild(st);
        }

        function refreshTurnRemainingBadge() {
            injectMjTurnBlockStyles();
            var liveRules = document.getElementById('live-rules-display');
            if (!liveRules) return;

            var badge = document.getElementById('badge-turn-remaining');
            if (!badge) {
                badge = document.createElement('span');
                badge.id = 'badge-turn-remaining';
                liveRules.appendChild(badge);
            }

            var st = window.isSandboxMode
                ? ((typeof currentGameState !== 'undefined' && currentGameState) ? currentGameState : 'waiting')
                : (liveStatus || ((typeof currentGameState !== 'undefined' && currentGameState) ? currentGameState : 'waiting'));

            if (st === 'endGame' || st === 'closing') {
                badge.style.display = 'none';
                return;
            }

            var gMode = getActiveGameMode();
            var tLock = (typeof window.roomSettings !== 'undefined' && window.roomSettings && window.roomSettings.teamLock === 'team') ? 'team' : 'individual';
            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var tMap = (typeof globalTeams !== 'undefined' && globalTeams) ? globalTeams : {};

            var totalActiveSolos = 0, freeActiveSolos = 0, blockedActiveSolos = 0;
            var totalActiveTeamPlayers = 0, freeActiveTeamPlayers = 0, blockedActiveTeamPlayers = 0;
            var teamsWithActiveMembers = {};

            Object.keys(pMap).forEach(function(uid) {
                var p = pMap[uid];
                if (!p || !p.name || p.name === 'undefined' || p.banned === true || p.waitlisted === true || p.active === false) return;
                var effTeam = (gMode !== 'solo_only' && p.teamName && p.teamName !== 'Solo') ? p.teamName : 'Solo';
                var isBlk = isPlayerBlockedOnThisTurn(uid, p);

                if (effTeam === 'Solo') {
                    totalActiveSolos++;
                    if (isBlk) blockedActiveSolos++;
                    else freeActiveSolos++;
                } else {
                    if (tMap[effTeam] && tMap[effTeam].banned === true) return;
                    teamsWithActiveMembers[effTeam] = true;
                    totalActiveTeamPlayers++;
                    if (isBlk) blockedActiveTeamPlayers++;
                    else freeActiveTeamPlayers++;
                }
            });

            var activeTeamNames = Object.keys(teamsWithActiveMembers);
            var totalActiveTeams = activeTeamNames.length;
            var freeTeams = 0;
            var anyTeamBlockedOrPartial = false;

            activeTeamNames.forEach(function(tName) {
                var sum = getTeamTurnBlockSummary(tName);
                if (!sum.isFullyBlocked) freeTeams++;
                if (sum.isFullyBlocked || sum.isPartiallyBlocked) anyTeamBlockedOrPartial = true;
            });

            var anyBlockAtAll = (blockedActiveSolos > 0) || (blockedActiveTeamPlayers > 0) || anyTeamBlockedOrPartial;
            if (!anyBlockAtAll) {
                badge.style.display = 'none';
                return;
            }

            var labelParts = [];
            var zeroLeft = false;

            if (gMode === 'solo_only') {
                labelParts.push(freeActiveSolos + '/' + totalActiveSolos + ' joueur' + (totalActiveSolos > 1 ? 's' : ''));
                zeroLeft = (totalActiveSolos > 0 && freeActiveSolos === 0);
            } else if (gMode === 'team_only') {
                if (tLock === 'individual' && freeTeams > 0 && blockedActiveTeamPlayers > 0) {
                    labelParts.push(freeTeams + '/' + totalActiveTeams + ' éq. (' + freeActiveTeamPlayers + '/' + totalActiveTeamPlayers + ' joueurs)');
                } else {
                    labelParts.push(freeTeams + '/' + totalActiveTeams + ' équipe' + (totalActiveTeams > 1 ? 's' : ''));
                }
                zeroLeft = (totalActiveTeams > 0 && freeTeams === 0);
            } else {
                // Mode Mixte : affiche dynamiquement les équipes présentes ET/OU les joueurs Solo présents !
                if (totalActiveTeams > 0) {
                    if (tLock === 'individual' && totalActiveSolos === 0 && blockedActiveTeamPlayers > 0) {
                        labelParts.push(freeTeams + '/' + totalActiveTeams + ' éq. (' + freeActiveTeamPlayers + '/' + totalActiveTeamPlayers + ' j.)');
                    } else {
                        labelParts.push(freeTeams + '/' + totalActiveTeams + ' éq.');
                    }
                }
                if (totalActiveSolos > 0) {
                    labelParts.push(freeActiveSolos + '/' + totalActiveSolos + ' Solo' + (totalActiveSolos > 1 ? 's' : ''));
                }
                zeroLeft = ((totalActiveTeams + totalActiveSolos) > 0 && (freeTeams + freeActiveSolos) === 0);
            }

            if (labelParts.length === 0) {
                badge.style.display = 'none';
                return;
            }

            badge.style.display = 'inline-block';
            if (zeroLeft) {
                badge.classList.add('all-blocked');
                badge.innerText = '⛔ Plus personne en lice (0 restant)';
            } else {
                badge.classList.remove('all-blocked');
                badge.innerText = '🎯 En lice ce tour : ' + labelParts.join(' • ');
            }
        }

        function decorateLobbyPlayersBlockedDOM() {
            injectMjTurnBlockStyles();
            var sl = document.getElementById('score-list');
            if (!sl) return;

            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var curBz = (typeof currentBuzzerId !== 'undefined') ? currentBuzzerId : null;
            var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;

            var rows = sl.querySelectorAll('.score-row.grid-player');
            Array.prototype.forEach.call(rows, function(row) {
                var menuBtn = row.querySelector('button[onclick*="openPlayerMenu"]');
                if (!menuBtn) return;
                var m = (menuBtn.getAttribute('onclick') || '').match(/openPlayerMenu\([^,]+,\s*'([^']+)'\)/);
                if (!m || !m[1]) return;
                var uid = m[1];
                var p = pMap[uid];
                if (!p || p.banned || p.active === false || p.waitlisted) return;

                var isBlk = isPlayerBlockedOnThisTurn(uid, p);
                var isTakingHand = (uid === curBz && curGs === 'taken');
                var cells = row.children;

                var oldPill = row.querySelector('.mj-turn-blocked-pill');
                if (oldPill) oldPill.remove();

                if (isBlk && !isTakingHand) {
                    row.classList.add('mj-row-turn-blocked');
                    if (cells && cells[0]) {
                        cells[0].innerHTML = '<span title="Bloqué pour la suite de ce tour">⛔</span>';
                    }
                    if (cells && cells[1]) {
                        var pill = document.createElement('span');
                        pill.className = 'mj-turn-blocked-pill';
                        pill.innerText = 'BLOQUÉ';
                        pill.title = 'Ce joueur ne peut plus buzzer jusqu\'au prochain tour';
                        var rec = cells[1].querySelector('.recovery-actions');
                        if (rec) cells[1].insertBefore(pill, rec);
                        else cells[1].appendChild(pill);
                    }
                } else {
                    row.classList.remove('mj-row-turn-blocked');
                }
            });
        }

        function decorateTeamLobbyBlockedDOM() {
            injectMjTurnBlockStyles();
            var cont = document.getElementById('mj-team-lobby-list');
            if (!cont) return;

            var gMode = getActiveGameMode();
            if (gMode === 'solo_only') return;

            var rows = cont.querySelectorAll('.hub-line.grid-team');
            Array.prototype.forEach.call(rows, function(row) {
                var arrow = row.querySelector('.hub-arrow[id^="team-arrow-"]');
                if (!arrow) return;
                var tKey = arrow.id.replace('team-arrow-', '');
                var tObj = (typeof globalTeams !== 'undefined' && globalTeams) ? globalTeams[tKey] : null;
                if (!tObj || tObj.banned || tObj.active === false || tObj.waitlisted === true) return;

                var sum = getTeamTurnBlockSummary(tKey);
                var cells = row.children;

                var oldBlk = row.querySelector('.mj-turn-blocked-pill');
                if (oldBlk) oldBlk.remove();
                var oldPart = row.querySelector('.mj-turn-partial-pill');
                if (oldPart) oldPart.remove();
                row.classList.remove('mj-team-turn-blocked', 'mj-team-turn-partial');

                var hasBz = false;
                if (typeof currentBuzzerId !== 'undefined' && currentBuzzerId && typeof allPlayersData !== 'undefined' && allPlayersData[currentBuzzerId]) {
                    var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;
                    if (curGs === 'taken' && allPlayersData[currentBuzzerId].teamName === tKey) {
                        hasBz = true;
                    }
                }

                if (sum.isFullyBlocked && !hasBz) {
                    row.classList.add('mj-team-turn-blocked');
                    if (cells && cells[1]) {
                        cells[1].innerHTML = '<span title="Équipe bloquée sur ce tour">⛔</span>';
                    }
                    if (cells && cells[2]) {
                        var bPill = document.createElement('span');
                        bPill.className = 'mj-turn-blocked-pill';
                        bPill.innerText = '⛔ BLOQUÉE CE TOUR';
                        cells[2].appendChild(bPill);
                    }
                } else if (sum.isPartiallyBlocked) {
                    row.classList.add('mj-team-turn-partial');
                    if (cells && cells[2]) {
                        var pPill = document.createElement('span');
                        pPill.className = 'mj-turn-partial-pill';
                        pPill.innerText = '⛔ ' + sum.blockedCount + '/' + sum.activeCount + ' bloqué' + (sum.blockedCount > 1 ? 's' : '');
                        pPill.title = sum.freeCount + ' joueur(s) de cette équipe peuvent encore buzzer sur ce tour';
                        cells[2].appendChild(pPill);
                    }
                }
            });
        }

        function decorateAccordionMembersBlockedDOM(teamName) {
            injectMjTurnBlockStyles();
            if (!teamName) return;
            var list = document.getElementById('list-member-' + teamName);
            if (!list) return;

            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var curBz = (typeof currentBuzzerId !== 'undefined') ? currentBuzzerId : null;
            var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;

            var rows = list.querySelectorAll('.score-row.grid-member');
            Array.prototype.forEach.call(rows, function(row) {
                var menuBtn = row.querySelector('button[onclick*="openMemberMenu"]');
                if (!menuBtn) return;
                var m = (menuBtn.getAttribute('onclick') || '').match(/openMemberMenu\([^,]+,\s*'([^']+)'/);
                if (!m || !m[1]) return;
                var uid = m[1];
                var p = pMap[uid];
                if (!p || p.banned || p.active === false || p.waitlisted) return;

                var isBlk = isPlayerBlockedOnThisTurn(uid, p);
                var isTakingHand = (uid === curBz && curGs === 'taken');
                var cells = row.children;

                var oldPill = row.querySelector('.mj-turn-blocked-pill');
                if (oldPill) oldPill.remove();

                if (isBlk && !isTakingHand) {
                    row.classList.add('mj-row-turn-blocked');
                    if (cells && cells[0]) {
                        cells[0].innerHTML = '<span title="Bloqué sur ce tour">⛔</span>';
                    }
                    if (cells && cells[2]) {
                        var pill = document.createElement('span');
                        pill.className = 'mj-turn-blocked-pill';
                        pill.innerText = 'BLOQUÉ';
                        var rec = cells[2].querySelector('.recovery-actions');
                        if (rec) cells[2].insertBefore(pill, rec);
                        else cells[2].appendChild(pill);
                    }
                } else {
                    row.classList.remove('mj-row-turn-blocked');
                }
            });
        }

        // Surcharge non-destructive des 3 rendus Lobbies + Téléphones virtuels Bac à Sable
        if (typeof window.renderLobby === 'function') {
            var origMjRenderLobby = window.renderLobby;
            window.renderLobby = function() {
                var res = origMjRenderLobby.apply(this, arguments);
                decorateLobbyPlayersBlockedDOM();
                refreshTurnRemainingBadge();
                return res;
            };
        }

        if (typeof window.renderTeamLobby === 'function') {
            var origMjRenderTeamLobby = window.renderTeamLobby;
            window.renderTeamLobby = function() {
                var res = origMjRenderTeamLobby.apply(this, arguments);
                decorateTeamLobbyBlockedDOM();
                if (typeof currentOpenTeam !== 'undefined' && currentOpenTeam) {
                    decorateAccordionMembersBlockedDOM(currentOpenTeam);
                }
                refreshTurnRemainingBadge();
                return res;
            };
        }

        if (typeof window.renderTeamMembers === 'function') {
            var origMjRenderTeamMembers = window.renderTeamMembers;
            window.renderTeamMembers = function(teamName) {
                var res = origMjRenderTeamMembers.apply(this, arguments);
                decorateAccordionMembersBlockedDOM(teamName);
                return res;
            };
        }

        // Support complet du Bac à Sable (updateSimuPhones & simuClickBuzzer) avec héritage blockedTeams !
        if (typeof window.updateSimuPhones === 'function') {
            var origUpdateSimuPhones = window.updateSimuPhones;
            window.updateSimuPhones = function() {
                var res = origUpdateSimuPhones.apply(this, arguments);
                if (!window.isSandboxMode || typeof allPlayersData === 'undefined') return res;
                var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : 'waiting';
                var curBz = (typeof currentBuzzerId !== 'undefined') ? currentBuzzerId : null;
                var winTeam = (typeof currentPlayer !== 'undefined' && currentPlayer && currentPlayer.teamName && currentPlayer.teamName !== 'Solo') ? currentPlayer.teamName : null;

                Object.keys(allPlayersData).forEach(function(uid) {
                    var p = allPlayersData[uid];
                    if (!p || p.banned) return;
                    var bz = document.getElementById('simu-bz-' + uid);
                    if (!bz) return;
                    var effBlk = isPlayerBlockedOnThisTurn(uid, p);
                    if (curGs === 'ready') {
                        bz.className = effBlk ? 'simu-buzzer blocked' : 'simu-buzzer ready';
                        bz.innerText = effBlk ? 'BLOQUÉ' : 'BUZZEZ !';
                    } else if (curGs === 'taken' && curBz !== uid && !(winTeam && p.teamName === winTeam) && effBlk) {
                        bz.className = 'simu-buzzer blocked';
                        bz.innerText = 'BLOQUÉ';
                    }
                });
                return res;
            };
        }

        if (typeof window.simuClickBuzzer === 'function') {
            var origSimuClickBuzzer = window.simuClickBuzzer;
            window.simuClickBuzzer = function(uid) {
                if (window.isSandboxMode && typeof allPlayersData !== 'undefined' && allPlayersData[uid]) {
                    var isStep4 = (window.isTutoRunning && typeof tutoCurrentPhase !== 'undefined' && tutoCurrentPhase === 2 && typeof tutoCurrentStep !== 'undefined' && tutoCurrentStep === 3);
                    if (!isStep4 && isPlayerBlockedOnThisTurn(uid, allPlayersData[uid])) {
                        return;
                    }
                }
                return origSimuClickBuzzer.apply(this, arguments);
            };
        }

        // --- A. Pont mémoire 28s sur p.lastSeen ---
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
                        p.lastSeen = nowSrv - 1500;
                        p.__syntheticBeat = true;
                    } else {
                        p.lastSeen = rec.seenAt;
                        p.__syntheticBeat = true;
                    }
                });
            } catch (e) {}
        }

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

        // --- B. Succession Capitaine Anti-Yo-Yo (grâce 12s + silence pendant buzz) ---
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

                if (!currentCap) {
                    if (captainGraceTimers[teamName]) {
                        clearTimeout(captainGraceTimers[teamName]);
                        delete captainGraceTimers[teamName];
                    }
                    executeImmediateCaptainCrown(teamName);
                    return;
                }

                if (!captainGraceTimers[teamName]) {
                    captainGraceTimers[teamName] = setTimeout(function() {
                        delete captainGraceTimers[teamName];
                        executeImmediateCaptainCrown(teamName);
                    }, CAPTAIN_GRACE_MS);
                }
            };
        }

        // --- C. Arbitre Blindé buzzAttempts (Barrières ready + openSeq + blockedTeams + __uid__ + 0 Base64) ---
        function isAttemptEligibleForCurrentRound(attKey, att, expectedSeq, openedAtTs) {
            if (!att || typeof att !== 'object') return { valid: false, stale: true };
            var uid = att.id || attKey;
            var p = (typeof allPlayersData !== 'undefined' && allPlayersData && uid) ? allPlayersData[uid] : null;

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
            var gMode = getActiveGameMode();
            var effTeam = (gMode !== 'solo_only')
                ? ((p && p.teamName) ? p.teamName : (att.teamName || "Solo"))
                : "Solo";

            var blkMap = (typeof currentBlocked !== 'undefined' && currentBlocked) ? currentBlocked : {};
            if ((uid && blkMap['__uid__' + uid] === true) ||
                (pName && blkMap[pName] === true) ||
                (att.pseudo && blkMap[att.pseudo] === true)) {
                return { valid: false, stale: false };
            }

            // Barrière d'héritage équipe : rejette immédiatement tout membre (même nouveau venu) d'une équipe bloquée !
            if (effTeam && effTeam !== 'Solo' && liveBlockedTeams[effTeam] === true) {
                if (!(uid && liveUnblockedUids[uid] === true)) {
                    return { valid: false, stale: false };
                }
            }

            // Preuve de vie absolue : rallume un joueur grisé par erreur réseau (mais jamais un joueur mis en pause kickedByMj !)
            if (p && p.active === false && !p.banned && !p.waitlisted && !p.kickedByMj) {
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

            return { valid: true, stale: false, uid: uid, pseudo: pName || "Joueur", teamName: effTeam || "Solo" };
        }

        function refreshBothMjLobbiesSafe() {
            try { if (typeof window.renderLobby === 'function') window.renderLobby(); } catch (e) {}
            try { if (typeof window.renderTeamLobby === 'function') window.renderTeamLobby(); } catch (e) {}
            refreshTurnRemainingBadge();
        }

        function attachHardenedMjRoomListeners(rRef, rId) {
            if (!rRef) return;
            boundRoomId = String(rId || "");
            realLastSeenMap = {};
            liveBlockedTeams = {};
            liveUnblockedUids = {};
            clearAllCaptainGraceTimers();
            cancelPendingArbitration();

            // 1. Suivi temps réel du statut et du jeton openSeq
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

                if (st !== 'ready' && st !== 'processing') {
                    cancelPendingArbitration();
                }
                refreshTurnRemainingBadge();
            });

            // 2. Écouteurs temps réel des blocages (synchronise aussi le Lobby Équipes quand la Remote bloque !)
            rRef.child('blockedPlayers').on('value', function(snap) {
                if (window.isSandboxMode) return;
                try { currentBlocked = snap.val() || {}; } catch (e) {}
                refreshBothMjLobbiesSafe();
            });

            rRef.child('blockedTeams').on('value', function(snap) {
                if (window.isSandboxMode) return;
                liveBlockedTeams = snap.val() || {};
                refreshBothMjLobbiesSafe();
            });

            rRef.child('unblockedPlayerUids').on('value', function(snap) {
                if (window.isSandboxMode) return;
                liveUnblockedUids = snap.val() || {};
                refreshBothMjLobbiesSafe();
            });

            // 3. Protection mémoire 28s dès chaque snapshot players
            rRef.child('players').on('value', function() {
                syncProtectedLastSeenInMemory();
            });

            // 4. Remplacement total de l'ancien listener buzzAttempts de mj-room.js
            try { rRef.child('buzzAttempts').off('value'); } catch (e) {}

            rRef.child('buzzAttempts').on('value', function(snap) {
                if (window.isSandboxMode) return;
                var dash = document.getElementById('screen-dashboard');
                if (dash && dash.classList.contains('readonly-mode')) return;

                var attempts = snap.val();
                if (!attempts) return;

                if (liveStatus !== 'ready') {
                    if (liveStatus === 'processing') return;
                    rRef.child('buzzAttempts').remove().catch(function() {});
                    return;
                }

                if (typeof currentPlayer !== 'undefined' && currentPlayer) {
                    rRef.child('buzzAttempts').remove().catch(function() {});
                    return;
                }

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

        if (typeof window.injectFakeTutoData === 'function') {
            var origInjectFakeTuto = window.injectFakeTutoData;
            window.injectFakeTutoData = function() {
                sandboxBlockedTeams = {};
                sandboxUnblockedUids = {};
                return origInjectFakeTuto.apply(this, arguments);
            };
        }

        // --- D. Surcharge atomique avec openSeq + blockedTeams + __uid__ des commandes MJ ---
        if (typeof window.openNextQuestion === 'function') {
            var origOpenNextQuestion = window.openNextQuestion;
            window.openNextQuestion = function() {
                if (window.isSandboxMode) {
                    sandboxBlockedTeams = {};
                    sandboxUnblockedUids = {};
                    return origOpenNextQuestion.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef) return;
                cancelPendingArbitration();
                var seq = generateNextOpenSeq();
                liveBlockedTeams = {};
                liveUnblockedUids = {};
                try { currentPlayer = null; currentBuzzerId = null; currentBlocked = {}; } catch (e) {}
                var pBox = document.getElementById('player-box');
                if (pBox) pBox.style.display = 'none';

                if (typeof window.logEvent === 'function') {
                    window.logEvent('SYSTEM', "Ouverture des buzzers");
                }
                roomRef.update({
                    'buzzers': null,
                    'buzzAttempts': null,
                    'blockedPlayers': null,
                    'blockedTeams': null,
                    'unblockedPlayerUids': null,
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
                    if (st === 'waiting') {
                        try { currentBlocked = {}; } catch (e) {}
                        sandboxBlockedTeams = {};
                        sandboxUnblockedUids = {};
                    }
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
                    liveBlockedTeams = {};
                    liveUnblockedUids = {};
                    try { currentBlocked = {}; } catch (e) {}
                    roomRef.update({
                        'buzzAttempts': null,
                        'blockedPlayers': null,
                        'blockedTeams': null,
                        'unblockedPlayerUids': null,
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
                    sandboxBlockedTeams = {};
                    sandboxUnblockedUids = {};
                    return origFullReset.apply(this, arguments);
                }
                if (typeof roomRef === 'undefined' || !roomRef) return;
                cancelPendingArbitration();
                liveOpenSeq = 0;
                liveBlockedTeams = {};
                liveUnblockedUids = {};
                try { currentPlayer = null; currentBuzzerId = null; currentBlocked = {}; } catch (e) {}
                var pBox = document.getElementById('player-box');
                if (pBox) pBox.style.display = 'none';

                if (typeof window.logEvent === 'function') {
                    window.logEvent('SYSTEM', "Reset global (Nettoyage des buzzers et blocages)");
                }
                roomRef.update({
                    'blockedPlayers': null,
                    'blockedTeams': null,
                    'unblockedPlayerUids': null,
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
                    if (typeof currentPlayer !== 'undefined' && currentPlayer) {
                        var sbUid = currentPlayer.id;
                        var sbObj = (sbUid && allPlayersData[sbUid]) ? allPlayersData[sbUid] : currentPlayer;
                        var sbTeam = sbObj.teamName || currentPlayer.teamName || 'Solo';
                        var sbTLock = (window.roomSettings && window.roomSettings.teamLock === 'team' && window.roomSettings.gameMode !== 'solo_only') && sbTeam && sbTeam !== 'Solo';
                        if (sbUid) currentBlocked['__uid__' + sbUid] = true;
                        if (sbTLock) {
                            sandboxBlockedTeams[sbTeam] = true;
                            Object.keys(allPlayersData).forEach(function(k) {
                                if (allPlayersData[k] && allPlayersData[k].teamName === sbTeam) delete sandboxUnblockedUids[k];
                            });
                        }
                    }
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

                roomRef.child('settings').once('value').then(function(snap) {
                    cancelPendingArbitration();
                    var sVal = snap.val() || {};
                    var seq = generateNextOpenSeq();
                    var isTeamLock = (sVal.gameMode !== 'solo_only') && (sVal.teamLock === 'team') && pTeam && pTeam !== "Solo";
                    var updates = {
                        'buzzers': null,
                        'buzzAttempts': null,
                        'gameState': {
                            status: 'ready',
                            openSeq: seq,
                            openedAt: firebase.database.ServerValue.TIMESTAMP
                        }
                    };

                    // Bloque toujours personnellement l'auteur du buzz par UID et pseudo (anti-blanchiment s'il change d'équipe !)
                    if (uid && isSafeFbKey(uid)) {
                        updates['blockedPlayers/__uid__' + uid] = true;
                        updates['unblockedPlayerUids/' + uid] = null;
                    }
                    if (pName && isSafeFbKey(pName)) {
                        updates['blockedPlayers/' + pName] = true;
                    }

                    if (isTeamLock && isSafeFbKey(pTeam)) {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('PUNISH', "Erreur : L'équipe entière " + pTeam + " est bloquée");
                        }
                        updates['blockedTeams/' + pTeam] = true;
                        Object.keys(pMap).forEach(function(k) {
                            var p = pMap[k];
                            if (p && p.teamName === pTeam && !p.banned) {
                                if (p.name && isSafeFbKey(p.name)) updates['blockedPlayers/' + p.name] = true;
                                if (isSafeFbKey(k)) updates['unblockedPlayerUids/' + k] = null;
                            }
                        });
                    } else {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('PUNISH', "Erreur : " + pName + " bloqué(e) en individuel");
                        }
                    }

                    roomRef.update(updates);
                });
            };
        }

        if (typeof window.handleReward === 'function') {
            var origHandleReward = window.handleReward;
            window.handleReward = function(pts, m) {
                if (window.isSandboxMode) {
                    if (m === 'finish') {
                        sandboxBlockedTeams = {};
                        sandboxUnblockedUids = {};
                    } else if (typeof currentPlayer !== 'undefined' && currentPlayer) {
                        var sbUid2 = currentPlayer.id;
                        var sbObj2 = (sbUid2 && allPlayersData[sbUid2]) ? allPlayersData[sbUid2] : currentPlayer;
                        var sbTeam2 = sbObj2.teamName || currentPlayer.teamName || 'Solo';
                        var sbTLock2 = (window.roomSettings && window.roomSettings.teamLock === 'team' && window.roomSettings.gameMode !== 'solo_only') && sbTeam2 && sbTeam2 !== 'Solo';
                        if (sbUid2) currentBlocked['__uid__' + sbUid2] = true;
                        if (sbTLock2) {
                            sandboxBlockedTeams[sbTeam2] = true;
                            Object.keys(allPlayersData).forEach(function(k) {
                                if (allPlayersData[k] && allPlayersData[k].teamName === sbTeam2) delete sandboxUnblockedUids[k];
                            });
                        }
                    }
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
                    liveBlockedTeams = {};
                    liveUnblockedUids = {};
                    try { currentBlocked = {}; } catch (e) {}
                    // Conserve buzzers intact pour l'animation +3/+1 sur l'Écran Géant TV, mais nettoie tous les blocages du tour terminé !
                    roomRef.update({
                        'buzzAttempts': null,
                        'blockedPlayers': null,
                        'blockedTeams': null,
                        'unblockedPlayerUids': null,
                        'gameState': {
                            status: 'waiting',
                            openSeq: 0
                        }
                    });
                } else {
                    roomRef.child('settings').once('value').then(function(snap) {
                        cancelPendingArbitration();
                        var sVal = snap.val() || {};
                        var seq = generateNextOpenSeq();
                        var isTeamLock = (sVal.gameMode !== 'solo_only') && (sVal.teamLock === 'team') && pTeam && pTeam !== "Solo";
                        var updates = {
                            'buzzers': null,
                            'buzzAttempts': null,
                            'gameState': {
                                status: 'ready',
                                openSeq: seq,
                                openedAt: firebase.database.ServerValue.TIMESTAMP
                            }
                        };

                        if (uid && isSafeFbKey(uid)) {
                            updates['blockedPlayers/__uid__' + uid] = true;
                            updates['unblockedPlayerUids/' + uid] = null;
                        }
                        if (pName && isSafeFbKey(pName)) {
                            updates['blockedPlayers/' + pName] = true;
                        }

                        if (isTeamLock && isSafeFbKey(pTeam)) {
                            if (typeof window.logEvent === 'function') {
                                window.logEvent('SYSTEM', "+" + pts + " (On continue) : L'équipe entière " + pTeam + " est bloquée pour la suite du titre");
                            }
                            updates['blockedTeams/' + pTeam] = true;
                            Object.keys(pMap).forEach(function(k) {
                                var p = pMap[k];
                                if (p && p.teamName === pTeam && !p.banned) {
                                    if (p.name && isSafeFbKey(p.name)) updates['blockedPlayers/' + p.name] = true;
                                    if (isSafeFbKey(k)) updates['unblockedPlayerUids/' + k] = null;
                                }
                            });
                        } else {
                            if (typeof window.logEvent === 'function') {
                                window.logEvent('SYSTEM', "+" + pts + " (On continue) : " + pName + " bloqué(e) en individuel pour la suite du titre");
                            }
                        }

                        roomRef.update(updates);
                    });
                }
            };
        }

        // --- E. Menus Contextuels & Actions de Modération Blocage/Déblocage/Déplacement/Renommage ---
        // 1. Menu Joueur (⋮) : affiche "🟢 Débloquer le buzzer" même si le blocage provient de `blockedTeams` !
        if (typeof window.openPlayerMenu === 'function') {
            var origOpenPlayerMenu = window.openPlayerMenu;
            window.openPlayerMenu = function(e, uid) {
                var p = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData[uid] : null;
                var hadTemp = false;
                if (p && p.name && typeof currentBlocked !== 'undefined' && currentBlocked) {
                    var effB = isPlayerBlockedOnThisTurn(uid, p);
                    if (effB && !currentBlocked[p.name]) {
                        currentBlocked[p.name] = true;
                        hadTemp = true;
                    }
                }
                try {
                    return origOpenPlayerMenu.apply(this, arguments);
                } finally {
                    if (hadTemp && p && p.name && currentBlocked) {
                        delete currentBlocked[p.name];
                    }
                }
            };
        }

        // 2. Menu Équipe (⋮) : affiche "🟢 Débloquer les buzzers" si `blockedTeams[teamName]` ou un membre est bloqué
        if (typeof window.openTeamMenu === 'function') {
            var origOpenTeamMenu = window.openTeamMenu;
            window.openTeamMenu = function(e, teamName) {
                var res = origOpenTeamMenu.apply(this, arguments);
                var sum = getTeamTurnBlockSummary(teamName);
                if (sum.isFullyBlocked || sum.isPartiallyBlocked || sum.teamFlagBlocked) {
                    var menu = document.getElementById('global-dropdown');
                    if (menu) {
                        var items = menu.querySelectorAll('.dropdown-item');
                        Array.prototype.forEach.call(items, function(it) {
                            if (it.innerText.indexOf('Bloquer les buzzers') !== -1) {
                                it.innerHTML = '🟢 Débloquer les buzzers';
                            }
                        });
                    }
                }
                return res;
            };
        }

        // 3. Bloquer / Débloquer individuellement un joueur (`toggleBlockPlayer`)
        if (typeof window.toggleBlockPlayer === 'function') {
            window.toggleBlockPlayer = function(ps) {
                if (!ps) return;
                var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
                var targetUid = null;
                var targetObj = null;
                Object.keys(pMap).forEach(function(k) {
                    if (pMap[k] && pMap[k].name === ps) {
                        targetUid = k;
                        targetObj = pMap[k];
                    }
                });

                var currentlyBlk = targetUid ? isPlayerBlockedOnThisTurn(targetUid, targetObj) : !!(currentBlocked && currentBlocked[ps]);

                if (window.isSandboxMode) {
                    if (currentlyBlk) {
                        delete currentBlocked[ps];
                        if (targetUid) {
                            delete currentBlocked['__uid__' + targetUid];
                            if (targetObj && targetObj.teamName && sandboxBlockedTeams[targetObj.teamName]) {
                                sandboxUnblockedUids[targetUid] = true;
                            }
                        }
                    } else {
                        currentBlocked[ps] = true;
                        if (targetUid) {
                            currentBlocked['__uid__' + targetUid] = true;
                            delete sandboxUnblockedUids[targetUid];
                        }
                    }
                    if (typeof updateSimuPhones === 'function') updateSimuPhones();
                    refreshBothMjLobbiesSafe();
                    return;
                }

                if (typeof roomRef === 'undefined' || !roomRef) return;
                var upd = {};
                if (currentlyBlk) {
                    if (typeof window.logEvent === 'function') window.logEvent('SYSTEM', "MJ a débloqué le buzzer de " + ps);
                    if (isSafeFbKey(ps)) upd['blockedPlayers/' + ps] = null;
                    if (targetUid && isSafeFbKey(targetUid)) {
                        upd['blockedPlayers/__uid__' + targetUid] = null;
                        if (targetObj && targetObj.teamName && liveBlockedTeams[targetObj.teamName]) {
                            upd['unblockedPlayerUids/' + targetUid] = true;
                        }
                    }
                } else {
                    if (typeof window.logEvent === 'function') window.logEvent('PUNISH', "MJ a bloqué le buzzer de " + ps);
                    if (isSafeFbKey(ps)) upd['blockedPlayers/' + ps] = true;
                    if (targetUid && isSafeFbKey(targetUid)) {
                        upd['blockedPlayers/__uid__' + targetUid] = true;
                        upd['unblockedPlayerUids/' + targetUid] = null;
                    }
                }
                roomRef.update(upd);
            };
        }

        // 4. Bloquer / Débloquer toute une équipe (`toggleTeamBlock`) + Carton Jaune d'équipe (`warnTeam`)
        if (typeof window.toggleTeamBlock === 'function') {
            window.toggleTeamBlock = function(teamName) {
                if (!teamName || !isSafeFbKey(teamName)) return;
                var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
                var sum = getTeamTurnBlockSummary(teamName);
                var isMuted = (sum.isFullyBlocked || sum.isPartiallyBlocked || sum.teamFlagBlocked);

                if (window.isSandboxMode) {
                    if (isMuted) {
                        delete sandboxBlockedTeams[teamName];
                        Object.keys(pMap).forEach(function(k) {
                            var p = pMap[k];
                            if (p && p.teamName === teamName) {
                                if (p.name) delete currentBlocked[p.name];
                                delete currentBlocked['__uid__' + k];
                                delete sandboxUnblockedUids[k];
                            }
                        });
                    } else {
                        sandboxBlockedTeams[teamName] = true;
                        Object.keys(pMap).forEach(function(k) {
                            var p = pMap[k];
                            if (p && p.teamName === teamName && !p.banned) {
                                if (p.name) currentBlocked[p.name] = true;
                                delete sandboxUnblockedUids[k];
                            }
                        });
                    }
                    if (typeof updateSimuPhones === 'function') updateSimuPhones();
                    refreshBothMjLobbiesSafe();
                    return;
                }

                if (typeof roomRef === 'undefined' || !roomRef) return;
                var upd = {};
                if (isMuted) {
                    if (typeof window.logEvent === 'function') window.logEvent('SYSTEM', "MJ a DÉBLOQUÉ les buzzers de l'équipe " + teamName);
                    upd['blockedTeams/' + teamName] = null;
                    Object.keys(pMap).forEach(function(k) {
                        var p = pMap[k];
                        if (p && p.teamName === teamName) {
                            if (p.name && isSafeFbKey(p.name)) upd['blockedPlayers/' + p.name] = null;
                            if (isSafeFbKey(k)) {
                                upd['blockedPlayers/__uid__' + k] = null;
                                upd['unblockedPlayerUids/' + k] = null;
                            }
                        }
                    });
                } else {
                    if (typeof window.logEvent === 'function') window.logEvent('PUNISH', "MJ a BLOQUÉ les buzzers de l'équipe " + teamName);
                    upd['blockedTeams/' + teamName] = true;
                    Object.keys(pMap).forEach(function(k) {
                        var p = pMap[k];
                        if (p && p.teamName === teamName && !p.banned) {
                            if (p.name && isSafeFbKey(p.name)) upd['blockedPlayers/' + p.name] = true;
                            if (isSafeFbKey(k)) upd['unblockedPlayerUids/' + k] = null;
                        }
                    });
                }
                roomRef.update(upd);
            };
        }

        if (typeof window.warnTeam === 'function') {
            window.warnTeam = function(n) {
                if (window.isSandboxMode) {
                    if (globalTeams[n]) globalTeams[n].hasBeenWarned = true;
                    sandboxBlockedTeams[n] = true;
                    Object.keys(allPlayersData).forEach(function(k) {
                        var p = allPlayersData[k];
                        if (p && p.teamName === n) {
                            p.hasBeenWarned = true;
                            if (p.name) currentBlocked[p.name] = true;
                        }
                    });
                    if (typeof updateSimuPhones === 'function') updateSimuPhones();
                    refreshBothMjLobbiesSafe();
                    return;
                }
                window.mjConfirm("🟨 Avertir l'équipe", "Envoyer un avertissement (Carton Jaune) à toute l'équipe " + n + " ?", function() {
                    if (typeof roomRef === 'undefined' || !roomRef) return;
                    if (typeof window.logEvent === 'function') window.logEvent('PUNISH', "MJ a donné un AVERTISSEMENT à l'équipe : " + n);
                    var upd = {};
                    if (isSafeFbKey(n)) {
                        upd['teams/' + n + '/hasBeenWarned'] = true;
                        upd['blockedTeams/' + n] = true;
                    }
                    Object.keys(allPlayersData || {}).forEach(function(uid) {
                        var p = allPlayersData[uid];
                        if (p && p.teamName === n && !p.banned) {
                            upd['players/' + uid + '/hasBeenWarned'] = true;
                            if (p.active !== false) upd['players/' + uid + '/pendingWarning'] = true;
                            if (p.name && isSafeFbKey(p.name)) upd['blockedPlayers/' + p.name] = true;
                            if (isSafeFbKey(uid)) upd['unblockedPlayerUids/' + uid] = null;
                        }
                    });
                    roomRef.update(upd).then(function() {
                        if (liveStatus === 'taken') {
                            window.statusUpdate('ready');
                        }
                    });
                }, "🟨 Avertir l'équipe", "var(--gold)");
            };
        }

        // 5. Déplacement d'un joueur par le MJ (`togglePlayerTeam`) ou expulsion d'équipe (`expelTeamMember`) :
        //    nettoie l'ancien `blockedPlayers/<pseudo>` hérité d'une équipe bloquée (tout en conservant `__uid__<uid>` s'il avait lui-même fauté !)
        //    afin que le joueur prenne 100 % l'état de sa nouvelle destination !
        if (typeof window.togglePlayerTeam === 'function') {
            var origTogglePlayerTeam = window.togglePlayerTeam;
            window.togglePlayerTeam = function(u, newTeam) {
                var p = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData[u] : null;
                var oldTeam = (p && p.teamName) ? p.teamName : 'Solo';
                var pName = (p && p.name) ? p.name : '';

                if (window.isSandboxMode) {
                    if (oldTeam !== 'Solo' && sandboxBlockedTeams[oldTeam] && pName && !currentBlocked['__uid__' + u]) {
                        delete currentBlocked[pName];
                    }
                    delete sandboxUnblockedUids[u];
                    return origTogglePlayerTeam.apply(this, arguments);
                }

                var res = origTogglePlayerTeam.apply(this, arguments);
                if (typeof roomRef !== 'undefined' && roomRef && u) {
                    var cleanUpd = {};
                    var hasClean = false;
                    // S'il n'était pas l'auteur personnel d'une erreur (`__uid__`), retire le vieux blocage par pseudo hérité de l'ancienne table
                    if (oldTeam !== newTeam && oldTeam !== 'Solo' && liveBlockedTeams[oldTeam] && pName && isSafeFbKey(pName)) {
                        if (!(currentBlocked && currentBlocked['__uid__' + u] === true)) {
                            cleanUpd['blockedPlayers/' + pName] = null;
                            hasClean = true;
                        }
                    }
                    if (liveUnblockedUids[u] && isSafeFbKey(u)) {
                        cleanUpd['unblockedPlayerUids/' + u] = null;
                        hasClean = true;
                    }
                    if (hasClean) {
                        roomRef.update(cleanUpd).catch(function() {});
                    }
                }
                return res;
            };
        }

        if (typeof window.expelTeamMember === 'function') {
            var origExpelTeamMember = window.expelTeamMember;
            window.expelTeamMember = function(uid, name, avatar, teamName) {
                var res = origExpelTeamMember.apply(this, arguments);
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef && uid && name && isSafeFbKey(name)) {
                    setTimeout(function() {
                        if (allPlayersData && allPlayersData[uid] && allPlayersData[uid].teamName === 'Solo') {
                            if (liveBlockedTeams[teamName] && !(currentBlocked && currentBlocked['__uid__' + uid] === true)) {
                                roomRef.child('blockedPlayers/' + name).remove().catch(function() {});
                            }
                        }
                    }, 400);
                }
                return res;
            };
        }

        // 6. Renommage d'équipe par le MJ (`saveTeamFromModal`) : migre `blockedTeams/<AncienNom>` vers `<NouveauNom>`
        if (typeof window.saveTeamFromModal === 'function') {
            var origSaveTeamModalNet = window.saveTeamFromModal;
            window.saveTeamFromModal = function() {
                var oldKey = (typeof editingTeamKey !== 'undefined') ? editingTeamKey : null;
                var inp = document.getElementById('modal-t-name');
                var newKey = inp ? inp.value.trim() : '';
                var wasTeamBlk = !!(oldKey && (window.isSandboxMode ? sandboxBlockedTeams[oldKey] : liveBlockedTeams[oldKey]));

                var res = origSaveTeamModalNet.apply(this, arguments);

                if (oldKey && newKey && oldKey !== newKey && isSafeFbKey(newKey) && wasTeamBlk) {
                    if (window.isSandboxMode) {
                        delete sandboxBlockedTeams[oldKey];
                        sandboxBlockedTeams[newKey] = true;
                        refreshBothMjLobbiesSafe();
                    } else if (typeof roomRef !== 'undefined' && roomRef) {
                        var mig = {};
                        mig['blockedTeams/' + oldKey] = null;
                        mig['blockedTeams/' + newKey] = true;
                        roomRef.update(mig).catch(function() {});
                    }
                }
                return res;
            };
        }

        // 7. Passage en 100% Solo en cours de tour (`saveRoomSettings`) : dissout `blockedTeams` tout en gardant les auteurs d'erreurs (`__uid__`) bloqués
        if (typeof window.saveRoomSettings === 'function') {
            var origSaveRoomSettingsNet = window.saveRoomSettings;
            window.saveRoomSettings = function() {
                var modeEl = document.getElementById('edit-room-mode');
                var goingSolo = !!(modeEl && modeEl.value === 'solo_only');
                var res = origSaveRoomSettingsNet.apply(this, arguments);

                if (goingSolo) {
                    if (window.isSandboxMode) {
                        sandboxBlockedTeams = {};
                        sandboxUnblockedUids = {};
                        Object.keys(allPlayersData || {}).forEach(function(k) {
                            var p = allPlayersData[k];
                            if (p && p.name && !currentBlocked['__uid__' + k]) {
                                delete currentBlocked[p.name];
                            }
                        });
                        if (typeof updateSimuPhones === 'function') updateSimuPhones();
                        refreshBothMjLobbiesSafe();
                    } else if (typeof roomRef !== 'undefined' && roomRef) {
                        var sUpd = { 'blockedTeams': null, 'unblockedPlayerUids': null };
                        Object.keys(allPlayersData || {}).forEach(function(k) {
                            var p = allPlayersData[k];
                            if (p && p.name && isSafeFbKey(p.name) && !(currentBlocked && currentBlocked['__uid__' + k] === true)) {
                                sUpd['blockedPlayers/' + p.name] = null;
                            }
                        });
                        roomRef.update(sUpd).catch(function() {});
                    }
                } else {
                    setTimeout(refreshBothMjLobbiesSafe, 120);
                }
                return res;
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

        if (typeof window.executeQuitRoom === 'function') {
            var origExecQuitMj = window.executeQuitRoom;
            window.executeQuitRoom = function() {
                cancelPendingArbitration();
                clearAllCaptainGraceTimers();
                realLastSeenMap = {};
                liveBlockedTeams = {};
                liveUnblockedUids = {};
                return origExecQuitMj.apply(this, arguments);
            };
        }

        injectMjTurnBlockStyles();
        if (typeof roomRef !== 'undefined' && roomRef && typeof roomID !== 'undefined' && roomID && !boundRoomId) {
            attachHardenedMjRoomListeners(roomRef, roomID);
        }
    }

    // ========================================================================
    // VOLET 3 — BOUCLIER REMOTE ANIMATEUR + BOUTON QR + BLOCKEDTEAMS (v1.169)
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

        // Commandes Remote synchronisées avec openSeq + blockedTeams + __uid__ + unblockedPlayerUids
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
                'blockedTeams': null,
                'unblockedPlayerUids': null,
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
                    'blockedPlayers': null,
                    'blockedTeams': null,
                    'unblockedPlayerUids': null,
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
                'blockedTeams': null,
                'unblockedPlayerUids': null,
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

            var uid = currentPlayer.id || "";
            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var pData = (uid && pMap[uid]) ? pMap[uid] : {};
            var pseudo = pData.name || currentPlayer.pseudo;
            var pTeam = pData.teamName || currentPlayer.teamName || "Solo";

            roomRef.child('settings').once('value').then(function(snap) {
                var sVal = snap.val() || {};
                var seq = nextRemoteOpenSeq();
                var isTeamLock = (sVal.gameMode !== 'solo_only') && (sVal.teamLock === 'team') && pTeam && pTeam !== "Solo";
                var updates = {
                    'buzzers': null,
                    'buzzAttempts': null,
                    'gameState': {
                        status: 'ready',
                        openSeq: seq,
                        openedAt: firebase.database.ServerValue.TIMESTAMP
                    }
                };

                if (uid && isSafeFbKey(uid)) {
                    updates['blockedPlayers/__uid__' + uid] = true;
                    updates['unblockedPlayerUids/' + uid] = null;
                }
                if (pseudo && isSafeFbKey(pseudo)) {
                    updates['blockedPlayers/' + pseudo] = true;
                }

                if (isTeamLock && isSafeFbKey(pTeam)) {
                    if (typeof window.logEvent === 'function') {
                        window.logEvent('PUNISH', "Erreur : L'équipe entière " + pTeam + " est bloquée");
                    }
                    updates['blockedTeams/' + pTeam] = true;
                    Object.keys(pMap).forEach(function(k) {
                        var p = pMap[k];
                        if (p && p.teamName === pTeam && !p.banned) {
                            if (p.name && isSafeFbKey(p.name)) updates['blockedPlayers/' + p.name] = true;
                            if (isSafeFbKey(k)) updates['unblockedPlayerUids/' + k] = null;
                        }
                    });
                } else {
                    if (typeof window.logEvent === 'function') {
                        window.logEvent('PUNISH', "Erreur : " + pseudo + " bloqué(e) en individuel");
                    }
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
                roomRef.child('settings').once('value').then(function(snap) {
                    var sVal = snap.val() || {};
                    var seq = nextRemoteOpenSeq();
                    var isTeamLock = (sVal.gameMode !== 'solo_only') && (sVal.teamLock === 'team') && pTeam && pTeam !== "Solo";
                    var updates = {
                        'buzzers': null,
                        'buzzAttempts': null,
                        'gameState': {
                            status: 'ready',
                            openSeq: seq,
                            openedAt: firebase.database.ServerValue.TIMESTAMP
                        }
                    };

                    if (uid && isSafeFbKey(uid)) {
                        updates['blockedPlayers/__uid__' + uid] = true;
                        updates['unblockedPlayerUids/' + uid] = null;
                    }
                    if (pseudo && isSafeFbKey(pseudo)) {
                        updates['blockedPlayers/' + pseudo] = true;
                    }

                    if (isTeamLock && isSafeFbKey(pTeam)) {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('SYSTEM', "+" + pts + " (On continue) : L'équipe entière " + pTeam + " est bloquée pour la suite du titre");
                        }
                        updates['blockedTeams/' + pTeam] = true;
                        Object.keys(pMap).forEach(function(k) {
                            var p = pMap[k];
                            if (p && p.teamName === pTeam && !p.banned) {
                                if (p.name && isSafeFbKey(p.name)) updates['blockedPlayers/' + p.name] = true;
                                if (isSafeFbKey(k)) updates['unblockedPlayerUids/' + k] = null;
                            }
                        });
                    } else {
                        if (typeof window.logEvent === 'function') {
                            window.logEvent('SYSTEM', "+" + pts + " (On continue) : " + pseudo + " bloqué(e) en individuel pour la suite du titre");
                        }
                    }

                    roomRef.update(updates);
                });
            } else {
                remoteLiveSeq = 0;
                roomRef.update({
                    'buzzAttempts': null,
                    'blockedPlayers': null,
                    'blockedTeams': null,
                    'unblockedPlayerUids': null,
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
