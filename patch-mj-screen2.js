/* ============================================================================
 * MODULE RÉGIE MJ (DOUBLE ÉCRAN & RETOUR VIDÉO) — patch-mj-screen2.js (v1.319)
 * - Télécommande « 📺 Écran 2 » à l'aveugle, Plein Écran & Synchro QR Code
 * - Mini-moniteur 16:9 « Retour Régie » déplaçable & Duplication sur Écran 1
 * - Verrouillage strict du Podium, Classement final & Confettis avant endGame
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_MJ_SCREEN2_PATCH_LOADED) return;
    window.__BUZ_MJ_SCREEN2_PATCH_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);

    function initMjScreen2Module() {
        var s2RoomStateRef = null;
        var s2RoomStateCb = null;

        // ÉTAPE 2 (MJ) : TÉLÉCOMMANDE « 📺 ÉCRAN 2 » À L'AVEUGLE & PODIUM
        // ====================================================================
        var AUTO_SCREEN2_PREF_KEY = 'presta_mj_autoscores_screen2';
        var autoScoresScreen2 = true;
        try {
            var savedAutoPref = localStorage.getItem(AUTO_SCREEN2_PREF_KEY);
            autoScoresScreen2 = (savedAutoPref === null) ? true : (savedAutoPref === 'true');
        } catch (e) {}

        var scoresPopupWin = null;
        var scoresClone1Win = null;
        var PIP_VISIBLE_KEY = 'presta_mj_pip_visible';
        var PIP_COLLAPSED_KEY = 'presta_mj_pip_collapsed';
        var PIP_SIZE_KEY = 'presta_mj_pip_large';
        var PIP_POS_KEY = 'presta_mj_pip_pos';

        var pipVisible = true;
        var pipCollapsed = false;
        var pipLarge = false;
        var pipSavedPos = null;
        var pipLoadedRoomId = '';
        var cloneModalLoadedRoomId = '';

        try {
            var svVis = localStorage.getItem(PIP_VISIBLE_KEY);
            pipVisible = (svVis === null) ? true : (svVis === 'true');
            pipCollapsed = (localStorage.getItem(PIP_COLLAPSED_KEY) === 'true');
            pipLarge = (localStorage.getItem(PIP_SIZE_KEY) === 'true');
            var rawPos = localStorage.getItem(PIP_POS_KEY);
            if (rawPos) pipSavedPos = JSON.parse(rawPos);
        } catch (e) {}
        var cachedScreensInfo = null;
        var suppressNextAutoOpen = false;
        var mjBroadcastChan = null;
        var screenCtrlRef = null;
        var screenCtrlCb = null;
        var liveScreenControl = {
            qrZoomed: false,
            podiumView: 'leaderboard',
            relaunchSeq: 0
        };
        var preLaunchedRoomId = '';
        var pendingPopupBlockedOnLaunch = false;
        var lastPopupRetryCallback = null;

        function detectMjBrowserKey() {
            var ua = (navigator.userAgent || '');
            if (ua.indexOf('Edg/') !== -1) return 'edge';
            if (ua.indexOf('Firefox/') !== -1) return 'firefox';
            if (ua.indexOf('Safari/') !== -1 && ua.indexOf('Chrome/') === -1 && ua.indexOf('Chromium/') === -1 && ua.indexOf('CriOS/') === -1 && ua.indexOf('OPR/') === -1) {
                return 'safari';
            }
            return 'chrome';
        }

        function hideBrowserPopupHelpModal() {
            var mod = document.getElementById('mj-popup-help-modal');
            var ptr = document.getElementById('mj-popup-top-pointer');
            if (mod) mod.classList.remove('open');
            if (ptr) ptr.classList.remove('open');
        }

        function renderPopupHelpTabContent(bKey) {
            var ptr = document.getElementById('mj-popup-top-pointer');
            var ptrText = document.getElementById('mj-popup-ptr-text');
            var body = document.getElementById('mj-popup-help-body');
            if (!body) return;

            ['chrome', 'safari', 'edge', 'firefox'].forEach(function(k) {
                var tBtn = document.getElementById('mj-ph-tab-' + k);
                if (tBtn) {
                    tBtn.className = (k === bKey) ? 'mj-ph-tab active' : 'mj-ph-tab';
                }
            });

            // SVG de l'icône fenêtre barrée Chrome/Edge
            var blockedWinSvg = '<svg width="22" height="22" viewBox="0 0 24 24" style="vertical-align:middle; flex-shrink:0;"><rect x="2" y="4" width="16" height="14" rx="2" fill="none" stroke="#e2e8f0" stroke-width="2"/><line x1="2" y1="8" x2="18" y2="8" stroke="#e2e8f0" stroke-width="2"/><circle cx="18" cy="17" r="5" fill="#ef4444"/><path d="M16 15l4 4M20 15l-4 4" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/></svg>';
            var tuneLeftSvg = '<svg width="20" height="20" viewBox="0 0 24 24" style="vertical-align:middle; flex-shrink:0;"><line x1="4" y1="7" x2="20" y2="7" stroke="#93c5fd" stroke-width="2"/><circle cx="9" cy="7" r="2.5" fill="#3b82f6"/><line x1="4" y1="17" x2="20" y2="17" stroke="#93c5fd" stroke-width="2"/><circle cx="15" cy="17" r="2.5" fill="#3b82f6"/></svg>';

            if (ptr && ptrText) {
                ptr.classList.remove('pos-right', 'pos-left');
                if (bKey === 'firefox') {
                    ptr.classList.add('pos-left');
                    ptrText.innerHTML = '⬆️ <b>CLIQUEZ ICI EN HAUT À GAUCHE</b> (icône des permissions / bandeau Options) pour autoriser les pop-ups';
                } else if (bKey === 'safari') {
                    ptr.classList.add('pos-right');
                    ptrText.innerHTML = '⬆️ <b>ICÔNE FENÊTRES À DROITE DE L\'ADRESSE</b> (ou menu <b>Safari ➔ Réglages ➔ Sites web</b> en haut à gauche)';
                } else {
                    ptr.classList.add('pos-right');
                    ptrText.innerHTML = '⬆️ <b>REGARDEZ JUSTE AU-DESSUS DANS LA BARRE D\'ADRESSE À DROITE :</b> cliquez sur l\'icône fenêtre barrée ' + blockedWinSvg;
                }
            }

            if (bKey === 'chrome' || bKey === 'edge') {
                var bLabel = (bKey === 'edge') ? 'Microsoft Edge' : 'Google Chrome';
                body.innerHTML = [
                    '<div class="mj-ph-urlbar">',
                    '  <div class="mj-ph-left-icon" title="Réglages du site (Gestion des fenêtres)">' + tuneLeftSvg + '<span>prestapuce.github.io/prestapuce-blindtest/mj</span></div>',
                    '  <div class="mj-ph-right-icons">',
                    '    <span class="mj-ph-pulse-badge" title="Icône Pop-up bloqué !">' + blockedWinSvg + ' <b style="color:#fecaca; font-size:0.74rem;">CLIQUEZ ICI</b></span>',
                    '    <span style="opacity:0.45; font-size:1rem;">☆</span>',
                    '  </div>',
                    '</div>',
                    '<div class="mj-ph-steps">',
                    '  <div class="mj-ph-step"><b>1. Débloquer les Pop-ups (' + bLabel + ') :</b> cliquez sur la petite icône de <b>fenêtre barrée rouge</b> tout à droite dans votre barre d\'adresse (juste à gauche de l\'étoile ☆), cochez <b>« Toujours autoriser les pop-ups et les redirections de prestapuce.github.io »</b> puis cliquez sur <b>OK</b>.</div>',
                    '  <div class="mj-ph-step"><b>2. Activer le 2e écran :</b> cliquez sur l\'icône des paramètres <b>à gauche de l\'adresse</b> et vérifiez que <b>« Gestion des fenêtres »</b> est bien activé en bleu.</div>',
                    '  <div class="mj-ph-step"><b>3. C\'est définitif :</b> une fois autorisé une seule fois sur cet ordinateur, ' + bLabel + ' s\'en souviendra pour toutes vos prochaines prestations !</div>',
                    '</div>'
                ].join('');
            } else if (bKey === 'safari') {
                body.innerHTML = [
                    '<div class="mj-ph-urlbar">',
                    '  <div class="mj-ph-left-icon"><span> &nbsp;<b>Safari</b> ➔ <b>Réglages…</b> ➔ <b>Sites web</b></span></div>',
                    '  <div class="mj-ph-right-icons">',
                    '    <span class="mj-ph-pulse-badge" style="color:#fef08a; font-size:0.78rem;">❐ <b>Fenêtre bloquée (à droite de l\'URL)</b></span>',
                    '  </div>',
                    '</div>',
                    '<div class="mj-ph-steps">',
                    '  <div class="mj-ph-step"><b>1. Déblocage immédiat (Barre d\'adresse Safari) :</b> cliquez sur la petite icône de <b>deux fenêtres superposées (❐)</b> à l\'extrémité droite de la barre d\'adresse Safari pour ouvrir la fenêtre des scores.</div>',
                    '  <div class="mj-ph-step"><b>2. Autorisation permanente sur Mac (Recommandé) :</b> dans la barre de menu tout en haut de l\'écran Mac, cliquez sur <b>Safari ➔ Réglages…</b> (ou <i>Préférences…</i>), ouvrez l\'onglet <b>Sites web</b>, sélectionnez <b>Fenêtres surgissantes</b> à gauche, puis choisissez <b>« Autoriser »</b> en face de <code>prestapuce.github.io</code>.</div>',
                    '  <div class="mj-ph-step"><b>3. Astuce 2e écran sur Mac :</b> glissez la fenêtre des scores vers votre 2e écran puis cliquez sur le bouton vert <b>Plein Écran</b>.</div>',
                    '</div>'
                ].join('');
            } else {
                body.innerHTML = [
                    '<div class="mj-ph-urlbar">',
                    '  <div class="mj-ph-left-icon"><span class="mj-ph-pulse-badge" style="color:#fef08a; font-size:0.76rem;">🛡️ <b>Icône Permissions à gauche</b></span><span>prestapuce.github.io</span></div>',
                    '  <div class="mj-ph-right-icons"><span style="color:#fde047; font-size:0.75rem;">Bandeau « Options »</span></div>',
                    '</div>',
                    '<div class="mj-ph-steps">',
                    '  <div class="mj-ph-step"><b>1. Dans Mozilla Firefox :</b> cliquez sur le bouton <b>« Options »</b> dans le bandeau jaune qui s\'affiche sous la barre d\'adresse (ou sur l\'icône des permissions à gauche de l\'adresse URL).</div>',
                    '  <div class="mj-ph-step"><b>2. Autoriser définitivement :</b> sélectionnez <b>« Autoriser les pop-ups pour prestapuce.github.io »</b>, puis cliquez sur le bouton vert ci-dessous pour relancer.</div>',
                    '</div>'
                ].join('');
            }
        }

        function showBrowserPopupHelpModal(retryFn) {
            if (typeof retryFn === 'function') {
                lastPopupRetryCallback = retryFn;
            }
            if (!document.getElementById('mj-popup-top-pointer')) {
                var ptr = document.createElement('div');
                ptr.id = 'mj-popup-top-pointer';
                ptr.innerHTML = '<span id="mj-popup-ptr-text"></span>';
                document.body.appendChild(ptr);
            }

            var modal = document.getElementById('mj-popup-help-modal');
            if (!modal) {
                modal = document.createElement('div');
                modal.id = 'mj-popup-help-modal';
                modal.innerHTML = [
                    '<div class="mj-ph-card">',
                    '  <div class="mj-ph-header">',
                    '    <div style="font-size:1.05rem; font-weight:900; color:#facc15; display:flex; align-items:center; gap:8px;">',
                    '      <span>🔓</span><span>AUTORISER L\'OUVERTURE DE L\'ÉCRAN 2</span>',
                    '    </div>',
                    '    <button type="button" id="mj-ph-close-x" class="mj-pip-icon-btn btn-pip-red">✕</button>',
                    '  </div>',
                    '  <div style="font-size:0.84rem; color:#cbd5e1; margin-bottom:10px; line-height:1.35;">',
                    '    Votre navigateur a bloqué l\'ouverture automatique de la fenêtre <b>Tableau des Scores</b>. Voici comment l\'autoriser définitivement en 5 secondes :',
                    '  </div>',
                    '  <div class="mj-ph-tabs">',
                    '    <button type="button" id="mj-ph-tab-chrome" class="mj-ph-tab">🌐 Chrome</button>',
                    '    <button type="button" id="mj-ph-tab-safari" class="mj-ph-tab">🧭 Safari (Mac)</button>',
                    '    <button type="button" id="mj-ph-tab-edge" class="mj-ph-tab">🌊 Edge</button>',
                    '    <button type="button" id="mj-ph-tab-firefox" class="mj-ph-tab">🦊 Firefox</button>',
                    '  </div>',
                    '  <div id="mj-popup-help-body"></div>',
                    '  <div class="mj-ph-footer">',
                    '    <button type="button" id="mj-ph-retry-btn" class="s2-cmd-btn s2-primary-green" style="justify-content:center; font-size:0.92rem; padding:12px 16px;">',
                    '      <span>🔄</span><span>J\'AI AUTORISÉ — RÉESSAYER D\'OUVRIR L\'ÉCRAN 2</span>',
                    '    </button>',
                    '    <button type="button" id="mj-ph-close-btn" class="s2-cmd-btn s2-blue" style="justify-content:center; width:auto; padding:10px 16px;">',
                    '      <span>Fermer</span>',
                    '    </button>',
                    '  </div>',
                    '</div>'
                ].join('');
                document.body.appendChild(modal);

                ['chrome', 'safari', 'edge', 'firefox'].forEach(function(k) {
                    document.getElementById('mj-ph-tab-' + k).onclick = function() {
                        renderPopupHelpTabContent(k);
                    };
                });
                document.getElementById('mj-ph-close-x').onclick = hideBrowserPopupHelpModal;
                document.getElementById('mj-ph-close-btn').onclick = hideBrowserPopupHelpModal;
                modal.addEventListener('click', function(ev) {
                    if (ev.target === modal) hideBrowserPopupHelpModal();
                });
                document.getElementById('mj-ph-retry-btn').onclick = function() {
                    hideBrowserPopupHelpModal();
                    if (typeof lastPopupRetryCallback === 'function') {
                        lastPopupRetryCallback();
                    } else {
                        launchScoresPopupWindow(2, true, false);
                    }
                };
                origDocAddEvent('keydown', function(ev) {
                    if (ev.key === 'Enter' && modal.classList.contains('open')) {
                        ev.preventDefault();
                        document.getElementById('mj-ph-retry-btn').click();
                    }
                }, false);
            }

            var detected = detectMjBrowserKey();
            renderPopupHelpTabContent(detected);
            document.getElementById('mj-popup-top-pointer').classList.add('open');
            modal.classList.add('open');
        }
        var remoteScoresTelemetry = {
            alive: false,
            lastPing: 0,
            roomID: '',
            fullscreen: false,
            domFullscreen: false,
            onScreen2: false,
            qrZoomed: false,
            isGameFinished: false,
            podiumVisible: false,
            winX: 0,
            winY: 0,
            winW: 0,
            winH: 0
        };

        function getActiveMjRoomId() {
            if (typeof roomID !== 'undefined' && roomID) return String(roomID);
            if (typeof roomRef !== 'undefined' && roomRef && roomRef.key) return String(roomRef.key);
            var domCode = document.getElementById('display-room-code');
            if (domCode && domCode.innerText && domCode.innerText.trim() !== '----') return domCode.innerText.trim();
            return '';
        }

        // Pré-acquisition silencieuse ou sur 1er clic MJ de la permission Multi-Écrans Chrome (AVANT tout window.open)
        function warmUpScreenDetailsPermission(fromUserGesture) {
            if (cachedScreensInfo && cachedScreensInfo.screens && cachedScreensInfo.screens.length > 0) return;
            if (typeof window.getScreenDetails !== 'function') return;
            if (fromUserGesture) {
                queryScreenLayoutAsync(true);
                return;
            }
            if (navigator.permissions && typeof navigator.permissions.query === 'function') {
                navigator.permissions.query({ name: 'window-management' }).then(function(res) {
                    if (res && res.state === 'granted') {
                        queryScreenLayoutAsync(true);
                    }
                }).catch(function() {});
            }
        }
        warmUpScreenDetailsPermission(false);

        // Dès que le MJ clique sur un bouton de navigation (hors window.open), pré-arme getScreenDetails si multi-écran détecté
        origDocAddEvent('pointerdown', function preArmMultiScreenOnce() {
            if (!cachedScreensInfo && window.screen && window.screen.isExtended) {
                warmUpScreenDetailsPermission(true);
            }
        }, { capture: true, once: true });

        try {
            if (typeof BroadcastChannel !== 'undefined') {
                mjBroadcastChan = new BroadcastChannel('buztapuce_screen2_ctrl');
                mjBroadcastChan.onmessage = function(ev) {
                    var d = ev && ev.data ? ev.data : null;
                    if (!d || d.type !== 'SCORES_TELEMETRY') return;
                    if (d.instanceType === 'preview' || d.instanceType === 'clone1') return;
                    var curR = getActiveMjRoomId();
                    if (curR && d.roomID && String(d.roomID) !== curR) return;

                    remoteScoresTelemetry.alive = (d.closing !== true);
                    remoteScoresTelemetry.lastPing = d.closing ? 0 : Date.now();
                    remoteScoresTelemetry.roomID = d.roomID || '';
                    remoteScoresTelemetry.fullscreen = !!d.fullscreen;
                    remoteScoresTelemetry.domFullscreen = !!d.domFullscreen;
                    remoteScoresTelemetry.onScreen2 = !!d.onScreen2;
                    remoteScoresTelemetry.qrZoomed = !!d.qrZoomed;
                    remoteScoresTelemetry.isGameFinished = !!d.isGameFinished;
                    remoteScoresTelemetry.podiumVisible = !!d.podiumVisible;
                    remoteScoresTelemetry.winX = d.winX || 0;
                    remoteScoresTelemetry.winY = d.winY || 0;
                    remoteScoresTelemetry.winW = d.winW || 0;
                    remoteScoresTelemetry.winH = d.winH || 0;
                    refreshScreen2StatusUI();
                };
            }
        } catch (e) {}

        function sendCmdToScores(action, payload) {
            var curR = getActiveMjRoomId();
            var cmdId = 'cmd_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
            var msg = {
                type: 'MJ_CMD',
                cmdId: cmdId,
                action: action,
                roomID: curR,
                payload: payload || {},
                ts: Date.now()
            };
            if (mjBroadcastChan) {
                try { mjBroadcastChan.postMessage(msg); } catch (e) {}
            }
            if (scoresPopupWin && !scoresPopupWin.closed) {
                try { scoresPopupWin.postMessage(msg, '*'); } catch (e) {}
            }
            if (scoresClone1Win && !scoresClone1Win.closed) {
                try { scoresClone1Win.postMessage(msg, '*'); } catch (e) {}
            }
            var pipFr = document.getElementById('mj-pip-iframe');
            if (pipFr && pipFr.contentWindow) {
                try { pipFr.contentWindow.postMessage(msg, '*'); } catch (e) {}
            }
            var modFr = document.getElementById('mj-clone1-iframe');
            if (modFr && modFr.contentWindow) {
                try { modFr.contentWindow.postMessage(msg, '*'); } catch (e) {}
            }
        }

        function triggerRemoteQrZoomToggle() {
            var curZoomed = !!(liveScreenControl.qrZoomed || (isScoresPopupAlive() && remoteScoresTelemetry.qrZoomed));
            var nextZoomed = !curZoomed;
            liveScreenControl.qrZoomed = nextZoomed;
            remoteScoresTelemetry.qrZoomed = nextZoomed;
            if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                try {
                    roomRef.child('screenControl').update({
                        qrZoomed: nextZoomed,
                        updatedAt: firebase.database.ServerValue.TIMESTAMP
                    });
                } catch (e) {}
            }
            sendCmdToScores('SET_QR_ZOOM', { zoomed: nextZoomed });
            refreshScreen2StatusUI();
        }

        function isEndGameReached() {
            var alive = isScoresPopupAlive();
            var dash = document.getElementById('screen-dashboard');
            return (typeof currentGameState !== 'undefined' && currentGameState === 'endGame') ||
                   (alive && remoteScoresTelemetry.isGameFinished === true) ||
                   !!(dash && dash.classList.contains('readonly-mode'));
        }

        function triggerRemoteFinalAction(mode) {
            if (!isEndGameReached()) {
                return;
            }
            // mode: 'SHOW_PODIUM' | 'SHOW_LEADERBOARD' | 'RELAUNCH_PODIUM'
            if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                try {
                    var upd = { updatedAt: firebase.database.ServerValue.TIMESTAMP };
                    if (mode === 'SHOW_PODIUM') upd.podiumView = 'podium';
                    else if (mode === 'SHOW_LEADERBOARD') upd.podiumView = 'leaderboard';
                    else if (mode === 'RELAUNCH_PODIUM') {
                        upd.podiumView = 'podium';
                        upd.relaunchSeq = Date.now();
                    }
                    roomRef.child('screenControl').update(upd);
                } catch (e) {}
            }
            sendCmdToScores(mode, {});
        }

        function isScoresPopupAlive() {
            if (scoresPopupWin && !scoresPopupWin.closed) return true;
            if (remoteScoresTelemetry.alive && (Date.now() - remoteScoresTelemetry.lastPing) < 4500) return true;
            return false;
        }

        function isMultiScreenDetectedSync() {
            try {
                if (cachedScreensInfo && cachedScreensInfo.screens && cachedScreensInfo.screens.length > 1) return true;
                if (window.screen && window.screen.isExtended === true) return true;
            } catch (e) {}
            return false;
        }

        function queryScreenLayoutAsync(requestPerm) {
            return new Promise(function(resolve) {
                if (cachedScreensInfo && cachedScreensInfo.screens && cachedScreensInfo.screens.length > 0 && !requestPerm) {
                    resolve(cachedScreensInfo);
                    return;
                }
                if (typeof window.getScreenDetails === 'function') {
                    window.getScreenDetails().then(function(details) {
                        cachedScreensInfo = details;
                        try {
                            details.addEventListener('screenschange', function() {
                                refreshScreen2StatusUI();
                            });
                        } catch (e) {}
                        refreshScreen2StatusUI();
                        resolve(details);
                    }).catch(function() {
                        resolve(null);
                    });
                } else {
                    resolve(null);
                }
            });
        }

        function pickTargetScreenGeometry(targetIndex) {
            // targetIndex: 2 = Écran secondaire, 1 = Écran principal (console MJ)
            var myLeft = (typeof window.screenX === 'number') ? window.screenX : 0;
            var myTop = (typeof window.screenY === 'number') ? window.screenY : 0;
            var w = (window.screen && window.screen.availWidth) ? window.screen.availWidth : 1920;
            var h = (window.screen && window.screen.availHeight) ? window.screen.availHeight : 1080;
            var fw = (window.screen && window.screen.width) ? window.screen.width : w;
            var fh = (window.screen && window.screen.height) ? window.screen.height : h;

            if (cachedScreensInfo && cachedScreensInfo.screens && cachedScreensInfo.screens.length > 0) {
                var screens = cachedScreensInfo.screens;
                var currentScr = cachedScreensInfo.currentScreen || screens[0];
                if (targetIndex === 1 || screens.length === 1) {
                    return {
                        left: currentScr.availLeft,
                        top: currentScr.availTop,
                        width: currentScr.availWidth,
                        height: currentScr.availHeight,
                        fullLeft: currentScr.left,
                        fullTop: currentScr.top,
                        fullWidth: currentScr.width,
                        fullHeight: currentScr.height,
                        s1Left: currentScr.availLeft,
                        s1Top: currentScr.availTop,
                        s1Width: currentScr.availWidth,
                        s1Height: currentScr.availHeight,
                        screenObj: currentScr,
                        isSecondary: false
                    };
                }
                var external = null;
                for (var i = 0; i < screens.length; i++) {
                    if (screens[i] !== currentScr) {
                        external = screens[i];
                        break;
                    }
                }
                if (!external) external = screens[screens.length - 1];
                return {
                    left: external.availLeft,
                    top: external.availTop,
                    width: external.availWidth,
                    height: external.availHeight,
                    fullLeft: external.left,
                    fullTop: external.top,
                    fullWidth: external.width,
                    fullHeight: external.height,
                    s1Left: currentScr.availLeft,
                    s1Top: currentScr.availTop,
                    s1Width: currentScr.availWidth,
                    s1Height: currentScr.availHeight,
                    screenObj: external,
                    isSecondary: true
                };
            }

            // Fallback géométrique si getScreenDetails non encore accordé mais bureau étendu actif
            if (targetIndex === 2 && window.screen && window.screen.isExtended) {
                var guessLeft = (Math.abs(myLeft) < fw * 0.6) ? fw : 0;
                return {
                    left: guessLeft,
                    top: 0,
                    width: w,
                    height: h,
                    fullLeft: guessLeft,
                    fullTop: 0,
                    fullWidth: fw,
                    fullHeight: fh,
                    s1Left: myLeft,
                    s1Top: myTop,
                    s1Width: w,
                    s1Height: h,
                    screenObj: null,
                    isSecondary: true
                };
            }
            return {
                left: myLeft,
                top: myTop,
                width: Math.min(1280, Math.round(w * 0.85)),
                height: Math.min(760, Math.round(h * 0.85)),
                fullLeft: myLeft,
                fullTop: myTop,
                fullWidth: fw,
                fullHeight: fh,
                s1Left: myLeft,
                s1Top: myTop,
                s1Width: w,
                s1Height: h,
                screenObj: null,
                isSecondary: false
            };
        }

        function buildScoresRoomUrl(extraParams) {
            var base = window.location.href.split('?')[0];
            var dir = base.substring(0, base.lastIndexOf('/'));
            var rId = getActiveMjRoomId();
            var url = dir + '/scores.html?room=' + encodeURIComponent(rId);
            if (extraParams) url += '&' + extraParams;
            return url;
        }

        function buildScoresRoomUrlForId(rId, extraParams) {
            var base = window.location.href.split('?')[0];
            var dir = base.substring(0, base.lastIndexOf('/'));
            var url = dir + '/scores.html?room=' + encodeURIComponent(rId || '');
            if (extraParams) url += '&' + extraParams;
            return url;
        }

        function openPopupWithExactGeometry(rId, targetScreenNum, wantFullscreen, isAutoFromCreate) {
            if (!rId) return false;
            var geoS1 = pickTargetScreenGeometry(1);
            var geo = pickTargetScreenGeometry(targetScreenNum);

            // Si la fenêtre Scores est DÉJÀ ouverte et qu'on demande le Plein Écran :
            // on l'amène proprement au centre de l'Écran 1 avec le bouton vert de verrouillage sans bordure !
            if (wantFullscreen && isScoresPopupAlive() && !remoteScoresTelemetry.fullscreen) {
                var boxW = 580, boxH = 390;
                var cLeft = Math.round(geoS1.left + (geoS1.width - boxW) / 2);
                var cTop = Math.round(geoS1.top + (geoS1.height - boxH) / 2);
                if (scoresPopupWin && !scoresPopupWin.closed) {
                    try {
                        scoresPopupWin.moveTo(cLeft, cTop);
                        scoresPopupWin.resizeTo(boxW, boxH);
                        scoresPopupWin.focus();
                    } catch (e) {}
                }
                sendCmdToScores('PROMPT_FS_LAUNCHER', {
                    targetScreen: targetScreenNum,
                    s1Left: Math.round(geoS1.left),
                    s1Top: Math.round(geoS1.top),
                    s1Width: Math.round(geoS1.width),
                    s1Height: Math.round(geoS1.height),
                    s2Left: Math.round(geo.fullLeft),
                    s2Top: Math.round(geo.fullTop),
                    s2Width: Math.round(geo.fullWidth),
                    s2Height: Math.round(geo.fullHeight),
                    s2AvailLeft: Math.round(geo.left),
                    s2AvailTop: Math.round(geo.top),
                    s2AvailWidth: Math.round(geo.width),
                    s2AvailHeight: Math.round(geo.height)
                });
                return true;
            }

            // Quand wantFullscreen=true : on ouvre directement la Carte de Lancement (580x390) au centre de l'Écran 1 !
            // Zéro flash sur l'Écran 2 : 1 clic (ou Entrée) téléporte instantanément la fenêtre en Plein Écran 100% sans bordure sur l'Écran 2 !
            var launchBoxW = 580, launchBoxH = 390;
            var left = wantFullscreen ? Math.round(geoS1.left + (geoS1.width - launchBoxW) / 2) : Math.round(geo.left);
            var top = wantFullscreen ? Math.round(geoS1.top + (geoS1.height - launchBoxH) / 2) : Math.round(geo.top);
            var width = wantFullscreen ? launchBoxW : Math.round(geo.width);
            var height = wantFullscreen ? launchBoxH : Math.round(geo.height);

            var extra = [
                'ctrl=mj',
                'targetScreen=' + targetScreenNum,
                wantFullscreen ? 'autofs=1' : 'autofs=0',
                's1L=' + Math.round(geoS1.left),
                's1T=' + Math.round(geoS1.top),
                's1W=' + Math.round(geoS1.width),
                's1H=' + Math.round(geoS1.height),
                's2L=' + Math.round(geo.fullLeft),
                's2T=' + Math.round(geo.fullTop),
                's2W=' + Math.round(geo.fullWidth),
                's2H=' + Math.round(geo.fullHeight),
                's2AL=' + Math.round(geo.left),
                's2AT=' + Math.round(geo.top),
                's2AW=' + Math.round(geo.width),
                's2AH=' + Math.round(geo.height)
            ].join('&');
            var url = buildScoresRoomUrlForId(rId, extra);

            if (scoresPopupWin && !scoresPopupWin.closed) {
                try { scoresPopupWin.close(); } catch (e) {}
                scoresPopupWin = null;
            } else if (isScoresPopupAlive()) {
                sendCmdToScores('CLOSE_WINDOW', {});
            }

            var features = [
                'popup=yes',
                'menubar=no',
                'toolbar=no',
                'location=no',
                'status=no',
                'resizable=yes',
                'scrollbars=no',
                'left=' + left,
                'top=' + top,
                'width=' + width,
                'height=' + height
            ];

            var win = null;
            try {
                win = window.open(url, 'BuzTaPuceScoresMain', features.join(','));
            } catch (e) {}

            if (win) {
                scoresPopupWin = win;
                hideBrowserPopupHelpModal();
                try {
                    win.moveTo(left, top);
                    win.resizeTo(width, height);
                    win.focus();
                } catch (e) {}
                setTimeout(refreshScreen2StatusUI, 350);
                return true;
            } else {
                if (isAutoFromCreate) {
                    pendingPopupBlockedOnLaunch = true;
                } else {
                    showBrowserPopupHelpModal(function() {
                        openPopupWithExactGeometry(getActiveMjRoomId() || rId, targetScreenNum, wantFullscreen, false);
                    });
                }
                setTimeout(refreshScreen2StatusUI, 300);
                return false;
            }
        }

        function launchScoresPopupWindow(targetScreenNum, wantFullscreen, isAutoFromCreate) {
            var rId = getActiveMjRoomId();
            if (!rId) return;

            if (wantFullscreen && isScoresPopupAlive() && remoteScoresTelemetry.fullscreen && (targetScreenNum === 1 || remoteScoresTelemetry.onScreen2)) {
                refreshScreen2StatusUI();
                return;
            }

            if (wantFullscreen && targetScreenNum === 2 && !cachedScreensInfo && !isAutoFromCreate && typeof window.getScreenDetails === 'function') {
                window.getScreenDetails().then(function(details) {
                    cachedScreensInfo = details;
                    refreshScreen2StatusUI();
                    openPopupWithExactGeometry(rId, targetScreenNum, true, false);
                }).catch(function() {
                    openPopupWithExactGeometry(rId, targetScreenNum, true, false);
                });
                return;
            }

            openPopupWithExactGeometry(rId, targetScreenNum, wantFullscreen, !!isAutoFromCreate);
        }

        function moveExistingOrOpenScores(targetScreenNum, wantFullscreen) {
            if (wantFullscreen) {
                launchScoresPopupWindow(targetScreenNum, true, false);
                return;
            }

            if (isScoresPopupAlive() && remoteScoresTelemetry.fullscreen && !remoteScoresTelemetry.domFullscreen) {
                openPopupWithExactGeometry(getActiveMjRoomId(), targetScreenNum, false, false);
                return;
            }

            if (scoresPopupWin && !scoresPopupWin.closed) {
                queryScreenLayoutAsync(true).then(function() {
                    var geo = pickTargetScreenGeometry(targetScreenNum);
                    var w = (targetScreenNum === 1) ? Math.min(1200, Math.round(geo.width * 0.82)) : geo.width;
                    var h = (targetScreenNum === 1) ? Math.min(720, Math.round(geo.height * 0.82)) : geo.height;
                    var l = (targetScreenNum === 1) ? Math.round(geo.left + (geo.width - w) / 2) : geo.left;
                    var t = (targetScreenNum === 1) ? Math.round(geo.top + (geo.height - h) / 2) : geo.top;
                    sendCmdToScores('MOVE_WINDOW', { left: l, top: t, width: w, height: h, targetScreen: targetScreenNum });
                    setTimeout(function() {
                        try {
                            scoresPopupWin.moveTo(l, t);
                            scoresPopupWin.resizeTo(w, h);
                            if (targetScreenNum === 1) scoresPopupWin.focus();
                        } catch (e) {}
                        refreshScreen2StatusUI();
                    }, 180);
                });
                return;
            }

            if (isScoresPopupAlive()) {
                queryScreenLayoutAsync(true).then(function() {
                    var geo = pickTargetScreenGeometry(targetScreenNum);
                    var w = (targetScreenNum === 1) ? Math.min(1200, Math.round(geo.width * 0.82)) : geo.width;
                    var h = (targetScreenNum === 1) ? Math.min(720, Math.round(geo.height * 0.82)) : geo.height;
                    var l = (targetScreenNum === 1) ? Math.round(geo.left + (geo.width - w) / 2) : geo.left;
                    var t = (targetScreenNum === 1) ? Math.round(geo.top + (geo.height - h) / 2) : geo.top;
                    sendCmdToScores('MOVE_WINDOW', { left: l, top: t, width: w, height: h, targetScreen: targetScreenNum });
                    setTimeout(refreshScreen2StatusUI, 250);
                });
                return;
            }

            launchScoresPopupWindow(targetScreenNum, false);
        }

        function setAutoScoresToggleUI(prefix, enabled, isDisabled) {
            var sel = document.getElementById(prefix + '-auto-screen2');
            if (!sel) return;
            sel.value = enabled ? 'auto' : 'manual';
            sel.disabled = !!isDisabled;
        }

        function injectAutoScreen2InCreateModal() {
            if (document.getElementById('new-auto-screen2-block')) return;
            var photoBlock = document.getElementById('new-require-photo-block');
            var anchor = photoBlock || document.getElementById('new-team-lock-container');
            if (!anchor || !anchor.parentNode) return;

            var wrap = document.createElement('div');
            wrap.id = 'new-auto-screen2-block';
            wrap.style.marginTop = '10px';

            var lbl = document.createElement('div');
            lbl.style.cssText = 'text-align: left; font-size: 0.8rem; color: #bdc3c7; margin-bottom: 5px; font-weight: bold;';
            lbl.innerText = 'AFFICHAGE SCORES (2E ÉCRAN HDMI)';

            var sel = document.createElement('select');
            sel.id = 'new-auto-screen2';
            sel.style.cssText = 'font-size: 0.9rem; padding: 8px; margin-bottom: 0;';
            sel.innerHTML = [
                '<option value="auto">Automatique (Plein Écran sur Écran 2)</option>',
                '<option value="manual">Manuel (Ne pas ouvrir au lancement)</option>'
            ].join('');
            sel.onchange = function() {
                autoScoresScreen2 = (sel.value === 'auto');
                try { localStorage.setItem(AUTO_SCREEN2_PREF_KEY, autoScoresScreen2 ? 'true' : 'false'); } catch (e) {}
                if (autoScoresScreen2) queryScreenLayoutAsync(true);
                refreshScreen2StatusUI();
            };
            sel.addEventListener('keypress', function(ev) {
                if (ev.key === 'Enter' && typeof window.confirmCreateRoom === 'function') {
                    window.confirmCreateRoom();
                }
            });

            wrap.appendChild(lbl);
            wrap.appendChild(sel);
            anchor.parentNode.appendChild(wrap);
            setAutoScoresToggleUI('new', autoScoresScreen2, false);
        }

        function toggleScreen2MenuDropdown(ev) {
            if (ev) ev.stopPropagation();
            var menu = document.getElementById('mj-screen2-dropdown');
            if (!menu) return;
            var openNow = !menu.classList.contains('open');
            if (openNow) {
                queryScreenLayoutAsync(true).then(function() { refreshScreen2StatusUI(); });
                menu.classList.add('open');
                refreshScreen2StatusUI();
            } else {
                menu.classList.remove('open');
            }
        }

        function closeScreen2MenuDropdown() {
            var menu = document.getElementById('mj-screen2-dropdown');
            if (menu) menu.classList.remove('open');
        }

        origDocAddEvent('click', function(e) {
            var menu = document.getElementById('mj-screen2-dropdown');
            var btn = document.getElementById('btn-mj-screen2-master');
            if (!menu || !menu.classList.contains('open')) return;
            if (menu.contains(e.target) || (btn && btn.contains(e.target))) return;
            menu.classList.remove('open');
        }, false);

        function refreshScreen2StatusUI() {
            var btnMaster = document.getElementById('btn-mj-screen2-master');
            var statusBanner = document.getElementById('s2-live-status-banner');
            var multiBadge = document.getElementById('s2-detected-screens-badge');
            var btnAutoMenu = document.getElementById('s2-btn-toggle-auto');
            var btnQr = document.getElementById('s2-btn-qr-zoom');
            var podiumSection = document.getElementById('s2-podium-controls-section');
            var dashPodiumBar = document.getElementById('mj-remote-podium-bar');

            var alive = isScoresPopupAlive();
            var hasMulti = isMultiScreenDetectedSync();
            var isFs = alive && remoteScoresTelemetry.fullscreen;
            var onS2 = alive && remoteScoresTelemetry.onScreen2;

            if (btnMaster) {
                if (!alive) {
                    btnMaster.className = 'top-right-btn btn-s2-closed';
                    btnMaster.innerHTML = '<span>🔴</span><span class="tr-btn-lbl">Écran 2 : Fermé ▾</span>';
                } else if (isFs && onS2) {
                    btnMaster.className = 'top-right-btn btn-s2-fs';
                    btnMaster.innerHTML = '<span>🟢</span><span class="tr-btn-lbl">Écran 2 : Plein ▾</span>';
                } else if (isFs && !onS2) {
                    btnMaster.className = 'top-right-btn btn-s2-fs';
                    btnMaster.innerHTML = '<span>🟢</span><span class="tr-btn-lbl">Scores : Plein ▾</span>';
                } else if (onS2) {
                    btnMaster.className = 'top-right-btn btn-s2-win';
                    btnMaster.innerHTML = '<span>🟡</span><span class="tr-btn-lbl">Écran 2 : Fenêtre ▾</span>';
                } else {
                    btnMaster.className = 'top-right-btn btn-s2-win';
                    btnMaster.innerHTML = '<span>🟡</span><span class="tr-btn-lbl">Scores : Fenêtre ▾</span>';
                }
            }

            if (multiBadge) {
                var countScreens = (cachedScreensInfo && cachedScreensInfo.screens) ? cachedScreensInfo.screens.length : (hasMulti ? 2 : 1);
                if (countScreens > 1) {
                    multiBadge.innerText = '🟢 ' + countScreens + ' écrans détectés';
                    multiBadge.style.color = '#4ade80';
                } else {
                    multiBadge.innerText = '⚪ 1 seul écran détecté';
                    multiBadge.style.color = '#cbd5e1';
                }
            }

            if (statusBanner) {
                if (!alive) {
                    statusBanner.className = 's2-status-pill is-closed';
                    statusBanner.innerText = '🔴 Écran Scores actuellement fermé';
                } else if (isFs) {
                    statusBanner.className = 's2-status-pill is-fs';
                    statusBanner.innerText = onS2
                        ? '🟢 Actif sur Écran 2 — PLEIN ÉCRAN SANS BORDURE'
                        : '🟢 Actif sur Écran 1 — PLEIN ÉCRAN';
                } else {
                    statusBanner.className = 's2-status-pill is-win';
                    statusBanner.innerText = onS2
                        ? '🟡 Actif sur Écran 2 — Mode Fenêtre'
                        : '🟡 Actif sur Écran 1 — Mode Fenêtre';
                }
            }

            if (btnAutoMenu) {
                btnAutoMenu.value = autoScoresScreen2 ? 'auto' : 'manual';
            }

            if (btnQr) {
                var isQrBig = !!(liveScreenControl.qrZoomed || (alive && remoteScoresTelemetry.qrZoomed));
                btnQr.innerHTML = isQrBig
                    ? '<span>🔍</span><span>Réduire le QR Code géant</span>'
                    : '<span>🔍</span><span>Zoomer le QR Code en grand</span>';
            }

            var isEnd = isEndGameReached();

            if (podiumSection) {
                podiumSection.style.display = isEnd ? 'flex' : 'none';
            }
            if (dashPodiumBar) {
                dashPodiumBar.style.display = isEnd ? 'flex' : 'none';
            }

            var cPod = document.getElementById('clone1-btn-podium');
            var cRnk = document.getElementById('clone1-btn-ranking');
            var cCnf = document.getElementById('clone1-btn-confetti');
            [
                { el: cPod, cls: 'mj-pip-icon-btn btn-pip-gold', tip: 'Afficher le Podium final sur tous les écrans' },
                { el: cRnk, cls: 'mj-pip-icon-btn btn-pip-blue', tip: 'Afficher le Classement complet sur tous les écrans' },
                { el: cCnf, cls: 'mj-pip-icon-btn btn-pip-green', tip: 'Relancer l\'animation Podium et les confettis' }
            ].forEach(function(item) {
                if (!item.el) return;
                item.el.disabled = !isEnd;
                if (isEnd) {
                    item.el.className = item.cls;
                    item.el.title = item.tip;
                } else {
                    item.el.className = 'mj-pip-icon-btn btn-pip-disabled';
                    item.el.title = 'Verrouillé tant que la Fin de partie n\'est pas lancée';
                }
            });

            syncPipMonitorState();
        }


        // ====================================================================
        // ÉTAPE 3 (MJ) : MINI-MONITEUR « RETOUR ÉCRAN 2 » & DUPLICATION ÉCRAN 1
        // ====================================================================
        function isDashboardActiveRoom() {
            if (window.isSandboxMode || window.isTutoRunning) return false;
            if (typeof roomID === 'undefined' || !roomID) return false;
            var dash = document.getElementById('screen-dashboard');
            return !!(dash && dash.style.display !== 'none');
        }

        function clampPipPosition(el) {
            if (!el) return;
            var rect = el.getBoundingClientRect();
            var maxX = Math.max(8, window.innerWidth - rect.width - 8);
            var maxY = Math.max(8, window.innerHeight - rect.height - 8);
            if (el.style.left) {
                var curX = parseFloat(el.style.left) || 16;
                var curY = parseFloat(el.style.top) || (window.innerHeight - rect.height - 16);
                el.style.left = Math.min(Math.max(8, curX), maxX) + 'px';
                el.style.top = Math.min(Math.max(8, curY), maxY) + 'px';
                el.style.bottom = 'auto';
            }
        }

        function syncPipMonitorState() {
            var pip = document.getElementById('mj-pip-monitor');
            var iframe = document.getElementById('mj-pip-iframe');
            var btnToggleMenu = document.getElementById('s2-btn-toggle-pip');
            var btnCollapse = document.getElementById('pip-btn-collapse');
            var btnSize = document.getElementById('pip-btn-size');
            var liveDot = document.getElementById('pip-s2-dot');

            if (btnToggleMenu) {
                btnToggleMenu.value = pipVisible ? 'show' : 'hide';
            }

            if (!pip) return;

            var activeDash = isDashboardActiveRoom();
            if (!activeDash || !pipVisible) {
                pip.style.display = 'none';
                if (!activeDash && iframe && pipLoadedRoomId) {
                    iframe.src = 'about:blank';
                    pipLoadedRoomId = '';
                }
                return;
            }

            pip.style.display = 'flex';
            pip.classList.toggle('pip-collapsed', !!pipCollapsed);
            pip.classList.toggle('pip-size-lg', !!pipLarge && !pipCollapsed);

            var svgMin = '<svg width="11" height="11" viewBox="0 0 12 12"><line x1="2" y1="9.5" x2="10" y2="9.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
            var svgUnfold = '<svg width="11" height="11" viewBox="0 0 12 12"><rect x="2" y="3" width="8" height="6.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.8"/><line x1="2" y1="5" x2="10" y2="5" stroke="currentColor" stroke-width="1.8"/></svg>';
            var svgMax = '<svg width="11" height="11" viewBox="0 0 12 12"><rect x="2" y="2" width="8" height="8" rx="1.2" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
            var svgRestore = '<svg width="11" height="11" viewBox="0 0 12 12"><path d="M4.2 3.8V2.2h5.6v5.6H8.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><rect x="2" y="4.2" width="5.8" height="5.8" rx="0.9" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';

            if (btnCollapse) {
                btnCollapse.style.display = 'inline-flex';
                btnCollapse.innerHTML = pipCollapsed ? svgUnfold : svgMin;
                btnCollapse.title = pipCollapsed ? 'Restaurer l\'aperçu vidéo' : 'Réduire en barre compacte';
            }
            if (btnSize) {
                btnSize.style.display = 'inline-flex';
                var isExpandedLarge = (!pipCollapsed && pipLarge);
                btnSize.innerHTML = isExpandedLarge ? svgRestore : svgMax;
                btnSize.title = pipCollapsed
                    ? 'Déplier et agrandir la vignette'
                    : (pipLarge ? 'Taille normale (compacte)' : 'Agrandir la vignette');
            }

            if (liveDot) {
                var alive = isScoresPopupAlive();
                if (alive && remoteScoresTelemetry.fullscreen && remoteScoresTelemetry.onScreen2) {
                    liveDot.innerText = '🟢 ÉCRAN 2 PLEIN ÉCRAN';
                    liveDot.style.color = '#4ade80';
                } else if (alive) {
                    liveDot.innerText = '🟡 SCORES OUVERT';
                    liveDot.style.color = '#facc15';
                } else {
                    liveDot.innerText = '⚪ APERÇU LOCAL SEUL';
                    liveDot.style.color = '#94a3b8';
                }
            }

            // Ne charge l'iframe que si le moniteur est déplié (économise CPU/GPU quand replié)
            var rId = String(roomID || '');
            if (!pipCollapsed && iframe && rId && pipLoadedRoomId !== rId) {
                pipLoadedRoomId = rId;
                iframe.src = buildScoresRoomUrl('preview=1');
            } else if (pipCollapsed && iframe && pipLoadedRoomId) {
                iframe.src = 'about:blank';
                pipLoadedRoomId = '';
            }

            clampPipPosition(pip);
        }

        function openClone1LargeOverlay() {
            if (typeof roomID === 'undefined' || !roomID) return;
            var modal = document.getElementById('mj-clone1-modal');
            var iframe = document.getElementById('mj-clone1-iframe');
            if (!modal || !iframe) return;
            var rId = String(roomID);
            if (cloneModalLoadedRoomId !== rId || !iframe.src || iframe.src.indexOf('about:blank') !== -1) {
                cloneModalLoadedRoomId = rId;
                iframe.src = buildScoresRoomUrl('clone1=1');
            }
            refreshScreen2StatusUI();
            modal.classList.add('open');
        }

        function closeClone1LargeOverlay() {
            var modal = document.getElementById('mj-clone1-modal');
            var iframe = document.getElementById('mj-clone1-iframe');
            if (modal) modal.classList.remove('open');
            if (iframe) {
                iframe.src = 'about:blank';
                cloneModalLoadedRoomId = '';
            }
        }

        function openClone1DetachedWindowOnScreen1() {
            if (typeof roomID === 'undefined' || !roomID) return;
            var geo = pickTargetScreenGeometry(1);
            var w = Math.min(1260, Math.round(geo.width * 0.82));
            var h = Math.min(740, Math.round(geo.height * 0.82));
            var l = Math.round(geo.left + (geo.width - w) / 2);
            var t = Math.round(geo.top + (geo.height - h) / 2);
            var url = buildScoresRoomUrl('clone1=1&targetScreen=1');
            var feats = [
                'popup=yes', 'menubar=no', 'toolbar=no', 'location=no', 'status=no',
                'resizable=yes', 'scrollbars=no',
                'left=' + l, 'top=' + t, 'width=' + w, 'height=' + h
            ].join(',');

            try {
                scoresClone1Win = window.open(url, 'BuzTaPuceScoresCloneScreen1', feats);
                if (scoresClone1Win) {
                    scoresClone1Win.focus();
                }
            } catch (e) {}
        }

        function injectPipAndClone1UI() {
            if (!document.getElementById('mj-pip-monitor')) {
                var pip = document.createElement('div');
                pip.id = 'mj-pip-monitor';
                pip.innerHTML = [
                    '<div id="mj-pip-header" title="Maintenez cliqué pour déplacer ce moniteur où vous voulez">',
                    '  <div class="mj-pip-title">',
                    '    <span>📺 RETOUR RÉGIE</span>',
                    '    <span id="pip-s2-dot" style="font-size:0.65rem; font-weight:800;"></span>',
                    '  </div>',
                    '  <div class="mj-pip-actions">',
                    '    <button type="button" id="pip-btn-collapse" class="mj-pip-win-btn btn-pip-gold" title="Réduire en barre compacte"></button>',
                    '    <button type="button" id="pip-btn-size" class="mj-pip-win-btn btn-pip-blue" title="Agrandir la vignette"></button>',
                    '    <button type="button" id="pip-btn-hide" class="mj-pip-win-btn btn-pip-red" title="Masquer le mini-retour (réactivable dans 📺 Écran 2)"><svg width="11" height="11" viewBox="0 0 12 12"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>',
                    '  </div>',
                    '</div>',
                    '<div id="mj-pip-viewport">',
                    '  <iframe id="mj-pip-iframe" src="about:blank" allow="autoplay"></iframe>',
                    '</div>',
                    '<div id="mj-pip-footer">',
                    '  <button type="button" id="pip-btn-qr" class="mj-pip-icon-btn btn-pip-gold" title="Zoomer / Réduire le QR Code sur l\'Écran 2 et le retour">🔍 QR</button>',
                    '  <button type="button" id="pip-btn-clone1" class="mj-pip-icon-btn btn-pip-purple" title="Voir les scores en grand sur votre Écran 1 SANS couper l\'Écran 2">🖥️ Dupliquer Écran 1</button>',
                    '  <button type="button" id="pip-btn-fs2" class="mj-pip-icon-btn btn-pip-green" title="Lancer ou forcer le Plein Écran sur l\'Écran 2">⛶ Écran 2</button>',
                    '</div>'
                ].join('');
                document.body.appendChild(pip);

                if (pipSavedPos && typeof pipSavedPos.left === 'number' && typeof pipSavedPos.top === 'number') {
                    pip.style.left = pipSavedPos.left + 'px';
                    pip.style.top = pipSavedPos.top + 'px';
                    pip.style.bottom = 'auto';
                }

                // Déplacement libre à la souris (Drag & Drop)
                var header = document.getElementById('mj-pip-header');
                var dragging = false;
                var startX = 0, startY = 0, origX = 0, origY = 0;

                header.addEventListener('pointerdown', function(ev) {
                    if (ev.target && ev.target.closest('button')) return;
                    dragging = true;
                    var rect = pip.getBoundingClientRect();
                    startX = ev.clientX;
                    startY = ev.clientY;
                    origX = rect.left;
                    origY = rect.top;
                    pip.style.left = origX + 'px';
                    pip.style.top = origY + 'px';
                    pip.style.bottom = 'auto';
                    try { header.setPointerCapture(ev.pointerId); } catch (e) {}
                });

                header.addEventListener('pointermove', function(ev) {
                    if (!dragging) return;
                    var nx = origX + (ev.clientX - startX);
                    var ny = origY + (ev.clientY - startY);
                    var rect = pip.getBoundingClientRect();
                    var maxX = Math.max(8, window.innerWidth - rect.width - 8);
                    var maxY = Math.max(8, window.innerHeight - rect.height - 8);
                    nx = Math.min(Math.max(8, nx), maxX);
                    ny = Math.min(Math.max(8, ny), maxY);
                    pip.style.left = Math.round(nx) + 'px';
                    pip.style.top = Math.round(ny) + 'px';
                });

                function endPipDrag(ev) {
                    if (!dragging) return;
                    dragging = false;
                    try { header.releasePointerCapture(ev.pointerId); } catch (e) {}
                    var rect = pip.getBoundingClientRect();
                    pipSavedPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
                    try { localStorage.setItem(PIP_POS_KEY, JSON.stringify(pipSavedPos)); } catch (e) {}
                }
                header.addEventListener('pointerup', endPipDrag);
                header.addEventListener('pointercancel', endPipDrag);

                window.addEventListener('resize', function() { clampPipPosition(pip); });

                document.getElementById('pip-btn-collapse').onclick = function() {
                    pipCollapsed = !pipCollapsed;
                    try { localStorage.setItem(PIP_COLLAPSED_KEY, pipCollapsed ? 'true' : 'false'); } catch (e) {}
                    syncPipMonitorState();
                };
                document.getElementById('pip-btn-size').onclick = function() {
                    if (pipCollapsed) {
                        pipCollapsed = false;
                        pipLarge = true;
                        try {
                            localStorage.setItem(PIP_COLLAPSED_KEY, 'false');
                            localStorage.setItem(PIP_SIZE_KEY, 'true');
                        } catch (e) {}
                    } else {
                        pipLarge = !pipLarge;
                        try { localStorage.setItem(PIP_SIZE_KEY, pipLarge ? 'true' : 'false'); } catch (e) {}
                    }
                    syncPipMonitorState();
                };
                document.getElementById('pip-btn-hide').onclick = function() {
                    pipVisible = false;
                    try { localStorage.setItem(PIP_VISIBLE_KEY, 'false'); } catch (e) {}
                    syncPipMonitorState();
                };
                document.getElementById('pip-btn-qr').onclick = function() {
                    triggerRemoteQrZoomToggle();
                };
                document.getElementById('pip-btn-clone1').onclick = function() {
                    openClone1LargeOverlay();
                };
                document.getElementById('pip-btn-fs2').onclick = function() {
                    launchScoresPopupWindow(2, true);
                };
            }

            if (!document.getElementById('mj-clone1-modal')) {
                var modal = document.createElement('div');
                modal.id = 'mj-clone1-modal';
                modal.innerHTML = [
                    '<div class="mj-clone1-card">',
                    '  <div class="mj-clone1-bar">',
                    '    <div style="font-weight:800; color:#facc15; font-size:0.95rem; display:flex; align-items:center; gap:8px;">',
                    '      <span>🖥️ VUE GRAND FORMAT SUR ÉCRAN 1</span>',
                    '      <span style="font-size:0.75rem; color:#bbf7d0; font-weight:700;">(L\'Écran 2 public reste intact en Plein Écran)</span>',
                    '    </div>',
                    '    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">',
                    '      <button type="button" id="clone1-btn-qr" class="mj-pip-icon-btn btn-pip-gold">🔍 Zoom QR</button>',
                    '      <button type="button" id="clone1-btn-podium" class="mj-pip-icon-btn btn-pip-gold">🏆 Podium</button>',
                    '      <button type="button" id="clone1-btn-ranking" class="mj-pip-icon-btn btn-pip-blue">📋 Classement</button>',
                    '      <button type="button" id="clone1-btn-confetti" class="mj-pip-icon-btn btn-pip-green">🎉 Confettis</button>',
                    '      <button type="button" id="clone1-btn-popout" class="mj-pip-icon-btn btn-pip-purple" title="Ouvrir dans une vraie fenêtre séparée sur l\'Écran 1">🗗 Fenêtre libre Écran 1</button>',
                    '      <button type="button" id="clone1-btn-close" class="mj-pip-icon-btn btn-pip-red">✕ Fermer l\'aperçu</button>',
                    '    </div>',
                    '  </div>',
                    '  <div class="mj-clone1-body">',
                    '    <iframe id="mj-clone1-iframe" src="about:blank"></iframe>',
                    '  </div>',
                    '</div>'
                ].join('');
                document.body.appendChild(modal);

                modal.addEventListener('click', function(ev) {
                    if (ev.target === modal) closeClone1LargeOverlay();
                });
                document.getElementById('clone1-btn-qr').onclick = function() {
                    triggerRemoteQrZoomToggle();
                };
                document.getElementById('clone1-btn-podium').onclick = function() {
                    triggerRemoteFinalAction('SHOW_PODIUM');
                };
                document.getElementById('clone1-btn-ranking').onclick = function() {
                    triggerRemoteFinalAction('SHOW_LEADERBOARD');
                };
                document.getElementById('clone1-btn-confetti').onclick = function() {
                    triggerRemoteFinalAction('RELAUNCH_PODIUM');
                };
                document.getElementById('clone1-btn-popout').onclick = function() {
                    closeClone1LargeOverlay();
                    openClone1DetachedWindowOnScreen1();
                };
                document.getElementById('clone1-btn-close').onclick = function() {
                    closeClone1LargeOverlay();
                };
            }
        }

        function injectScreen2RemoteUI() {
            var tools = document.getElementById('top-right-tools');
            if (tools) {
                // Remplace l'ancien bouton "Écran Scores" par le bouton-pilote intelligent "📺 Écran 2"
                var oldScoreBtn = tools.querySelector('button[onclick*="openScoreBoard"]');
                if (oldScoreBtn && !document.getElementById('btn-mj-screen2-master')) {
                    oldScoreBtn.id = 'btn-mj-screen2-master';
                    oldScoreBtn.removeAttribute('onclick');
                    oldScoreBtn.onclick = toggleScreen2MenuDropdown;
                    oldScoreBtn.title = 'Piloter à distance l\'Écran Géant des scores (Écran 2, Plein Écran, Fenêtre, QR Code, Podium)';
                }
            }

            if (!document.getElementById('mj-screen2-dropdown')) {
                var dd = document.createElement('div');
                dd.id = 'mj-screen2-dropdown';
                dd.innerHTML = [
                    '<div class="s2-dd-header">',
                    '  <span style="font-weight:800; color:#facc15; font-size:0.9rem;">📺 TÉLÉCOMMANDE ÉCRAN 2</span>',
                    '  <span id="s2-detected-screens-badge" style="font-size:0.72rem; font-weight:700;"></span>',
                    '</div>',
                    '<div id="s2-live-status-banner" class="s2-status-pill is-closed">🔴 Écran Scores actuellement fermé</div>',
                    '<div class="s2-dd-grid">',
                    '  <button type="button" class="s2-cmd-btn s2-primary-green" id="s2-btn-open-fs2">',
                    '    <span>⛶</span><span>Lancer / Forcer Plein Écran sur Écran 2</span>',
                    '  </button>',
                    '  <button type="button" class="s2-cmd-btn s2-blue" id="s2-btn-windowed">',
                    '    <span>🗗</span><span>Passer en Mode Fenêtre (Sortir Plein Écran)</span>',
                    '  </button>',
                    '  <div style="display:flex; gap:6px;">',
                    '    <button type="button" class="s2-cmd-btn s2-indigo" style="flex:1;" id="s2-btn-bring-s1" title="Ramener la fenêtre des scores sur votre écran principal">',
                    '      <span>👁️</span><span>Ramener Écran 1</span>',
                    '    </button>',
                    '    <button type="button" class="s2-cmd-btn s2-indigo" style="flex:1;" id="s2-btn-send-s2" title="Renvoyer la fenêtre des scores sur le 2e écran">',
                    '      <span>🚀</span><span>Fenêtre Écran 2</span>',
                    '    </button>',
                    '  </div>',
                    '  <div style="display:flex; gap:6px;">',
                    '    <button type="button" class="s2-cmd-btn s2-purple" style="flex:1;" id="s2-btn-clone1-overlay" title="Ouvrir en grand sur votre Écran 1 sans toucher au Plein Écran de l\'Écran 2">',
                    '      <span>🖥️</span><span>Dupliquer sur Écran 1 (Grand)</span>',
                    '    </button>',
                    '    <button type="button" class="s2-cmd-btn s2-purple" style="width:auto; padding:9px 10px;" id="s2-btn-clone1-win" title="Ouvrir une 2e fenêtre indépendante sur l\'Écran 1">',
                    '      <span>🗗</span>',
                    '    </button>',
                    '  </div>',
                    '  <button type="button" class="s2-cmd-btn s2-gold" id="s2-btn-qr-zoom">',
                    '    <span>🔍</span><span>Zoomer le QR Code en grand</span>',
                    '  </button>',
                    '  <div id="s2-podium-controls-section" style="display:none; flex-direction:column; gap:6px; padding-top:6px; border-top:1px solid rgba(255,255,255,0.14);">',
                    '    <div style="font-size:0.72rem; font-weight:800; color:#facc15; text-transform:uppercase; letter-spacing:0.5px;">🏆 Contrôle du Final à distance</div>',
                    '    <div style="display:flex; gap:6px;">',
                    '      <button type="button" class="s2-cmd-btn s2-gold" style="flex:1;" id="s2-btn-show-podium"><span>🏆</span><span>Podium</span></button>',
                    '      <button type="button" class="s2-cmd-btn s2-blue" style="flex:1;" id="s2-btn-show-ranking"><span>📋</span><span>Classement</span></button>',
                    '    </div>',
                    '    <button type="button" class="s2-cmd-btn s2-primary-green" id="s2-btn-relaunch-confetti"><span>🎉</span><span>Relancer l\'animation & Confettis</span></button>',
                    '  </div>',
                    '  <div style="padding-top:8px; border-top:1px solid rgba(255,255,255,0.14); display:flex; flex-direction:column; gap:6px;">',
                    '    <div style="font-size:0.72rem; color:#bdc3c7; font-weight:700;">MINI-RETOUR VIDÉO DANS LA RÉGIE</div>',
                    '    <select id="s2-btn-toggle-pip" class="s2-dd-select">',
                    '      <option value="show">Affiché (Vignette 16:9 active)</option>',
                    '      <option value="hide">Masqué</option>',
                    '    </select>',
                    '    <div style="font-size:0.72rem; color:#bdc3c7; font-weight:700; margin-top:2px;">OUVERTURE AUTO SUR ÉCRAN 2</div>',
                    '    <select id="s2-btn-toggle-auto" class="s2-dd-select">',
                    '      <option value="auto">Automatique au lancement</option>',
                    '      <option value="manual">Manuelle uniquement</option>',
                    '    </select>',
                    '    <button type="button" class="s2-cmd-btn s2-blue" id="s2-btn-popup-help" style="margin-top:2px;">',
                    '      <span>❓</span><span>Aide déblocage Pop-up (Chrome / Safari)</span>',
                    '    </button>',
                    '    <button type="button" class="s2-cmd-btn s2-danger" id="s2-btn-close-scores" style="margin-top:2px;">',
                    '      <span>✕</span><span>Fermer la fenêtre Écran Scores</span>',
                    '    </button>',
                    '  </div>',
                    '</div>'
                ].join('');
                document.body.appendChild(dd);

                document.getElementById('s2-btn-open-fs2').onclick = function() {
                    launchScoresPopupWindow(2, true);
                    closeScreen2MenuDropdown();
                };
                document.getElementById('s2-btn-windowed').onclick = function() {
                    var rId = getActiveMjRoomId();
                    if (isScoresPopupAlive()) {
                        // Si la fenêtre a été ouverte via 'popup,fullscreen' (plein écran natif OS où domFullscreen=false),
                        // Chrome verrouille le mode plein écran de cette popup : on la rouvre instantanément en mode Fenêtre !
                        if (remoteScoresTelemetry.fullscreen && !remoteScoresTelemetry.domFullscreen) {
                            openPopupWithExactGeometry(rId, remoteScoresTelemetry.onScreen2 ? 2 : 1, false, false);
                        } else {
                            var geo2 = pickTargetScreenGeometry(remoteScoresTelemetry.onScreen2 ? 2 : 1);
                            sendCmdToScores('EXIT_FULLSCREEN', {
                                left: Math.round(geo2.left),
                                top: Math.round(geo2.top),
                                width: Math.round(geo2.width),
                                height: Math.round(geo2.height)
                            });
                            setTimeout(refreshScreen2StatusUI, 250);
                        }
                    } else {
                        launchScoresPopupWindow(2, false, false);
                    }
                    closeScreen2MenuDropdown();
                };
                document.getElementById('s2-btn-bring-s1').onclick = function() {
                    moveExistingOrOpenScores(1, false);
                    closeScreen2MenuDropdown();
                };
                document.getElementById('s2-btn-send-s2').onclick = function() {
                    moveExistingOrOpenScores(2, false);
                    closeScreen2MenuDropdown();
                };
                document.getElementById('s2-btn-clone1-overlay').onclick = function() {
                    closeScreen2MenuDropdown();
                    openClone1LargeOverlay();
                };
                document.getElementById('s2-btn-clone1-win').onclick = function() {
                    closeScreen2MenuDropdown();
                    openClone1DetachedWindowOnScreen1();
                };
                document.getElementById('s2-btn-toggle-pip').onchange = function() {
                    pipVisible = (this.value === 'show');
                    if (pipVisible) pipCollapsed = false;
                    try {
                        localStorage.setItem(PIP_VISIBLE_KEY, pipVisible ? 'true' : 'false');
                        localStorage.setItem(PIP_COLLAPSED_KEY, pipCollapsed ? 'true' : 'false');
                    } catch (e) {}
                    syncPipMonitorState();
                };
                document.getElementById('s2-btn-qr-zoom').onclick = function() {
                    triggerRemoteQrZoomToggle();
                };
                document.getElementById('s2-btn-show-podium').onclick = function() {
                    triggerRemoteFinalAction('SHOW_PODIUM');
                };
                document.getElementById('s2-btn-show-ranking').onclick = function() {
                    triggerRemoteFinalAction('SHOW_LEADERBOARD');
                };
                document.getElementById('s2-btn-relaunch-confetti').onclick = function() {
                    triggerRemoteFinalAction('RELAUNCH_PODIUM');
                };
                document.getElementById('s2-btn-toggle-auto').onchange = function() {
                    autoScoresScreen2 = (this.value === 'auto');
                    try { localStorage.setItem(AUTO_SCREEN2_PREF_KEY, autoScoresScreen2 ? 'true' : 'false'); } catch (e) {}
                    setAutoScoresToggleUI('new', autoScoresScreen2, false);
                    if (autoScoresScreen2) queryScreenLayoutAsync(true);
                    refreshScreen2StatusUI();
                };
                document.getElementById('s2-btn-popup-help').onclick = function() {
                    closeScreen2MenuDropdown();
                    showBrowserPopupHelpModal(function() {
                        launchScoresPopupWindow(2, true, false);
                    });
                };
                document.getElementById('s2-btn-close-scores').onclick = function() {
                    sendCmdToScores('CLOSE_WINDOW', {});
                    if (scoresPopupWin && !scoresPopupWin.closed) {
                        try { scoresPopupWin.close(); } catch (e) {}
                    }
                    scoresPopupWin = null;
                    remoteScoresTelemetry.alive = false;
                    remoteScoresTelemetry.fullscreen = false;
                    refreshScreen2StatusUI();
                    closeScreen2MenuDropdown();
                };
            }

            // Barre de pilotage directe du Podium Final dans le Dashboard MJ (quand Fin de Partie est activée)
            var roBanner = document.getElementById('readonly-banner');
            if (roBanner && roBanner.parentNode && !document.getElementById('mj-remote-podium-bar')) {
                var podBar = document.createElement('div');
                podBar.id = 'mj-remote-podium-bar';
                podBar.style.cssText = 'display:none; max-width:850px; margin:0 auto 18px auto; padding:12px 16px; border-radius:12px; background:rgba(15, 23, 42, 0.88); border:2px solid #facc15; box-shadow:0 8px 24px rgba(0,0,0,0.45); align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;';
                podBar.innerHTML = [
                    '<div style="font-weight:800; color:#facc15; font-size:0.92rem; display:flex; align-items:center; gap:8px;">',
                    '  <span>🏆 PILOTAGE ÉCRAN GÉANT (FIN DE PARTIE) :</span>',
                    '</div>',
                    '<div style="display:flex; gap:8px; flex-wrap:wrap;">',
                    '  <button type="button" id="bar-btn-show-ranking" style="margin:0; width:auto; padding:8px 14px; font-size:0.85rem; font-weight:800; border-radius:8px; background:#2563eb; color:white; border:1px solid #60a5fa; cursor:pointer;">📋 Classement complet</button>',
                    '  <button type="button" id="bar-btn-show-podium" style="margin:0; width:auto; padding:8px 14px; font-size:0.85rem; font-weight:800; border-radius:8px; background:#eab308; color:#0f172a; border:1px solid #fef08a; cursor:pointer;">🏆 Afficher le Podium</button>',
                    '  <button type="button" id="bar-btn-relaunch-podium" style="margin:0; width:auto; padding:8px 14px; font-size:0.85rem; font-weight:800; border-radius:8px; background:#16a34a; color:white; border:1px solid #4ade80; cursor:pointer;">🎉 Relancer Podium & Confettis</button>',
                    '  <button type="button" id="bar-btn-clone1-view" style="margin:0; width:auto; padding:8px 14px; font-size:0.85rem; font-weight:800; border-radius:8px; background:#7c3aed; color:white; border:1px solid #c084fc; cursor:pointer;">🖥️ Dupliquer sur Écran 1</button>',
                    '</div>'
                ].join('');
                roBanner.parentNode.insertBefore(podBar, roBanner.nextSibling);

                document.getElementById('bar-btn-show-ranking').onclick = function() {
                    triggerRemoteFinalAction('SHOW_LEADERBOARD');
                };
                document.getElementById('bar-btn-show-podium').onclick = function() {
                    triggerRemoteFinalAction('SHOW_PODIUM');
                };
                document.getElementById('bar-btn-relaunch-podium').onclick = function() {
                    triggerRemoteFinalAction('RELAUNCH_PODIUM');
                };
                document.getElementById('bar-btn-clone1-view').onclick = function() {
                    openClone1LargeOverlay();
                };
            }

            injectAutoScreen2InCreateModal();
            injectPipAndClone1UI();
            refreshScreen2StatusUI();
        }

        // Surcharge propre de openScoreBoard() appelée automatiquement à la fin de launchDashboard()
        window.openScoreBoard = function() {
            if (typeof roomID === 'undefined' || !roomID) return;
            if (window.isTutoRunning || window.isSandboxMode) return;

            if (suppressNextAutoOpen) {
                suppressNextAutoOpen = false;
                // Si l'interrupteur Auto-Scores Écran 2 est sur NON, on n'ouvre rien tout seul au lancement
                if (!autoScoresScreen2) {
                    refreshScreen2StatusUI();
                    return;
                }
                // Si Auto-Scores est sur OUI : si 2e écran détecté -> Plein Écran auto sur Écran 2 !
                if (isMultiScreenDetectedSync()) {
                    launchScoresPopupWindow(2, true);
                } else {
                    // Vérifie de manière asynchrone au cas où getScreenDetails est déjà accordé
                    queryScreenLayoutAsync(false).then(function(details) {
                        if (details && details.screens && details.screens.length > 1) {
                            launchScoresPopupWindow(2, true);
                        } else {
                            refreshScreen2StatusUI();
                        }
                    });
                }
                return;
            }

            // Appel manuel : ouvre le menu ou lance sur Écran 2
            if (isMultiScreenDetectedSync()) {
                launchScoresPopupWindow(2, true);
            } else {
                launchScoresPopupWindow(1, false);
            }
        };

        setInterval(refreshScreen2StatusUI, 1500);


        function injectScreen2Styles() {
            if (!document.getElementById('mj-screen2-styles')) {
                var st = document.createElement('style');
                st.id = 'mj-screen2-styles';
                st.textContent = [
                    '.s2-dd-select {',
                    '  width: 100%;',
                    '  padding: 7px 9px;',
                    '  font-size: 0.82rem;',
                    '  border-radius: 8px;',
                    '  border: 1px solid rgba(255, 255, 255, 0.22);',
                    '  background: rgba(0, 0, 0, 0.55);',
                    '  color: #ffffff;',
                    '  margin: 0;',
                    '  box-sizing: border-box;',
                    '}',
                    '#top-right-tools {',
                    '  width: 184px !important;',
                    '  box-sizing: border-box !important;',
                    '}',
                    '#top-right-tools .top-right-btn {',
                    '  box-sizing: border-box !important;',
                    '  width: 100% !important;',
                    '  padding: 0 10px !important;',
                    '  font-size: 0.78rem !important;',
                    '  overflow: hidden;',
                    '}',
                    '#top-right-tools .top-right-btn .tr-btn-lbl {',
                    '  overflow: hidden;',
                    '  text-overflow: ellipsis;',
                    '  white-space: nowrap;',
                    '}',
                    '#top-right-tools .top-right-btn.btn-s2-closed {',
                    '  background: linear-gradient(135deg, rgba(239, 68, 68, 0.26), rgba(153, 27, 27, 0.16));',
                    '  border: 1px solid rgba(248, 113, 113, 0.65);',
                    '  color: #fecaca;',
                    '}',
                    '#top-right-tools .top-right-btn.btn-s2-win {',
                    '  background: linear-gradient(135deg, rgba(234, 179, 8, 0.30), rgba(161, 98, 7, 0.18));',
                    '  border: 1px solid rgba(250, 204, 21, 0.75);',
                    '  color: #fef08a;',
                    '}',
                    '#top-right-tools .top-right-btn.btn-s2-fs {',
                    '  background: linear-gradient(135deg, rgba(34, 197, 94, 0.32), rgba(21, 128, 61, 0.20));',
                    '  border: 1px solid rgba(74, 222, 128, 0.8);',
                    '  color: #bbf7d0;',
                    '  box-shadow: 0 0 12px rgba(34, 197, 94, 0.35);',
                    '}',
                    'body.day-mode #top-right-tools .top-right-btn.btn-s2-closed { background:#fee2e2 !important; border-color:#dc2626 !important; color:#7f1d1d !important; }',
                    'body.day-mode #top-right-tools .top-right-btn.btn-s2-win { background:#fef9c3 !important; border-color:#ca8a04 !important; color:#713f12 !important; }',
                    'body.day-mode #top-right-tools .top-right-btn.btn-s2-fs { background:#dcfce7 !important; border-color:#16a34a !important; color:#14532d !important; }',
                    '#mj-screen2-dropdown {',
                    '  display: none;',
                    '  position: fixed;',
                    '  top: 15px;',
                    '  right: 206px;',
                    '  width: 320px;',
                    '  max-width: calc(100vw - 30px);',
                    '  max-height: calc(100vh - 30px);',
                    '  overflow-y: auto;',
                    '  box-sizing: border-box;',
                    '  background: rgba(15, 23, 42, 0.97);',
                    '  border: 1px solid rgba(250, 204, 21, 0.55);',
                    '  border-radius: 14px;',
                    '  padding: 14px;',
                    '  z-index: 2200000;',
                    '  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.75);',
                    '  backdrop-filter: blur(16px);',
                    '  color: #f8fafc;',
                    '  text-align: left;',
                    '}',
                    '@media (max-width: 600px) {',
                    '  #mj-screen2-dropdown { top: 58px; right: 15px; }',
                    '}',
                    '#mj-screen2-dropdown.open { display: block; }',
                    'body.day-mode #mj-screen2-dropdown {',
                    '  background: rgba(255, 255, 255, 0.98);',
                    '  color: #1e293b;',
                    '  border-color: #eab308;',
                    '}',
                    'body.day-mode .s2-dd-select {',
                    '  background: #ffffff !important;',
                    '  color: #1e293b !important;',
                    '  border-color: #94a3b8 !important;',
                    '}',
                    '.s2-dd-header { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; gap:6px; }',
                    '.s2-status-pill { font-size:0.76rem; font-weight:800; padding:7px 10px; border-radius:8px; margin-bottom:10px; text-align:center; box-sizing:border-box; }',
                    '.s2-status-pill.is-closed { background:rgba(239,68,68,0.2); border:1px solid rgba(248,113,113,0.5); color:#fecaca; }',
                    '.s2-status-pill.is-win { background:rgba(234,179,8,0.22); border:1px solid rgba(250,204,21,0.55); color:#fef08a; }',
                    '.s2-status-pill.is-fs { background:rgba(34,197,94,0.22); border:1px solid rgba(74,222,128,0.6); color:#bbf7d0; }',
                    'body.day-mode .s2-status-pill.is-closed { background:#fee2e2; color:#7f1d1d; border-color:#dc2626; }',
                    'body.day-mode .s2-status-pill.is-win { background:#fef9c3; color:#713f12; border-color:#ca8a04; }',
                    'body.day-mode .s2-status-pill.is-fs { background:#dcfce7; color:#14532d; border-color:#16a34a; }',
                    '.s2-dd-grid { display:flex; flex-direction:column; gap:7px; }',
                    '.s2-cmd-btn {',
                    '  width: 100%; margin: 0; padding: 9px 11px; border-radius: 9px;',
                    '  box-sizing: border-box !important;',
                    '  text-transform: none !important;',
                    '  line-height: 1.25;',
                    '  white-space: normal;',
                    '  font-size: 0.82rem; font-weight: 700; cursor: pointer;',
                    '  display: flex; align-items: center; justify-content: flex-start; gap: 8px;',
                    '  transition: transform 0.12s ease, filter 0.15s ease; text-align: left;',
                    '}',
                    '.s2-cmd-btn:hover { filter: brightness(1.12); transform: translateY(-1px); }',
                    '.s2-primary-green { background: linear-gradient(135deg, #16a34a, #15803d); border: 1px solid #4ade80; color: #ffffff; }',
                    '.s2-blue { background: linear-gradient(135deg, #2563eb, #1d4ed8); border: 1px solid #60a5fa; color: #ffffff; }',
                    '.s2-indigo { background: linear-gradient(135deg, #4f46e5, #3730a3); border: 1px solid #818cf8; color: #ffffff; justify-content: center; }',
                    '.s2-gold { background: linear-gradient(135deg, #eab308, #ca8a04); border: 1px solid #fef08a; color: #0f172a; }',
                    '.s2-auto-on { background: rgba(22, 163, 74, 0.25); border: 1px solid #4ade80; color: #dcfce7; }',
                    '.s2-auto-off { background: rgba(37, 99, 235, 0.25); border: 1px solid #60a5fa; color: #dbeafe; }',
                    '.s2-danger { background: linear-gradient(135deg, #dc2626, #991b1b); border: 1px solid #f87171; color: #ffffff; }',
                    '.s2-purple { background: linear-gradient(135deg, #7c3aed, #5b21b6); border: 1px solid #c084fc; color: #ffffff; }',
                    '#mj-pip-monitor {',
                    '  position: fixed;',
                    '  left: 16px;',
                    '  bottom: 16px;',
                    '  width: 320px;',
                    '  background: rgba(11, 17, 32, 0.96);',
                    '  border: 2px solid #facc15;',
                    '  border-radius: 12px;',
                    '  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.78);',
                    '  z-index: 2050000;',
                    '  overflow: hidden;',
                    '  display: none;',
                    '  flex-direction: column;',
                    '  user-select: none;',
                    '}',
                    '#mj-pip-monitor.pip-collapsed {',
                    '  width: auto;',
                    '  min-width: 235px;',
                    '}',
                    '#mj-pip-header {',
                    '  display: flex;',
                    '  align-items: center;',
                    '  justify-content: space-between;',
                    '  gap: 6px;',
                    '  padding: 6px 9px;',
                    '  background: linear-gradient(90deg, #0f172a, #1e293b);',
                    '  border-bottom: 1px solid rgba(250, 204, 21, 0.35);',
                    '  cursor: grab;',
                    '}',
                    '#mj-pip-header:active { cursor: grabbing; }',
                    '.mj-pip-title {',
                    '  display: flex; align-items: center; gap: 6px;',
                    '  font-size: 0.74rem; font-weight: 800; color: #facc15;',
                    '  letter-spacing: 0.4px; white-space: nowrap;',
                    '}',
                    '.mj-pip-actions { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }',
                    '.mj-pip-win-btn {',
                    '  width: 24px !important; height: 24px !important;',
                    '  min-width: 24px !important; max-width: 24px !important;',
                    '  padding: 0 !important; margin: 0 !important;',
                    '  border-radius: 6px !important;',
                    '  display: inline-flex !important; align-items: center !important; justify-content: center !important;',
                    '  cursor: pointer; border: 1px solid transparent; box-sizing: border-box !important;',
                    '  transition: filter 0.15s ease, transform 0.1s ease; flex-shrink: 0;',
                    '}',
                    '.mj-pip-win-btn:hover { filter: brightness(1.14); transform: translateY(-1px); }',
                    '.mj-pip-win-btn.btn-pip-blue { background: #2563eb; border-color: #60a5fa; color: #ffffff; }',
                    '.mj-pip-win-btn.btn-pip-gold { background: #eab308; border-color: #fef08a; color: #0f172a; }',
                    '.mj-pip-win-btn.btn-pip-red { background: #dc2626; border-color: #f87171; color: #ffffff; }',
                    '.mj-pip-icon-btn {',
                    '  width: auto !important; margin: 0 !important;',
                    '  padding: 3px 7px !important; border-radius: 6px !important;',
                    '  font-size: 0.72rem !important; font-weight: 800 !important;',
                    '  cursor: pointer; line-height: 1.2;',
                    '  border: 1px solid transparent;',
                    '}',
                    '.mj-pip-icon-btn.btn-pip-blue { background: #2563eb; border-color: #60a5fa; color: #ffffff; }',
                    '.mj-pip-icon-btn.btn-pip-purple { background: #7c3aed; border-color: #c084fc; color: #ffffff; }',
                    '.mj-pip-icon-btn.btn-pip-gold { background: #eab308; border-color: #fef08a; color: #0f172a; }',
                    '.mj-pip-icon-btn.btn-pip-green { background: #16a34a; border-color: #4ade80; color: #ffffff; }',
                    '.mj-pip-icon-btn.btn-pip-red { background: #dc2626; border-color: #f87171; color: #ffffff; }',
                    '.mj-pip-icon-btn.btn-pip-disabled, .mj-pip-icon-btn:disabled { background: #64748b !important; border-color: #94a3b8 !important; color: #cbd5e1 !important; opacity: 0.55 !important; cursor: not-allowed !important; pointer-events: auto !important; filter: none !important; transform: none !important; }',
                    '#mj-pip-viewport {',
                    '  position: relative;',
                    '  width: 320px;',
                    '  height: 180px;',
                    '  background: #020617;',
                    '  overflow: hidden;',
                    '}',
                    '#mj-pip-monitor.pip-size-lg { width: 448px; }',
                    '#mj-pip-monitor.pip-size-lg #mj-pip-viewport { width: 448px; height: 252px; }',
                    '#mj-pip-monitor.pip-collapsed #mj-pip-viewport,',
                    '#mj-pip-monitor.pip-collapsed #mj-pip-footer { display: none !important; }',
                    '#mj-pip-iframe {',
                    '  position: absolute;',
                    '  top: 0; left: 0;',
                    '  width: 1920px;',
                    '  height: 1080px;',
                    '  border: none;',
                    '  transform-origin: 0 0;',
                    '  transform: scale(0.1666667);',
                    '  pointer-events: auto;',
                    '  background: #020617;',
                    '}',
                    '#mj-pip-monitor.pip-size-lg #mj-pip-iframe {',
                    '  transform: scale(0.2333333);',
                    '}',
                    '#mj-pip-footer {',
                    '  display: flex; align-items: center; justify-content: space-between; gap: 5px;',
                    '  padding: 5px 8px;',
                    '  background: rgba(15, 23, 42, 0.98);',
                    '  border-top: 1px solid rgba(255, 255, 255, 0.1);',
                    '}',
                    '#mj-clone1-modal {',
                    '  display: none;',
                    '  position: fixed;',
                    '  inset: 0;',
                    '  z-index: 2250000;',
                    '  background: rgba(2, 6, 23, 0.84);',
                    '  backdrop-filter: blur(8px);',
                    '  align-items: center;',
                    '  justify-content: center;',
                    '  padding: 18px;',
                    '}',
                    '#mj-clone1-modal.open { display: flex; }',
                    '.mj-clone1-card {',
                    '  width: min(94vw, 1320px);',
                    '  background: #0f172a;',
                    '  border: 2px solid #facc15;',
                    '  border-radius: 14px;',
                    '  box-shadow: 0 24px 60px rgba(0,0,0,0.85);',
                    '  overflow: hidden;',
                    '  display: flex;',
                    '  flex-direction: column;',
                    '}',
                    '.mj-clone1-bar {',
                    '  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;',
                    '  padding: 10px 14px;',
                    '  background: linear-gradient(90deg, #0f172a, #1e293b);',
                    '  border-bottom: 1px solid rgba(250, 204, 21, 0.4);',
                    '}',
                    '.mj-clone1-body {',
                    '  position: relative;',
                    '  width: 100%;',
                    '  aspect-ratio: 16 / 9;',
                    '  max-height: 78vh;',
                    '  background: #020617;',
                    '}',
                    '#mj-clone1-iframe {',
                    '  width: 100%; height: 100%; border: none; background: #020617;',
                    '}',
                    '@keyframes mjBounceArrowTop {',
                    '  0%, 100% { transform: translateY(0); }',
                    '  50% { transform: translateY(-6px); }',
                    '}',
                    '#mj-popup-top-pointer {',
                    '  display: none;',
                    '  position: fixed;',
                    '  top: 8px;',
                    '  z-index: 2350000;',
                    '  background: linear-gradient(135deg, #dc2626, #991b1b);',
                    '  color: #ffffff;',
                    '  border: 2px solid #facc15;',
                    '  border-radius: 12px;',
                    '  padding: 9px 14px;',
                    '  font-size: 0.82rem;',
                    '  box-shadow: 0 12px 30px rgba(0,0,0,0.8);',
                    '  animation: mjBounceArrowTop 1s infinite ease-in-out;',
                    '  max-width: 520px;',
                    '  pointer-events: none;',
                    '}',
                    '#mj-popup-top-pointer.open { display: flex; align-items: center; gap: 8px; }',
                    '#mj-popup-top-pointer.pos-right { right: 55px; }',
                    '#mj-popup-top-pointer.pos-left { left: 55px; }',
                    '#mj-popup-help-modal {',
                    '  display: none;',
                    '  position: fixed;',
                    '  inset: 0;',
                    '  z-index: 2300000;',
                    '  background: rgba(2, 6, 23, 0.86);',
                    '  backdrop-filter: blur(8px);',
                    '  align-items: center;',
                    '  justify-content: center;',
                    '  padding: 18px;',
                    '}',
                    '#mj-popup-help-modal.open { display: flex; }',
                    '.mj-ph-card {',
                    '  width: min(94vw, 620px);',
                    '  background: #0f172a;',
                    '  border: 2px solid #facc15;',
                    '  border-radius: 16px;',
                    '  padding: 18px 20px;',
                    '  box-shadow: 0 24px 60px rgba(0,0,0,0.88);',
                    '  color: #f8fafc;',
                    '  text-align: left;',
                    '}',
                    '.mj-ph-header { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:8px; }',
                    '.mj-ph-tabs { display:flex; gap:6px; margin-bottom:12px; flex-wrap:wrap; }',
                    '.mj-ph-tab {',
                    '  width:auto !important; margin:0 !important; padding:6px 12px !important;',
                    '  border-radius:8px !important; font-size:0.78rem !important; font-weight:800 !important;',
                    '  background:rgba(30,41,59,0.9); border:1px solid rgba(148,163,184,0.35); color:#cbd5e1; cursor:pointer;',
                    '}',
                    '.mj-ph-tab.active {',
                    '  background:linear-gradient(135deg, #eab308, #ca8a04) !important;',
                    '  border-color:#fef08a !important; color:#0f172a !important;',
                    '}',
                    '.mj-ph-urlbar {',
                    '  display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;',
                    '  background:#1e293b; border:1px solid #475569; border-radius:24px; padding:7px 14px; margin-bottom:12px;',
                    '  font-family:monospace; font-size:0.78rem; color:#e2e8f0;',
                    '}',
                    '.mj-ph-left-icon { display:flex; align-items:center; gap:8px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
                    '.mj-ph-right-icons { display:flex; align-items:center; gap:10px; }',
                    '.mj-ph-pulse-badge {',
                    '  display:inline-flex; align-items:center; gap:6px;',
                    '  background:rgba(239,68,68,0.24); border:1.5px solid #f87171; border-radius:16px; padding:3px 9px;',
                    '}',
                    '.mj-ph-steps { display:flex; flex-direction:column; gap:8px; margin-bottom:14px; }',
                    '.mj-ph-step {',
                    '  background:rgba(30,41,59,0.65); border-left:3px solid #facc15; border-radius:6px;',
                    '  padding:8px 11px; font-size:0.82rem; line-height:1.4; color:#f1f5f9;',
                    '}',
                    '.mj-ph-footer { display:flex; align-items:center; gap:8px; }'
                ].join('\n');
                document.head.appendChild(st);
            }
            injectScreen2RemoteUI();
        }

        function detachScreen2RoomListeners() {
            if (screenCtrlRef && screenCtrlCb) {
                try { screenCtrlRef.off('value', screenCtrlCb); } catch (e) {}
            }
            if (s2RoomStateRef && s2RoomStateCb) {
                try { s2RoomStateRef.off('value', s2RoomStateCb); } catch (e) {}
            }
            screenCtrlRef = null;
            screenCtrlCb = null;
            s2RoomStateRef = null;
            s2RoomStateCb = null;
            liveScreenControl = { qrZoomed: false, podiumView: 'leaderboard', relaunchSeq: 0 };
        }

        function attachScreen2RoomListeners(rRef) {
            detachScreen2RoomListeners();
            if (!rRef) return;

            screenCtrlRef = rRef.child('screenControl');
            screenCtrlCb = screenCtrlRef.on('value', function(snap) {
                var sc = snap.val() || {};
                liveScreenControl.qrZoomed = (sc.qrZoomed === true);
                liveScreenControl.podiumView = sc.podiumView || 'leaderboard';
                liveScreenControl.relaunchSeq = sc.relaunchSeq || 0;
                remoteScoresTelemetry.qrZoomed = liveScreenControl.qrZoomed;
                refreshScreen2StatusUI();
            });

            s2RoomStateRef = rRef.child('gameState');
            s2RoomStateCb = s2RoomStateRef.on('value', function(snap) {
                var val = snap.val();
                var st = (val && val.status) ? val.status : 'waiting';
                if (st !== 'endGame' && !window.isSandboxMode && (liveScreenControl.podiumView === 'podium' || liveScreenControl.relaunchSeq)) {
                    try {
                        rRef.child('screenControl').update({ podiumView: 'leaderboard', relaunchSeq: 0 });
                    } catch (e) {}
                }
                setTimeout(refreshScreen2StatusUI, 100);
            });
        }

        if (typeof window.askMjNameAndCreate === 'function') {
            var origAskMjNameS2 = window.askMjNameAndCreate;
            window.askMjNameAndCreate = function() {
                injectScreen2Styles();
                var res = origAskMjNameS2.apply(this, arguments);
                setAutoScoresToggleUI('new', autoScoresScreen2, !!window.isTutoRunning);
                if (autoScoresScreen2 && !window.isTutoRunning) {
                    queryScreenLayoutAsync(true);
                }
                return res;
            };
        }

        if (typeof window.confirmCreateRoom === 'function') {
            var origConfirmCreateS2 = window.confirmCreateRoom;
            window.confirmCreateRoom = function() {
                var evInput = document.getElementById('new-room-name');
                var mjInput = document.getElementById('new-room-mj');
                var evName = evInput ? evInput.value.trim() : '';
                var mName = (mjInput && mjInput.value.trim()) ? mjInput.value.trim() : 'Animateur';

                // Si la saisie est valide et que l'ouverture auto Écran 2 est activée :
                // on ouvre la fenêtre Plein Écran SYNCHRONEMENT dans le clic "Lancer la partie" (AVANT la requête réseau Firebase),
                // ce qui garantit l'activation utilisateur Chrome à 100 % sans jamais déclencher le bloqueur de pop-ups !
                var badFbRe = new RegExp('[.#$\\[\\]/]');
                if (evName && !badFbRe.test(mName) && !badFbRe.test(evName) &&
                    autoScoresScreen2 && !window.isTutoRunning && !window.isSandboxMode && isMultiScreenDetectedSync()) {

                    var dNow = new Date();
                    var dateStr = dNow.getFullYear().toString() +
                                  String(dNow.getMonth() + 1).padStart(2, '0') +
                                  String(dNow.getDate()).padStart(2, '0');
                    var fixedRandom = Math.random();
                    var suffix = Math.floor(fixedRandom * 999).toString().padStart(3, '0');
                    var predictedRoomId = dateStr + suffix;

                    if (isScoresPopupAlive()) {
                        sendCmdToScores('SWITCH_ROOM', { roomID: predictedRoomId });
                        preLaunchedRoomId = predictedRoomId;
                    } else {
                        var openedSync = openPopupWithExactGeometry(predictedRoomId, 2, true, true);
                        if (openedSync) {
                            preLaunchedRoomId = predictedRoomId;
                        }
                    }

                    // Fige uniquement le premier Math.random() appelé par confirmCreateRoom() pour garantir le même ID de salle
                    var realMathRandom = Math.random;
                    var usedOnce = false;
                    Math.random = function() {
                        if (!usedOnce) {
                            usedOnce = true;
                            return fixedRandom;
                        }
                        return realMathRandom.apply(Math, arguments);
                    };
                    try {
                        return origConfirmCreateS2.apply(this, arguments);
                    } finally {
                        Math.random = realMathRandom;
                    }
                }

                return origConfirmCreateS2.apply(this, arguments);
            };
        }

        if (typeof window.launchDashboard === 'function') {
            var origLaunchDashS2 = window.launchDashboard;
            window.launchDashboard = function(id, mjNameArg, eventNameArg, isArchivedArg) {
                injectScreen2Styles();
                suppressNextAutoOpen = true;
                if (preLaunchedRoomId && String(preLaunchedRoomId) === String(id)) {
                    // Déjà ouvert de façon synchrone au clic sur "Lancer la partie" !
                    preLaunchedRoomId = '';
                    suppressNextAutoOpen = false;
                } else if (isScoresPopupAlive() && id) {
                    sendCmdToScores('SWITCH_ROOM', { roomID: String(id) });
                    suppressNextAutoOpen = false;
                } else if (autoScoresScreen2 && !isArchivedArg && !window.isTutoRunning && !window.isSandboxMode && isMultiScreenDetectedSync()) {
                    roomID = id;
                    launchScoresPopupWindow(2, true, true);
                }
                var res = origLaunchDashS2.apply(this, arguments);
                if (typeof roomRef !== 'undefined' && roomRef) {
                    attachScreen2RoomListeners(roomRef);
                }
                if (pendingPopupBlockedOnLaunch) {
                    pendingPopupBlockedOnLaunch = false;
                    setTimeout(function() {
                        showBrowserPopupHelpModal(function() {
                            launchScoresPopupWindow(2, true, false);
                        });
                    }, 250);
                }
                setTimeout(refreshScreen2StatusUI, 300);
                return res;
            };
        }

        function cleanupAllScreen2ModalsAndClone() {
            closeScreen2MenuDropdown();
            hideBrowserPopupHelpModal();
            closeClone1LargeOverlay();
            var dashPodBar = document.getElementById('mj-remote-podium-bar');
            if (dashPodBar) dashPodBar.style.display = 'none';
            if (scoresClone1Win && !scoresClone1Win.closed) {
                try { scoresClone1Win.close(); } catch (e) {}
            }
            scoresClone1Win = null;
        }
        window.__closeAllScreen2Overlays = cleanupAllScreen2ModalsAndClone;

        window.__cleanupScreen2OnRoomDestroy = function() {
            detachScreen2RoomListeners();
            cleanupAllScreen2ModalsAndClone();
            // Ferme également l'écran des scores de la salle détruite
            sendCmdToScores('CLOSE_WINDOW', {});
            if (scoresPopupWin && !scoresPopupWin.closed) {
                try { scoresPopupWin.close(); } catch (e) {}
            }
            scoresPopupWin = null;
            remoteScoresTelemetry.alive = false;
            remoteScoresTelemetry.fullscreen = false;
            setTimeout(function() {
                syncPipMonitorState();
                refreshScreen2StatusUI();
            }, 60);
        };

        if (typeof window.executeQuitRoom === 'function') {
            var origExecQuitS2 = window.executeQuitRoom;
            window.executeQuitRoom = function() {
                detachScreen2RoomListeners();
                cleanupAllScreen2ModalsAndClone();
                var resQuit = origExecQuitS2.apply(this, arguments);
                syncPipMonitorState();
                return resQuit;
            };
        }

        if (typeof window.checkUserRoom === 'function') {
            var origCheckUserRoomS2 = window.checkUserRoom;
            window.checkUserRoom = function() {
                detachScreen2RoomListeners();
                cleanupAllScreen2ModalsAndClone();
                var resHub = origCheckUserRoomS2.apply(this, arguments);
                setTimeout(syncPipMonitorState, 50);
                return resHub;
            };
        }

        injectScreen2Styles();
    }

    function bootMjScreen2Patch() {
        if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list') && typeof window.launchDashboard === 'function') {
            initMjScreen2Module();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootMjScreen2Patch, false);
    } else {
        bootMjScreen2Patch();
    }
})();
