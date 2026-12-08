const APP_CONFIG = {
    // 🖼️ IMAGES ET LOGOS
    LOGO_URL: "https://static.wixstatic.com/media/eda9e4_e7ab6af2d5a7428f9bc7e4af454e20ef~mv2.png",
    LOGO_BUZTAPUCE: "https://static.wixstatic.com/media/eda9e4_ba7ddde3d7d14701972c4f877200d29c~mv2.png",

    // 🎵 SONS
    SOUND_BUZZ: "https://static.wixstatic.com/mp3/eda9e4_b0c741f047f549a28051b8a2a2264f37.wav",
    SOUND_CHAMPION: "https://static.wixstatic.com/mp3/eda9e4_f7bb386482f54a2fb8f00a0c4ebe990d.mp3",
    SOUND_APPLAUSE: "https://static.wixstatic.com/mp3/eda9e4_a38a05892581432e9304fa03888211e3.mp3",

    // 🚀 CENTRALISATION DES VERSIONS (Architecture Modulaire Scindée)
    VERSIONS: {
        CLIENT: "1.325", // index.html + patch-player.js + patch-player-queue.js + patch-net-guard.js (Héritage d'état équipe & Anti-Triche v1.325)
        APP: "1.324",    // mj.html + patch-mj-core.js + patch-mj-screen2.js + patch-mj-limits.js + patch-net-guard.js (Tri Dernier Buzz + Classement Points v1.324)
        REMOTE: "1.169", // remote.html + patch-net-guard.js (Synchro blockedTeams & Zoom QR Écran 2 v1.169)
        SCORES: "1.197", // scores.html + patch-scores.js (Filtrage File d'Attente Écran Géant v1.197)
        GUIDE: "1.033"   // guide.html + patch-guide.js (Documentation Quotas & File d'Attente v1.033)
    }
};

/* ============================================================================
 * CHARGEUR MODULAIRE INTELLIGENT BUZ'TA PUCE
 * Charge uniquement le(s) fichier(s) léger(s) correspondant à la page ouverte :
 * - index.html  -> patch-player.js + patch-player-queue.js + patch-net-guard.js
 * - mj.html     -> patch-mj-core.js + patch-mj-screen2.js + patch-mj-limits.js + patch-net-guard.js
 * - remote.html -> patch-net-guard.js
 * - scores.html -> patch-scores.js
 * - guide.html  -> patch-guide.js
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // 1A. Neutralisation synchrone dès <head> de l'ancien listener visibilitychange (v1.306) dans index-core.js
    var origDocAddEvent = document.addEventListener.bind(document);
    window.__buzOrigDocAddEvent = origDocAddEvent;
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

    // 1B. Calibrage anti-saturation dès <head> du Heartbeat Joueur (10s au lieu de 3s -> -70% d'écritures permanentes)
    if (typeof window.setInterval === 'function') {
        var origSetInterval = window.setInterval.bind(window);
        window.__buzOrigSetInterval = origSetInterval;
        window.setInterval = function(fn, delay) {
            if (delay === 3000 && typeof fn === 'function') {
                try {
                    var hbSrc = Function.prototype.toString.call(fn);
                    if (hbSrc.indexOf('lastSeen') !== -1 && hbSrc.indexOf('armServerOnDisconnect') !== -1) {
                        delay = 10000;
                    }
                } catch (e) {}
            }
            return origSetInterval.apply(window, [fn, delay].concat(Array.prototype.slice.call(arguments, 2)));
        };
    }

    // 1C. Neutralisation des faux positifs 'blur' mobile (bannière notif / centre de contrôle écran allumé) :
    //     seuls visibilitychange (hidden), pagehide et freeze déclenchent la veille instantanée !
    if (typeof window.addEventListener === 'function') {
        var origWinAddEvent = window.addEventListener.bind(window);
        window.__buzOrigWinAddEvent = origWinAddEvent;
        window.addEventListener = function(type, listener, options) {
            if (type === 'blur' && typeof listener === 'function') {
                try {
                    var bSrc = Function.prototype.toString.call(listener);
                    if (bSrc.indexOf('onPlayerLeave') !== -1) {
                        return;
                    }
                } catch (e) {}
            }
            return origWinAddEvent(type, listener, options);
        };
    }

    // 2. Résolution du dossier de config.js pour charger les modules au bon endroit
    var baseDir = "";
    try {
        var curScript = document.currentScript;
        if (curScript && curScript.src) {
            var cleanSrc = curScript.src.split('?')[0].split('#')[0];
            baseDir = cleanSrc.substring(0, cleanSrc.lastIndexOf('/') + 1);
        }
    } catch (e) {}

    var injectedModules = {};
    function loadModuleScript(fileName, ver, useDeferWrite) {
        if (injectedModules[fileName]) return;
        injectedModules[fileName] = true;
        var fullUrl = baseDir + fileName + '?v=' + encodeURIComponent(ver);

        if (useDeferWrite && document.readyState === 'loading') {
            try {
                document.write('<script defer src="' + fullUrl + '"><\/script>');
                return;
            } catch (e) {}
        }
        var s = document.createElement('script');
        s.src = fullUrl;
        s.async = false;
        (document.head || document.documentElement).appendChild(s);
    }

    // 3. Détection rapide par URL dès <head> (téléchargement parallèle sans latence via defer)
    var path = (window.location.pathname || '').toLowerCase();
    var netVer = APP_CONFIG.VERSIONS.CLIENT + '_' + APP_CONFIG.VERSIONS.APP + '_' + APP_CONFIG.VERSIONS.REMOTE;
    if (/\/remote(\.html)?$/i.test(path)) {
        loadModuleScript('patch-net-guard.js', netVer, true);
    } else if (/\/guide(\.html)?$/i.test(path)) {
        loadModuleScript('patch-guide.js', APP_CONFIG.VERSIONS.GUIDE, true);
    } else if (/\/mj(\.html)?$/i.test(path)) {
        loadModuleScript('patch-mj-core.js', APP_CONFIG.VERSIONS.APP, true);
        loadModuleScript('patch-mj-screen2.js', APP_CONFIG.VERSIONS.APP, true);
        loadModuleScript('patch-mj-limits.js', APP_CONFIG.VERSIONS.APP, true);
        loadModuleScript('patch-net-guard.js', netVer, true);
    } else if (/\/scores(\.html)?$/i.test(path)) {
        loadModuleScript('patch-scores.js', APP_CONFIG.VERSIONS.SCORES, true);
    } else {
        loadModuleScript('patch-player.js', APP_CONFIG.VERSIONS.CLIENT, true);
        loadModuleScript('patch-player-queue.js', APP_CONFIG.VERSIONS.CLIENT, true);
        loadModuleScript('patch-net-guard.js', netVer, true);
    }

    // 4. Filet de sécurité DOM au cas où un fichier aurait une URL personnalisée
    origDocAddEvent('DOMContentLoaded', function() {
        if (document.getElementById('step-game') && document.getElementById('btn-buzz')) {
            if (!window.__BUZ_PLAYER_PATCH_LOADED) loadModuleScript('patch-player.js', APP_CONFIG.VERSIONS.CLIENT, false);
            if (!window.__BUZ_PLAYER_QUEUE_PATCH_LOADED) loadModuleScript('patch-player-queue.js', APP_CONFIG.VERSIONS.CLIENT, false);
            if (!window.__BUZ_NET_GUARD_LOADED) loadModuleScript('patch-net-guard.js', netVer, false);
        } else if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list')) {
            if (!window.__BUZ_MJ_CORE_PATCH_LOADED) loadModuleScript('patch-mj-core.js', APP_CONFIG.VERSIONS.APP, false);
            if (!window.__BUZ_MJ_SCREEN2_PATCH_LOADED) loadModuleScript('patch-mj-screen2.js', APP_CONFIG.VERSIONS.APP, false);
            if (!window.__BUZ_MJ_LIMITS_PATCH_LOADED) loadModuleScript('patch-mj-limits.js', APP_CONFIG.VERSIONS.APP, false);
            if (!window.__BUZ_NET_GUARD_LOADED) loadModuleScript('patch-net-guard.js', netVer, false);
        } else if (document.getElementById('screen-remote') && document.getElementById('zone-controls')) {
            if (!window.__BUZ_NET_GUARD_LOADED) loadModuleScript('patch-net-guard.js', netVer, false);
        } else if (document.getElementById('giant-buzzer-wrapper') && document.getElementById('podium-screen') && !window.__BUZ_SCORES_PATCH_LOADED) {
            loadModuleScript('patch-scores.js', APP_CONFIG.VERSIONS.SCORES, false);
        } else if (document.getElementById('pane-eco') && document.getElementById('mock-buttons-list') && !window.__BUZ_GUIDE_PATCH_LOADED) {
            loadModuleScript('patch-guide.js', APP_CONFIG.VERSIONS.GUIDE, false);
        }
    }, false);
})();
