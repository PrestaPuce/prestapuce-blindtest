/* ============================================================================
 * MODULE ÉCRAN GÉANT SCORES — patch-scores.js (v1.194)
 * - Propulseur Plein Écran Synchrone sans bordure sur Écran 2 & Télémétrie
 * - Synchronisation instantanée du Zoom QR Code (Firebase + BroadcastChannel)
 * - Verrouillage strict du Podium et des Confettis avant la Fin de partie
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_SCORES_PATCH_LOADED) return;
    window.__BUZ_SCORES_PATCH_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);

    function initScoresRemoteReceiver() {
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
            s2H: parseInt(urlParams.get('s2H') || '1080', 10)
        };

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
        function hookNativeScoresFunctions() {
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
            if (document.fullscreenElement || document.webkitFullscreenElement) return true;
            try {
                if (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) {
                    return true;
                }
                var sw = (window.screen && window.screen.width) ? window.screen.width : 0;
                var sh = (window.screen && window.screen.height) ? window.screen.height : 0;
                if (sw > 0 && sh > 0 && window.innerWidth >= sw - 6 && window.innerHeight >= sh - 6) {
                    return true;
                }
            } catch (e) {}
            return false;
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

        function hideFsLauncherOverlay() {
            launcherVisible = false;
            var ov = document.getElementById('s2-fs-launcher-overlay');
            if (ov) ov.style.display = 'none';
            var pill = document.getElementById('fs-restore-pill');
            if (pill && isTrulyBorderlessFullscreen()) pill.style.display = 'none';
        }

        function showFsLauncherOnScreen1() {
            if (instanceType !== 'main') return;
            if (isTrulyBorderlessFullscreen()) {
                hideFsLauncherOverlay();
                emitTelemetry(false);
                return;
            }
            launcherVisible = true;
            var boxW = 520, boxH = 290;
            var cLeft = Math.round(geomState.s1L + (geomState.s1W - boxW) / 2);
            var cTop = Math.round(geomState.s1T + (geomState.s1H - boxH) / 2);
            try {
                window.moveTo(cLeft, cTop);
                window.resizeTo(boxW, boxH);
                window.focus();
            } catch (e) {}

            var ov = document.getElementById('s2-fs-launcher-overlay');
            if (!ov) {
                ov = document.createElement('div');
                ov.id = 's2-fs-launcher-overlay';
                ov.style.cssText = 'position:fixed; inset:0; z-index:999999; background:radial-gradient(circle at 50% 20%, #1e293b, #090d16); display:flex; flex-direction:column; align-items:center; justify-content:center; padding:20px; text-align:center; box-sizing:border-box; border:3px solid #facc15;';
                ov.innerHTML = [
                    '<div style="font-size:1.05rem; font-weight:900; color:#facc15; margin-bottom:8px; letter-spacing:0.4px;">📺 VERROUILLAGE PLEIN ÉCRAN (ÉCRAN 2)</div>',
                    '<div id="s2-fs-helper-msg" style="font-size:0.84rem; color:#e2e8f0; margin-bottom:16px; line-height:1.35; max-width:440px;">1 seul clic ci-dessous verrouille le tableau des scores <b>100 % sans bordure</b> sur votre 2e écran :</div>',
                    '<button type="button" id="btn-launch-true-fs2" style="width:100%; max-width:420px; padding:14px 18px; border-radius:12px; border:2px solid #4ade80; background:linear-gradient(135deg, #16a34a, #15803d); color:#ffffff; font-size:0.98rem; font-weight:900; cursor:pointer; box-shadow:0 10px 25px rgba(22,163,74,0.5); margin-bottom:10px;">⛶ ACTIVER LE PLEIN ÉCRAN SUR L\'ÉCRAN 2</button>',
                    '<button type="button" id="btn-keep-win-s2" style="background:transparent; border:1px solid rgba(148,163,184,0.5); color:#cbd5e1; padding:7px 14px; border-radius:8px; font-size:0.78rem; font-weight:700; cursor:pointer;">🗗 Laisser en mode fenêtre sur l\'Écran 2</button>'
                ].join('');
                document.body.appendChild(ov);

                var btnGoFs = document.getElementById('btn-launch-true-fs2');

                btnGoFs.onclick = function() {
                    var extScr = findExternalScreenObject(scoresScreenDetails);

                    // CAS 1 : Permission multi-écrans déjà en mémoire -> Appel 100 % SYNCHRONE sur la 1re ligne du clic (zéro moveTo avant !)
                    if (extScr) {
                        hideFsLauncherOverlay();
                        document.documentElement.requestFullscreen({ screen: extScr }).then(function() {
                            emitTelemetry(false);
                        }).catch(function() {
                            // Fallback si le pilote refuse l'option { screen } : déplace sur Écran 2 puis requestFullscreen direct
                            try {
                                window.moveTo(extScr.left, extScr.top);
                                window.resizeTo(extScr.width, extScr.height);
                            } catch (e) {}
                            document.documentElement.requestFullscreen().then(function() {
                                emitTelemetry(false);
                            }).catch(function() { emitTelemetry(false); });
                        });
                        return;
                    }

                    // CAS 2 : Demande la permission multi-écrans à Chrome
                    if (typeof window.getScreenDetails === 'function') {
                        window.getScreenDetails().then(function(details) {
                            scoresScreenDetails = details;
                            var ext2 = findExternalScreenObject(details);
                            if (ext2) {
                                hideFsLauncherOverlay();
                                document.documentElement.requestFullscreen({ screen: ext2 }).then(function() {
                                    emitTelemetry(false);
                                }).catch(function() {
                                    // Si la boîte de dialogue d'autorisation de Chrome a consommé le 1er clic,
                                    // la permission est maintenant enregistrée : un clic immédiat lance le plein écran de façon synchrone !
                                    launcherVisible = true;
                                    ov.style.display = 'flex';
                                    var msgEl = document.getElementById('s2-fs-helper-msg');
                                    if (msgEl) msgEl.innerHTML = '✅ Autorisation multi-écrans enregistrée ! <b>Cliquez une dernière fois</b> pour basculer sur l\'Écran 2 sans bordure :';
                                    emitTelemetry(false);
                                });
                            } else {
                                hideFsLauncherOverlay();
                                document.documentElement.requestFullscreen().then(function() {
                                    emitTelemetry(false);
                                }).catch(function() { emitTelemetry(false); });
                            }
                        }).catch(function() {
                            // Permission multi-écrans refusée dans Chrome : déplace sur Écran 2 puis tente le plein écran standard
                            hideFsLauncherOverlay();
                            try {
                                window.moveTo(geomState.s2L, geomState.s2T);
                                window.resizeTo(geomState.s2W, geomState.s2H);
                            } catch (e) {}
                            document.documentElement.requestFullscreen().then(function() {
                                emitTelemetry(false);
                            }).catch(function() { emitTelemetry(false); });
                        });
                        return;
                    }

                    hideFsLauncherOverlay();
                    try {
                        window.moveTo(geomState.s2L, geomState.s2T);
                        window.resizeTo(geomState.s2W, geomState.s2H);
                    } catch (e) {}
                    document.documentElement.requestFullscreen().catch(function() {});
                };

                document.getElementById('btn-keep-win-s2').onclick = function() {
                    hideFsLauncherOverlay();
                    try {
                        window.moveTo(geomState.s2L, geomState.s2T);
                        window.resizeTo(geomState.s2W, geomState.s2H);
                    } catch (e) {}
                    setTimeout(function() { emitTelemetry(false); }, 150);
                };
            } else {
                ov.style.display = 'flex';
            }
            emitTelemetry(false);
        }

        function tryAutoRequestFullscreenOrPrompt() {
            if (isTrulyBorderlessFullscreen()) {
                hideFsLauncherOverlay();
                emitTelemetry(false);
                return;
            }
            var extScr = findExternalScreenObject(scoresScreenDetails);
            try {
                var p = extScr
                    ? document.documentElement.requestFullscreen({ screen: extScr })
                    : document.documentElement.requestFullscreen();
                if (p && typeof p.then === 'function') {
                    p.then(function() {
                        hideFsLauncherOverlay();
                        emitTelemetry(false);
                    }).catch(function() {
                        showFsLauncherOnScreen1();
                    });
                } else {
                    setTimeout(function() {
                        if (!isTrulyBorderlessFullscreen()) showFsLauncherOnScreen1();
                    }, 300);
                }
            } catch (e) {
                showFsLauncherOnScreen1();
            }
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
                    }
                    showFsLauncherOnScreen1();
                    break;

                case 'ENTER_FULLSCREEN':
                    tryAutoRequestFullscreenOrPrompt();
                    break;

                case 'EXIT_FULLSCREEN':
                    hideFsLauncherOverlay();
                    var restoreAfterExit = function() {
                        var pillHide = document.getElementById('fs-restore-pill');
                        if (pillHide) pillHide.style.display = 'none';
                        if (d.payload && typeof d.payload.left === 'number') {
                            try {
                                window.moveTo(d.payload.left, d.payload.top);
                                window.resizeTo(d.payload.width, d.payload.height);
                            } catch (e) {}
                        }
                        setTimeout(function() {
                            var pillHide2 = document.getElementById('fs-restore-pill');
                            if (pillHide2) pillHide2.style.display = 'none';
                            emitTelemetry(false);
                        }, 120);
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
                    hideFsLauncherOverlay();
                    if (d.payload) {
                        targetScrParam = d.payload.targetScreen || targetScrParam;
                        var doMove = function() {
                            var pillHide3 = document.getElementById('fs-restore-pill');
                            if (pillHide3) pillHide3.style.display = 'none';
                            try {
                                window.moveTo(d.payload.left, d.payload.top);
                                window.resizeTo(d.payload.width, d.payload.height);
                            } catch (e) {}
                            setTimeout(function() { emitTelemetry(false); }, 150);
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

        origDocAddEvent('fullscreenchange', function() {
            if (document.fullscreenElement) hideFsLauncherOverlay();
            emitTelemetry(false);
        }, false);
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

        // IMPORTANT : Ne JAMAIS rappeler showFsLauncherOnScreen1() automatiquement au chargement !
        // Lorsque Chrome ouvre la fenêtre avec 'popup,fullscreen', elle est déjà sur l'Écran 2 en plein écran :
        // tout appel automatique à moveTo/resizeTo la ramènerait par erreur sur l'Écran 1.
        if (wantAutoFs && instanceType === 'main') {
            setTimeout(function() {
                syncNativeFullscreenCleanUI();
                emitTelemetry(false);
            }, 350);
        }

        emitTelemetry(false);
        setInterval(function() {
            ensureScoresFirebaseControlWatcher();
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
