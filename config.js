const APP_CONFIG = {
    LOGO_URL: "https://static.wixstatic.com/media/eda9e4_e7ab6af2d5a7428f9bc7e4af454e20ef~mv2.png",
    LOGO_BUZTAPUCE: "https://static.wixstatic.com/media/eda9e4_ba7ddde3d7d14701972c4f877200d29c~mv2.png",

    SOUND_BUZZ: "https://static.wixstatic.com/mp3/eda9e4_b0c741f047f549a28051b8a2a2264f37.wav",
    SOUND_CHAMPION: "https://static.wixstatic.com/mp3/eda9e4_f7bb386482f54a2fb8f00a0c4ebe990d.mp3",
    SOUND_APPLAUSE: "https://static.wixstatic.com/mp3/eda9e4_a38a05892581432e9304fa03888211e3.mp3",

    VERSIONS: {
        CLIENT: "1.326",
        APP: "1.325",
        REMOTE: "1.170",
        SCORES: "1.198",
        GUIDE: "1.033"
    }
};

(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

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

    var path = (window.location.pathname || '').toLowerCase();
    var netVer = APP_CONFIG.VERSIONS.CLIENT + '_' + APP_CONFIG.VERSIONS.APP + '_' + APP_CONFIG.VERSIONS.REMOTE + '_' + APP_CONFIG.VERSIONS.SCORES;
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
        loadModuleScript('patch-net-guard.js', netVer, true);
    } else {
        loadModuleScript('patch-player.js', APP_CONFIG.VERSIONS.CLIENT, true);
        loadModuleScript('patch-player-queue.js', APP_CONFIG.VERSIONS.CLIENT, true);
        loadModuleScript('patch-net-guard.js', netVer, true);
    }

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
        } else if (document.getElementById('giant-buzzer-wrapper') && document.getElementById('podium-screen')) {
            if (!window.__BUZ_SCORES_PATCH_LOADED) loadModuleScript('patch-scores.js', APP_CONFIG.VERSIONS.SCORES, false);
            if (!window.__BUZ_NET_GUARD_LOADED) loadModuleScript('patch-net-guard.js', netVer, false);
        } else if (document.getElementById('pane-eco') && document.getElementById('mock-buttons-list') && !window.__BUZ_GUIDE_PATCH_LOADED) {
            loadModuleScript('patch-guide.js', APP_CONFIG.VERSIONS.GUIDE, false);
        }
    }, false);
})();
