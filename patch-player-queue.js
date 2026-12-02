/* ============================================================================
 * MODULE FILE D'ATTENTE & QUOTAS CÔTÉ JOUEURS — patch-player-queue.js (v1.322)
 * - Vérification temps réel des 3 jauges (Joueurs max, Équipes max, Max / équipe)
 *   avec neutralisation automatique des jauges d'équipes en mode 100 % Solo
 * - Affichage en direct du remplissage des équipes dans « Rejoindre ton Clan »
 * - Écran dédié « ⏳ Liste d'Attente » (position #1, #2... en direct, score
 *   conservé pour un inactif de retour, et bascule auto avec vibration)
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_PLAYER_QUEUE_PATCH_LOADED) return;
    window.__BUZ_PLAYER_QUEUE_PATCH_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);
    window.__buzIsWaitlistedMode = false;

    function toPosInt(val) {
        var n = parseInt(val, 10);
        return (isNaN(n) || n <= 0) ? 0 : n;
    }

    function getRoomLimitsClient() {
        var s = (typeof roomSettings !== 'undefined' && roomSettings) ? roomSettings : {};
        var isSolo = (s.gameMode === 'solo_only');
        return {
            isSolo: isSolo,
            gameMode: s.gameMode || 'mixed',
            maxPlayers: toPosInt(s.maxPlayers),
            maxTeams: isSolo ? 0 : toPosInt(s.maxTeams),
            maxPlayersPerTeam: isSolo ? 0 : toPosInt(s.maxPlayersPerTeam)
        };
    }

    window.__buzHasAnyRoomLimit = function() {
        var lim = getRoomLimitsClient();
        return (lim.maxPlayers > 0 || lim.maxTeams > 0 || lim.maxPlayersPerTeam > 0);
    };

    function initPlayerQueueModule() {
        var queuePlayersRef = null;
        var queuePlayersCb = null;
        var queueTeamsRef = null;
        var queueTeamsCb = null;
        var queueSettingsRef = null;
        var queueSettingsCb = null;
        var queueGameStateRef = null;
        var queueGameStateCb = null;
        var watchedQueueRoom = '';
        var livePlayersMap = {};
        var liveTeamsMap = {};
        var isTransitioningToGame = false;

        // 1. Injection CSS & Écran #step-waitlist dans .wizard-container
        function injectWaitlistScreenAndStyles() {
            if (!document.getElementById('buz-player-queue-styles')) {
                var st = document.createElement('style');
                st.id = 'buz-player-queue-styles';
                st.textContent = [
                    '@keyframes buzHourglassSpin {',
                    '  0%, 100% { transform: scale(1) rotate(0deg); }',
                    '  50% { transform: scale(1.08) rotate(8deg); }',
                    '}',
                    '.buz-wait-card {',
                    '  width: 100%; max-width: 360px; background: rgba(15, 23, 42, 0.88);',
                    '  border: 2px solid #facc15; border-radius: 18px; padding: 20px 18px;',
                    '  box-shadow: 0 14px 35px rgba(0,0,0,0.65); text-align: center; box-sizing: border-box;',
                    '}',
                    'body.day-mode .buz-wait-card { background: #ffffff; border-color: #eab308; color: #0f172a; }',
                    '.buz-wait-rank-box {',
                    '  display: inline-flex; flex-direction: column; align-items: center; justify-content: center;',
                    '  background: linear-gradient(135deg, rgba(250,204,21,0.22), rgba(234,179,8,0.08));',
                    '  border: 1.5px solid #facc15; border-radius: 14px; padding: 10px 24px; margin: 10px 0 14px 0;',
                    '}',
                    '.buz-wait-rank-num { font-size: 2.3rem; font-weight: 900; color: #facc15; line-height: 1.05; }',
                    'body.day-mode .buz-wait-rank-num { color: #b45309; }',
                    '.buz-wait-reason {',
                    '  font-size: 0.9rem; color: #e2e8f0; line-height: 1.4; margin-bottom: 12px;',
                    '  background: rgba(255,255,255,0.06); padding: 10px 12px; border-radius: 10px;',
                    '}',
                    'body.day-mode .buz-wait-reason { background: #f1f5f9; color: #1e293b; }',
                    '.buz-team-pill {',
                    '  margin-left: auto; font-size: 0.74rem; font-weight: 800; padding: 3px 8px; border-radius: 10px; white-space: nowrap;',
                    '}',
                    '.buz-team-pill.ok { background: rgba(34,197,94,0.2); color: #4ade80; border: 1px solid rgba(74,222,128,0.5); }',
                    '.buz-team-pill.full { background: rgba(239,68,68,0.22); color: #fca5a5; border: 1px solid rgba(248,113,113,0.55); }',
                    '.buz-team-pill.wait { background: rgba(245,158,11,0.22); color: #fde047; border: 1px solid rgba(250,204,21,0.55); }'
                ].join('\n');
                document.head.appendChild(st);
            }

            var wiz = document.querySelector('.wizard-container');
            if (wiz && !document.getElementById('step-waitlist')) {
                var div = document.createElement('div');
                div.id = 'step-waitlist';
                div.className = 'step-screen';
                div.innerHTML = [
                    '<div class="screen-content">',
                    '  <div class="buz-wait-card">',
                    '    <div style="font-size:3rem; margin-bottom:6px; display:inline-block; animation:buzHourglassSpin 2.2s infinite ease-in-out;">⏳</div>',
                    '    <h2 style="color:#facc15; margin:0 0 4px 0; font-size:1.45rem; letter-spacing:0.5px;">LISTE D\'ATTENTE</h2>',
                    '    <div id="waitlist-player-ident" style="font-size:0.95rem; font-weight:bold; color:#ffffff; margin-bottom:4px;"></div>',
                    '    <div id="waitlist-preserved-pts" style="display:none; font-size:0.82rem; color:#4ade80; font-weight:800; margin-bottom:4px;"></div>',
                    '    <div class="buz-wait-rank-box">',
                    '      <span style="font-size:0.72rem; text-transform:uppercase; letter-spacing:0.8px; color:#cbd5e1; font-weight:700;">Ta position dans la file</span>',
                    '      <span id="waitlist-pos-number" class="buz-wait-rank-num">#1</span>',
                    '      <span id="waitlist-pos-sub" style="font-size:0.75rem; color:#fde68a; margin-top:2px;"></span>',
                    '    </div>',
                    '    <div id="waitlist-reason-box" class="buz-wait-reason">La salle est actuellement au complet.</div>',
                    '    <p style="font-size:0.8rem; color:#94a3b8; margin:0 0 14px 0; line-height:1.35;">',
                    '      📱 <b>Garde cet écran ouvert :</b> dès qu\'une place se libère, ton buzzer s\'ouvrira <b>automatiquement</b> !',
                    '    </p>',
                    '    <div style="display:flex; flex-direction:column; gap:8px; width:100%;">',
                    '      <button type="button" id="btn-wait-switch-team" class="btn-main" style="display:none; padding:11px; font-size:0.9rem; background:linear-gradient(135deg, #2563eb, #1d4ed8);">🛡️ Choisir une autre Équipe</button>',
                    '      <button type="button" id="btn-wait-switch-solo" class="btn-main" style="display:none; padding:11px; font-size:0.9rem; background:linear-gradient(135deg, #0d9488, #0f766e);">👤 Jouer en Solo maintenant</button>',
                    '      <button type="button" id="btn-wait-quit" class="btn-secondary" style="margin-top:4px; border-color:var(--danger); color:var(--danger); padding:10px; font-size:0.85rem;">🚪 Quitter la file d\'attente</button>',
                    '    </div>',
                    '  </div>',
                    '</div>'
                ].join('');
                wiz.appendChild(div);

                document.getElementById('btn-wait-switch-team').onclick = function() {
                    if (typeof roomRef !== 'undefined' && roomRef && typeof myUserID !== 'undefined' && myUserID) {
                        window.__buzIsWaitlistedMode = false;
                        roomRef.child('players/' + myUserID).update({
                            active: false,
                            waitlisted: null,
                            waitlistReason: null
                        });
                    }
                    isEditing = false;
                    goToTeamAction();
                };

                document.getElementById('btn-wait-switch-solo').onclick = function() {
                    player.team = 'Solo';
                    player.teamIcon = '';
                    isCaptain = false;
                    window.__buzIsWaitlistedMode = false;
                    if (typeof roomRef !== 'undefined' && roomRef && typeof myUserID !== 'undefined' && myUserID) {
                        var c = { roomRef: roomRef, roomID: roomID, myUserID: myUserID };
                        window.__buzHandleResumeOrLaunch(c, null, false);
                    }
                };

                document.getElementById('btn-wait-quit').onclick = function() {
                    if (typeof confirmQuit === 'function') {
                        confirmQuit();
                    }
                };
            }
        }

        // Masque la flèche Retour globale sur #step-waitlist
        if (typeof window.updateBackButton === 'function') {
            var origUpdBack = window.updateBackButton;
            window.updateBackButton = function(currentId) {
                origUpdBack.apply(this, arguments);
                if (currentId === 'step-waitlist') {
                    var b = document.getElementById('btn-back-global');
                    if (b) b.style.display = 'none';
                }
            };
        }

        // 2. Analyse d'éligibilité d'entrée pour `myUserID` avec l'équipe `desiredTeam`
        function evaluateSeatAvailability(allPlayers, allTeams, myUid, desiredTeam) {
            var lim = getRoomLimitsClient();
            var targetTeam = (!lim.isSolo && desiredTeam && desiredTeam !== 'Solo') ? desiredTeam : 'Solo';

            var activePlayersCount = 0;
            var teamActiveCounts = {};
            var activeTeamSet = {};

            Object.keys(allPlayers || {}).forEach(function(uid) {
                if (uid === myUid) return; // Ne jamais se compter soi-même comme occupant un autre siège
                var p = allPlayers[uid];
                if (!p || !p.name || p.name === 'undefined' || p.banned === true) return;
                if (p.waitlisted === true || p.active === false) return;

                activePlayersCount++;
                var tN = (!lim.isSolo && p.teamName && p.teamName !== 'Solo') ? p.teamName : 'Solo';
                if (tN !== 'Solo') {
                    teamActiveCounts[tN] = (teamActiveCounts[tN] || 0) + 1;
                    activeTeamSet[tN] = true;
                }
            });

            var activeTeamsCount = Object.keys(activeTeamSet).length;

            // Vérification 1 : Plafond global de joueurs dans la salle
            if (lim.maxPlayers > 0 && activePlayersCount >= lim.maxPlayers) {
                return { allowed: false, reason: 'room_full', activePlayersCount: activePlayersCount, activeTeamsCount: activeTeamsCount, teamActiveCounts: teamActiveCounts };
            }

            // En mode Solo (ou joueur Solo), les limites d'équipes n'ont aucune incidence
            if (lim.isSolo || targetTeam === 'Solo') {
                return { allowed: true, reason: null, activePlayersCount: activePlayersCount, activeTeamsCount: activeTeamsCount, teamActiveCounts: teamActiveCounts };
            }

            // Vérification 2 : Plafond de joueurs dans cette équipe précise
            var curInMyTeam = teamActiveCounts[targetTeam] || 0;
            if (lim.maxPlayersPerTeam > 0 && curInMyTeam >= lim.maxPlayersPerTeam) {
                return { allowed: false, reason: 'team_full', activePlayersCount: activePlayersCount, activeTeamsCount: activeTeamsCount, teamActiveCounts: teamActiveCounts };
            }

            // Vérification 3 : Si cette équipe a actuellement 0 joueur actif (nouvelle équipe ou équipe en sommeil),
            // l'activer consomme 1 créneau d'équipe active -> vérifie maxTeams !
            var tObj = (allTeams || {})[targetTeam];
            var isTeamCurrentlyActive = !!activeTeamSet[targetTeam] && !(tObj && tObj.waitlisted === true);
            if (!isTeamCurrentlyActive && lim.maxTeams > 0 && activeTeamsCount >= lim.maxTeams) {
                return { allowed: false, reason: 'teams_max', activePlayersCount: activePlayersCount, activeTeamsCount: activeTeamsCount, teamActiveCounts: teamActiveCounts };
            }

            return { allowed: true, reason: null, activePlayersCount: activePlayersCount, activeTeamsCount: activeTeamsCount, teamActiveCounts: teamActiveCounts };
        }

        // 3. Mise à jour dynamique de l'écran #step-waitlist et détection de promotion / rétrogradation
        function refreshWaitlistScreenUI() {
            injectWaitlistScreenAndStyles();
            if (typeof myUserID === 'undefined' || !myUserID) return;
            var me = livePlayersMap[myUserID];
            var stepWait = document.getElementById('step-waitlist');
            var stepGame = document.getElementById('step-game');

            if (me && me.banned) {
                window.__buzIsWaitlistedMode = false;
                if (typeof showBannedScreen === 'function') showBannedScreen(mjName, mjLink);
                return;
            }

            // CAS A : Le MJ (ou l'arbitre auto) vient de promouvoir ce joueur depuis la file d'attente !
            if (window.__buzIsWaitlistedMode && me && me.active === true && me.waitlisted !== true) {
                if (!isTransitioningToGame) {
                    isTransitioningToGame = true;
                    window.__buzIsWaitlistedMode = false;
                    player.pseudo = me.name || player.pseudo;
                    player.avatar = me.avatar || player.avatar;
                    player.team = me.teamName || 'Solo';
                    player.teamIcon = me.teamIcon || '';
                    isCaptain = (me.isCaptain === true);

                    try {
                        if (navigator.vibrate) navigator.vibrate([180, 90, 220]);
                    } catch (e) {}

                    updateGameHeader();
                    navigateTo('step-game', false);
                    requestWakeLock();
                    startBuzzer();
                    setTimeout(function() { isTransitioningToGame = false; }, 600);
                }
                return;
            }

            // CAS B : Le joueur était sur step-game mais l'arbitre anti-débordement vient de le placer en file d'attente
            if (!window.__buzIsWaitlistedMode && me && me.waitlisted === true && stepGame && stepGame.classList.contains('active')) {
                window.__buzIsWaitlistedMode = true;
                navigateTo('step-waitlist', false);
                requestWakeLock();
            }

            if (!stepWait || !stepWait.classList.contains('active')) return;
            if (!me) return;

            var lim = getRoomLimitsClient();
            var identEl = document.getElementById('waitlist-player-ident');
            var ptsEl = document.getElementById('waitlist-preserved-pts');
            var posNumEl = document.getElementById('waitlist-pos-number');
            var posSubEl = document.getElementById('waitlist-pos-sub');
            var reasonBox = document.getElementById('waitlist-reason-box');
            var btnSwTeam = document.getElementById('btn-wait-switch-team');
            var btnSwSolo = document.getElementById('btn-wait-switch-solo');

            var myTeam = (!lim.isSolo && (me.teamName || player.team) && (me.teamName || player.team) !== 'Solo')
                ? (me.teamName || player.team)
                : 'Solo';

            if (identEl) {
                identEl.innerText = (me.name || player.pseudo) + (myTeam !== 'Solo' ? (' • Équipe ' + myTeam) : '');
            }

            if (ptsEl) {
                if ((me.pts || 0) > 0) {
                    ptsEl.style.display = 'block';
                    ptsEl.innerText = '✅ Ton score de ' + me.pts + ' pt' + (me.pts > 1 ? 's' : '') + ' est bien conservé !';
                } else {
                    ptsEl.style.display = 'none';
                }
            }

            // Calcul du rang exact dans la file d'attente
            var queueAll = [];
            Object.keys(livePlayersMap).forEach(function(uid) {
                var p = livePlayersMap[uid];
                if (p && p.waitlisted === true && !p.banned) {
                    queueAll.push({ uid: uid, ts: p.waitlistAt || p.joinTimestamp || 0, team: p.teamName || 'Solo', reason: p.waitlistReason || 'room_full' });
                }
            });
            queueAll.sort(function(a, b) { return a.ts - b.ts; });

            var myOverallIdx = 0;
            for (var i = 0; i < queueAll.length; i++) {
                if (queueAll[i].uid === myUserID) {
                    myOverallIdx = i + 1;
                    break;
                }
            }
            if (myOverallIdx === 0) myOverallIdx = queueAll.length + 1;

            if (posNumEl) {
                posNumEl.innerText = '#' + myOverallIdx;
            }
            if (posSubEl) {
                posSubEl.innerText = queueAll.length > 1
                    ? ('sur ' + queueAll.length + ' joueur' + (queueAll.length > 1 ? 's' : '') + ' en attente')
                    : 'Tu es le prochain à entrer !';
            }

            var reason = me.waitlistReason || 'room_full';
            var checkRoom = evaluateSeatAvailability(livePlayersMap, liveTeamsMap, myUserID, 'Solo');
            var roomHasGlobalSpace = checkRoom.allowed;

            if (reasonBox) {
                if (reason === 'team_full' && myTeam !== 'Solo') {
                    reasonBox.innerHTML = '🛡️ L\'équipe <b>' + myTeam + '</b> a atteint sa limite de <b>' + lim.maxPlayersPerTeam + ' joueurs actifs</b>.<br>Tu entreras dès qu\'un coéquipier fera une pause (ou choisis une autre option ci-dessous).';
                } else if (reason === 'teams_max' && myTeam !== 'Solo') {
                    reasonBox.innerHTML = '🛡️ Le maximum de <b>' + lim.maxTeams + ' équipes actives</b> est atteint.<br>Ton équipe <b>' + myTeam + '</b> entrera en jeu dès qu\'une équipe adverse libérera sa table !';
                } else {
                    reasonBox.innerHTML = '👥 La salle a atteint sa capacité maximale de <b>' + (lim.maxPlayers || '') + ' joueurs actifs</b>.<br>Dès qu\'un joueur quitte ou verrouille son écran, tu prends sa place !';
                }
            }

            // Boutons d'alternatives intelligentes si la salle globale a encore de la place !
            if (btnSwTeam) {
                btnSwTeam.style.display = (!lim.isSolo && roomHasGlobalSpace && (reason === 'team_full' || reason === 'teams_max')) ? 'block' : 'none';
            }
            if (btnSwSolo) {
                btnSwSolo.style.display = (lim.gameMode === 'mixed' && myTeam !== 'Solo' && roomHasGlobalSpace && (reason === 'team_full' || reason === 'teams_max')) ? 'block' : 'none';
            }
        }

        function attachLiveQueueWatchers() {
            if (typeof roomRef === 'undefined' || !roomRef || typeof roomID === 'undefined' || !roomID) return;
            if (watchedQueueRoom === String(roomID)) return;
            watchedQueueRoom = String(roomID);

            if (queuePlayersRef && queuePlayersCb) { try { queuePlayersRef.off('value', queuePlayersCb); } catch (e) {} }
            if (queueTeamsRef && queueTeamsCb) { try { queueTeamsRef.off('value', queueTeamsCb); } catch (e) {} }
            if (queueSettingsRef && queueSettingsCb) { try { queueSettingsRef.off('value', queueSettingsCb); } catch (e) {} }
            if (queueGameStateRef && queueGameStateCb) { try { queueGameStateRef.off('value', queueGameStateCb); } catch (e) {} }

            queuePlayersRef = roomRef.child('players');
            queuePlayersCb = queuePlayersRef.on('value', function(snap) {
                livePlayersMap = snap.val() || {};
                refreshWaitlistScreenUI();
                var stepJoin = document.getElementById('step-team-join');
                if (stepJoin && stepJoin.classList.contains('active')) {
                    renderEnhancedTeamsJoinList();
                }
            });

            queueTeamsRef = roomRef.child('teams');
            queueTeamsCb = queueTeamsRef.on('value', function(snap) {
                liveTeamsMap = snap.val() || {};
                refreshWaitlistScreenUI();
                var stepJoin = document.getElementById('step-team-join');
                if (stepJoin && stepJoin.classList.contains('active')) {
                    renderEnhancedTeamsJoinList();
                }
            });

            queueSettingsRef = roomRef.child('settings');
            queueSettingsCb = queueSettingsRef.on('value', function() {
                refreshWaitlistScreenUI();
                var stepJoin = document.getElementById('step-team-join');
                if (stepJoin && stepJoin.classList.contains('active')) {
                    renderEnhancedTeamsJoinList();
                }
            });

            queueGameStateRef = roomRef.child('gameState');
            queueGameStateCb = queueGameStateRef.on('value', function(snap) {
                var st = snap.val();
                if (!window.__buzIsWaitlistedMode) return;
                if (st && st.status === 'endGame' && typeof showEndGame === 'function') {
                    showEndGame();
                } else if (st && st.status === 'closing' && typeof showClosingScreen === 'function') {
                    showClosingScreen();
                }
            });
        }

        // 4. Entrée contrôlée (Nouveau Joueur, Reconnexion "Retourner au Buzzer", ou Retour de veille)
        function enterWaitlistMode(rRef, uid, pRecord, reason, preserveWaitlistAt) {
            injectWaitlistScreenAndStyles();
            window.__buzIsWaitlistedMode = true;
            attachLiveQueueWatchers();

            var trueNow = Date.now() + ((typeof serverTimeOffset === 'number') ? serverTimeOffset : 0);
            var wAt = (preserveWaitlistAt && pRecord && pRecord.waitlistAt) ? pRecord.waitlistAt : trueNow;
            var currentPts = (pRecord && typeof pRecord.pts === 'number') ? pRecord.pts : (player.pts || 0);
            player.pts = currentPts;

            var payload = {
                name: player.pseudo || (pRecord && pRecord.name) || 'Joueur',
                pts: currentPts,
                avatar: player.avatar || (pRecord && pRecord.avatar) || '',
                teamName: player.team || (pRecord && pRecord.teamName) || 'Solo',
                teamIcon: player.teamIcon || (pRecord && pRecord.teamIcon) || '',
                active: false,
                waitlisted: true,
                waitlistAt: wAt,
                waitlistReason: reason || 'room_full',
                banned: false,
                isCaptain: !!isCaptain,
                sessionID: window.mySessionID,
                lastSeen: firebase.database.ServerValue.TIMESTAMP
            };
            if (pRecord && pRecord.joinTimestamp) payload.joinTimestamp = pRecord.joinTimestamp;
            else payload.joinTimestamp = trueNow;

            var updates = {};
            Object.keys(payload).forEach(function(k) {
                updates['players/' + uid + '/' + k] = payload[k];
            });
            if (payload.teamName !== 'Solo' && reason === 'teams_max') {
                updates['teams/' + payload.teamName + '/waitlisted'] = true;
                updates['teams/' + payload.teamName + '/waitlistAt'] = wAt;
            }

            localStorage.setItem('presta_player_session', JSON.stringify(player));
            localStorage.setItem('buzz_lastProfile', JSON.stringify({ pseudo: player.pseudo, avatar: player.avatar }));

            rRef.update(updates).then(function() {
                if (typeof logEvent === 'function' && (!pRecord || !pRecord.waitlisted)) {
                    logEvent('SYSTEM', '⏳ ' + payload.name + ' placé en liste d\'attente (' + (reason || 'room_full') + ')');
                }
                navigateTo('step-waitlist', false);
                requestWakeLock();
                refreshWaitlistScreenUI();
            });
        }

        window.__buzHandleResumeOrLaunch = function(ctxArg, existingPlayerSnap, isResumeFromReconnect) {
            var rRef = (ctxArg && ctxArg.roomRef) ? ctxArg.roomRef : roomRef;
            var uid = (ctxArg && ctxArg.myUserID) ? ctxArg.myUserID : myUserID;
            if (!rRef || !uid) return;

            attachLiveQueueWatchers();

            rRef.once('value', function(roomSnap) {
                var rData = roomSnap.val() || {};
                if (rData.settings) roomSettings = rData.settings;
                var allP = rData.players || {};
                var allT = rData.teams || {};
                livePlayersMap = allP;
                liveTeamsMap = allT;

                var meExisting = allP[uid] || existingPlayerSnap || null;
                var lim = getRoomLimitsClient();

                if (lim.gameMode === 'team_only' && player.team === 'Solo') {
                    alert("⚠️ L'animateur exige des équipes pour cette partie !\nCrée ou rejoins un clan pour continuer.");
                    document.getElementById('overlay-settings').style.display = 'none';
                    goToTeamAction();
                    return;
                }
                if (lim.isSolo && player.team !== 'Solo') {
                    player.team = 'Solo';
                    player.teamIcon = '';
                    isCaptain = false;
                }

                var seat = evaluateSeatAvailability(allP, allT, uid, player.team);
                if (!seat.allowed) {
                    enterWaitlistMode(rRef, uid, meExisting, seat.reason, true);
                    return;
                }

                // Place disponible ! On installe le joueur en Actif sur le Buzzer
                window.__buzIsWaitlistedMode = false;
                var trueTime = Date.now() + ((typeof serverTimeOffset === 'number') ? serverTimeOffset : 0);
                var currentPoints = (meExisting && typeof meExisting.pts === 'number') ? meExisting.pts : 0;
                player.pts = currentPoints;

                // Vérifie le capitanat si en équipe
                var becomeCaptain = isCaptain;
                if (player.team !== 'Solo') {
                    var otherActiveCap = false;
                    Object.keys(allP).forEach(function(k) {
                        if (k !== uid && allP[k] && allP[k].teamName === player.team && allP[k].active !== false && !allP[k].waitlisted && !allP[k].banned && allP[k].isCaptain) {
                            otherActiveCap = true;
                        }
                    });
                    becomeCaptain = !otherActiveCap;
                    isCaptain = becomeCaptain;
                } else {
                    becomeCaptain = false;
                    isCaptain = false;
                }

                var upd = {};
                upd['players/' + uid + '/name'] = player.pseudo;
                upd['players/' + uid + '/pts'] = currentPoints;
                upd['players/' + uid + '/avatar'] = player.avatar;
                upd['players/' + uid + '/teamName'] = player.team;
                upd['players/' + uid + '/teamIcon'] = player.teamIcon || '';
                upd['players/' + uid + '/active'] = true;
                upd['players/' + uid + '/waitlisted'] = null;
                upd['players/' + uid + '/waitlistAt'] = null;
                upd['players/' + uid + '/waitlistReason'] = null;
                upd['players/' + uid + '/banned'] = false;
                upd['players/' + uid + '/isCaptain'] = becomeCaptain;
                upd['players/' + uid + '/sessionID'] = window.mySessionID;
                upd['players/' + uid + '/lastSeen'] = firebase.database.ServerValue.TIMESTAMP;
                if (!meExisting || !meExisting.joinTimestamp) {
                    upd['players/' + uid + '/joinTimestamp'] = trueTime;
                } else if (isResumeFromReconnect) {
                    upd['players/' + uid + '/reconnectedAt'] = firebase.database.ServerValue.TIMESTAMP;
                }

                if (player.team !== 'Solo' && allT[player.team]) {
                    upd['teams/' + player.team + '/active'] = true;
                    upd['teams/' + player.team + '/waitlisted'] = null;
                    upd['teams/' + player.team + '/waitlistAt'] = null;
                    upd['teams/' + player.team + '/autoSleeping'] = null;
                }

                localStorage.setItem('presta_player_session', JSON.stringify(player));
                localStorage.setItem('buzz_lastProfile', JSON.stringify({ pseudo: player.pseudo, avatar: player.avatar }));

                rRef.update(upd).then(function() {
                    if (!isResumeFromReconnect && becomeCaptain && player.team !== 'Solo') {
                        alert('👑 Bonne nouvelle ! Vous avez été promu Capitaine de l\'équipe ' + player.team + ' !\n\n💡 Cliquez sur la couronne 👑 en haut de l\'écran pour gérer votre équipe.');
                    }
                    updateGameHeader();
                    navigateTo('step-game');
                    requestWakeLock();
                    startBuzzer();
                });
            });
        };

        // Appelé par patch-player.js quand un téléphone déverrouille son écran (retour de veille)
        window.__buzRequestActiveSeatOrQueue = function(ctxArg, pSnap, fromReturn) {
            var rRef = (ctxArg && ctxArg.roomRef) ? ctxArg.roomRef : roomRef;
            var uid = (ctxArg && ctxArg.myUserID) ? ctxArg.myUserID : myUserID;
            if (!rRef || !uid) return;

            var stepWait = document.getElementById('step-waitlist');
            if (window.__buzIsWaitlistedMode || (pSnap && pSnap.waitlisted === true) || (stepWait && stepWait.classList.contains('active'))) {
                // Il était déjà en file d'attente : vérifie s'il y a de la place maintenant, sinon maintient son rang !
                rRef.once('value', function(rSnap) {
                    var rData = rSnap.val() || {};
                    if (rData.settings) roomSettings = rData.settings;
                    var allP = rData.players || {};
                    var allT = rData.teams || {};
                    var meNow = allP[uid] || pSnap;
                    if (!meNow || meNow.banned) return;
                    var seat = evaluateSeatAvailability(allP, allT, uid, meNow.teamName || player.team);
                    if (seat.allowed) {
                        window.__buzHandleResumeOrLaunch(ctxArg, meNow, true);
                    } else {
                        enterWaitlistMode(rRef, uid, meNow, seat.reason, true);
                    }
                });
                return;
            }

            // Il revenait du buzzer après avoir été mis inactif (veille > 7s) :
            // si quelqu'un a pris sa place pendant sa pause et que la jauge est pleine -> file d'attente !
            rRef.once('value', function(rSnap) {
                var rData = rSnap.val() || {};
                if (rData.settings) roomSettings = rData.settings;
                var allP = rData.players || {};
                var allT = rData.teams || {};
                var meNow = allP[uid] || pSnap;
                if (!meNow || meNow.banned || meNow.kickedByMj) return;

                var seat = evaluateSeatAvailability(allP, allT, uid, meNow.teamName || player.team);
                if (!seat.allowed) {
                    enterWaitlistMode(rRef, uid, meNow, seat.reason, false);
                } else {
                    var upd = {
                        active: true,
                        waitlisted: null,
                        waitlistReason: null,
                        lastSeen: firebase.database.ServerValue.TIMESTAMP,
                        manualReactivated: null
                    };
                    if (fromReturn) upd.reconnectedAt = firebase.database.ServerValue.TIMESTAMP;
                    rRef.child('players/' + uid).update(upd);
                    if (fromReturn && typeof window.logEvent === 'function') {
                        try { window.logEvent('NETWORK', '📈 ' + (meNow.name || player.pseudo) + ' est revenu sur la page du jeu'); } catch (e) {}
                    }
                }
            });
        };

        // 5. Surcharge de `launchGame` et `finishEdit` pour passer systématiquement par le contrôle des 3 jauges
        if (typeof window.launchGame === 'function') {
            var origLaunchGameQ = window.launchGame;
            window.launchGame = function(isReconnect) {
                if (!window.__buzHasAnyRoomLimit()) {
                    return origLaunchGameQ.apply(this, arguments);
                }
                // Vérifie d'abord la règle Photo obligatoire via patch-player si nécessaire
                if (roomSettings && roomSettings.requirePhoto === true) {
                    var av = (player && player.avatar) ? String(player.avatar).trim() : '';
                    var validPhoto = av.length > 30 && av.indexOf('api.dicebear.com') === -1 && av.indexOf('data:image/svg') !== 0 && av !== APP_CONFIG.LOGO_URL && av !== APP_CONFIG.LOGO_BUZTAPUCE && av !== window.mjLogoUrl;
                    var meSnap = livePlayersMap[myUserID];
                    if (!validPhoto && !(meSnap && meSnap.avatarCensored === true)) {
                        return origLaunchGameQ.apply(this, arguments);
                    }
                }
                window.__buzHandleResumeOrLaunch({ roomRef: roomRef, roomID: roomID, myUserID: myUserID }, null, !!isReconnect);
            };
        }

        if (typeof window.finishEdit === 'function') {
            var origFinishEditQ = window.finishEdit;
            window.finishEdit = function(stayInMenu) {
                if (!window.__buzHasAnyRoomLimit()) {
                    return origFinishEditQ.apply(this, arguments);
                }
                // Si le joueur vient de changer de mode / d'équipe pendant l'édition, vérifie la jauge de sa nouvelle équipe !
                localStorage.setItem('presta_player_session', JSON.stringify(player));
                localStorage.setItem('buzz_lastProfile', JSON.stringify({ pseudo: player.pseudo, avatar: player.avatar }));
                updateGameHeader();
                if (roomRef && myUserID) {
                    roomRef.once('value', function(rSnap) {
                        var rData = rSnap.val() || {};
                        var allP = rData.players || {};
                        var allT = rData.teams || {};
                        var meNow = allP[myUserID] || null;
                        var seat = evaluateSeatAvailability(allP, allT, myUserID, player.team);
                        if (!seat.allowed) {
                            isEditing = false;
                            document.getElementById('overlay-settings').style.display = 'none';
                            enterWaitlistMode(roomRef, myUserID, meNow, seat.reason, true);
                        } else {
                            origFinishEditQ.call(window, stayInMenu);
                        }
                    });
                    return;
                }
                return origFinishEditQ.apply(this, arguments);
            };
        }

        // 6. Liste des Équipes enrichie (« Rejoindre ton Clan ») + Création d'équipe intelligente
        function renderEnhancedTeamsJoinList() {
            var list = document.getElementById('team-list');
            if (!list) return;
            list.innerHTML = '';

            var lim = getRoomLimitsClient();
            var countsAct = {};
            var countsWait = {};
            Object.keys(livePlayersMap || {}).forEach(function(uid) {
                var p = livePlayersMap[uid];
                if (!p || !p.teamName || p.teamName === 'Solo' || p.banned) return;
                if (p.waitlisted === true) countsWait[p.teamName] = (countsWait[p.teamName] || 0) + 1;
                else if (p.active !== false) countsAct[p.teamName] = (countsAct[p.teamName] || 0) + 1;
            });

            var validTeamsCount = 0;
            Object.keys(liveTeamsMap || {}).forEach(function(tName) {
                if (tName === 'Solo') return;
                var t = liveTeamsMap[tName];
                if (!t || t.banned === true) return;
                // Masque uniquement les équipes explicitement désactivées par le MJ (mais garde visibles les équipes en file d'attente !)
                if (t.active === false && t.waitlisted !== true) return;

                validTeamsCount++;
                var aC = countsAct[tName] || 0;
                var wC = countsWait[tName] || 0;
                var isFullTeam = (lim.maxPlayersPerTeam > 0 && aC >= lim.maxPlayersPerTeam);
                var isWaitTeam = (t.waitlisted === true || (aC === 0 && wC > 0));

                var pillHtml = '';
                if (isWaitTeam) {
                    pillHtml = '<span class="buz-team-pill wait">⏳ En attente' + (wC > 0 ? (' (' + wC + ')') : '') + '</span>';
                } else if (lim.maxPlayersPerTeam > 0) {
                    pillHtml = isFullTeam
                        ? ('<span class="buz-team-pill full">COMPLET (' + aC + '/' + lim.maxPlayersPerTeam + ')</span>')
                        : ('<span class="buz-team-pill ok">' + aC + '/' + lim.maxPlayersPerTeam + ' joueurs</span>');
                } else {
                    pillHtml = '<span class="buz-team-pill ok">' + aC + ' actif' + (aC > 1 ? 's' : '') + '</span>';
                }

                var div = document.createElement('div');
                div.className = 'team-card';
                div.style.cssText = 'background:rgba(255,255,255,0.1); padding:10px 12px; border-radius:10px; display:flex; align-items:center; gap:10px; cursor:pointer; border:1px solid ' + (isFullTeam ? 'rgba(248,113,113,0.4)' : 'rgba(255,255,255,0.12)') + ';';
                div.innerHTML = '<img src="' + (t.icon || '') + '" style="width:32px;height:32px;object-fit:contain;border-radius:6px;flex-shrink:0;"><b style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + tName + '</b>' + pillHtml;
                div.onclick = function() {
                    if (isFullTeam) {
                        if (!confirm('⚠️ L\'équipe « ' + tName + ' » est actuellement complète (' + aC + '/' + lim.maxPlayersPerTeam + ' joueurs).\n\nVeux-tu la rejoindre en liste d\'attente pour entrer dès qu\'un coéquipier fera une pause ?')) {
                            return;
                        }
                    }
                    joinTeam(tName, t.icon);
                };
                list.appendChild(div);
            });

            if (validTeamsCount === 0) {
                list.innerHTML = '<div style="text-align:center; color:#aaa; padding:12px;">Aucune équipe disponible. Créez la première !</div>';
            }
        }

        if (typeof window.loadTeamsList === 'function') {
            window.loadTeamsList = function() {
                attachLiveQueueWatchers();
                if (typeof teamListRef !== 'undefined' && teamListRef && teamListCallback) {
                    try { teamListRef.off('value', teamListCallback); } catch (e) {}
                }
                renderEnhancedTeamsJoinList();
            };
        }

        if (typeof window.createNewTeam === 'function') {
            window.createNewTeam = function() {
                var nameInp = document.getElementById('new-team-name');
                var name = nameInp ? nameInp.value.trim() : '';
                var badRe = new RegExp('[.#$\\\\[\\\\]/]');
                if (badRe.test(name)) return alert('Les caractères suivants sont interdits : . # $ [ ] /');
                if (name.length < 2 || !selectedTeamCrest) return alert('Nom (2 caractères min.) et blason requis.');

                attachLiveQueueWatchers();
                roomRef.once('value', function(rSnap) {
                    var rData = rSnap.val() || {};
                    var allT = rData.teams || {};
                    var allP = rData.players || {};

                    if (allT[name] && allT[name].banned !== true) {
                        alert('⚠️ Une équipe porte déjà le nom « ' + name + ' » ! Rejoins-la ou choisis un autre nom.');
                        return;
                    }

                    var lim = getRoomLimitsClient();
                    var activeTeamMap = {};
                    Object.keys(allP).forEach(function(uid) {
                        var p = allP[uid];
                        if (p && p.active !== false && !p.waitlisted && !p.banned && p.teamName && p.teamName !== 'Solo') {
                            activeTeamMap[p.teamName] = true;
                        }
                    });
                    var curActiveTeams = Object.keys(activeTeamMap).length;
                    var mustWaitTeam = (!lim.isSolo && lim.maxTeams > 0 && curActiveTeams >= lim.maxTeams);

                    var teamPayload = {
                        icon: selectedTeamCrest,
                        active: true
                    };
                    if (mustWaitTeam) {
                        teamPayload.waitlisted = true;
                        teamPayload.waitlistAt = Date.now() + ((typeof serverTimeOffset === 'number') ? serverTimeOffset : 0);
                    }

                    var finalizeCreate = function() {
                        logEvent('SYSTEM', '🛡️ Joueur ' + player.pseudo + ' a créé l\'équipe ' + name + (mustWaitTeam ? ' (en file d\'attente)' : ''));
                        roomRef.child('teams/' + name).set(teamPayload).then(function() {
                            if (mustWaitTeam) {
                                alert('⏳ Le quota de ' + lim.maxTeams + ' équipes en jeu est atteint.\n\nTon équipe « ' + name + ' » est créée en Liste d\'Attente : tes coéquipiers peuvent déjà la rejoindre et vous entrerez automatiquement dès qu\'une table se libérera !');
                            }
                            joinTeam(name, selectedTeamCrest);
                        });
                    };

                    if (selectedTeamCrest.indexOf('data:image/jpeg') === 0) {
                        roomRef.child('library').push(selectedTeamCrest).then(finalizeCreate);
                    } else {
                        finalizeCreate();
                    }
                });
            };
        }

        if (typeof window.checkRoomAndStart === 'function') {
            var origCheckStartQ = window.checkRoomAndStart;
            window.checkRoomAndStart = function() {
                var res = origCheckStartQ.apply(this, arguments);
                setTimeout(attachLiveQueueWatchers, 200);
                return res;
            };
        }

        injectWaitlistScreenAndStyles();
        setTimeout(attachLiveQueueWatchers, 350);
    }

    function bootPlayerQueuePatch() {
        if (document.getElementById('step-game') && document.getElementById('btn-buzz') && typeof window.launchGame === 'function') {
            initPlayerQueueModule();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootPlayerQueuePatch, false);
    } else {
        bootPlayerQueuePatch();
    }
})();
