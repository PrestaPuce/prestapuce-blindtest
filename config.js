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
        CLIENT: "1.319", // Pour index.html (Étape 1 : Textes « Tour » + Option Photo Obligatoire v1.319)
        APP: "1.310",    // Pour mj.html (Étape 3 : Mini-Moniteur Retour Écran 2 + Duplication Écran 1 v1.310)
        REMOTE: "1.166", // Pour remote.html (Correctif Blocage Équipe +1 On continue v1.166)
        SCORES: "1.190", // Pour scores.html (Étape 3 : Modes Miniature Régie & Duplication Écran 1 v1.190)
        GUIDE: "1.031"   // Pour guide.html
    }
};

/* ============================================================================
 * PATCH GLOBAL BUZ'TA PUCE (v1.319 Joueurs / v1.308 Console MJ)
 * Base validée v1.318 / v1.307 + ÉTAPE 1 :
 * - Remplacement des textes (« Tiens-toi prêt pour le prochain tour ! »,
 *   « Attends le prochain tour ! », « Le tour vient de commencer... »).
 * - Option « 📸 Photo obligatoire » (Selfie caméra ou Galerie autorisés,
 *   émojis et avatar/logo par défaut bloqués, exception Censure MJ préservée)
 *   dans Nouvelle Salle, ⚙️ Règles du jeu et badge temps réel Régie MJ.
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
            sessionID: null,
            avatarCensored: false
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
                ctx.roomRef.child('players/' + ctx.myUserID).onDisconnect().update({
                    active: false
                });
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

                    if (livePlayerSnap.banned || livePlayerSnap.kickedByMj) {
                        disarmServerOnDisconnect(c);
                    } else if (!isBackgrounded && !document.hidden && document.visibilityState === 'visible') {
                        armServerOnDisconnect(c, false);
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
                    livePlayerSnap.avatarCensored = false;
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
                            hydrateLocalPlayerStateFromRoomData(d);
                            if (!playerSatisfiesPhotoRule()) {
                                alert("📸 L'animateur demande une photo (selfie ou galerie) pour le tableau des scores !\nChoisis ta photo pour accéder au buzzer.");
                                try { isEditing = true; } catch (e) {}
                                if (typeof window.navigateTo === 'function') window.navigateTo('step-avatar');
                                setTimeout(syncStepAvatarForPhotoRule, 25);
                                return;
                            }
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

    // ========================================================================
    // 2. MOTEUR CÔTÉ RÉGIE MJ (mj.html : Gardien + Jingle/Flash + Photo Obligatoire)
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

        // --- ÉTAPE 1 (MJ) : Interrupteur "📸 Photo obligatoire" (Nouvelle Salle & Règles du jeu) ---
        var pendingNewRoomRequirePhoto = null;
        var mjModalCensored = false;
        var settingsPhotoRef = null;
        var settingsPhotoCb = null;

        function setRequirePhotoToggleState(prefix, required, isDisabled) {
            var chk = document.getElementById(prefix + '-room-require-photo');
            var btn = document.getElementById('btn-' + prefix + '-require-photo');
            if (chk) chk.checked = !!required;
            if (!btn) return;
            btn.disabled = !!isDisabled;
            if (isDisabled) {
                btn.className = 'mj-photo-req-btn is-disabled';
                btn.innerHTML = '<span>🎭</span><span>Libre (Mode Entraînement)</span>';
            } else if (required) {
                btn.className = 'mj-photo-req-btn is-on';
                btn.innerHTML = '<span>📸</span><span>Obligatoire (Selfie / Galerie)</span>';
            } else {
                btn.className = 'mj-photo-req-btn is-off';
                btn.innerHTML = '<span>🎭</span><span>Libre (Photos & Émojis autorisés)</span>';
            }
        }

        function getRequirePhotoToggleState(prefix) {
            var chk = document.getElementById(prefix + '-room-require-photo');
            return !!(chk && chk.checked);
        }

        function updateLiveRequirePhotoBadge(required) {
            var badge = document.getElementById('badge-require-photo');
            if (!badge) return;
            badge.style.display = required ? 'inline-block' : 'none';
        }

        function injectRequirePhotoControl(prefix, anchorContainerId, labelSize) {
            if (document.getElementById(prefix + '-require-photo-block')) return;
            var anchor = document.getElementById(anchorContainerId);
            if (!anchor || !anchor.parentNode) return;

            var wrap = document.createElement('div');
            wrap.id = prefix + '-require-photo-block';
            wrap.style.marginTop = (prefix === 'new') ? '10px' : '15px';

            var lbl = document.createElement('div');
            lbl.style.cssText = 'text-align: left; font-size: ' + labelSize + '; color: #bdc3c7; margin-bottom: 6px; font-weight: bold;';
            lbl.innerText = 'PHOTO DES JOUEURS (TABLEAU SCORES)';

            var chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.id = prefix + '-room-require-photo';
            chk.style.display = 'none';

            var btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'btn-' + prefix + '-require-photo';
            btn.title = 'Basculer entre avatars libres (émojis autorisés) et photo obligatoire (selfie ou galerie)';
            btn.onclick = function() {
                if (btn.disabled) return;
                setRequirePhotoToggleState(prefix, !getRequirePhotoToggleState(prefix), false);
            };

            wrap.appendChild(lbl);
            wrap.appendChild(chk);
            wrap.appendChild(btn);
            anchor.parentNode.appendChild(wrap);
            setRequirePhotoToggleState(prefix, false, false);
        }


        // ====================================================================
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
        var remoteScoresTelemetry = {
            alive: false,
            lastPing: 0,
            roomID: '',
            fullscreen: false,
            onScreen2: false,
            qrZoomed: false,
            isGameFinished: false,
            podiumVisible: false,
            winX: 0,
            winY: 0,
            winW: 0,
            winH: 0
        };

        try {
            if (typeof BroadcastChannel !== 'undefined') {
                mjBroadcastChan = new BroadcastChannel('buztapuce_screen2_ctrl');
                mjBroadcastChan.onmessage = function(ev) {
                    var d = ev && ev.data ? ev.data : null;
                    if (!d || d.type !== 'SCORES_TELEMETRY') return;
                    if (d.instanceType === 'preview' || d.instanceType === 'clone1') return;
                    if (typeof roomID !== 'undefined' && roomID && d.roomID && String(d.roomID) !== String(roomID)) return;

                    remoteScoresTelemetry.alive = (d.closing !== true);
                    remoteScoresTelemetry.lastPing = d.closing ? 0 : Date.now();
                    remoteScoresTelemetry.roomID = d.roomID || '';
                    remoteScoresTelemetry.fullscreen = !!d.fullscreen;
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
            var msg = {
                type: 'MJ_CMD',
                action: action,
                roomID: (typeof roomID !== 'undefined' && roomID) ? String(roomID) : '',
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
                    screenObj: external,
                    isSecondary: true
                };
            }

            // Fallback géométrique si getScreenDetails non encore accordé mais bureau étendu actif
            var w = (window.screen && window.screen.availWidth) ? window.screen.availWidth : 1920;
            var h = (window.screen && window.screen.availHeight) ? window.screen.availHeight : 1080;
            if (targetIndex === 2 && window.screen && window.screen.isExtended) {
                var guessLeft = (Math.abs(myLeft) < w) ? w : 0;
                return {
                    left: guessLeft,
                    top: 0,
                    width: w,
                    height: h,
                    fullLeft: guessLeft,
                    fullTop: 0,
                    fullWidth: w,
                    fullHeight: h,
                    screenObj: null,
                    isSecondary: true
                };
            }
            return {
                left: myLeft,
                top: myTop,
                width: Math.min(1280, Math.round(w * 0.85)),
                height: Math.min(760, Math.round(h * 0.85)),
                fullLeft: 0,
                fullTop: 0,
                fullWidth: w,
                fullHeight: h,
                screenObj: null,
                isSecondary: false
            };
        }

        function buildScoresRoomUrl(extraParams) {
            var base = window.location.href.split('?')[0];
            var dir = base.substring(0, base.lastIndexOf('/'));
            var rId = (typeof roomID !== 'undefined' && roomID) ? roomID : '';
            var url = dir + '/scores.html?room=' + encodeURIComponent(rId);
            if (extraParams) url += '&' + extraParams;
            return url;
        }

        function launchScoresPopupWindow(targetScreenNum, wantFullscreen) {
            if (typeof roomID === 'undefined' || !roomID) return;

            // Pour garantir l'activation du geste utilisateur (popup + fullscreen), on ouvre immédiatement
            var geo = pickTargetScreenGeometry(targetScreenNum);
            var left = wantFullscreen ? geo.fullLeft : geo.left;
            var top = wantFullscreen ? geo.fullTop : geo.top;
            var width = wantFullscreen ? geo.fullWidth : geo.width;
            var height = wantFullscreen ? geo.fullHeight : geo.height;

            var extra = 'ctrl=mj&targetScreen=' + targetScreenNum + (wantFullscreen ? '&autofs=1' : '');
            var url = buildScoresRoomUrl(extra);
            var features = [
                'popup=yes',
                'menubar=no',
                'toolbar=no',
                'location=no',
                'status=no',
                'resizable=yes',
                'scrollbars=no',
                'left=' + Math.round(left),
                'top=' + Math.round(top),
                'width=' + Math.round(width),
                'height=' + Math.round(height)
            ];
            if (wantFullscreen) features.push('fullscreen=yes');

            // Si on force le Plein Écran sur une fenêtre déjà ouverte en fenêtré, Chrome exige une réouverture propre sous geste clic
            if (wantFullscreen && scoresPopupWin && !scoresPopupWin.closed) {
                try { scoresPopupWin.close(); } catch (e) {}
                scoresPopupWin = null;
            }

            var win = null;
            try {
                win = window.open(url, 'BuzTaPuceScoresMain', features.join(','));
            } catch (e) {}

            if (win) {
                scoresPopupWin = win;
                try {
                    win.moveTo(Math.round(left), Math.round(top));
                    win.resizeTo(Math.round(width), Math.round(height));
                    win.focus();
                } catch (e) {}

                // Demande également les coordonnées multi-écrans exactes pour replacer au pixel près + plein écran
                queryScreenLayoutAsync(true).then(function(details) {
                    if (!win || win.closed) return;
                    var precise = pickTargetScreenGeometry(targetScreenNum);
                    var pLeft = wantFullscreen ? precise.fullLeft : precise.left;
                    var pTop = wantFullscreen ? precise.fullTop : precise.top;
                    var pW = wantFullscreen ? precise.fullWidth : precise.width;
                    var pH = wantFullscreen ? precise.fullHeight : precise.height;
                    try {
                        win.moveTo(Math.round(pLeft), Math.round(pTop));
                        win.resizeTo(Math.round(pW), Math.round(pH));
                    } catch (e) {}
                    sendCmdToScores('SYNC_GEOMETRY', {
                        targetScreen: targetScreenNum,
                        wantFullscreen: !!wantFullscreen,
                        left: Math.round(pLeft),
                        top: Math.round(pTop),
                        width: Math.round(pW),
                        height: Math.round(pH)
                    });
                    if (wantFullscreen) {
                        setTimeout(function() {
                            try {
                                if (win.document && win.document.documentElement && !win.document.fullscreenElement) {
                                    var fsOpts = precise.screenObj ? { screen: precise.screenObj } : undefined;
                                    win.document.documentElement.requestFullscreen(fsOpts).catch(function() {});
                                }
                            } catch (e) {}
                            // Redonne le focus à la Console MJ sur l'Écran 1 après ouverture sur Écran 2
                            if (precise.isSecondary) {
                                try { window.focus(); } catch (e) {}
                            }
                        }, 380);
                    } else if (precise.isSecondary) {
                        setTimeout(function() {
                            try { window.focus(); } catch (e) {}
                        }, 250);
                    }
                    refreshScreen2StatusUI();
                });
            } else {
                // Fallback ultime si le bloqueur de pop-ups du navigateur a intercepté window.open
                alert("⚠️ Chrome a bloqué l'ouverture automatique de la fenêtre Écran 2.\nAutorisez les pop-ups pour ce site en haut à droite de la barre d'adresse, puis cliquez sur « 📺 Écran 2 ».");
            }
            setTimeout(refreshScreen2StatusUI, 300);
        }

        function moveExistingOrOpenScores(targetScreenNum, wantFullscreen) {
            if (wantFullscreen) {
                // Pour garantir 100% de réussite du vrai Plein Écran à distance sans cliquer sur l'écran 2
                launchScoresPopupWindow(targetScreenNum, true);
                return;
            }

            if (scoresPopupWin && !scoresPopupWin.closed) {
                sendCmdToScores('EXIT_FULLSCREEN', {});
                queryScreenLayoutAsync(true).then(function() {
                    var geo = pickTargetScreenGeometry(targetScreenNum);
                    var w = (targetScreenNum === 1) ? Math.min(1200, Math.round(geo.width * 0.82)) : geo.width;
                    var h = (targetScreenNum === 1) ? Math.min(720, Math.round(geo.height * 0.82)) : geo.height;
                    var l = (targetScreenNum === 1) ? Math.round(geo.left + (geo.width - w) / 2) : geo.left;
                    var t = (targetScreenNum === 1) ? Math.round(geo.top + (geo.height - h) / 2) : geo.top;
                    try {
                        scoresPopupWin.moveTo(l, t);
                        scoresPopupWin.resizeTo(w, h);
                        if (targetScreenNum === 1) scoresPopupWin.focus();
                    } catch (e) {}
                    sendCmdToScores('MOVE_WINDOW', { left: l, top: t, width: w, height: h, targetScreen: targetScreenNum });
                    setTimeout(refreshScreen2StatusUI, 250);
                });
                return;
            }

            if (isScoresPopupAlive()) {
                // Ouvert dans un autre onglet/fenêtre connu par BroadcastChannel
                queryScreenLayoutAsync(true).then(function() {
                    var geo = pickTargetScreenGeometry(targetScreenNum);
                    var w = (targetScreenNum === 1) ? Math.min(1200, Math.round(geo.width * 0.82)) : geo.width;
                    var h = (targetScreenNum === 1) ? Math.min(720, Math.round(geo.height * 0.82)) : geo.height;
                    var l = (targetScreenNum === 1) ? Math.round(geo.left + (geo.width - w) / 2) : geo.left;
                    var t = (targetScreenNum === 1) ? Math.round(geo.top + (geo.height - h) / 2) : geo.top;
                    sendCmdToScores('EXIT_FULLSCREEN', {});
                    sendCmdToScores('MOVE_WINDOW', { left: l, top: t, width: w, height: h, targetScreen: targetScreenNum });
                    setTimeout(refreshScreen2StatusUI, 250);
                });
                return;
            }

            launchScoresPopupWindow(targetScreenNum, false);
        }

        function setAutoScoresToggleUI(prefix, enabled, isDisabled) {
            var chk = document.getElementById(prefix + '-auto-screen2');
            var btn = document.getElementById('btn-' + prefix + '-auto-screen2');
            if (chk) chk.checked = !!enabled;
            if (!btn) return;
            btn.disabled = !!isDisabled;
            if (isDisabled) {
                btn.className = 'mj-photo-req-btn is-disabled';
                btn.innerHTML = '<span>📺</span><span>Désactivé (Mode Entraînement)</span>';
            } else if (enabled) {
                btn.className = 'mj-photo-req-btn is-on';
                btn.innerHTML = '<span>📺</span><span>Auto-Plein Écran sur Écran 2 : OUI</span>';
            } else {
                btn.className = 'mj-photo-req-btn is-off';
                btn.innerHTML = '<span>🖥️</span><span>Ouverture manuelle uniquement</span>';
            }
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
            lbl.style.cssText = 'text-align: left; font-size: 0.8rem; color: #bdc3c7; margin-bottom: 6px; font-weight: bold;';
            lbl.innerText = 'DOUBLE ÉCRAN HDMI / VIDÉOPROJECTEUR';

            var chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.id = 'new-auto-screen2';
            chk.style.display = 'none';

            var btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'btn-new-auto-screen2';
            btn.title = 'Envoyer automatiquement scores.html en Plein Écran sur le 2e écran dès l\'ouverture de la salle';
            btn.onclick = function() {
                if (btn.disabled) return;
                autoScoresScreen2 = !autoScoresScreen2;
                try { localStorage.setItem(AUTO_SCREEN2_PREF_KEY, autoScoresScreen2 ? 'true' : 'false'); } catch (e) {}
                setAutoScoresToggleUI('new', autoScoresScreen2, false);
                if (autoScoresScreen2) queryScreenLayoutAsync(true);
                refreshScreen2StatusUI();
            };

            wrap.appendChild(lbl);
            wrap.appendChild(chk);
            wrap.appendChild(btn);
            anchor.parentNode.appendChild(wrap);
            setAutoScoresToggleUI('new', autoScoresScreen2, false);
        }

        function toggleScreen2MenuDropdown(ev) {
            if (ev) ev.stopPropagation();
            var menu = document.getElementById('mj-screen2-dropdown');
            if (!menu) return;
            var openNow = !menu.classList.contains('open');
            if (openNow) {
                queryScreenLayoutAsync(false).then(function() { refreshScreen2StatusUI(); });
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
                    btnMaster.innerHTML = '<span>🔴</span><span>Écran 2 : Fermé ▾</span>';
                } else if (isFs && onS2) {
                    btnMaster.className = 'top-right-btn btn-s2-fs';
                    btnMaster.innerHTML = '<span>🟢</span><span>Écran 2 : Plein Écran ▾</span>';
                } else if (isFs && !onS2) {
                    btnMaster.className = 'top-right-btn btn-s2-fs';
                    btnMaster.innerHTML = '<span>🟢</span><span>Scores : Plein Écran (Écran 1) ▾</span>';
                } else if (onS2) {
                    btnMaster.className = 'top-right-btn btn-s2-win';
                    btnMaster.innerHTML = '<span>🟡</span><span>Écran 2 : Mode Fenêtre ▾</span>';
                } else {
                    btnMaster.className = 'top-right-btn btn-s2-win';
                    btnMaster.innerHTML = '<span>🟡</span><span>Scores : Fenêtre (Écran 1) ▾</span>';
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
                btnAutoMenu.className = autoScoresScreen2 ? 's2-cmd-btn s2-auto-on' : 's2-cmd-btn s2-auto-off';
                btnAutoMenu.innerHTML = autoScoresScreen2
                    ? '<span>⚡</span><span>Auto-Scores Écran 2 au lancement : <b>OUI</b></span>'
                    : '<span>⚡</span><span>Auto-Scores Écran 2 au lancement : <b>NON</b></span>';
            }

            if (btnQr) {
                btnQr.innerHTML = (alive && remoteScoresTelemetry.qrZoomed)
                    ? '<span>🔍</span><span>Réduire le QR Code géant</span>'
                    : '<span>🔍</span><span>Zoomer le QR Code en grand</span>';
            }

            var isEnd = (typeof currentGameState !== 'undefined' && currentGameState === 'endGame') ||
                        (alive && remoteScoresTelemetry.isGameFinished) ||
                        (document.getElementById('screen-dashboard') && document.getElementById('screen-dashboard').classList.contains('readonly-mode'));

            if (podiumSection) {
                podiumSection.style.display = isEnd ? 'flex' : 'none';
            }
            if (dashPodiumBar) {
                dashPodiumBar.style.display = isEnd ? 'flex' : 'none';
            }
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
                btnToggleMenu.className = pipVisible ? 's2-cmd-btn s2-auto-on' : 's2-cmd-btn s2-auto-off';
                btnToggleMenu.innerHTML = pipVisible
                    ? '<span>🖼️</span><span>Mini-retour vidéo dans la régie : <b>AFFICHÉ</b></span>'
                    : '<span>🖼️</span><span>Mini-retour vidéo dans la régie : <b>MASQUÉ</b></span>';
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

            if (btnCollapse) {
                btnCollapse.innerText = pipCollapsed ? '➕ Déplier' : '➖ Replier';
                btnCollapse.title = pipCollapsed ? 'Afficher l\'image du retour Écran 2' : 'Replier le mini-moniteur en barre compacte';
            }
            if (btnSize) {
                btnSize.style.display = pipCollapsed ? 'none' : 'inline-block';
                btnSize.innerText = pipLarge ? '↙ Compact' : '↗ Agrandir';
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
                    '    <button type="button" id="pip-btn-size" class="mj-pip-icon-btn btn-pip-blue" title="Changer la taille de la vignette">↗ Agrandir</button>',
                    '    <button type="button" id="pip-btn-collapse" class="mj-pip-icon-btn btn-pip-gold">➖ Replier</button>',
                    '    <button type="button" id="pip-btn-hide" class="mj-pip-icon-btn btn-pip-red" title="Masquer le mini-retour (réactivable dans 📺 Écran 2)">✕</button>',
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
                    pipLarge = !pipLarge;
                    try { localStorage.setItem(PIP_SIZE_KEY, pipLarge ? 'true' : 'false'); } catch (e) {}
                    syncPipMonitorState();
                };
                document.getElementById('pip-btn-hide').onclick = function() {
                    pipVisible = false;
                    try { localStorage.setItem(PIP_VISIBLE_KEY, 'false'); } catch (e) {}
                    syncPipMonitorState();
                };
                document.getElementById('pip-btn-qr').onclick = function() {
                    sendCmdToScores('TOGGLE_QR_ZOOM', {});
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
                    sendCmdToScores('TOGGLE_QR_ZOOM', {});
                };
                document.getElementById('clone1-btn-podium').onclick = function() {
                    sendCmdToScores('SHOW_PODIUM', {});
                };
                document.getElementById('clone1-btn-ranking').onclick = function() {
                    sendCmdToScores('SHOW_LEADERBOARD', {});
                };
                document.getElementById('clone1-btn-confetti').onclick = function() {
                    sendCmdToScores('RELAUNCH_PODIUM', {});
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
                    '      <span>🚀</span><span>Renvoyer Écran 2</span>',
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
                    '  <div style="padding-top:6px; border-top:1px solid rgba(255,255,255,0.14); display:flex; flex-direction:column; gap:6px;">',
                    '    <button type="button" class="s2-cmd-btn s2-auto-on" id="s2-btn-toggle-pip"></button>',
                    '    <button type="button" class="s2-cmd-btn s2-auto-on" id="s2-btn-toggle-auto"></button>',
                    '    <button type="button" class="s2-cmd-btn s2-danger" id="s2-btn-close-scores">',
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
                    if (isScoresPopupAlive()) {
                        sendCmdToScores('EXIT_FULLSCREEN', {});
                        setTimeout(refreshScreen2StatusUI, 250);
                    } else {
                        launchScoresPopupWindow(2, false);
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
                document.getElementById('s2-btn-toggle-pip').onclick = function() {
                    pipVisible = !pipVisible;
                    if (pipVisible) pipCollapsed = false;
                    try {
                        localStorage.setItem(PIP_VISIBLE_KEY, pipVisible ? 'true' : 'false');
                        localStorage.setItem(PIP_COLLAPSED_KEY, pipCollapsed ? 'true' : 'false');
                    } catch (e) {}
                    syncPipMonitorState();
                };
                document.getElementById('s2-btn-qr-zoom').onclick = function() {
                    if (!isScoresPopupAlive()) {
                        launchScoresPopupWindow(2, true);
                        setTimeout(function() { sendCmdToScores('TOGGLE_QR_ZOOM', { force: true }); }, 900);
                    } else {
                        sendCmdToScores('TOGGLE_QR_ZOOM', {});
                    }
                };
                document.getElementById('s2-btn-show-podium').onclick = function() {
                    sendCmdToScores('SHOW_PODIUM', {});
                };
                document.getElementById('s2-btn-show-ranking').onclick = function() {
                    sendCmdToScores('SHOW_LEADERBOARD', {});
                };
                document.getElementById('s2-btn-relaunch-confetti').onclick = function() {
                    sendCmdToScores('RELAUNCH_PODIUM', {});
                };
                document.getElementById('s2-btn-toggle-auto').onclick = function() {
                    autoScoresScreen2 = !autoScoresScreen2;
                    try { localStorage.setItem(AUTO_SCREEN2_PREF_KEY, autoScoresScreen2 ? 'true' : 'false'); } catch (e) {}
                    setAutoScoresToggleUI('new', autoScoresScreen2, false);
                    if (autoScoresScreen2) queryScreenLayoutAsync(true);
                    refreshScreen2StatusUI();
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
                    if (!isScoresPopupAlive()) launchScoresPopupWindow(2, true);
                    setTimeout(function() { sendCmdToScores('SHOW_LEADERBOARD', {}); }, isScoresPopupAlive() ? 0 : 700);
                };
                document.getElementById('bar-btn-show-podium').onclick = function() {
                    if (!isScoresPopupAlive()) launchScoresPopupWindow(2, true);
                    setTimeout(function() { sendCmdToScores('SHOW_PODIUM', {}); }, isScoresPopupAlive() ? 0 : 700);
                };
                document.getElementById('bar-btn-relaunch-podium').onclick = function() {
                    if (!isScoresPopupAlive()) launchScoresPopupWindow(2, true);
                    setTimeout(function() { sendCmdToScores('RELAUNCH_PODIUM', {}); }, isScoresPopupAlive() ? 0 : 700);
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
                    '}',
                    '.mj-photo-req-btn {',
                    '  width: 100%;',
                    '  margin: 0;',
                    '  padding: 10px 12px;',
                    '  border-radius: 8px;',
                    '  font-size: 0.9rem;',
                    '  font-weight: 700;',
                    '  display: flex;',
                    '  align-items: center;',
                    '  justify-content: center;',
                    '  gap: 8px;',
                    '  cursor: pointer;',
                    '  transition: all 0.2s ease;',
                    '}',
                    '.mj-photo-req-btn.is-off {',
                    '  background: linear-gradient(135deg, #1e3a8a, #2563eb);',
                    '  border: 1px solid #60a5fa;',
                    '  color: #ffffff;',
                    '}',
                    '.mj-photo-req-btn.is-on {',
                    '  background: linear-gradient(135deg, #16a34a, #15803d);',
                    '  border: 1px solid #4ade80;',
                    '  color: #ffffff;',
                    '  box-shadow: 0 0 12px rgba(34, 197, 94, 0.45);',
                    '}',
                    '.mj-photo-req-btn.is-disabled {',
                    '  background: #475569;',
                    '  border: 1px solid #64748b;',
                    '  color: #cbd5e1;',
                    '  cursor: not-allowed;',
                    '  opacity: 0.65;',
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
                    '  top: 58px;',
                    '  right: 15px;',
                    '  width: 325px;',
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
                    '#mj-screen2-dropdown.open { display: block; }',
                    '.s2-dd-header { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; }',
                    '.s2-status-pill { font-size:0.76rem; font-weight:800; padding:7px 10px; border-radius:8px; margin-bottom:10px; text-align:center; }',
                    '.s2-status-pill.is-closed { background:rgba(239,68,68,0.2); border:1px solid rgba(248,113,113,0.5); color:#fecaca; }',
                    '.s2-status-pill.is-win { background:rgba(234,179,8,0.22); border:1px solid rgba(250,204,21,0.55); color:#fef08a; }',
                    '.s2-status-pill.is-fs { background:rgba(34,197,94,0.22); border:1px solid rgba(74,222,128,0.6); color:#bbf7d0; }',
                    '.s2-dd-grid { display:flex; flex-direction:column; gap:7px; }',
                    '.s2-cmd-btn {',
                    '  width: 100%; margin: 0; padding: 9px 11px; border-radius: 9px;',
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
                    '.mj-pip-actions { display: flex; align-items: center; gap: 4px; }',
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

            injectRequirePhotoControl('new', 'new-team-lock-container', '0.8rem');
            injectRequirePhotoControl('edit', 'edit-team-lock-container', '0.9rem');

            var liveRules = document.getElementById('live-rules-display');
            if (liveRules && !document.getElementById('badge-require-photo')) {
                var bPhoto = document.createElement('span');
                bPhoto.id = 'badge-require-photo';
                bPhoto.style.cssText = 'display:none; background:#e11d48; color:white; font-size:0.7rem; padding:4px 8px; border-radius:12px; font-weight:bold; text-transform:uppercase; box-shadow:0 2px 4px rgba(0,0,0,0.25);';
                bPhoto.innerText = '📸 Photo Oblig.';
                liveRules.appendChild(bPhoto);
            }

            injectScreen2RemoteUI();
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
            void flashEl.offsetWidth;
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

        // --- B. Surveillance Temps Réel de la Prise de Main & Règle Photo (Salle Réelle Firebase) ---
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
            if (settingsPhotoRef && settingsPhotoCb) {
                try { settingsPhotoRef.off('value', settingsPhotoCb); } catch (e) {}
            }
            settingsPhotoRef = null;
            settingsPhotoCb = null;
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
            if (!rRef) return;

            // Synchronisation temps réel du badge "📸 Photo Oblig."
            settingsPhotoRef = rRef.child('settings/requirePhoto');
            settingsPhotoCb = settingsPhotoRef.on('value', function(snap) {
                if (window.isSandboxMode) return;
                var req = (snap.val() === true);
                if (!window.roomSettings) window.roomSettings = {};
                window.roomSettings.requirePhoto = req;
                updateLiveRequirePhotoBadge(req);
            });

            if (isArchived) return;
            alertWatchedRoomRef = rRef;

            alertStateCb = rRef.child('gameState').on('value', function(snap) {
                var val = snap.val();
                var st = (val && val.status) ? val.status : 'waiting';
                setTimeout(refreshScreen2StatusUI, 120);
                var wasHydrated = initialStateHydrated;
                observedStatus = st;
                initialStateHydrated = true;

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

        // --- C. Hooks Création de Salle, Règles du jeu & Censure MJ ---
        if (typeof window.askMjNameAndCreate === 'function') {
            var origAskMjName = window.askMjNameAndCreate;
            window.askMjNameAndCreate = function() {
                injectMjAlertStylesAndUI();
                var res = origAskMjName.apply(this, arguments);
                setRequirePhotoToggleState('new', false, !!window.isTutoRunning);
                setAutoScoresToggleUI('new', autoScoresScreen2, !!window.isTutoRunning);
                if (autoScoresScreen2 && !window.isTutoRunning) {
                    queryScreenLayoutAsync(false);
                }
                return res;
            };
        }

        if (typeof window.confirmCreateRoom === 'function') {
            var origConfirmCreateRoom = window.confirmCreateRoom;
            window.confirmCreateRoom = function() {
                pendingNewRoomRequirePhoto = window.isTutoRunning ? false : getRequirePhotoToggleState('new');
                return origConfirmCreateRoom.apply(this, arguments);
            };
        }

        if (typeof window.openRoomSettings === 'function') {
            var origOpenRoomSettings = window.openRoomSettings;
            window.openRoomSettings = function() {
                injectMjAlertStylesAndUI();
                var res = origOpenRoomSettings.apply(this, arguments);
                var reqNow = !!(window.roomSettings && window.roomSettings.requirePhoto === true);
                setRequirePhotoToggleState('edit', reqNow, false);
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    roomRef.child('settings/requirePhoto').once('value').then(function(snap) {
                        setRequirePhotoToggleState('edit', snap.val() === true, false);
                    }).catch(function() {});
                }
                return res;
            };
        }

        if (typeof window.saveRoomSettings === 'function') {
            var origSaveRoomSettings = window.saveRoomSettings;
            window.saveRoomSettings = function() {
                var reqPhoto = getRequirePhotoToggleState('edit');
                var res = origSaveRoomSettings.apply(this, arguments);
                if (!window.roomSettings) window.roomSettings = {};
                window.roomSettings.requirePhoto = reqPhoto;
                updateLiveRequirePhotoBadge(reqPhoto);
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    try {
                        roomRef.child('settings/requirePhoto').set(reqPhoto);
                    } catch (e) {}
                }
                return res;
            };
        }

        // Exception Modération MJ ("🚫 Censurer")
        if (typeof window.openEditModal === 'function') {
            var origOpenEditModal = window.openEditModal;
            window.openEditModal = function(uid) {
                mjModalCensored = !!(typeof allPlayersData !== 'undefined' && allPlayersData[uid] && allPlayersData[uid].avatarCensored === true);
                var res = origOpenEditModal.apply(this, arguments);
                var gal = document.getElementById('edit-avatar-gallery');
                if (gal) {
                    Array.prototype.forEach.call(gal.children, function(item) {
                        item.addEventListener('click', function() { mjModalCensored = false; }, false);
                    });
                }
                return res;
            };
        }

        if (typeof window.censorPlayerAvatar === 'function') {
            var origCensorAvatar = window.censorPlayerAvatar;
            window.censorPlayerAvatar = function() {
                mjModalCensored = true;
                return origCensorAvatar.apply(this, arguments);
            };
        }

        if (typeof window.savePlayerEdit === 'function') {
            var origSavePlayerEdit = window.savePlayerEdit;
            window.savePlayerEdit = function() {
                var targetUid = (typeof editingPlayerUid !== 'undefined') ? editingPlayerUid : null;
                var censoredFlag = mjModalCensored;
                var res = origSavePlayerEdit.apply(this, arguments);
                if (targetUid && !window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    try {
                        roomRef.child('players/' + targetUid + '/avatarCensored').set(censoredFlag ? true : null);
                    } catch (e) {}
                }
                return res;
            };
        }

        // --- D. Hooks Bac à Sable ---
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
                updateLiveRequirePhotoBadge(!!(window.roomSettings && window.roomSettings.requirePhoto === true));
                return origEndTuto.apply(this, arguments);
            };
        }

        if (typeof window.executeQuitRoom === 'function') {
            var origExecQuit = window.executeQuitRoom;
            window.executeQuitRoom = function() {
                detachMjRoomAlertListeners();
                updateLiveRequirePhotoBadge(false);
                closeScreen2MenuDropdown();
                var dashPodBar = document.getElementById('mj-remote-podium-bar');
                if (dashPodBar) dashPodBar.style.display = 'none';
                closeClone1LargeOverlay();
                if (scoresClone1Win && !scoresClone1Win.closed) {
                    try { scoresClone1Win.close(); } catch (e) {}
                }
                var resQuit = origExecQuit.apply(this, arguments);
                syncPipMonitorState();
                return resQuit;
            };
        }

        // --- E. Gardien de Présence (lastSeen) & Cycle de vie Salle MJ ---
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
                suppressNextAutoOpen = true;
                // Si l'écran Scores est déjà ouvert sur une autre salle, bascule-le automatiquement sur cette salle
                if (isScoresPopupAlive() && id) {
                    sendCmdToScores('SWITCH_ROOM', { roomID: String(id) });
                    suppressNextAutoOpen = false;
                } else if (autoScoresScreen2 && !isArchivedArg && !window.isTutoRunning && !window.isSandboxMode && isMultiScreenDetectedSync()) {
                    // Ouverture synchrone directe dans le geste du clic utilisateur pour maximiser le Plein Écran auto sur Écran 2 !
                    roomID = id;
                    launchScoresPopupWindow(2, true);
                }
                var res = origLaunchDashboard.apply(this, arguments);
                setTimeout(refreshScreen2StatusUI, 350);
                if (typeof roomRef !== 'undefined' && roomRef) {
                    if (pendingNewRoomRequirePhoto !== null && !isArchivedArg) {
                        var reqInit = pendingNewRoomRequirePhoto;
                        pendingNewRoomRequirePhoto = null;
                        if (!window.roomSettings) window.roomSettings = {};
                        window.roomSettings.requirePhoto = reqInit;
                        updateLiveRequirePhotoBadge(reqInit);
                        try {
                            roomRef.child('settings/requirePhoto').set(reqInit);
                        } catch (e) {}
                    }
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


    // ========================================================================
    // 3. MOTEUR RÉCEPTEUR CÔTÉ ÉCRAN GÉANT (scores.html — ZÉRO AUDIO)
    // ========================================================================
    function initScoresRemoteReceiver() {
        var urlParams = new URLSearchParams(window.location.search || '');
        var instanceType = urlParams.get('preview') === '1' ? 'preview' : (urlParams.get('clone1') === '1' ? 'clone1' : 'main');

        // En mode Miniature Régie ou Duplication Écran 1 : masque le bouton Plein Écran parasite & coupe tout son éventuel
        if (instanceType === 'preview' || instanceType === 'clone1') {
            var hideSt = document.createElement('style');
            hideSt.textContent = '#fs-restore-pill { display: none !important; }';
            document.head.appendChild(hideSt);
            if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype && typeof HTMLMediaElement.prototype.play === 'function') {
                var origScoresPlay = HTMLMediaElement.prototype.play;
                HTMLMediaElement.prototype.play = function() {
                    this.muted = true;
                    return origScoresPlay.apply(this, arguments);
                };
            }
            // Si le MJ clique sur les boutons Podium / Classement / Confettis directement dans la copie Écran 1, répercute aussi sur l'Écran 2 !
            ['showPodium', 'showLeaderboard', 'relaunchPodiumAnimation', 'toggleQRZoom'].forEach(function(fn) {
                if (typeof window[fn] === 'function') {
                    var origAction = window[fn];
                    var reentrant = false;
                    window['__orig_' + fn] = origAction;
                    window[fn] = function() {
                        var r = origAction.apply(this, arguments);
                        if (!reentrant && bc) {
                            var actMap = {
                                showPodium: 'SHOW_PODIUM',
                                showLeaderboard: 'SHOW_LEADERBOARD',
                                relaunchPodiumAnimation: 'RELAUNCH_PODIUM',
                                toggleQRZoom: 'TOGGLE_QR_ZOOM'
                            };
                            try {
                                bc.postMessage({
                                    type: 'MJ_CMD',
                                    fromInstance: instanceType,
                                    action: actMap[fn],
                                    roomID: (typeof roomID !== 'undefined' && roomID) ? String(roomID) : (urlParams.get('room') || ''),
                                    payload: {},
                                    ts: Date.now()
                                });
                            } catch (e) {}
                        }
                        return r;
                    };
                }
            });
        }
        var wantAutoFs = (urlParams.get('autofs') === '1');
        var targetScrParam = parseInt(urlParams.get('targetScreen') || '0', 10);

        var bc = null;
        try {
            if (typeof BroadcastChannel !== 'undefined') {
                bc = new BroadcastChannel('buztapuce_screen2_ctrl');
            }
        } catch (e) {}

        function detectIfOnSecondaryScreen() {
            try {
                var sx = (typeof window.screenX === 'number') ? window.screenX : 0;
                var sy = (typeof window.screenY === 'number') ? window.screenY : 0;
                var sw = (window.screen && window.screen.width) ? window.screen.width : 1920;
                if (Math.abs(sx) >= Math.round(sw * 0.65) || sx < -100 || Math.abs(sy) > 600) {
                    return true;
                }
                if (targetScrParam === 2 && window.screen && window.screen.isExtended) {
                    return sx !== 0 || sy !== 0;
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
                    roomID: (typeof roomID !== 'undefined' && roomID) ? String(roomID) : (urlParams.get('room') || ''),
                    fullscreen: !!document.fullscreenElement,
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

        function tryAutoRequestFullscreen() {
            if (document.fullscreenElement) return;
            try {
                var p = document.documentElement.requestFullscreen();
                if (p && typeof p.then === 'function') {
                    p.then(function() { emitTelemetry(false); }).catch(function() {
                        // Affiche le bouton doré de secours si le pilote graphique demande un clic unique
                        var pill = document.getElementById('fs-restore-pill');
                        if (pill && instanceType === 'main') pill.style.display = 'inline-flex';
                        emitTelemetry(false);
                    });
                }
            } catch (e) {}
        }

        function handleIncomingMjCommand(d) {
            if (!d || d.type !== 'MJ_CMD') return;
            if (d.fromInstance && d.fromInstance === instanceType) return;
            if (instanceType === 'preview') {
                // La miniature (Étape 3) synchronise aussi le QR code et le podium pour refléter 100 % de l'Écran 2 !
                if (d.action !== 'TOGGLE_QR_ZOOM' && d.action !== 'SHOW_PODIUM' && d.action !== 'SHOW_LEADERBOARD' && d.action !== 'RELAUNCH_PODIUM') {
                    return;
                }
            }
            if (instanceType === 'clone1') {
                if (d.action !== 'TOGGLE_QR_ZOOM' && d.action !== 'SHOW_PODIUM' && d.action !== 'SHOW_LEADERBOARD' && d.action !== 'RELAUNCH_PODIUM' && d.action !== 'SWITCH_ROOM') {
                    return;
                }
            }

            var myRoom = (typeof roomID !== 'undefined' && roomID) ? String(roomID) : (urlParams.get('room') || '');
            if (d.action === 'SWITCH_ROOM' && d.payload && d.payload.roomID) {
                if (String(d.payload.roomID) !== myRoom) {
                    var nextUrl = window.location.pathname + '?room=' + encodeURIComponent(d.payload.roomID) + '&ctrl=mj';
                    window.location.href = nextUrl;
                }
                return;
            }

            if (d.roomID && myRoom && String(d.roomID) !== myRoom) return;

            switch (d.action) {
                case 'SYNC_GEOMETRY':
                    if (d.payload) {
                        targetScrParam = d.payload.targetScreen || targetScrParam;
                        try {
                            window.moveTo(d.payload.left, d.payload.top);
                            window.resizeTo(d.payload.width, d.payload.height);
                        } catch (e) {}
                        if (d.payload.wantFullscreen) {
                            tryAutoRequestFullscreen();
                        }
                    }
                    setTimeout(function() { emitTelemetry(false); }, 150);
                    break;

                case 'ENTER_FULLSCREEN':
                    tryAutoRequestFullscreen();
                    setTimeout(function() { emitTelemetry(false); }, 180);
                    break;

                case 'EXIT_FULLSCREEN':
                    if (document.fullscreenElement && document.exitFullscreen) {
                        try {
                            document.exitFullscreen().then(function() { emitTelemetry(false); }).catch(function() {});
                        } catch (e) {}
                    }
                    var pillHide = document.getElementById('fs-restore-pill');
                    if (pillHide) pillHide.style.display = 'none';
                    setTimeout(function() { emitTelemetry(false); }, 180);
                    break;

                case 'MOVE_WINDOW':
                    if (d.payload) {
                        targetScrParam = d.payload.targetScreen || targetScrParam;
                        var doMove = function() {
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

                case 'TOGGLE_QR_ZOOM':
                    var qrBox = document.getElementById('qr-box');
                    var blurOv = document.getElementById('blur-overlay');
                    var qrFn = window.__orig_toggleQRZoom || window.toggleQRZoom;
                    if (qrBox && typeof qrFn === 'function') {
                        if (d.payload && typeof d.payload.force === 'boolean') {
                            var isZ = qrBox.classList.contains('zoomed');
                            if (d.payload.force !== isZ) qrFn();
                        } else {
                            qrFn();
                        }
                    } else if (qrBox && blurOv) {
                        qrBox.classList.toggle('zoomed');
                        blurOv.classList.toggle('active');
                    }
                    emitTelemetry(false);
                    break;

                case 'SHOW_PODIUM':
                    var podFn = window.__orig_showPodium || window.showPodium;
                    if (typeof podFn === 'function') podFn();
                    emitTelemetry(false);
                    break;

                case 'SHOW_LEADERBOARD':
                    var lbFn = window.__orig_showLeaderboard || window.showLeaderboard;
                    if (typeof lbFn === 'function') lbFn();
                    emitTelemetry(false);
                    break;

                case 'RELAUNCH_PODIUM':
                    var relFn = window.__orig_relaunchPodiumAnimation || window.relaunchPodiumAnimation;
                    var podFallback = window.__orig_showPodium || window.showPodium;
                    if (typeof relFn === 'function') relFn();
                    else if (typeof podFallback === 'function') podFallback();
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
            emitTelemetry(false);
        }, false);
        window.addEventListener('resize', function() {
            emitTelemetry(false);
        }, false);
        window.addEventListener('beforeunload', function() {
            emitTelemetry(true);
        }, false);

        if (wantAutoFs && instanceType === 'main') {
            setTimeout(tryAutoRequestFullscreen, 120);
            origDocAddEvent('pointerdown', function onceFs() {
                origDocAddEvent('pointerdown', onceFs, false);
                if (!document.fullscreenElement && wantAutoFs) tryAutoRequestFullscreen();
            }, { once: true });
        }

        emitTelemetry(false);
        setInterval(function() { emitTelemetry(false); }, 1500);
    }

    // Détection automatique de l'interface chargée (index.html vs mj.html vs scores.html)
    function bootBuzTaPuceSystem() {
        if (document.getElementById('step-game') && document.getElementById('btn-buzz') && typeof window.startBuzzer === 'function') {
            initPlayerPresenceAndReconnectPatch();
        } else if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list') && typeof window.launchDashboard === 'function') {
            initMjConsoleEnhancements();
        } else if (document.getElementById('giant-buzzer-wrapper') && document.getElementById('podium-screen')) {
            initScoresRemoteReceiver();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootBuzTaPuceSystem, false);
    } else {
        bootBuzTaPuceSystem();
    }
})();
