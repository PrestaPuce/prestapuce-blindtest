/* ============================================================================
 * MODULE ÉCRAN GÉANT SCORES — patch-scores.js (v1.197)
 * - Propulseur Plein Écran Synchrone sans bordure sur Écran 2 & Télémétrie
 * - Synchronisation instantanée du Zoom QR Code (Firebase + BroadcastChannel)
 * - Verrouillage strict du Podium et des Confettis avant la Fin de partie
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_SCORES_PATCH_LOADED) return;
    window.__BUZ_SCORES_PATCH_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);

    function parseScoresVerNum(v) {
        if (!v) return 0;
        var m = String(v).replace(/^v/i, '').trim().match(/^(\d+)\.(\d+)/);
        if (!m) return 0;
        return parseInt(m[1], 10) * 10000 + parseInt(m[2], 10);
    }

    function enforceScoresVersionDisplay() {
        if (typeof APP_CONFIG === 'undefined' || !APP_CONFIG.VERSIONS || !APP_CONFIG.VERSIONS.SCORES) return;
        var targetRaw = String(APP_CONFIG.VERSIONS.SCORES).replace(/^v/i, '').trim();
        var targetNum = parseScoresVerNum(targetRaw);
        var vDisp = document.getElementById('version-display');
        if (vDisp) {
            var curNum = parseScoresVerNum(vDisp.innerText);
            if (curNum < targetNum) {
                vDisp.innerText = 'v' + targetRaw;
                document.title = "Scores - Presta'Puce (v" + targetRaw + ")";
            }
        }
    }

    function initScoresRemoteReceiver() {
        enforceScoresVersionDisplay();
        var vDispNode = document.getElementById('version-display');
        if (vDispNode && typeof MutationObserver !== 'undefined') {
            new MutationObserver(function() {
                enforceScoresVersionDisplay();
            }).observe(vDispNode, { childList: true, characterData: true, subtree: true });
        }

        var urlParams = new URLSearchParams(window.location.search || '');
        var instanceType = urlParams.get('preview') === '1' ? 'preview' : (urlParams.get('clone1') === '1' ? 'clone1' : 'main');
        var wantAutoFs = (urlParams.get('autofs') === '1');
        var targetScrParam = parseInt(urlParams.get('targetScreen') || '0', 10);

        var geomState = {
            s1L: parseInt(urlParams.get('s1L') || '0', 10),
            s1T: parseInt(urlParams.get('s1T') || '0', 10),
            s1W: parseInt(urlParams.get('s1W') || '1920', 10),
            s1H: parseInt(urlParams.get('s1H') || '1080', 10),
            s2L: parseInt(urlParams.get('s2L') || '1920', 10),
            s2T: parseInt(urlParams.get('s2T') || '0', 10),
            s2W: parseInt(urlParams.get('s2W') || '1920', 10),
            s2H: parseInt(urlParams.get('s2H') || '1080', 10),
            s2AL: parseInt(urlParams.get('s2AL') || urlParams.get('s2L') || '1920', 10),
            s2AT: parseInt(urlParams.get('s2AT') || urlParams.get('s2T') || '0', 10),
            s2AW: parseInt(urlParams.get('s2AW') || urlParams.get('s2W') || '1920', 10),
            s2AH: parseInt(urlParams.get('s2AH') || urlParams.get('s2H') || '1040', 10)
        };
        var wasFullscreenOnScreen2 = false;
        var suppressAutoScreen2Restore = false;

        var bc = null;
        try {
            if (typeof BroadcastChannel !== 'undefined') {
                bc = new BroadcastChannel('buztapuce_screen2_ctrl');
            }
        } catch (e) {}

        var seenCmdIds = {};
        var isApplyingRemoteState = false;
        var lastHandledRelaunchSeq = 0;
        var scoresScreenDetails = null;
        var launcherVisible = false;

        // Si la permission multi-écrans a déjà été accordée côté MJ (même domaine), récupère les écrans sans popup
        if (instanceType === 'main' && typeof window.getScreenDetails === 'function' && navigator.permissions && navigator.permissions.query) {
            navigator.permissions.query({ name: 'window-management' }).then(function(p) {
                if (p && p.state === 'granted') {
                    window.getScreenDetails().then(function(det) {
                        scoresScreenDetails = det;
                        emitTelemetry(false);
                    }).catch(function() {});
                }
            }).catch(function() {});
        }

        function getScoresRoomId() {
            if (typeof roomID !== 'undefined' && roomID) return String(roomID);
            return urlParams.get('room') || '';
        }

        // En mode Miniature Régie ou Duplication Écran 1 : masque les boutons Plein Écran parasites & coupe tout son éventuel
        if (instanceType === 'preview' || instanceType === 'clone1') {
            var hideSt = document.createElement('style');
            hideSt.textContent = '#fs-restore-pill, #btn-fullscreen { display: none !important; }';
            document.head.appendChild(hideSt);
            if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype && typeof HTMLMediaElement.prototype.play === 'function') {
                var origScoresPlay = HTMLMediaElement.prototype.play;
                HTMLMediaElement.prototype.play = function() {
                    this.muted = true;
                    return origScoresPlay.apply(this, arguments);
                };
            }
        }

        function setExplicitQrZoom(zoomed) {
            var qrBox = document.getElementById('qr-box');
            var blurOv = document.getElementById('blur-overlay');
            if (!qrBox || !blurOv) return;
            var podScreen = document.getElementById('podium-screen');
            var onPodium = !!(podScreen && podScreen.style.display === 'flex');

            if (zoomed) {
                if (!onPodium) {
                    qrBox.style.display = 'block';
                    blurOv.style.display = 'block';
                }
                qrBox.classList.add('zoomed');
                blurOv.classList.add('active');
            } else {
                qrBox.classList.remove('zoomed');
                blurOv.classList.remove('active');
            }
            emitTelemetry(false);
        }

        // Synchronise les clics directs effectués sur scores.html (ou Clone 1 / PiP) vers Firebase & les autres écrans
        function syncGiantBuzzerSoloVisibility() {
            var gTeamEl = document.getElementById('giant-buzzer-team');
            if (!gTeamEl) return;
            var rowEl = gTeamEl.parentNode;
            var isSoloOnly = !!(window.roomSettings && window.roomSettings.gameMode === 'solo_only');
            if (isSoloOnly) {
                gTeamEl.style.display = 'none';
                if (rowEl && rowEl.id !== 'giant-buzzer-display') rowEl.style.display = 'none';
            } else {
                gTeamEl.style.display = '';
                if (rowEl && rowEl.id !== 'giant-buzzer-display') rowEl.style.display = 'flex';
            }
        }

        function withFilteredWaitlistScores(fn, selfObj, args) {
            if (typeof scoresData === 'undefined' || typeof teamsData === 'undefined') {
                return fn.apply(selfObj, args);
            }
            var origScores = scoresData;
            var origTeams = teamsData;
            try {
                var filteredScores = {};
                var teamHasScoredMember = {};
                Object.keys(origScores || {}).forEach(function(uid) {
                    var p = origScores[uid];
                    if (!p) return;
                    // Masque sur l'écran géant un joueur en liste d'attente qui n'a pas encore marqué de point
                    if (p.waitlisted === true && (p.pts || 0) <= 0) {
                        return;
                    }
                    filteredScores[uid] = p;
                    if (p.teamName && p.teamName !== 'Solo' && (p.pts || 0) > 0) {
                        teamHasScoredMember[p.teamName] = true;
                    }
                });

                var filteredTeams = {};
                Object.keys(origTeams || {}).forEach(function(tKey) {
                    var t = origTeams[tKey];
                    if (!t) return;
                    // Masque une équipe en liste d'attente qui a 0 point
                    if (t.waitlisted === true && (t.bonus || 0) <= 0 && (t.frozenScore || 0) <= 0 && !teamHasScoredMember[tKey]) {
                        return;
                    }
                    filteredTeams[tKey] = t;
                });

                scoresData = filteredScores;
                teamsData = filteredTeams;
                return fn.apply(selfObj, args);
            } finally {
                scoresData = origScores;
                teamsData = origTeams;
            }
        }

        function hookNativeScoresFunctions() {
            if (typeof window.calculateGlobalScores === 'function' && !window.__calcGlobalHookedV197) {
                window.__calcGlobalHookedV197 = true;
                var origCalcGlobal = window.calculateGlobalScores;
                window.calculateGlobalScores = function() {
                    return withFilteredWaitlistScores(origCalcGlobal, this, arguments);
                };
            }

            if (typeof window.updateDisplay === 'function' && !window.__updDispHookedV196) {
                window.__updDispHookedV196 = true;
                var origUpdateDisplay = window.updateDisplay;
                window.updateDisplay = function() {
                    var res = withFilteredWaitlistScores(origUpdateDisplay, this, arguments);
                    syncGiantBuzzerSoloVisibility();
                    return res;
                };
                syncGiantBuzzerSoloVisibility();
            }

            if (typeof window.toggleQRZoom === 'function' && !window.__qrHookedV191) {
                window.__qrHookedV191 = true;
                var origToggleQr = window.toggleQRZoom;
                window.__orig_toggleQRZoom = origToggleQr;
                window.toggleQRZoom = function() {
                    var res = origToggleQr.apply(this, arguments);
                    if (!isApplyingRemoteState) {
                        var qrBox = document.getElementById('qr-box');
                        var nowZ = !!(qrBox && qrBox.classList.contains('zoomed'));
                        var rId = getScoresRoomId();
                        if (rId && typeof db !== 'undefined' && db) {
                            try { db.ref('rooms/' + rId + '/screenControl').update({ qrZoomed: nowZ, updatedAt: Date.now() }); } catch (e) {}
                        }
                        if (bc) {
                            try {
                                bc.postMessage({
                                    type: 'MJ_CMD',
                                    cmdId: 'local_qr_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
                                    fromInstance: instanceType,
                                    action: 'SET_QR_ZOOM',
                                    roomID: rId,
                                    payload: { zoomed: nowZ },
                                    ts: Date.now()
                                });
                            } catch (e) {}
                        }
                        emitTelemetry(false);
                    }
                    return res;
                };
            }

            function isScoresEndGameActive() {
                return (typeof isGameFinished !== 'undefined' && isGameFinished === true) ||
                       (typeof currentGameState !== 'undefined' && currentGameState === 'endGame');
            }
            window.__isScoresEndGameActive = isScoresEndGameActive;

            ['showPodium', 'showLeaderboard', 'relaunchPodiumAnimation'].forEach(function(fn) {
                if (typeof window[fn] === 'function' && !window['__hookedV191_' + fn]) {
                    window['__hookedV191_' + fn] = true;
                    var origFn = window[fn];
                    window['__orig_' + fn] = function() {
                        if ((fn === 'showPodium' || fn === 'relaunchPodiumAnimation') && !isScoresEndGameActive()) {
                            return;
                        }
                        return origFn.apply(this, arguments);
                    };
                    window[fn] = function() {
                        if ((fn === 'showPodium' || fn === 'relaunchPodiumAnimation') && !isScoresEndGameActive()) {
                            return;
                        }
                        var r = origFn.apply(this, arguments);
                        if (!isApplyingRemoteState && (instanceType === 'clone1' || instanceType === 'preview')) {
                            var rId = getScoresRoomId();
                            var actMap = { showPodium: 'SHOW_PODIUM', showLeaderboard: 'SHOW_LEADERBOARD', relaunchPodiumAnimation: 'RELAUNCH_PODIUM' };
                            if (bc) {
                                try {
                                    bc.postMessage({
                                        type: 'MJ_CMD',
                                        cmdId: 'local_' + fn + '_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
                                        fromInstance: instanceType,
                                        action: actMap[fn],
                                        roomID: rId,
                                        payload: {},
                                        ts: Date.now()
                                    });
                                } catch (e) {}
                            }
                        }
                        emitTelemetry(false);
                        return r;
                    };
                }
            });
        }
        hookNativeScoresFunctions();
        setTimeout(hookNativeScoresFunctions, 250);

        // Écouteur temps réel Firebase sur rooms/{roomID}/screenControl (garantit 100% de réussite du Zoom QR et Podium)
        var attachedCtrlRoom = '';
        function ensureScoresFirebaseControlWatcher() {
            var rId = getScoresRoomId();
            if (!rId || attachedCtrlRoom === rId || typeof db === 'undefined' || !db) return;
            attachedCtrlRoom = rId;

            var initialSnap = true;
            db.ref('rooms/' + rId + '/screenControl').on('value', function(snap) {
                var sc = snap.val();
                if (!sc) {
                    initialSnap = false;
                    return;
                }
                isApplyingRemoteState = true;
                try {
                    if (typeof sc.qrZoomed === 'boolean') {
                        setExplicitQrZoom(sc.qrZoomed);
                    }
                    if (!initialSnap && (typeof isGameFinished !== 'undefined' && isGameFinished)) {
                        if (sc.relaunchSeq && sc.relaunchSeq !== lastHandledRelaunchSeq) {
                            lastHandledRelaunchSeq = sc.relaunchSeq;
                            var rel = window.__orig_relaunchPodiumAnimation || window.relaunchPodiumAnimation;
                            if (typeof rel === 'function') rel();
                        } else if (sc.podiumView === 'podium') {
                            var pod = window.__orig_showPodium || window.showPodium;
                            var podEl = document.getElementById('podium-screen');
                            if (typeof pod === 'function' && (!podEl || podEl.style.display !== 'flex')) pod();
                        } else if (sc.podiumView === 'leaderboard') {
                            var lb = window.__orig_showLeaderboard || window.showLeaderboard;
                            var podEl2 = document.getElementById('podium-screen');
                            if (typeof lb === 'function' && podEl2 && podEl2.style.display === 'flex') lb();
                        }
                    } else if (initialSnap && sc.relaunchSeq) {
                        lastHandledRelaunchSeq = sc.relaunchSeq;
                    }
                } finally {
                    isApplyingRemoteState = false;
                    initialSnap = false;
                    emitTelemetry(false);
                }
            });
        }
        ensureScoresFirebaseControlWatcher();
        setTimeout(ensureScoresFirebaseControlWatcher, 300);

        function isTrulyBorderlessFullscreen() {
            return !!(document.fullscreenElement || document.webkitFullscreenElement);
        }

        function detectIfOnSecondaryScreen() {
            if (launcherVisible) return false;
            try {
                if (scoresScreenDetails && scoresScreenDetails.screens && scoresScreenDetails.screens.length > 1 && scoresScreenDetails.currentScreen) {
                    var cs = scoresScreenDetails.currentScreen;
                    return (Math.abs(cs.availLeft - geomState.s1L) > 80 || Math.abs(cs.availTop - geomState.s1T) > 80);
                }
                var centerX = (window.screenX || 0) + Math.round((window.outerWidth || 800) / 2);
                var centerY = (window.screenY || 0) + Math.round((window.outerHeight || 600) / 2);
                if (centerX < geomState.s1L - 50 || centerX > (geomState.s1L + geomState.s1W + 50) ||
                    centerY < geomState.s1T - 50 || centerY > (geomState.s1T + geomState.s1H + 50)) {
                    return true;
                }
            } catch (e) {}
            return false;
        }

        function emitTelemetry(isClosing) {
            if (!bc || instanceType !== 'main') return;
            try {
                var qrBox = document.getElementById('qr-box');
                var podScreen = document.getElementById('podium-screen');
                bc.postMessage({
                    type: 'SCORES_TELEMETRY',
                    instanceType: instanceType,
                    closing: !!isClosing,
                    roomID: getScoresRoomId(),
                    fullscreen: isTrulyBorderlessFullscreen(),
                    domFullscreen: !!(document.fullscreenElement || document.webkitFullscreenElement),
                    onScreen2: detectIfOnSecondaryScreen(),
                    qrZoomed: !!(qrBox && qrBox.classList.contains('zoomed')),
                    isGameFinished: (typeof isGameFinished !== 'undefined') ? !!isGameFinished : false,
                    podiumVisible: !!(podScreen && podScreen.style.display === 'flex'),
                    winX: window.screenX || 0,
                    winY: window.screenY || 0,
                    winW: window.outerWidth || 0,
                    winH: window.outerHeight || 0,
                    ts: Date.now()
                });
            } catch (e) {}
        }

        // Recherche l'objet Screen secondaire dans scoresScreenDetails
        function findExternalScreenObject(details) {
            if (!details || !details.screens || details.screens.length < 2) return null;
            for (var i = 0; i < details.screens.length; i++) {
                var s = details.screens[i];
                if (Math.abs(s.availLeft - geomState.s1L) > 80 || Math.abs(s.availTop - geomState.s1T) > 80) {
                    return s;
                }
            }
            for (var j = 0; j < details.screens.length; j++) {
                if (details.screens[j] !== details.currentScreen) {
                    return details.screens[j];
                }
            }
            return details.screens[details.screens.length - 1];
        }

        function syncWindowedFullscreenPillVisibility() {
            if (instanceType !== 'main') return;
            var pill = document.getElementById('fs-restore-pill');
            if (!pill) return;
            var roomActive = !!getScoresRoomId();
            if (isTrulyBorderlessFullscreen() || launcherVisible || !roomActive) {
                pill.style.display = 'none';
            } else {
                pill.style.display = 'inline-flex';
            }
        }

        // Support Safari Mac (webkitRequestFullscreen) + Chrome/Edge/Firefox sur le bouton natif toggleFullScreen
        if (instanceType === 'main' && typeof window.toggleFullScreen === 'function' && !window.__patchedSafariFs) {
            window.__patchedSafariFs = true;
            window.toggleFullScreen = function() {
                var docEl = document.documentElement;
                if (!isTrulyBorderlessFullscreen()) {
                    var ext = findExternalScreenObject(scoresScreenDetails);
                    var reqFn = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
                    if (reqFn) {
                        try {
                            var p = (ext && docEl.requestFullscreen) ? docEl.requestFullscreen({ screen: ext }) : reqFn.call(docEl);
                            if (p && typeof p.then === 'function') {
                                p.then(function() { syncWindowedFullscreenPillVisibility(); emitTelemetry(false); }).catch(function() {});
                            }
                        } catch (e) {
                            try { reqFn.call(docEl); } catch (err) {}
                        }
                    }
                } else {
                    var exitFn = document.exitFullscreen || document.webkitExitFullscreen;
                    if (exitFn) {
                        try { exitFn.call(document); } catch (e) {}
                    }
                }
            };
        }

        function hideFsLauncherOverlay() {
            launcherVisible = false;
            var ov = document.getElementById('s2-fs-launcher-overlay');
            if (ov) ov.style.display = 'none';
            syncWindowedFullscreenPillVisibility();
        }

        function executeTrueFullscreenJump() {
            var docEl = document.documentElement;
            var extScr = findExternalScreenObject(scoresScreenDetails);

            // CAS 1 : Chrome / Edge avec permission Multi-Écrans déjà acquise -> saut 100 % synchrone vers l'Écran 2 sans bordure !
            if (extScr && docEl.requestFullscreen) {
                hideFsLauncherOverlay();
                docEl.requestFullscreen({ screen: extScr }).then(function() {
                    syncWindowedFullscreenPillVisibility();
                    emitTelemetry(false);
                }).catch(function() {
                    try {
                        window.moveTo(extScr.left, extScr.top);
                        window.resizeTo(extScr.width, extScr.height);
                    } catch (e) {}
                    docEl.requestFullscreen().then(function() {
                        syncWindowedFullscreenPillVisibility();
                        emitTelemetry(false);
                    }).catch(function() {
                        syncWindowedFullscreenPillVisibility();
                        emitTelemetry(false);
                    });
                });
                return;
            }

            // CAS 2 : Chrome / Edge mais permission Multi-Écrans pas encore demandée
            if (typeof window.getScreenDetails === 'function') {
                window.getScreenDetails().then(function(details) {
                    scoresScreenDetails = details;
                    var ext2 = findExternalScreenObject(details);
                    if (ext2 && docEl.requestFullscreen) {
                        hideFsLauncherOverlay();
                        docEl.requestFullscreen({ screen: ext2 }).then(function() {
                            syncWindowedFullscreenPillVisibility();
                            emitTelemetry(false);
                        }).catch(function() {
                            launcherVisible = true;
                            var ov = document.getElementById('s2-fs-launcher-overlay');
                            if (ov) ov.style.display = 'flex';
                            var msgEl = document.getElementById('s2-fs-helper-msg');
                            if (msgEl) msgEl.innerHTML = '✅ Autorisation multi-écrans validée ! <b>Cliquez une dernière fois (ou Entrée)</b> pour verrouiller l\'Écran 2 sans bordure :';
                            var btn = document.getElementById('btn-launch-true-fs2');
                            if (btn) btn.focus();
                            emitTelemetry(false);
                        });
                    } else {
                        hideFsLauncherOverlay();
                        var rFn = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
                        if (rFn) rFn.call(docEl);
                        setTimeout(function() { syncWindowedFullscreenPillVisibility(); emitTelemetry(false); }, 200);
                    }
                }).catch(function() {
                    hideFsLauncherOverlay();
                    try {
                        window.moveTo(geomState.s2L, geomState.s2T);
                        window.resizeTo(geomState.s2W, geomState.s2H);
                    } catch (e) {}
                    var rFn2 = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
                    if (rFn2) {
                        try { rFn2.call(docEl); } catch (e) {}
                    }
                    setTimeout(function() { syncWindowedFullscreenPillVisibility(); emitTelemetry(false); }, 200);
                });
                return;
            }

            // CAS 3 : Safari (Mac) ou Firefox (pas d'API getScreenDetails)
            hideFsLauncherOverlay();
            try {
                window.moveTo(geomState.s2L, geomState.s2T);
                window.resizeTo(geomState.s2W, geomState.s2H);
            } catch (e) {}
            var safariReq = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
            if (safariReq) {
                try { safariReq.call(docEl); } catch (e) {}
            }
            setTimeout(function() { syncWindowedFullscreenPillVisibility(); emitTelemetry(false); }, 250);
        }

        function showFsLauncherOnScreen1() {
            if (instanceType !== 'main') return;
            if (isTrulyBorderlessFullscreen()) {
                hideFsLauncherOverlay();
                emitTelemetry(false);
                return;
            }
            launcherVisible = true;

            // Pré-charge immédiatement getScreenDetails si déjà autorisé pour que le clic soit 100% synchrone !
            if (!scoresScreenDetails && typeof window.getScreenDetails === 'function' && navigator.permissions && navigator.permissions.query) {
                navigator.permissions.query({ name: 'window-management' }).then(function(p) {
                    if (p && p.state === 'granted') {
                        window.getScreenDetails().then(function(det) { scoresScreenDetails = det; }).catch(function() {});
                    }
                }).catch(function() {});
            }

            var boxW = 580, boxH = 390;
            var cLeft = Math.round(geomState.s1L + (geomState.s1W - boxW) / 2);
            var cTop = Math.round(geomState.s1T + (geomState.s1H - boxH) / 2);
            try {
                window.moveTo(cLeft, cTop);
                window.resizeTo(boxW, boxH);
                window.focus();
            } catch (e) {}

            var hasMultiApi = (typeof window.getScreenDetails === 'function');
            var helperHtml = hasMultiApi
                ? 'Par sécurité navigateur, cliquez ci-dessous (ou appuyez sur <b>Entrée</b>) pour projeter et verrouiller les scores <b>100 % sans bordure</b> sur votre 2e écran :'
                : 'Sur Safari / Firefox : glissez cette carte sur votre 2e écran si besoin, puis cliquez ci-dessous (ou touche <b>Entrée</b>) pour verrouiller le <b>Plein Écran sans bordure</b> :';

            var ov = document.getElementById('s2-fs-launcher-overlay');
            if (!ov) {
                ov = document.createElement('div');
                ov.id = 's2-fs-launcher-overlay';
                ov.style.cssText = 'position:fixed; inset:0; z-index:999999; background:radial-gradient(circle at 50% 20%, #1e293b, #090d16); display:flex; flex-direction:column; align-items:center; justify-content:center; padding:24px 26px; text-align:center; box-sizing:border-box; border:3px solid #facc15;';
                ov.innerHTML = [
                    '<div style="font-size:1.08rem; font-weight:900; color:#facc15; margin-bottom:10px; letter-spacing:0.4px;">📺 PROJECTION PLEIN ÉCRAN (ÉCRAN 2)</div>',
                    '<div id="s2-fs-helper-msg" style="font-size:0.86rem; color:#e2e8f0; margin-bottom:18px; line-height:1.42; max-width:480px;">' + helperHtml + '</div>',
                    '<button type="button" id="btn-launch-true-fs2" style="width:100%; max-width:450px; padding:15px 18px; border-radius:12px; border:2px solid #4ade80; background:linear-gradient(135deg, #16a34a, #15803d); color:#ffffff; font-size:0.98rem; font-weight:900; cursor:pointer; box-shadow:0 10px 25px rgba(22,163,74,0.5); margin-bottom:12px;">⛶ PROJETER EN PLEIN ÉCRAN SUR L\'ÉCRAN 2</button>',
                    '<button type="button" id="btn-keep-win-s2" style="background:rgba(37,99,235,0.22); border:1px solid #60a5fa; color:#dbeafe; padding:8px 16px; border-radius:8px; font-size:0.8rem; font-weight:700; cursor:pointer;">🗗 Envoyer en mode fenêtre sur l\'Écran 2</button>'
                ].join('');
                document.body.appendChild(ov);

                document.getElementById('btn-launch-true-fs2').onclick = executeTrueFullscreenJump;

                document.getElementById('btn-keep-win-s2').onclick = function() {
                    hideFsLauncherOverlay();
                    var ext = findExternalScreenObject(scoresScreenDetails);
                    try {
                        window.moveTo(ext ? ext.availLeft : geomState.s2AL, ext ? ext.availTop : geomState.s2AT);
                        window.resizeTo(ext ? ext.availWidth : geomState.s2AW, ext ? ext.availHeight : geomState.s2AH);
                    } catch (e) {}
                    setTimeout(function() {
                        syncWindowedFullscreenPillVisibility();
                        emitTelemetry(false);
                    }, 150);
                };

                origDocAddEvent('keydown', function(ev) {
                    if (launcherVisible && (ev.key === 'Enter' || ev.key === ' ')) {
                        ev.preventDefault();
                        executeTrueFullscreenJump();
                    }
                }, false);
            } else {
                var msgNode = document.getElementById('s2-fs-helper-msg');
                if (msgNode) msgNode.innerHTML = helperHtml;
                ov.style.display = 'flex';
            }

            syncWindowedFullscreenPillVisibility();
            setTimeout(function() {
                var btn = document.getElementById('btn-launch-true-fs2');
                if (btn && launcherVisible) {
                    try { window.focus(); btn.focus(); } catch (e) {}
                }
            }, 60);
            emitTelemetry(false);
        }

        function tryAutoRequestFullscreenOrPrompt() {
            if (isTrulyBorderlessFullscreen()) {
                hideFsLauncherOverlay();
                emitTelemetry(false);
                return;
            }
            showFsLauncherOnScreen1();
        }

        function handleIncomingMjCommand(d) {
            if (!d || d.type !== 'MJ_CMD') return;
            if (d.cmdId) {
                if (seenCmdIds[d.cmdId]) return; // Empêche le double déclenchement BroadcastChannel + postMessage !
                seenCmdIds[d.cmdId] = true;
            }
            if (d.fromInstance && d.fromInstance === instanceType) return;

            if (instanceType === 'preview') {
                if (d.action !== 'SET_QR_ZOOM' && d.action !== 'TOGGLE_QR_ZOOM' && d.action !== 'SHOW_PODIUM' && d.action !== 'SHOW_LEADERBOARD' && d.action !== 'RELAUNCH_PODIUM') {
                    return;
                }
            }
            if (instanceType === 'clone1') {
                if (d.action !== 'SET_QR_ZOOM' && d.action !== 'TOGGLE_QR_ZOOM' && d.action !== 'SHOW_PODIUM' && d.action !== 'SHOW_LEADERBOARD' && d.action !== 'RELAUNCH_PODIUM' && d.action !== 'SWITCH_ROOM') {
                    return;
                }
            }

            var myRoom = getScoresRoomId();
            if (d.action === 'SWITCH_ROOM' && d.payload && d.payload.roomID) {
                if (String(d.payload.roomID) !== myRoom) {
                    var nextUrl = window.location.pathname + '?room=' + encodeURIComponent(d.payload.roomID) + '&ctrl=mj';
                    window.location.href = nextUrl;
                }
                return;
            }

            if (d.roomID && myRoom && String(d.roomID) !== myRoom) return;

            switch (d.action) {
                case 'PROMPT_FS_LAUNCHER':
                    if (d.payload) {
                        geomState.s1L = (typeof d.payload.s1Left === 'number') ? d.payload.s1Left : geomState.s1L;
                        geomState.s1T = (typeof d.payload.s1Top === 'number') ? d.payload.s1Top : geomState.s1T;
                        geomState.s1W = (typeof d.payload.s1Width === 'number') ? d.payload.s1Width : geomState.s1W;
                        geomState.s1H = (typeof d.payload.s1Height === 'number') ? d.payload.s1Height : geomState.s1H;
                        geomState.s2L = (typeof d.payload.s2Left === 'number') ? d.payload.s2Left : geomState.s2L;
                        geomState.s2T = (typeof d.payload.s2Top === 'number') ? d.payload.s2Top : geomState.s2T;
                        geomState.s2W = (typeof d.payload.s2Width === 'number') ? d.payload.s2Width : geomState.s2W;
                        geomState.s2H = (typeof d.payload.s2Height === 'number') ? d.payload.s2Height : geomState.s2H;
                        if (typeof d.payload.s2AvailLeft === 'number') geomState.s2AL = d.payload.s2AvailLeft;
                        if (typeof d.payload.s2AvailTop === 'number') geomState.s2AT = d.payload.s2AvailTop;
                        if (typeof d.payload.s2AvailWidth === 'number') geomState.s2AW = d.payload.s2AvailWidth;
                        if (typeof d.payload.s2AvailHeight === 'number') geomState.s2AH = d.payload.s2AvailHeight;
                    }
                    showFsLauncherOnScreen1();
                    break;

                case 'ENTER_FULLSCREEN':
                    tryAutoRequestFullscreenOrPrompt();
                    break;

                case 'EXIT_FULLSCREEN':
                    suppressAutoScreen2Restore = true;
                    wasFullscreenOnScreen2 = false;
                    hideFsLauncherOverlay();
                    var restoreAfterExit = function() {
                        if (d.payload && typeof d.payload.left === 'number') {
                            try {
                                window.moveTo(d.payload.left, d.payload.top);
                                window.resizeTo(d.payload.width, d.payload.height);
                            } catch (e) {}
                        }
                        setTimeout(function() {
                            suppressAutoScreen2Restore = false;
                            syncWindowedFullscreenPillVisibility();
                            emitTelemetry(false);
                        }, 140);
                    };
                    if (document.fullscreenElement && document.exitFullscreen) {
                        try {
                            document.exitFullscreen().then(restoreAfterExit).catch(restoreAfterExit);
                        } catch (e) { restoreAfterExit(); }
                    } else {
                        restoreAfterExit();
                    }
                    break;

                case 'MOVE_WINDOW':
                    suppressAutoScreen2Restore = true;
                    wasFullscreenOnScreen2 = false;
                    hideFsLauncherOverlay();
                    if (d.payload) {
                        targetScrParam = d.payload.targetScreen || targetScrParam;
                        var doMove = function() {
                            try {
                                window.moveTo(d.payload.left, d.payload.top);
                                window.resizeTo(d.payload.width, d.payload.height);
                            } catch (e) {}
                            setTimeout(function() {
                                suppressAutoScreen2Restore = false;
                                syncWindowedFullscreenPillVisibility();
                                emitTelemetry(false);
                            }, 160);
                        };
                        if (document.fullscreenElement && document.exitFullscreen) {
                            document.exitFullscreen().then(doMove).catch(doMove);
                        } else {
                            doMove();
                        }
                    }
                    break;

                case 'SET_QR_ZOOM':
                    isApplyingRemoteState = true;
                    try {
                        setExplicitQrZoom(!!(d.payload && d.payload.zoomed));
                    } finally {
                        isApplyingRemoteState = false;
                    }
                    break;

                case 'TOGGLE_QR_ZOOM':
                    isApplyingRemoteState = true;
                    try {
                        var qrBox = document.getElementById('qr-box');
                        var curZ = !!(qrBox && qrBox.classList.contains('zoomed'));
                        var nextZ = (d.payload && typeof d.payload.force === 'boolean') ? d.payload.force : !curZ;
                        setExplicitQrZoom(nextZ);
                    } finally {
                        isApplyingRemoteState = false;
                    }
                    break;

                case 'SHOW_PODIUM':
                    if (window.__isScoresEndGameActive && !window.__isScoresEndGameActive()) break;
                    isApplyingRemoteState = true;
                    try {
                        var podFn = window.__orig_showPodium || window.showPodium;
                        if (typeof podFn === 'function') podFn();
                    } finally {
                        isApplyingRemoteState = false;
                    }
                    emitTelemetry(false);
                    break;

                case 'SHOW_LEADERBOARD':
                    if (window.__isScoresEndGameActive && !window.__isScoresEndGameActive()) break;
                    isApplyingRemoteState = true;
                    try {
                        var lbFn = window.__orig_showLeaderboard || window.showLeaderboard;
                        if (typeof lbFn === 'function') lbFn();
                    } finally {
                        isApplyingRemoteState = false;
                    }
                    emitTelemetry(false);
                    break;

                case 'RELAUNCH_PODIUM':
                    if (window.__isScoresEndGameActive && !window.__isScoresEndGameActive()) break;
                    isApplyingRemoteState = true;
                    try {
                        var relFn = window.__orig_relaunchPodiumAnimation || window.relaunchPodiumAnimation;
                        var podFallback = window.__orig_showPodium || window.showPodium;
                        if (typeof relFn === 'function') relFn();
                        else if (typeof podFallback === 'function') podFallback();
                    } finally {
                        isApplyingRemoteState = false;
                    }
                    emitTelemetry(false);
                    break;

                case 'CLOSE_WINDOW':
                    emitTelemetry(true);
                    try { window.close(); } catch (e) {}
                    break;
            }
        }

        if (bc) {
            bc.onmessage = function(ev) {
                handleIncomingMjCommand(ev.data);
            };
        }
        window.addEventListener('message', function(ev) {
            handleIncomingMjCommand(ev.data);
        }, false);

        function restoreWindowedOnScreen2AfterEscape() {
            if (instanceType !== 'main') return;
            var ext = findExternalScreenObject(scoresScreenDetails);
            var wL = ext ? ext.availLeft : geomState.s2AL;
            var wT = ext ? ext.availTop : geomState.s2AT;
            var wW = ext ? ext.availWidth : geomState.s2AW;
            var wH = ext ? ext.availHeight : geomState.s2AH;

            var applyScreen2Win = function() {
                if (isTrulyBorderlessFullscreen() || launcherVisible) return;
                try {
                    window.moveTo(Math.round(wL), Math.round(wT));
                    window.resizeTo(Math.round(wW), Math.round(wH));
                } catch (e) {}
                syncWindowedFullscreenPillVisibility();
                emitTelemetry(false);
            };

            applyScreen2Win();
            setTimeout(applyScreen2Win, 70);
            setTimeout(applyScreen2Win, 200);
        }

        function onAnyFullscreenStateChange() {
            if (isTrulyBorderlessFullscreen()) {
                hideFsLauncherOverlay();
                if (detectIfOnSecondaryScreen() || targetScrParam === 2) {
                    wasFullscreenOnScreen2 = true;
                }
            } else if (wasFullscreenOnScreen2 && !suppressAutoScreen2Restore) {
                // Touche Échap pressée depuis le Plein Écran de l'Écran 2 :
                // on passe proprement en Mode Fenêtre sur l'Écran 2 au lieu de revenir sur l'Écran 1 !
                wasFullscreenOnScreen2 = false;
                restoreWindowedOnScreen2AfterEscape();
                return;
            }
            syncWindowedFullscreenPillVisibility();
            emitTelemetry(false);
        }

        origDocAddEvent('fullscreenchange', onAnyFullscreenStateChange, false);
        window.addEventListener('resize', function() {
            if (isTrulyBorderlessFullscreen()) hideFsLauncherOverlay();
            emitTelemetry(false);
        }, false);
        window.addEventListener('beforeunload', function() {
            emitTelemetry(true);
        }, false);

        function syncNativeFullscreenCleanUI() {
            if (instanceType !== 'main') return;
            if (isTrulyBorderlessFullscreen()) {
                hideFsLauncherOverlay();
                var pill = document.getElementById('fs-restore-pill');
                if (pill) pill.style.display = 'none';
                var fsBtn = document.getElementById('btn-fullscreen');
                if (fsBtn) fsBtn.classList.add('hide-ui');
            }
        }

        try {
            if (window.matchMedia) {
                var mqFs = window.matchMedia('(display-mode: fullscreen)');
                if (mqFs && typeof mqFs.addEventListener === 'function') {
                    mqFs.addEventListener('change', function() {
                        syncNativeFullscreenCleanUI();
                        emitTelemetry(false);
                    });
                }
            }
        } catch (e) {}

        origDocAddEvent('webkitfullscreenchange', onAnyFullscreenStateChange, false);

        if (wantAutoFs && instanceType === 'main') {
            showFsLauncherOnScreen1();
        } else if (instanceType === 'main') {
            setTimeout(syncWindowedFullscreenPillVisibility, 200);
        }

        emitTelemetry(false);
        setInterval(function() {
            enforceScoresVersionDisplay();
            ensureScoresFirebaseControlWatcher();
            syncWindowedFullscreenPillVisibility();
            emitTelemetry(false);
        }, 1500);
    }


    function bootScoresPatch() {
        if (document.getElementById('giant-buzzer-wrapper') && document.getElementById('podium-screen')) {
            initScoresRemoteReceiver();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootScoresPatch, false);
    } else {
        bootScoresPatch();
    }
})();
