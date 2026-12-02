/* ============================================================================
 * MODULE JOUEURS BUZ'TA PUCE — patch-player.js (v1.322)
 * - Présence temps réel One UI 9 / iOS (onDisconnect, blur, keepalive, lastSeen)
 * - Silence reconnexion & blindage des 5 scénarios limites de reconnexion
 * - Terminologie « Tour » & Option « 📸 Photo obligatoire » (Selfie / Galerie)
 * - Affichage garanti de la version locale APP_CONFIG.VERSIONS.CLIENT
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_PLAYER_PATCH_LOADED) return;
    window.__BUZ_PLAYER_PATCH_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);
    var HEARTBEAT_INTERVAL_MS = 3000;
    var isMobileClient = false;
    try {
        isMobileClient = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
                         /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    } catch (e) {}

    function parseVerNum(v) {
        if (!v) return 0;
        var m = String(v).replace(/^v/i, '').trim().match(/^(\d+)\.(\d+)/);
        if (!m) return 0;
        return parseInt(m[1], 10) * 10000 + parseInt(m[2], 10);
    }

    function enforceClientVersionDisplay() {
        if (typeof APP_CONFIG === 'undefined' || !APP_CONFIG.VERSIONS || !APP_CONFIG.VERSIONS.CLIENT) return;
        var targetRaw = String(APP_CONFIG.VERSIONS.CLIENT).replace(/^v/i, '').trim();
        var targetNum = parseVerNum(targetRaw);
        var vDisp = document.getElementById('version-display');
        var vSpan = document.getElementById('display-client-version');
        if (vDisp) {
            var curNum = parseVerNum(vDisp.innerText);
            if (curNum < targetNum) {
                vDisp.innerText = 'v' + targetRaw;
                document.title = "Presta'Puce - Blind Test (v" + targetRaw + ")";
            }
        }
        if (vSpan && parseVerNum(vSpan.innerText) < targetNum) {
            vSpan.innerText = targetRaw;
        }
    }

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
            sessionID: null,
            avatarCensored: false,
            waitlisted: false
        };

        if (!window.mySessionID) {
            window.mySessionID = Math.random().toString(36).substring(2, 15);
        }

        // Protection contre les faux window.blur provoqués par alert / confirm / prompt / share
        // + Réécriture automatique du mot "manche" en "tour" dans les alertes système
        ['alert', 'confirm', 'prompt'].forEach(function(fnName) {
            if (typeof window[fnName] === 'function') {
                var origDialog = window[fnName].bind(window);
                window[fnName] = function(msg) {
                    var args = Array.prototype.slice.call(arguments);
                    if (fnName === 'alert' && typeof msg === 'string') {
                        if (msg.indexOf('SESSION TRANSFÉRÉE') !== -1) {
                            isSessionReplaced = true;
                            disarmServerOnDisconnect(getCtx());
                            stopHeartbeatLoop();
                        }
                        if (msg.indexOf('La manche vient de commencer') !== -1) {
                            args[0] = msg.replace('La manche vient de commencer', 'Le tour vient de commencer');
                        }
                    }
                    dialogGraceUntil = Date.now() + 60000;
                    try {
                        return origDialog.apply(window, args);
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

        // --------------------------------------------------------------------
        // ÉTAPE 1A : REFORMULATION "TOUR" SOUS LE BUZZER & DANS LES MENUS
        // --------------------------------------------------------------------
        function applyTourWordingToBuzzerDOM() {
            var msgEl = document.getElementById('status-msg');
            if (!msgEl) return;
            var txt = msgEl.innerText || "";
            if (txt.indexOf("lancer le son") !== -1 || txt.indexOf("En attente de l'animateur") !== -1) {
                msgEl.innerText = "Tiens-toi prêt pour le prochain tour !";
            } else if (txt.indexOf("prochaine manche") !== -1) {
                msgEl.innerText = "Attends le prochain tour !";
            }
        }

        applyTourWordingToBuzzerDOM();

        if (typeof window.updateUI === 'function') {
            var origUpdateUI = window.updateUI;
            window.updateUI = function() {
                var res = origUpdateUI.apply(this, arguments);
                applyTourWordingToBuzzerDOM();
                return res;
            };
        }

        if (typeof window.openSettings === 'function') {
            var origOpenSettings = window.openSettings;
            window.openSettings = function() {
                var res = origOpenSettings.apply(this, arguments);
                var btnMode = document.getElementById('btn-change-mode');
                var btnManageTeam = document.getElementById('btn-manage-team');
                if (btnMode && btnMode.innerText.indexOf('Manche en cours') !== -1) {
                    btnMode.innerText = btnMode.innerText.replace('Manche en cours', 'Tour en cours');
                }
                if (btnManageTeam && btnManageTeam.innerText.indexOf('Manche en cours') !== -1) {
                    btnManageTeam.innerText = btnManageTeam.innerText.replace('Manche en cours', 'Tour en cours');
                }
                return res;
            };
        }

        // --------------------------------------------------------------------
        // ÉTAPE 1B : OPTION "📸 PHOTO OBLIGATOIRE" (SELFIE OU GALERIE)
        // --------------------------------------------------------------------
        var watchedSettingsRoomId = "";
        var watchedSettingsRef = null;
        var watchedSettingsCb = null;
        var isPromptingMandatoryPhoto = false;

        function isPhotoRequired() {
            try {
                return (typeof roomSettings !== 'undefined' && roomSettings && roomSettings.requirePhoto === true);
            } catch (e) {
                return false;
            }
        }

        function isValidRealPlayerPhoto(av) {
            if (!av || typeof av !== 'string') return false;
            var s = av.trim();
            if (s.length <= 30) return false; // Émojis ou texte court
            if (s.indexOf('api.dicebear.com') !== -1) return false; // Avatar généré par défaut
            if (s.indexOf('data:image/svg') === 0) return false; // Blason SVG
            if (s === APP_CONFIG.LOGO_URL || s === APP_CONFIG.LOGO_BUZTAPUCE) return false;
            if (window.mjLogoUrl && s === window.mjLogoUrl) return false;
            if (s.indexOf('data:image/') === 0 || s.indexOf('https://') === 0 || s.indexOf('http://') === 0) {
                return true;
            }
            return false;
        }

        function playerSatisfiesPhotoRule() {
            if (!isPhotoRequired()) return true;
            if (livePlayerSnap.avatarCensored === true) return true; // Censure MJ : ne pas renvoyer à la caméra
            var av = (typeof player !== 'undefined' && player) ? player.avatar : "";
            return isValidRealPlayerPhoto(av);
        }

        function updateCrmPhotoLabel() {
            var zone = document.getElementById('crm-classic-avatar-zone');
            if (!zone) return;
            var lbl = zone.querySelector('label.crm-label');
            if (!lbl) return;
            if (isPhotoRequired()) {
                lbl.innerText = "Photo de Profil (Obligatoire dans cette salle) *";
                lbl.style.color = "var(--gold)";
            } else {
                lbl.innerText = "Photo de Profil (Optionnel)";
                lbl.style.color = "";
            }
        }

        function syncStepAvatarForPhotoRule() {
            var stepAv = document.getElementById('step-avatar');
            if (!stepAv) return;

            var choicesBox = document.getElementById('avatar-choices');
            var expressBox = document.getElementById('avatar-express-actions');
            var galleryView = document.getElementById('avatar-gallery-view');
            var statusTxt = document.getElementById('avatar-status-text');
            var previewEl = document.getElementById('avatar-preview');

            var emojiCard = choicesBox ? choicesBox.querySelector('[onclick*="showAvatarGallery"]') : null;
            var uploadCard = choicesBox ? choicesBox.querySelector('[onclick*="avatar-upload"]') : null;
            var backBtnInChoices = choicesBox ? choicesBox.querySelector('button[onclick*="hideClassicAvatarMenu"]') : null;

            var req = isPhotoRequired();
            var curAv = (typeof player !== 'undefined' && player) ? player.avatar : "";
            var hasValid = isValidRealPlayerPhoto(curAv) || (livePlayerSnap.avatarCensored === true);

            if (req) {
                if (emojiCard) emojiCard.style.display = 'none';
                if (uploadCard) {
                    var bEl = uploadCard.querySelector('b');
                    var spEl = uploadCard.querySelector('span');
                    if (bEl) bEl.innerText = "SELFIE / GALERIE PHOTO";
                    if (spEl) spEl.innerText = "Prendre un selfie ou choisir une photo";
                }
                if (galleryView) galleryView.style.display = 'none';

                if (!hasValid && stepAv.classList.contains('active')) {
                    if (previewEl) {
                        previewEl.innerHTML = '<span style="font-size:3.5rem;">📸</span>';
                    }
                    if (statusTxt) {
                        statusTxt.innerText = "📸 Photo obligatoire (Selfie ou Galerie) :";
                        statusTxt.style.color = "var(--gold)";
                        statusTxt.style.fontWeight = "bold";
                        statusTxt.style.opacity = "1";
                    }
                    if (expressBox) expressBox.style.display = 'none';
                    if (choicesBox && document.getElementById('avatar-history-view').style.display !== 'flex') {
                        choicesBox.style.display = 'flex';
                    }
                    if (backBtnInChoices) backBtnInChoices.style.display = 'none';

                    // Charge aussi le bouton Historique si le joueur a de vraies photos sauvegardées
                    var histBtn = document.getElementById('btn-avatar-history');
                    if (histBtn) {
                        var hasRealHist = Array.isArray(window.avatarHistory) && window.avatarHistory.some(function(h) {
                            return h && isValidRealPlayerPhoto(h.url);
                        });
                        histBtn.style.display = hasRealHist ? 'flex' : 'none';
                    }
                } else {
                    if (statusTxt) {
                        statusTxt.style.color = "";
                        statusTxt.style.fontWeight = "";
                    }
                    if (backBtnInChoices) backBtnInChoices.style.display = 'block';
                }
            } else {
                if (emojiCard) emojiCard.style.display = 'flex';
                if (uploadCard) {
                    var bOrig = uploadCard.querySelector('b');
                    var spOrig = uploadCard.querySelector('span');
                    if (bOrig) bOrig.innerText = "PHOTO / LOGO";
                    if (spOrig) spOrig.innerText = "Uploader une image";
                }
                if (statusTxt) {
                    statusTxt.style.color = "";
                    statusTxt.style.fontWeight = "";
                }
                if (backBtnInChoices) backBtnInChoices.style.display = 'block';
            }
            updateCrmPhotoLabel();
        }

        function enforceLiveMandatoryPhotoIfWaiting() {
            if (isSessionReplaced || isPromptingMandatoryPhoto) return;
            if (!isPhotoRequired() || playerSatisfiesPhotoRule()) return;

            var ctx = getCtx();
            if (!ctx || ctx.isExiting || ctx.isRoomClosing) return;
            if (ctx.gameState !== 'waiting' && ctx.gameState !== 'awarded') return;

            var stepGame = document.getElementById('step-game');
            if (!stepGame || !stepGame.classList.contains('active')) return;

            isPromptingMandatoryPhoto = true;
            setTimeout(function() {
                isPromptingMandatoryPhoto = false;
                if (!isPhotoRequired() || playerSatisfiesPhotoRule()) return;
                var c = getCtx();
                if (!c || (c.gameState !== 'waiting' && c.gameState !== 'awarded')) return;
                var sg = document.getElementById('step-game');
                if (!sg || !sg.classList.contains('active')) return;

                try { isEditing = true; } catch (e) {}
                var ovSet = document.getElementById('overlay-settings');
                if (ovSet) ovSet.style.display = 'none';
                alert("📸 L'animateur demande une photo (selfie ou galerie) pour le tableau des scores !\nChoisis ta photo pour continuer.");
                if (typeof window.navigateTo === 'function') {
                    window.navigateTo('step-avatar');
                }
                setTimeout(syncStepAvatarForPhotoRule, 30);
            }, 150);
        }

        function ensureRoomSettingsWatcher(ctx) {
            if (!ctx || !ctx.roomRef || !ctx.roomID) return;
            if (watchedSettingsRoomId === ctx.roomID && watchedSettingsRef) return;

            if (watchedSettingsRef && watchedSettingsCb) {
                try { watchedSettingsRef.off('value', watchedSettingsCb); } catch (e) {}
            }
            watchedSettingsRoomId = ctx.roomID;
            watchedSettingsRef = ctx.roomRef.child('settings/requirePhoto');
            watchedSettingsCb = watchedSettingsRef.on('value', function(snap) {
                var req = (snap.val() === true);
                try {
                    if (typeof roomSettings !== 'undefined' && roomSettings) {
                        roomSettings.requirePhoto = req;
                    }
                } catch (e) {}
                syncStepAvatarForPhotoRule();
                if (req) enforceLiveMandatoryPhotoIfWaiting();
            });
        }

        if (typeof window.checkRoomAndStart === 'function') {
            var origCheckRoom = window.checkRoomAndStart;
            window.checkRoomAndStart = function() {
                var res = origCheckRoom.apply(this, arguments);
                setTimeout(function() {
                    ensureRoomSettingsWatcher(getCtx());
                }, 120);
                return res;
            };
        }

        var stepAvatarNode = document.getElementById('step-avatar');
        if (stepAvatarNode && typeof MutationObserver !== 'undefined') {
            new MutationObserver(function() {
                if (stepAvatarNode.classList.contains('active')) {
                    ensureRoomSettingsWatcher(getCtx());
                    setTimeout(syncStepAvatarForPhotoRule, 15);
                }
            }).observe(stepAvatarNode, { attributes: true, attributeFilter: ['class'] });
        }

        if (typeof window.selectAvatar === 'function') {
            var origSelectAvatar = window.selectAvatar;
            window.selectAvatar = function(av) {
                if (isPhotoRequired() && !isValidRealPlayerPhoto(av)) {
                    alert("📸 Les émojis sont désactivés : prends un selfie ou choisis une vraie photo dans ta galerie !");
                    syncStepAvatarForPhotoRule();
                    return;
                }
                var res = origSelectAvatar.apply(this, arguments);
                syncStepAvatarForPhotoRule();
                return res;
            };
        }

        if (typeof window.showAvatarGallery === 'function') {
            var origShowAvatarGallery = window.showAvatarGallery;
            window.showAvatarGallery = function() {
                if (isPhotoRequired()) {
                    alert("📸 Les émojis sont désactivés pour cette partie : prends un selfie ou choisis une photo de ta galerie !");
                    syncStepAvatarForPhotoRule();
                    return;
                }
                return origShowAvatarGallery.apply(this, arguments);
            };
        }

        if (typeof window.showClassicAvatarMenu === 'function') {
            var origShowClassicMenu = window.showClassicAvatarMenu;
            window.showClassicAvatarMenu = function() {
                var res = origShowClassicMenu.apply(this, arguments);
                syncStepAvatarForPhotoRule();
                return res;
            };
        }

        if (typeof window.hideClassicAvatarMenu === 'function') {
            var origHideClassicMenu = window.hideClassicAvatarMenu;
            window.hideClassicAvatarMenu = function() {
                if (!playerSatisfiesPhotoRule()) {
                    syncStepAvatarForPhotoRule();
                    return;
                }
                var res = origHideClassicMenu.apply(this, arguments);
                syncStepAvatarForPhotoRule();
                return res;
            };
        }

        if (typeof window.openZoomPreview === 'function') {
            var origOpenZoom = window.openZoomPreview;
            window.openZoomPreview = function(index, listToUse) {
                var res = origOpenZoom.apply(this, arguments);
                if (isPhotoRequired()) {
                    var list = listToUse || window.currentZoomList || [];
                    var item = list[index];
                    var equipBtn = document.getElementById('btn-zoom-equip');
                    if (equipBtn && item) {
                        equipBtn.style.display = isValidRealPlayerPhoto(item.url) ? 'block' : 'none';
                    }
                } else {
                    var equipBtnNorm = document.getElementById('btn-zoom-equip');
                    if (equipBtnNorm) equipBtnNorm.style.display = 'block';
                }
                return res;
            };
        }

        if (typeof window.validateAvatarChoice === 'function') {
            var origValidateAvatar = window.validateAvatarChoice;
            window.validateAvatarChoice = function() {
                var previewEl = document.getElementById('avatar-preview');
                var candidate = (typeof player !== 'undefined' && player) ? player.avatar : "";
                if (previewEl) {
                    var img = previewEl.querySelector('img');
                    if (img && img.src) candidate = img.src;
                }
                if (isPhotoRequired() && !livePlayerSnap.avatarCensored && !isValidRealPlayerPhoto(candidate)) {
                    alert("📸 Photo obligatoire : prends un selfie ou choisis une photo de ta galerie pour continuer !");
                    syncStepAvatarForPhotoRule();
                    return;
                }
                return origValidateAvatar.apply(this, arguments);
            };
        }

        if (typeof window.handleModeRouting === 'function') {
            var origHandleModeRouting = window.handleModeRouting;
            window.handleModeRouting = function() {
                if (!playerSatisfiesPhotoRule()) {
                    if (typeof window.navigateTo === 'function') {
                        window.navigateTo('step-avatar');
                    }
                    setTimeout(syncStepAvatarForPhotoRule, 20);
                    return;
                }
                return origHandleModeRouting.apply(this, arguments);
            };
        }

        if (typeof window.launchGame === 'function') {
            var origLaunchGame = window.launchGame;
            window.launchGame = function(isReconnect) {
                if (!playerSatisfiesPhotoRule()) {
                    alert("📸 L'animateur demande une photo (selfie ou galerie) pour le tableau des scores !\nChoisis ta photo pour accéder au buzzer.");
                    if (isReconnect) {
                        try { isEditing = true; } catch (e) {}
                    }
                    var ovSet = document.getElementById('overlay-settings');
                    if (ovSet) ovSet.style.display = 'none';
                    if (typeof window.navigateTo === 'function') {
                        window.navigateTo('step-avatar');
                    }
                    setTimeout(syncStepAvatarForPhotoRule, 25);
                    return;
                }
                return origLaunchGame.apply(this, arguments);
            };
        }

        if (typeof window.goBack === 'function') {
            var origGoBack = window.goBack;
            window.goBack = function() {
                var ctx = getCtx();
                if (ctx && ctx.isEditing && !playerSatisfiesPhotoRule()) {
                    alert("📸 Choisis un selfie ou une photo de ta galerie pour retourner au buzzer !");
                    if (typeof window.navigateTo === 'function') window.navigateTo('step-avatar', false);
                    setTimeout(syncStepAvatarForPhotoRule, 20);
                    return;
                }
                return origGoBack.apply(this, arguments);
            };
        }

        // Hydrate player (équipe, blason, pseudo, avatar, censure MJ) et isCaptain depuis la BDD
        function hydrateLocalPlayerStateFromRoomData(d) {
            if (!d) return;
            try {
                livePlayerSnap.avatarCensored = (d.avatarCensored === true);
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
                ctx.roomRef.child('players/' + ctx.myUserID).onDisconnect().update(
                    (livePlayerSnap.waitlisted || window.__buzIsWaitlistedMode)
                        ? { active: false, waitlisted: null, waitlistReason: null }
                        : { active: false }
                );
                onDisconnectArmedKey = key;
            } catch (e) {}
        }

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
                            if (p.waitlisted === true || window.__buzIsWaitlistedMode) {
                                armServerOnDisconnect(c, true);
                                c.roomRef.child('players/' + c.myUserID).update({
                                    lastSeen: firebase.database.ServerValue.TIMESTAMP
                                });
                                return;
                            }
                            if (typeof window.__buzRequestActiveSeatOrQueue === 'function' && window.__buzHasAnyRoomLimit && window.__buzHasAnyRoomLimit()) {
                                window.__buzRequestActiveSeatOrQueue(c, p, true);
                                return;
                            }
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
                if (livePlayerSnap.waitlisted || window.__buzIsWaitlistedMode) return;
                var stepRecCheck = document.getElementById('step-reconnect');
                if (stepRecCheck && stepRecCheck.classList.contains('active') && window.__buzHasAnyRoomLimit && window.__buzHasAnyRoomLimit()) return;
                if (typeof window.__buzRequestActiveSeatOrQueue === 'function' && window.__buzHasAnyRoomLimit && window.__buzHasAnyRoomLimit()) {
                    window.__buzRequestActiveSeatOrQueue(c, null, false);
                    return;
                }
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
            ensureRoomSettingsWatcher(ctx);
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
                    livePlayerSnap.avatarCensored = (d.avatarCensored === true);
                    livePlayerSnap.waitlisted = (d.waitlisted === true);

                    if (livePlayerSnap.banned || livePlayerSnap.kickedByMj) {
                        disarmServerOnDisconnect(c);
                    } else if (!isBackgrounded && !document.hidden && document.visibilityState === 'visible') {
                        armServerOnDisconnect(c, false);
                        if (d.active === false && d.waitlisted !== true && !window.__buzIsWaitlistedMode && isTrackableScreen(c) && !(d.recoveryRequest && d.recoveryRequest !== 'validated')) {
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
                    livePlayerSnap.avatarCensored = false;
                    livePlayerSnap.waitlisted = false;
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
            var stepWaitlist = document.getElementById('step-waitlist');
            var onGameScreen = (stepGame && stepGame.classList.contains('active')) ||
                               (stepReconnect && stepReconnect.classList.contains('active')) ||
                               (stepWaitlist && stepWaitlist.classList.contains('active')) ||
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
                dbUrl = dbUrl.replace(new RegExp('/$'), '');
                var wasInQueue = !!(livePlayerSnap.waitlisted || window.__buzIsWaitlistedMode);
                var url = wasInQueue
                    ? (dbUrl + '/rooms/' + encodeURIComponent(ctx.roomID) + '/players/' + encodeURIComponent(ctx.myUserID) + '.json')
                    : (dbUrl + '/rooms/' + encodeURIComponent(ctx.roomID) + '/players/' + encodeURIComponent(ctx.myUserID) + '/active.json');
                if (cachedAuthToken) {
                    url += '?auth=' + encodeURIComponent(cachedAuthToken);
                }
                if (leaveAbortCtrl) {
                    try { leaveAbortCtrl.abort(); } catch (e) {}
                }
                leaveAbortCtrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
                var opts = wasInQueue
                    ? {
                        method: 'PATCH',
                        keepalive: true,
                        headers: { 'Content-Type': 'application/json;charset=UTF-8' },
                        body: JSON.stringify({ active: false, waitlisted: null, waitlistReason: null })
                    }
                    : {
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
            enforceLiveMandatoryPhotoIfWaiting();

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

            try {
                if (ctx.db && typeof ctx.db.goOffline === 'function') {
                    ctx.db.goOffline();
                }
            } catch (e) {}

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
                var stepRecNow = document.getElementById('step-reconnect');
                if (stepRecNow && stepRecNow.classList.contains('active') && window.__buzHasAnyRoomLimit && window.__buzHasAnyRoomLimit()) {
                    ctx.roomRef.child('players/' + ctx.myUserID).update({
                        lastSeen: firebase.database.ServerValue.TIMESTAMP
                    });
                    return;
                }
                if (typeof window.__buzRequestActiveSeatOrQueue === 'function' && (window.__buzIsWaitlistedMode || p.waitlisted === true || (window.__buzHasAnyRoomLimit && window.__buzHasAnyRoomLimit()))) {
                    window.__buzRequestActiveSeatOrQueue(cNow, p, true);
                    return;
                }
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

        if (typeof window.showReconnectScreen === 'function') {
            var origShowReconnect = window.showReconnectScreen;
            window.showReconnectScreen = function() {
                isBackgrounded = false;
                isSessionReplaced = false;
                var ctx = getCtx();
                if (ctx && ctx.db && typeof ctx.db.goOnline === 'function') {
                    try { ctx.db.goOnline(); } catch (e) {}
                }
                ensureRoomSettingsWatcher(ctx);

                var hasLimitsNow = !!(window.__buzHasAnyRoomLimit && window.__buzHasAnyRoomLimit());
                if (ctx && ctx.roomRef && ctx.roomID && ctx.myUserID) {
                    var claimKey = ctx.roomID + "/" + ctx.myUserID;
                    ctx.roomRef.child('players/' + ctx.myUserID).once('value', function(s) {
                        var d = s.val();
                        if (d && d.name && d.name !== "undefined") {
                            hydrateLocalPlayerStateFromRoomData(d);
                            claimedSessionKey = claimKey;
                            var updObj = {
                                sessionID: window.mySessionID,
                                lastSeen: firebase.database.ServerValue.TIMESTAMP,
                                recoveryRequest: null
                            };
                            if (hasLimitsNow) {
                                // Si des jauges sont actives, on ne force pas active:true tant qu'il n'a pas cliqué sur "Retourner au buzzer"
                                updObj.active = (d.active === true && d.waitlisted !== true);
                            } else {
                                updObj.active = true;
                            }
                            ctx.roomRef.child('players/' + ctx.myUserID).update(updObj);
                        }
                    });
                }

                var res = origShowReconnect.apply(this, arguments);
                if (hasLimitsNow && ctx && ctx.roomRef && ctx.myUserID) {
                    // Neutralise le active:true synchrone écrit par index-core.js si le joueur était inactif !
                    ctx.roomRef.child('players/' + ctx.myUserID).once('value', function(s2) {
                        var d2 = s2.val();
                        if (d2 && d2.waitlisted === true) {
                            ctx.roomRef.child('players/' + ctx.myUserID).update({ active: false });
                        }
                    });
                }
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
                            hydrateLocalPlayerStateFromRoomData(d);
                            if (!playerSatisfiesPhotoRule()) {
                                alert("📸 L'animateur demande une photo (selfie ou galerie) pour le tableau des scores !\nChoisis ta photo pour accéder au buzzer.");
                                try { isEditing = true; } catch (e) {}
                                if (typeof window.navigateTo === 'function') window.navigateTo('step-avatar');
                                setTimeout(syncStepAvatarForPhotoRule, 25);
                                return;
                            }
                            claimedSessionKey = ctx.roomID + "/" + ctx.myUserID;
                            if (typeof window.__buzHandleResumeOrLaunch === 'function') {
                                window.__buzHandleResumeOrLaunch(ctx, d, true);
                                return;
                            }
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
                applyTourWordingToBuzzerDOM();
                var ctxAfter = getCtx();
                ensurePlayerWatcher(ctxAfter);
                startHeartbeatLoop();
                setTimeout(function() {
                    var c = getCtx();
                    if (c && c.roomRef && c.roomID && c.myUserID && !c.isExiting && !c.isRoomClosing && !isBackgrounded && !isSessionReplaced) {
                        c.roomRef.child('players/' + c.myUserID).once('value', function(s) {
                            var d = s.val();
                            if (d && d.name && !d.banned && !d.kickedByMj && !isBackgrounded && !isSessionReplaced) {
                                if (d.waitlisted === true || window.__buzIsWaitlistedMode) return;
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
                if (!playerSatisfiesPhotoRule()) {
                    try { isEditing = true; } catch (e) {}
                    if (typeof window.navigateTo === 'function') window.navigateTo('step-avatar', false);
                    setTimeout(syncStepAvatarForPhotoRule, 25);
                    return;
                }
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
            window.finishEdit = function(stayInMenu) {
                if (!playerSatisfiesPhotoRule()) {
                    var stepGameNow = document.getElementById('step-game');
                    var cNow = getCtx();
                    // Laisse passer uniquement si l'anti-triche expulse pendant un tour actif ("ready")
                    if (!cNow || cNow.gameState === 'waiting' || cNow.gameState === 'awarded') {
                        alert("📸 Choisis d'abord un selfie ou une photo de ta galerie pour rejoindre le jeu !");
                        var ov = document.getElementById('overlay-settings');
                        if (ov) ov.style.display = 'none';
                        if (typeof window.navigateTo === 'function') window.navigateTo('step-avatar', false);
                        setTimeout(syncStepAvatarForPhotoRule, 20);
                        return;
                    }
                }
                var res = origFinishEdit.apply(this, arguments);
                ensureBuzzerBootedIfGameActive();
                return res;
            };
        }

        var stepGameEl = document.getElementById('step-game');
        if (stepGameEl && typeof MutationObserver !== 'undefined') {
            new MutationObserver(function() {
                if (stepGameEl.classList.contains('active')) {
                    applyTourWordingToBuzzerDOM();
                    ensureBuzzerBootedIfGameActive();
                }
            }).observe(stepGameEl, { attributes: true, attributeFilter: ['class'] });
        }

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


    function bootPlayerPatch() {
        enforceClientVersionDisplay();
        var vDispEl = document.getElementById('version-display');
        if (vDispEl && typeof MutationObserver !== 'undefined') {
            new MutationObserver(function() {
                enforceClientVersionDisplay();
            }).observe(vDispEl, { childList: true, characterData: true, subtree: true });
        }
        setTimeout(enforceClientVersionDisplay, 600);

        if (document.getElementById('step-game') && document.getElementById('btn-buzz') && typeof window.startBuzzer === 'function') {
            initPlayerPresenceAndReconnectPatch();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootPlayerPatch, false);
    } else {
        bootPlayerPatch();
    }
})();
