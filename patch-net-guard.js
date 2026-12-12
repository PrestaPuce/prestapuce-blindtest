/* ============================================================================
 * BOUCLIER RÉSEAU + PHOTO ÉPHÉMÈRE + RÉACTIVITÉ 0 MS + VISUEL TOUR LIVE (TV & REMOTE)
 * Fichier : patch-net-guard.js
 * Versions : Client v1.327 | Console MJ v1.326 | Remote v1.172 | Scores v1.200
 *
 * 1. RÉPERTOIRE PHOTO ÉPHÉMÈRE PAR SALLE (`roomPlayerAvatars/{roomID}/{uid}`) :
 *    - Stocke les selfies Base64 des joueurs hors de `rooms/{roomID}/players`,
 *      et retire aussi le doublon `teamIcon` de `players/{uid}` (poids de `players`
 *      réduit de ~1,8 Mo à ~4 Ko : zéro re-téléchargement photo sur micro-coupure Wi-Fi !).
 *    - Compression optimisée des selfies joueurs (180 px, JPEG 0.68 -> ~8 à 10 Ko),
 *      tout en gardant 300 px / 0.72 pour les photos & logos d'équipes.
 *    - Purge intégrale automatique de `roomPlayerAvatars/{roomID}` dès la Fin de
 *      Partie (Podium) et à la suppression de salle (cache RAM conservé pour le Podium).
 * 2. RÉACTIVITÉ INSTANTANÉE 0 MS (MJ v1.326 + Remote v1.172) :
 *    - Après `+3 (Terminé)` / `+1 (Terminé)`, le joueur RESTE affiché sur la Remote
 *      pour permettre d'ajuster ses bonus tant qu'on n'ouvre pas le tour suivant.
 *    - Au clic sur `🔊 OUVRIR BUZZERS`, `❌ ERREUR`, `+1 (On continue)` ou `🔄 RESET`,
 *      vidage optimiste local immédiat (0 ms) + cache `settings` (0 `.once('value')`).
 *    - Arbitre Web Worker 260 ms en mémoire vive locale (0 `.once('value')` réseau).
 * 3. VISUEL D'ÉTAT DU TOUR & ÉQUIPES EN LICE (Écran Géant v1.200 & Remote v1.172) :
 *    - Terminologie 100 % polyvalente Quiz & Blind Test (zéro terme musical).
 *    - Écran Géant : bandeau supérieur dynamique (`⏸️ EN ATTENTE DU PROCHAIN TOUR` /
 *      `🟢 BUZZERS OUVERTS — X / Y ÉQUIPES EN LICE` / `⛔ PLUS PERSONNE EN LICE (0 RESTANT)`)
 *      + surbrillance verte des équipes/joueurs en lice et rouge/orange des bloqués
 *      pendant un tour actif, avec retour automatique au style normal dès la fin du tour.
 *    - Remote Animateur : affichage « zéro place perdue » dans `#zone-player` quand
 *      les buzzers sont ouverts (pastilles vertes des équipes/joueurs en lice + rouges
 *      des bloqués) et compteur compact sur le bouton `✅ BUZZERS OUVERTS (X/Y)`.
 * ============================================================================ */
(function() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__BUZ_NET_GUARD_LOADED) return;
  window.__BUZ_NET_GUARD_LOADED = true;

  var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);
  var rawSetInterval = window.__buzOrigSetInterval || window.setInterval.bind(window);
  var EPHEMERAL_AVATARS_NODE = 'roomPlayerAvatars';

  function parseVerNum(v) {
    if (!v) return 0;
    var m = String(v).replace(/^v/i, '').trim().match(/^(\d+)\.(\d+)/);
    if (!m) return 0;
    return parseInt(m[1], 10) * 10000 + parseInt(m[2], 10);
  }

  function isSafeFbKey(k) {
    return !!(k && typeof k === 'string' && !/[.#$\[\]\/]/.test(k));
  }

  function isHeavyDataImage(val) {
    return typeof val === 'string' && val.length > 160 && val.indexOf('data:image/') === 0;
  }

  function escapeHtmlSafe(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function naturalCompare(a, b) {
    var sA = String(a || '').trim();
    var sB = String(b || '').trim();
    try {
      return sA.localeCompare(sB, 'fr', { numeric: true, sensitivity: 'base' });
    } catch (e) {
      var lA = sA.toLowerCase(), lB = sB.toLowerCase();
      return lA < lB ? -1 : (lA > lB ? 1 : 0);
    }
  }

  // Calcul universel de l'état « En lice / Bloqués » d'un tour (partagé entre Écran Géant & Remote)
  function computeLiveRoundEligibilitySnapshot(playersMap, teamsMap, blockedPlayersMap, blockedTeamsMap, unblockedUidsMap, settingsObj) {
    var pMap = playersMap || {};
    var tMap = teamsMap || {};
    var blkP = blockedPlayersMap || {};
    var blkT = blockedTeamsMap || {};
    var unblkU = unblockedUidsMap || {};
    var sObj = settingsObj || {};
    var gMode = sObj.gameMode || 'mixed';
    var tLock = (sObj.teamLock === 'team') ? 'team' : 'individual';

    function isPlayerBlk(uid, p) {
      var pName = (p && p.name) ? String(p.name) : '';
      var effT = (gMode !== 'solo_only' && p && p.teamName && p.teamName !== 'Solo') ? String(p.teamName) : 'Solo';
      if (uid && blkP['__uid__' + uid] === true) return true;
      if (pName && blkP[pName] === true) return true;
      if (effT !== 'Solo' && blkT[effT] === true) {
        if (uid && unblkU[uid] === true) return false;
        return true;
      }
      return false;
    }

    var playerStatusByUid = {};
    var teamStatsByKey = {};
    var freeSoloNames = [];
    var blockedSoloNames = [];
    var totalActiveSolos = 0, freeActiveSolos = 0, blockedActiveSolos = 0;
    var totalActiveTeamPlayers = 0, freeActiveTeamPlayers = 0, blockedActiveTeamPlayers = 0;

    Object.keys(pMap).forEach(function(uid) {
      var p = pMap[uid];
      if (!p || !p.name || p.name === 'undefined' || String(p.name).trim() === '') return;
      if (p.banned === true || p.waitlisted === true || p.active === false) return;

      var hasValidTeam = (gMode !== 'solo_only' && p.teamName && p.teamName !== 'Solo' && (!tMap[p.teamName] || (tMap[p.teamName].banned !== true && tMap[p.teamName].active !== false)));
      var effTeam = hasValidTeam ? String(p.teamName) : 'Solo';
      var blk = isPlayerBlk(uid, p);
      playerStatusByUid[uid] = { blocked: blk, teamName: effTeam, name: p.name };

      if (effTeam === 'Solo') {
        totalActiveSolos++;
        if (blk) {
          blockedActiveSolos++;
          blockedSoloNames.push(p.name);
        } else {
          freeActiveSolos++;
          freeSoloNames.push(p.name);
        }
      } else {
        if (!teamStatsByKey[effTeam]) {
          teamStatsByKey[effTeam] = { activeCount: 0, blockedCount: 0, freeCount: 0, isFullyBlocked: false, isPartiallyBlocked: false };
        }
        teamStatsByKey[effTeam].activeCount++;
        totalActiveTeamPlayers++;
        if (blk) {
          teamStatsByKey[effTeam].blockedCount++;
          blockedActiveTeamPlayers++;
        } else {
          teamStatsByKey[effTeam].freeCount++;
          freeActiveTeamPlayers++;
        }
      }
    });

    var freeTeamNames = [];
    var partialTeamItems = [];
    var blockedTeamNames = [];
    var activeTeamKeys = Object.keys(teamStatsByKey).sort(naturalCompare);
    var totalActiveTeams = activeTeamKeys.length;
    var freeTeamsCount = 0;
    var anyTeamBlockOrPartial = false;

    activeTeamKeys.forEach(function(tKey) {
      var st = teamStatsByKey[tKey];
      st.isFullyBlocked = (st.activeCount > 0 && st.blockedCount >= st.activeCount);
      st.isPartiallyBlocked = (!st.isFullyBlocked && st.blockedCount > 0 && st.activeCount > 0);
      if (st.isFullyBlocked) {
        blockedTeamNames.push(tKey);
        anyTeamBlockOrPartial = true;
      } else {
        freeTeamsCount++;
        if (st.isPartiallyBlocked) {
          partialTeamItems.push({ name: tKey, free: st.freeCount, total: st.activeCount });
          anyTeamBlockOrPartial = true;
        } else {
          freeTeamNames.push(tKey);
        }
      }
    });

    freeSoloNames.sort(naturalCompare);
    blockedSoloNames.sort(naturalCompare);

    var anyBlockAtAll = (blockedActiveSolos > 0) || (blockedActiveTeamPlayers > 0) || anyTeamBlockOrPartial;
    var totalContestants = 0;
    var freeContestants = 0;
    var countTextLong = '';
    var countTextCompact = '';

    if (gMode === 'solo_only') {
      totalContestants = totalActiveSolos;
      freeContestants = freeActiveSolos;
      countTextLong = freeActiveSolos + ' / ' + totalActiveSolos + ' JOUEUR' + (totalActiveSolos > 1 ? 'S' : '') + ' EN LICE';
      countTextCompact = freeActiveSolos + '/' + totalActiveSolos;
    } else if (gMode === 'team_only') {
      totalContestants = totalActiveTeams;
      freeContestants = freeTeamsCount;
      if (tLock === 'individual' && freeTeamsCount > 0 && blockedActiveTeamPlayers > 0) {
        countTextLong = freeTeamsCount + ' / ' + totalActiveTeams + ' ÉQ. (' + freeActiveTeamPlayers + '/' + totalActiveTeamPlayers + ' JOUEURS) EN LICE';
      } else {
        countTextLong = freeTeamsCount + ' / ' + totalActiveTeams + ' ÉQUIPE' + (totalActiveTeams > 1 ? 'S' : '') + ' EN LICE';
      }
      countTextCompact = freeTeamsCount + '/' + totalActiveTeams;
    } else {
      totalContestants = totalActiveTeams + totalActiveSolos;
      freeContestants = freeTeamsCount + freeActiveSolos;
      if (totalActiveTeams > 0 && totalActiveSolos === 0) {
        if (tLock === 'individual' && freeTeamsCount > 0 && blockedActiveTeamPlayers > 0) {
          countTextLong = freeTeamsCount + ' / ' + totalActiveTeams + ' ÉQ. (' + freeActiveTeamPlayers + '/' + totalActiveTeamPlayers + ' JOUEURS) EN LICE';
        } else {
          countTextLong = freeTeamsCount + ' / ' + totalActiveTeams + ' ÉQUIPE' + (totalActiveTeams > 1 ? 'S' : '') + ' EN LICE';
        }
        countTextCompact = freeTeamsCount + '/' + totalActiveTeams;
      } else if (totalActiveSolos > 0 && totalActiveTeams === 0) {
        countTextLong = freeActiveSolos + ' / ' + totalActiveSolos + ' JOUEUR' + (totalActiveSolos > 1 ? 'S' : '') + ' EN LICE';
        countTextCompact = freeActiveSolos + '/' + totalActiveSolos;
      } else {
        var parts = [];
        if (totalActiveTeams > 0) parts.push(freeTeamsCount + '/' + totalActiveTeams + ' ÉQ.');
        if (totalActiveSolos > 0) parts.push(freeActiveSolos + '/' + totalActiveSolos + ' SOLO' + (totalActiveSolos > 1 ? 'S' : ''));
        countTextLong = parts.join(' • ') + ' EN LICE';
        countTextCompact = freeContestants + '/' + totalContestants;
      }
    }

    var zeroLeft = (totalContestants > 0 && freeContestants === 0);

    return {
      gameMode: gMode,
      teamLock: tLock,
      totalContestants: totalContestants,
      freeContestants: freeContestants,
      totalActiveTeams: totalActiveTeams,
      freeTeamsCount: freeTeamsCount,
      totalActiveSolos: totalActiveSolos,
      freeActiveSolos: freeActiveSolos,
      anyBlockAtAll: anyBlockAtAll,
      zeroLeft: zeroLeft,
      countTextLong: countTextLong,
      countTextCompact: countTextCompact,
      playerStatusByUid: playerStatusByUid,
      teamStatsByKey: teamStatsByKey,
      freeTeamNames: freeTeamNames,
      partialTeamItems: partialTeamItems,
      blockedTeamNames: blockedTeamNames,
      freeSoloNames: freeSoloNames,
      blockedSoloNames: blockedSoloNames
    };
  }

  // Purge complète du répertoire photo éphémère de la salle + nettoyage d'éventuels anciens avatars Base64 résiduels dans players
  function purgeEphemeralRoomAvatarsInFirebase(targetRoomId, playersMapOpt) {
    if (!targetRoomId || !isSafeFbKey(String(targetRoomId)) || typeof db === 'undefined' || !db) return;
    var rId = String(targetRoomId);
    try {
      db.ref(EPHEMERAL_AVATARS_NODE + '/' + rId).remove().catch(function() {});
    } catch (e) {}

    try {
      if (playersMapOpt && typeof playersMapOpt === 'object') {
        var cleanUpd = {};
        var hasClean = false;
        Object.keys(playersMapOpt).forEach(function(uid) {
          var p = playersMapOpt[uid];
          if (!p || !isSafeFbKey(uid)) return;
          if (isHeavyDataImage(p.avatar)) {
            cleanUpd[uid + '/avatar'] = "";
            hasClean = true;
          }
          if (isHeavyDataImage(p.teamIcon)) {
            cleanUpd[uid + '/teamIcon'] = "";
            hasClean = true;
          }
        });
        if (hasClean) {
          db.ref('rooms/' + rId + '/players').update(cleanUpd).catch(function() {});
        }
      }
    } catch (e) {}
  }

  // ========================================================================
  // VOLET 1 — BOUCLIER JOUEURS, PHOTO ÉPHÉMÈRE & HÉRITAGE D'ÉTAT (Client v1.327)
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

    var lastUploadedEphemeralKey = "";
    var lastUploadedEphemeralData = "";

    var lastLogByKey = {};
    var MIN_PLAYER_LOG_GAP_MS = 4000;

    function enforcePlayerVersionTag() {
      if (typeof APP_CONFIG === 'undefined' || !APP_CONFIG.VERSIONS || !APP_CONFIG.VERSIONS.CLIENT) return;
      var targetRaw = String(APP_CONFIG.VERSIONS.CLIENT).replace(/^v/i, '').trim();
      var targetNum = parseVerNum(targetRaw);
      var vDisp = document.getElementById('version-display');
      var vSpan = document.getElementById('display-client-version');
      if (vDisp && parseVerNum(vDisp.innerText) < targetNum) {
        vDisp.innerText = 'v' + targetRaw;
        document.title = "Presta'Puce - Buzzer Live (v" + targetRaw + ")";
      }
      if (vSpan && parseVerNum(vSpan.innerText) < targetNum) {
        vSpan.innerText = targetRaw;
      }
    }
    enforcePlayerVersionTag();

    // --- 1A. Compression optimisée des selfies joueurs (180 px, JPEG 0.68 -> ~8 Ko) ---
    // Les photos d'équipes (input#team-file-input / #edit-team-file-input) gardent 300 px / 0.72 !
    function compressPlayerSelfieOptimized(file, maxDim, quality, callback) {
      try {
        var reader = new FileReader();
        reader.onload = function(ev) {
          var img = new Image();
          img.onload = function() {
            var w = img.width || maxDim;
            var h = img.height || maxDim;
            if (w >= h && w > maxDim) {
              h = Math.round(h * (maxDim / w));
              w = maxDim;
            } else if (h > w && h > maxDim) {
              w = Math.round(w * (maxDim / h));
              h = maxDim;
            }
            var canvas = document.createElement('canvas');
            canvas.width = Math.max(1, w);
            canvas.height = Math.max(1, h);
            var ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            callback(canvas.toDataURL('image/jpeg', quality));
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      } catch (e) {
        if (typeof window.compressImage === 'function') {
          window.compressImage(file, maxDim, callback);
        }
      }
    }

    if (typeof window.handleFileUpload === 'function') {
      window.handleFileUpload = function(input) {
        if (input && input.files && input.files[0]) {
          compressPlayerSelfieOptimized(input.files[0], 180, 0.68, function(base64) {
            if (typeof window.selectAvatar === 'function') {
              window.selectAvatar(base64);
            }
          });
        }
      };
    }

    if (typeof window.handleCRMFileUpload === 'function') {
      window.handleCRMFileUpload = function(input) {
        if (input && input.files && input.files[0]) {
          compressPlayerSelfieOptimized(input.files[0], 180, 0.68, function(base64) {
            window.googleAvatar = base64;
            var txtEl = document.getElementById('reg-photo-text');
            if (txtEl) txtEl.style.display = 'none';
            var imgEl = document.getElementById('reg-photo-img');
            if (imgEl) {
              imgEl.src = base64;
              imgEl.style.display = 'block';
            }
            var badgeEl = document.getElementById('reg-photo-edit-badge');
            if (badgeEl) badgeEl.style.display = 'block';
            var prevBox = document.getElementById('reg-photo-preview');
            if (prevBox) prevBox.style.border = 'none';
            var statusEl = document.getElementById('reg-photo-status');
            if (statusEl) {
              statusEl.innerText = "✅ Photo prête !";
              statusEl.style.display = 'block';
            }
          });
        }
      };
    }

    // --- 1B. Redirection automatique des selfies joueurs vers `roomPlayerAvatars/{roomID}/{uid}` ---
    function getCachedLocalAvatarForPlayer(rId, uid) {
      try {
        if (rId && uid) {
          var perRoom = localStorage.getItem('buz_ephem_av_' + rId + '_' + uid);
          if (perRoom && perRoom.length > 20) return perRoom;
        }
        var rawSess = localStorage.getItem('presta_player_session');
        if (rawSess) {
          var sObj = JSON.parse(rawSess);
          if (sObj && sObj.avatar && sObj.avatar.length > 20) return sObj.avatar;
        }
        var rawLast = localStorage.getItem('buzz_lastProfile');
        if (rawLast) {
          var lObj = JSON.parse(rawLast);
          if (lObj && lObj.avatar && lObj.avatar.length > 20) return lObj.avatar;
        }
      } catch (e) {}
      return "";
    }

    function persistLocalAvatarOnPhone(rId, uid, avStr) {
      if (!avStr || typeof avStr !== 'string') return;
      try {
        if (rId && uid && isHeavyDataImage(avStr)) {
          localStorage.setItem('buz_ephem_av_' + rId + '_' + uid, avStr);
        }
      } catch (e) {}
    }

    function pushAvatarToEphemeralStore(rId, uid, avStr, forcePush) {
      if (!rId || !uid || !isSafeFbKey(String(rId)) || !isSafeFbKey(String(uid))) return;
      if (typeof db === 'undefined' || !db) return;
      var gs = (typeof gameState !== 'undefined') ? gameState : lastKnownStatus;
      if (gs === 'endGame' || gs === 'closing') return;

      var cacheKey = String(rId) + '/' + String(uid);
      persistLocalAvatarOnPhone(rId, uid, avStr);

      if (isHeavyDataImage(avStr)) {
        if (!forcePush && lastUploadedEphemeralKey === cacheKey && lastUploadedEphemeralData === avStr) {
          return;
        }
        lastUploadedEphemeralKey = cacheKey;
        lastUploadedEphemeralData = avStr;
        db.ref(EPHEMERAL_AVATARS_NODE + '/' + rId + '/' + uid).set(avStr).catch(function() {
          lastUploadedEphemeralKey = "";
        });
      } else if (avStr && typeof avStr === 'string') {
        if (lastUploadedEphemeralKey === cacheKey && lastUploadedEphemeralData) {
          lastUploadedEphemeralData = "";
          db.ref(EPHEMERAL_AVATARS_NODE + '/' + rId + '/' + uid).remove().catch(function() {});
        }
      }
    }

    function installPlayerFirebaseSlimInterceptor() {
      if (typeof firebase === 'undefined' || !firebase.database || !firebase.database.Reference) return;
      var RefProto = firebase.database.Reference.prototype;
      if (!RefProto || RefProto.__buzPlayerSlimHooked) return;
      RefProto.__buzPlayerSlimHooked = true;

      var origSet = RefProto.set;
      var origUpdate = RefProto.update;

      function extractRefRoomPath(refObj) {
        try {
          var fullUrl = String(refObj.toString() || '');
          var idx = fullUrl.indexOf('/rooms/');
          if (idx === -1) return null;
          var sub = decodeURIComponent(fullUrl.slice(idx + '/rooms/'.length)).replace(/\/+$/, '');
          return sub;
        } catch (e) {
          return null;
        }
      }

      function stripPlayerObjectMedia(rId, uid, pObj) {
        if (!pObj || typeof pObj !== 'object') return pObj;
        var clone = Object.assign({}, pObj);
        if (isHeavyDataImage(clone.avatar)) {
          pushAvatarToEphemeralStore(rId, uid, clone.avatar, false);
          clone.avatar = "";
        }
        if (typeof clone.teamIcon === 'string' && clone.teamIcon.length > 40) {
          clone.teamIcon = "";
        }
        return clone;
      }

      RefProto.set = function(val, onComplete) {
        var sub = extractRefRoomPath(this);
        if (sub) {
          var mPlayer = sub.match(/^([^\/]+)\/players\/([^\/]+)$/);
          if (mPlayer && val && typeof val === 'object') {
            val = stripPlayerObjectMedia(mPlayer[1], mPlayer[2], val);
          } else {
            var mField = sub.match(/^([^\/]+)\/players\/([^\/]+)\/(avatar|teamIcon)$/);
            if (mField) {
              if (mField[3] === 'avatar' && isHeavyDataImage(val)) {
                pushAvatarToEphemeralStore(mField[1], mField[2], val, true);
                val = "";
              } else if (mField[3] === 'teamIcon' && typeof val === 'string' && val.length > 40) {
                val = "";
              }
            }
          }
        }
        return origSet.call(this, val, onComplete);
      };

      RefProto.update = function(values, onComplete) {
        var sub = extractRefRoomPath(this);
        if (sub && values && typeof values === 'object') {
          var mRoom = sub.match(/^([^\/]+)$/);
          var mPlayersRoot = sub.match(/^([^\/]+)\/players$/);
          var mSinglePlayer = sub.match(/^([^\/]+)\/players\/([^\/]+)$/);

          if (mSinglePlayer) {
            values = stripPlayerObjectMedia(mSinglePlayer[1], mSinglePlayer[2], values);
          } else if (mRoom) {
            var rId = mRoom[1];
            var nextVals = Object.assign({}, values);
            Object.keys(nextVals).forEach(function(k) {
              var cleanK = k.replace(/^\/+/, '');
              var mp1 = cleanK.match(/^players\/([^\/]+)$/);
              var mp2 = cleanK.match(/^players\/([^\/]+)\/(avatar|teamIcon)$/);
              if (mp1 && nextVals[k] && typeof nextVals[k] === 'object') {
                nextVals[k] = stripPlayerObjectMedia(rId, mp1[1], nextVals[k]);
              } else if (mp2) {
                if (mp2[2] === 'avatar' && isHeavyDataImage(nextVals[k])) {
                  pushAvatarToEphemeralStore(rId, mp2[1], nextVals[k], true);
                  nextVals[k] = "";
                } else if (mp2[2] === 'teamIcon' && typeof nextVals[k] === 'string' && nextVals[k].length > 40) {
                  nextVals[k] = "";
                }
              }
            });
            values = nextVals;
          } else if (mPlayersRoot) {
            var rId2 = mPlayersRoot[1];
            var nextP = Object.assign({}, values);
            Object.keys(nextP).forEach(function(k) {
              var cleanK2 = k.replace(/^\/+/, '');
              var mpA = cleanK2.match(/^([^\/]+)$/);
              var mpB = cleanK2.match(/^([^\/]+)\/(avatar|teamIcon)$/);
              if (mpA && nextP[k] && typeof nextP[k] === 'object') {
                nextP[k] = stripPlayerObjectMedia(rId2, mpA[1], nextP[k]);
              } else if (mpB) {
                if (mpB[2] === 'avatar' && isHeavyDataImage(nextP[k])) {
                  pushAvatarToEphemeralStore(rId2, mpB[1], nextP[k], true);
                  nextP[k] = "";
                } else if (mpB[2] === 'teamIcon' && typeof nextP[k] === 'string' && nextP[k].length > 40) {
                  nextP[k] = "";
                }
              }
            });
            values = nextP;
          }
        }
        return origUpdate.call(this, values, onComplete);
      };
    }
    installPlayerFirebaseSlimInterceptor();

    function ensureLocalPlayerAvatarRestoredAndSynced(forceUpload) {
      try {
        var rId = (typeof roomID !== 'undefined' && roomID) ? String(roomID) : "";
        var uid = (typeof myUserID !== 'undefined' && myUserID) ? String(myUserID) : "";
        if (typeof player === 'undefined' || !player) return;

        if (!player.avatar || player.avatar === "") {
          var cached = getCachedLocalAvatarForPlayer(rId, uid);
          if (cached) {
            player.avatar = cached;
            var recAv = document.getElementById('reconnect-avatar-preview');
            if (recAv && cached.length > 20) {
              recAv.src = cached;
              recAv.style.display = 'block';
            }
            if (typeof window.updateGameHeader === 'function') {
              try { window.updateGameHeader(); } catch (e) {}
            }
          }
        } else if (isHeavyDataImage(player.avatar)) {
          persistLocalAvatarOnPhone(rId, uid, player.avatar);
        }

        if (rId && uid && isHeavyDataImage(player.avatar)) {
          pushAvatarToEphemeralStore(rId, uid, player.avatar, !!forceUpload);
        }
      } catch (e) {}
    }

    if (typeof window.showReconnectScreen === 'function') {
      var prevShowRec = window.showReconnectScreen;
      window.showReconnectScreen = function() {
        ensureLocalPlayerAvatarRestoredAndSynced(false);
        var res = prevShowRec.apply(this, arguments);
        setTimeout(function() { ensureLocalPlayerAvatarRestoredAndSynced(true); }, 120);
        return res;
      };
    }

    if (typeof window.resumeGame === 'function') {
      var prevResumeG = window.resumeGame;
      window.resumeGame = function() {
        ensureLocalPlayerAvatarRestoredAndSynced(true);
        return prevResumeG.apply(this, arguments);
      };
    }

    if (typeof window.launchGame === 'function') {
      var prevLaunchG = window.launchGame;
      window.launchGame = function() {
        ensureLocalPlayerAvatarRestoredAndSynced(true);
        return prevLaunchG.apply(this, arguments);
      };
    }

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

    function computeEffectiveClientBlocked() {
      var uid = (typeof myUserID !== 'undefined' && myUserID) ? String(myUserID) : "";
      var pPseudo = (typeof player !== 'undefined' && player && player.pseudo) ? String(player.pseudo) : "";
      var pTeam = (typeof player !== 'undefined' && player && player.team) ? String(player.team) : "Solo";
      var gMode = (typeof roomSettings !== 'undefined' && roomSettings && roomSettings.gameMode) ? roomSettings.gameMode : clientGameMode;

      if (uid && clientBlockedPlayers['__uid__' + uid] === true) return true;
      if (pPseudo && clientBlockedPlayers[pPseudo] === true) return true;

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

        if (st === 'endGame' || st === 'closing') {
          try {
            if (uid) localStorage.removeItem('buz_ephem_av_' + rId + '_' + uid);
          } catch (e) {}
        }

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
            if (d.avatarCensored === true && d.avatar && d.avatar.length > 5) {
              player.avatar = d.avatar;
            } else if (!player.avatar || player.avatar === "") {
              var restored = getCachedLocalAvatarForPlayer(rId, uid);
              if (restored) player.avatar = restored;
            }
          }
          if (newT !== 'Solo' && typeof player !== 'undefined' && player && (!player.teamIcon || player.teamIcon === "")) {
            rRef.child('teams/' + newT + '/icon').once('value').then(function(icSnap) {
              var ic = icSnap.val();
              if (ic && player.team === newT) {
                player.teamIcon = ic;
                if (typeof window.updateGameHeader === 'function') {
                  try { window.updateGameHeader(); } catch (e) {}
                }
              }
            }).catch(function() {});
          }
          if (newT !== lastSeenPlayerTeam) {
            lastSeenPlayerTeam = newT;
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
              rRef.child('lastBuzzer/teamName').once('value').then(function(lbSnap) {
                if (lbSnap.val() === prevName) {
                  mig['lastBuzzer/teamName'] = nextName;
                  needMig = true;
                }
                if (needMig) rRef.update(mig).catch(function() {});
              }).catch(function() {
                if (needMig) rRef.update(mig).catch(function() {});
              });
            }).catch(function() {});
          }, 350);
        }
        return res;
      };
    }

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
        avatar: "",
        teamName: pTeam,
        teamIcon: "",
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
        if (localBuzzLocked && lockedOpenKey === lockKeySnapshot && (curGs === 'ready' || curGs === 'processing') && !curWin) {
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
        ensureLocalPlayerAvatarRestoredAndSynced(true);
        var res = origStartBuzzer.apply(this, arguments);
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
  // VOLET 2 — CONSOLE MJ : PHOTO ÉPHÉMÈRE + ARBITRE RAM 0 MS + TRI (v1.326)
  // ========================================================================
  function initMjNetGuard() {
    var REAL_INACTIVE_TIMEOUT_MS = 28000;
    var CAPTAIN_GRACE_MS = 12000;
    var ARB_WINDOW_MS = 260;

    var mjSrvOffset = 0;
    var liveStatus = "waiting";
    var liveOpenSeq = 0;
    var liveOpenedAt = 0;
    var lastGeneratedSeq = 0;
    var liveBuzzAttemptsCache = {};

    var mjEphemeralAvatarsCache = {};
    var mjAvatarsRef = null;
    var mjAvatarsAddCb = null;
    var mjAvatarsChgCb = null;
    var mjAvatarsRemCb = null;
    var migratedLegacyAvatarsForUid = {};

    var arbSessionCounter = 0;
    var arbTimer = null;
    var arbCallbacksBySession = {};
    var arbDelayWorker = null;

    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      try {
        var arbWCode = [
          'var timers = {};',
          'self.onmessage = function(e) {',
          '  var d = e.data || {};',
          '  if (d.cmd === "start") {',
          '    if (timers[d.sid]) clearTimeout(timers[d.sid]);',
          '    timers[d.sid] = setTimeout(function() {',
          '      delete timers[d.sid];',
          '      self.postMessage({ sid: d.sid });',
          '    }, d.ms || 260);',
          '  } else if (d.cmd === "cancelAll") {',
          '    Object.keys(timers).forEach(function(k) { clearTimeout(timers[k]); });',
          '    timers = {};',
          '  }',
          '};'
        ].join('\n');
        arbDelayWorker = new Worker(URL.createObjectURL(new Blob([arbWCode], { type: 'application/javascript' })));
        arbDelayWorker.onmessage = function(ev) {
          var sid = ev && ev.data ? ev.data.sid : 0;
          var cb = arbCallbacksBySession[sid];
          delete arbCallbacksBySession[sid];
          if (typeof cb === 'function') cb();
        };
      } catch (e) {
        arbDelayWorker = null;
      }
    }

    function scheduleUnthrottledArb(sessionId, delayMs, fn) {
      if (arbDelayWorker) {
        arbCallbacksBySession[sessionId] = fn;
        arbDelayWorker.postMessage({ cmd: 'start', sid: sessionId, ms: delayMs });
      } else {
        arbTimer = setTimeout(fn, delayMs);
      }
    }

    var realLastSeenMap = {};
    var captainGraceTimers = {};
    var boundRoomId = "";

    var liveBlockedTeams = {};
    var liveUnblockedUids = {};
    var sandboxBlockedTeams = {};
    var sandboxUnblockedUids = {};

    var liveLastBuzzedUid = "";
    var liveLastBuzzedPseudo = "";
    var liveLastBuzzedTeam = "";
    var sandboxLastBuzzedUid = "";
    var sandboxLastBuzzedTeam = "";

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
      arbCallbacksBySession = {};
      if (arbDelayWorker) {
        try { arbDelayWorker.postMessage({ cmd: 'cancelAll' }); } catch (e) {}
      }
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

    function detachMjEphemeralAvatarListeners() {
      if (mjAvatarsRef) {
        try {
          if (mjAvatarsAddCb) mjAvatarsRef.off('child_added', mjAvatarsAddCb);
          if (mjAvatarsChgCb) mjAvatarsRef.off('child_changed', mjAvatarsChgCb);
          if (mjAvatarsRemCb) mjAvatarsRef.off('child_removed', mjAvatarsRemCb);
        } catch (e) {}
      }
      mjAvatarsRef = null;
      mjAvatarsAddCb = mjAvatarsChgCb = mjAvatarsRemCb = null;
    }

    function applyMjCachedAvatarsToMemory(rId, allowAutoMigrate) {
      if (window.isSandboxMode) return;
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var legacyClean = {};
      var hasLegacy = false;

      Object.keys(pMap).forEach(function(uid) {
        var p = pMap[uid];
        if (!p) return;
        if (allowAutoMigrate && rId && isSafeFbKey(rId) && isSafeFbKey(uid)) {
          if (isHeavyDataImage(p.avatar) && !migratedLegacyAvatarsForUid[uid]) {
            migratedLegacyAvatarsForUid[uid] = true;
            mjEphemeralAvatarsCache[uid] = p.avatar;
            if (liveStatus !== 'endGame' && liveStatus !== 'closing' && typeof db !== 'undefined' && db) {
              db.ref(EPHEMERAL_AVATARS_NODE + '/' + rId + '/' + uid).set(p.avatar).catch(function() {});
            }
            legacyClean[uid + '/avatar'] = "";
            hasLegacy = true;
          }
          if (isHeavyDataImage(p.teamIcon)) {
            legacyClean[uid + '/teamIcon'] = "";
            hasLegacy = true;
          }
        }
        if ((!p.avatar || p.avatar === "") && p.avatarCensored !== true && mjEphemeralAvatarsCache[uid]) {
          p.avatar = mjEphemeralAvatarsCache[uid];
        }
      });

      if (hasLegacy && typeof roomRef !== 'undefined' && roomRef) {
        roomRef.child('players').update(legacyClean).catch(function() {});
      }

      if (typeof currentBuzzerId !== 'undefined' && currentBuzzerId && pMap[currentBuzzerId]) {
        var curAv = pMap[currentBuzzerId].avatar;
        var avEl = document.getElementById('p-avatar');
        if (avEl && curAv && curAv.length > 20 && !avEl.querySelector('img')) {
          avEl.innerHTML = '<img src="' + curAv + '" style="width:70px; height:70px; border-radius:50%; object-fit:cover;">';
        }
      }
    }

    function attachMjEphemeralAvatarListeners(rId) {
      detachMjEphemeralAvatarListeners();
      mjEphemeralAvatarsCache = {};
      migratedLegacyAvatarsForUid = {};
      if (!rId || !isSafeFbKey(String(rId)) || typeof db === 'undefined' || !db) return;

      mjAvatarsRef = db.ref(EPHEMERAL_AVATARS_NODE + '/' + rId);
      var onAvatarSnap = function(snap) {
        if (window.isSandboxMode) return;
        var uid = snap.key;
        var val = snap.val();
        if (!uid || !val || typeof val !== 'string') return;
        mjEphemeralAvatarsCache[uid] = val;
        if (typeof allPlayersData !== 'undefined' && allPlayersData && allPlayersData[uid] && allPlayersData[uid].avatarCensored !== true) {
          allPlayersData[uid].avatar = val;
          refreshBothMjLobbiesSafe();
          if (typeof currentBuzzerId !== 'undefined' && currentBuzzerId === uid) {
            var avBox = document.getElementById('p-avatar');
            if (avBox && val.length > 20) {
              avBox.innerHTML = '<img src="' + val + '" style="width:70px; height:70px; border-radius:50%; object-fit:cover;">';
            }
          }
        }
      };

      mjAvatarsAddCb = mjAvatarsRef.on('child_added', onAvatarSnap);
      mjAvatarsChgCb = mjAvatarsRef.on('child_changed', onAvatarSnap);
      mjAvatarsRemCb = mjAvatarsRef.on('child_removed', function(snap) {
        if (window.isSandboxMode) return;
        if (liveStatus === 'endGame' || liveStatus === 'closing') return;
        var uid = snap.key;
        if (uid && mjEphemeralAvatarsCache[uid]) {
          delete mjEphemeralAvatarsCache[uid];
        }
      });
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

    function recordMjLastBuzzer(uid, pseudo, teamName, isSandbox) {
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var resolvedUid = uid || "";
      if (!resolvedUid && pseudo) {
        Object.keys(pMap).forEach(function(k) {
          if (!resolvedUid && pMap[k] && pMap[k].name === pseudo) resolvedUid = k;
        });
      }
      var pObj = (resolvedUid && pMap[resolvedUid]) ? pMap[resolvedUid] : null;
      var resolvedTeam = (pObj && pObj.teamName) ? pObj.teamName : (teamName || "");

      if (isSandbox) {
        if (resolvedUid) sandboxLastBuzzedUid = resolvedUid;
        if (resolvedTeam && resolvedTeam !== 'Solo') sandboxLastBuzzedTeam = resolvedTeam;
      } else {
        if (resolvedUid) liveLastBuzzedUid = resolvedUid;
        if (pseudo) liveLastBuzzedPseudo = pseudo;
        if (resolvedTeam && resolvedTeam !== 'Solo') liveLastBuzzedTeam = resolvedTeam;
      }
    }

    function getEffectiveLastBuzzedUid() {
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;
      if (curGs === 'taken' && typeof currentBuzzerId !== 'undefined' && currentBuzzerId && pMap[currentBuzzerId]) {
        return String(currentBuzzerId);
      }
      if (window.isSandboxMode) {
        return (sandboxLastBuzzedUid && pMap[sandboxLastBuzzedUid]) ? sandboxLastBuzzedUid : "";
      }
      if (liveLastBuzzedUid && pMap[liveLastBuzzedUid]) {
        return liveLastBuzzedUid;
      }
      if (liveLastBuzzedPseudo) {
        var found = "";
        Object.keys(pMap).forEach(function(k) {
          if (!found && pMap[k] && pMap[k].name === liveLastBuzzedPseudo) found = k;
        });
        if (found) {
          liveLastBuzzedUid = found;
          return found;
        }
      }
      return "";
    }

    function getEffectiveLastBuzzedTeam() {
      var gMode = getActiveGameMode();
      if (gMode === 'solo_only') return "";
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var tMap = (typeof globalTeams !== 'undefined' && globalTeams) ? globalTeams : {};
      var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;

      if (curGs === 'taken' && typeof currentBuzzerId !== 'undefined' && currentBuzzerId && pMap[currentBuzzerId]) {
        var curT = pMap[currentBuzzerId].teamName;
        if (curT && curT !== 'Solo' && tMap[curT]) return curT;
      }
      if (window.isSandboxMode) {
        if (sandboxLastBuzzedTeam && tMap[sandboxLastBuzzedTeam]) return sandboxLastBuzzedTeam;
        if (sandboxLastBuzzedUid && pMap[sandboxLastBuzzedUid]) {
          var sbT = pMap[sandboxLastBuzzedUid].teamName;
          if (sbT && sbT !== 'Solo' && tMap[sbT]) return sbT;
        }
        return "";
      }
      if (liveLastBuzzedTeam && tMap[liveLastBuzzedTeam]) {
        return liveLastBuzzedTeam;
      }
      var effUid = getEffectiveLastBuzzedUid();
      if (effUid && pMap[effUid] && pMap[effUid].teamName && pMap[effUid].teamName !== 'Solo' && tMap[pMap[effUid].teamName]) {
        return pMap[effUid].teamName;
      }
      return "";
    }

    function isDescFirstColumn(col) {
      return (col === 'pts' || col === 'score' || col === 'bonus' || col === 'warn' || col === 'captain');
    }

    function getMjSortState(type) {
      try {
        if (type === 'player' && typeof playerSort !== 'undefined') return playerSort;
        if (type === 'team' && typeof teamSort !== 'undefined') return teamSort;
        if (type === 'member' && typeof memberSort !== 'undefined') return memberSort;
      } catch (e) {}
      return { col: 'default', asc: true };
    }

    function resetAllMjSortsToDefault() {
      try { if (typeof playerSort !== 'undefined') { playerSort.col = 'default'; playerSort.asc = true; } } catch (e) {}
      try { if (typeof teamSort !== 'undefined') { teamSort.col = 'default'; teamSort.asc = true; } } catch (e) {}
      try { if (typeof memberSort !== 'undefined') { memberSort.col = 'default'; memberSort.asc = true; } } catch (e) {}
    }

    window.setSort = function(type, col) {
      var sortObj = getMjSortState(type);
      var firstAsc = !isDescFirstColumn(col);

      if (sortObj.col !== col) {
        sortObj.col = col;
        sortObj.asc = firstAsc;
      } else if (sortObj.asc === firstAsc) {
        sortObj.asc = !firstAsc;
      } else {
        sortObj.col = 'default';
        sortObj.asc = true;
      }

      if (type === 'player' && typeof window.renderLobby === 'function') {
        window.renderLobby();
      } else if (type === 'team' && typeof window.renderTeamLobby === 'function') {
        window.renderTeamLobby();
      } else if (typeof window.renderTeamMembers === 'function' && typeof currentOpenTeam !== 'undefined' && currentOpenTeam) {
        window.renderTeamMembers(currentOpenTeam);
      }
    };

    window.getSortArrow = function(type, col) {
      var sortObj = getMjSortState(type);
      if (sortObj.col !== col) return "↕️";
      return sortObj.asc ? "🔼" : "🔽";
    };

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
        '.mj-last-buzz-pill {',
        '  display: inline-flex; align-items: center; gap: 2px;',
        '  background: rgba(250, 204, 21, 0.20); color: #fde047;',
        '  border: 1px solid rgba(250, 204, 21, 0.65); border-radius: 6px;',
        '  font-size: 0.64rem; font-weight: 900; padding: 1px 5px;',
        '  margin-left: 5px; letter-spacing: 0.2px; text-transform: uppercase;',
        '  flex-shrink: 0; white-space: nowrap;',
        '}',
        'body.day-mode .mj-last-buzz-pill {',
        '  background: #fef9c3; color: #854d0e; border-color: #eab308;',
        '}',
        '.score-row.mj-row-last-buzz:not(.mj-row-turn-blocked):not(.buzzer-active-row) {',
        '  border-left: 3px solid #facc15 !important;',
        '  background: rgba(250, 204, 21, 0.08) !important;',
        '}',
        'body.day-mode .score-row.mj-row-last-buzz:not(.mj-row-turn-blocked):not(.buzzer-active-row) {',
        '  background: rgba(254, 249, 195, 0.72) !important;',
        '}',
        '.hub-line.mj-team-last-buzz:not(.mj-team-turn-blocked) {',
        '  border-left: 3px solid #facc15 !important;',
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

    function comparePlayerUidsForMjSort(uidA, uidB, sortObj, effLastUid, curBz, curGs) {
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var a = pMap[uidA] || {};
      var b = pMap[uidB] || {};

      var recA = !!(a.recoveryRequest && a.recoveryRequest !== 'validated');
      var recB = !!(b.recoveryRequest && b.recoveryRequest !== 'validated');
      if (recA !== recB) return recA ? -1 : 1;

      var ptsA = Number(a.pts) || 0;
      var ptsB = Number(b.pts) || 0;

      if (!sortObj || sortObj.col === 'default') {
        if (effLastUid) {
          if (uidA === effLastUid && uidB !== effLastUid) return -1;
          if (uidB === effLastUid && uidA !== effLastUid) return 1;
        }
        if (ptsB !== ptsA) return ptsB - ptsA;
        return naturalCompare(a.name || "Inconnu", b.name || "Inconnu");
      }

      var dir = sortObj.asc ? 1 : -1;
      var diff = 0;

      if (sortObj.col === 'pts') {
        diff = (ptsA - ptsB) * dir;
        if (diff !== 0) return diff;
        return naturalCompare(a.name || "", b.name || "");
      }
      if (sortObj.col === 'name') {
        diff = naturalCompare(a.name || "", b.name || "") * dir;
        if (diff !== 0) return diff;
        return ptsB - ptsA;
      }
      if (sortObj.col === 'team') {
        diff = naturalCompare(a.teamName || "Solo", b.teamName || "Solo") * dir;
        if (diff !== 0) return diff;
        if (ptsB !== ptsA) return ptsB - ptsA;
        return naturalCompare(a.name || "", b.name || "");
      }
      if (sortObj.col === 'warn') {
        var wA = a.hasBeenWarned ? 1 : 0;
        var wB = b.hasBeenWarned ? 1 : 0;
        diff = (wA - wB) * dir;
        if (diff !== 0) return diff;
        if (ptsB !== ptsA) return ptsB - ptsA;
        return naturalCompare(a.name || "", b.name || "");
      }
      if (sortObj.col === 'status') {
        var getPlayerStateRank = function(u, p) {
          if (p.banned) return 4;
          if (p.waitlisted) return 2;
          if (p.active === false) return 3;
          if (u === curBz && curGs === 'taken') return -1;
          if (isPlayerBlockedOnThisTurn(u, p)) return 1;
          return 0;
        };
        diff = (getPlayerStateRank(uidA, a) - getPlayerStateRank(uidB, b)) * dir;
        if (diff !== 0) return diff;
        if (ptsB !== ptsA) return ptsB - ptsA;
        return naturalCompare(a.name || "", b.name || "");
      }

      return naturalCompare(a.name || "", b.name || "");
    }

    function sortPlayerContainerDOM(containerEl, sortObj, effLastUid, curBz, curGs) {
      if (!containerEl) return;
      var rows = containerEl.querySelectorAll('.score-row.grid-player');
      if (!rows || rows.length <= 1) return;

      var items = [];
      Array.prototype.forEach.call(rows, function(row) {
        var menuBtn = row.querySelector('button[onclick*="openPlayerMenu"]');
        var m = menuBtn ? (menuBtn.getAttribute('onclick') || '').match(/openPlayerMenu\([^,]+,\s*'([^']+)'\)/) : null;
        var uid = (m && m[1]) ? m[1] : "";
        items.push({ uid: uid, row: row });
      });

      items.sort(function(x, y) {
        if (!x.uid || !y.uid) return 0;
        return comparePlayerUidsForMjSort(x.uid, y.uid, sortObj, effLastUid, curBz, curGs);
      });

      items.forEach(function(it) {
        containerEl.appendChild(it.row);
      });
    }

    function decorateAndSortLobbyPlayersDOM() {
      injectMjTurnBlockStyles();
      var sl = document.getElementById('score-list');
      var il = document.getElementById('inactive-list');
      var bl = document.getElementById('banned-list');
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var curBz = (typeof currentBuzzerId !== 'undefined') ? currentBuzzerId : null;
      var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;
      var effLastUid = getEffectiveLastBuzzedUid();
      var pSort = getMjSortState('player');

      if (sl) {
        var hdrCols = sl.querySelectorAll('.sort-header.grid-player .sort-col');
        Array.prototype.forEach.call(hdrCols, function(colEl) {
          var baseTitle = (colEl.getAttribute('title') || '').split(' — ')[0];
          colEl.setAttribute('title', baseTitle + ' — 1er clic: trier • 2e clic: inverser • 3e clic: tri auto (Dernier buzz + Points)');
        });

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
          var isPinnedLastBuzz = (pSort.col === 'default' && effLastUid && uid === effLastUid);
          var cells = row.children;

          var oldPill = row.querySelector('.mj-turn-blocked-pill');
          if (oldPill) oldPill.remove();
          var oldLast = row.querySelector('.mj-last-buzz-pill');
          if (oldLast) oldLast.remove();

          if (isPinnedLastBuzz && !isTakingHand) {
            row.classList.add('mj-row-last-buzz');
            if (cells && cells[1]) {
              var lbPill = document.createElement('span');
              lbPill.className = 'mj-last-buzz-pill';
              lbPill.innerText = '⚡';
              lbPill.title = 'Dernier joueur à avoir buzzé (épinglé en tête)';
              var rec0 = cells[1].querySelector('.recovery-actions');
              if (rec0) cells[1].insertBefore(lbPill, rec0);
              else cells[1].appendChild(lbPill);
            }
          } else {
            row.classList.remove('mj-row-last-buzz');
          }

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

        sortPlayerContainerDOM(sl, pSort, effLastUid, curBz, curGs);
      }

      sortPlayerContainerDOM(il, pSort, "", curBz, curGs);
      sortPlayerContainerDOM(bl, pSort, "", curBz, curGs);
    }

    function computeTeamSortRecord(tKey, rowEl, detailsEl, curBz, curGs) {
      var tMap = (typeof globalTeams !== 'undefined' && globalTeams) ? globalTeams : {};
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var tObj = tMap[tKey] || {};

      var totalScore = Number(tObj.bonus) || 0;
      var aC = 0, wC = 0, iC = 0, bC = 0;
      var hasEmergency = false;
      var hasLiveBuzzer = false;

      Object.keys(pMap).forEach(function(uid) {
        var p = pMap[uid];
        if (!p || p.teamName !== tKey) return;
        totalScore += (Number(p.pts) || 0);
        if (p.recoveryRequest && p.recoveryRequest !== 'validated') hasEmergency = true;
        if (p.banned) bC++;
        else if (p.waitlisted) wC++;
        else if (p.active === false) iC++;
        else {
          aC++;
          if (uid === curBz && curGs === 'taken') hasLiveBuzzer = true;
        }
      });

      var isWaitTeam = (tObj.waitlisted === true || (aC === 0 && wC > 0 && !tObj.banned));
      var isSleeping = (!isWaitTeam && tObj.autoSleeping === true && aC === 0 && !tObj.banned);
      var tier = 0;
      if (tObj.banned === true) tier = 3;
      else if (tObj.active === false || isSleeping) tier = 2;
      else if (isWaitTeam) tier = 1;
      else tier = 0;

      var sum = getTeamTurnBlockSummary(tKey);
      var statusRank = 0;
      if (tObj.banned === true) statusRank = 5;
      else if (tObj.active === false || isSleeping) statusRank = 4;
      else if (isWaitTeam) statusRank = 3;
      else if ((aC + iC + bC + wC) === 0) statusRank = 2;
      else if (hasLiveBuzzer) statusRank = -1;
      else if (sum.isFullyBlocked) statusRank = 1;
      else if (sum.isPartiallyBlocked) statusRank = 0.5;
      else statusRank = 0;

      return {
        key: tKey,
        row: rowEl,
        details: detailsEl,
        totalScore: totalScore,
        bonus: Number(tObj.bonus) || 0,
        hasEmergency: hasEmergency,
        hasLiveBuzzer: hasLiveBuzzer,
        tier: tier,
        statusRank: statusRank,
        blockSummary: sum,
        tObj: tObj
      };
    }

    function compareTeamsForMjSort(A, B, sortObj, effLastTeam) {
      if (A.hasEmergency !== B.hasEmergency) return A.hasEmergency ? -1 : 1;

      if (!sortObj || sortObj.col === 'default') {
        if (A.tier !== B.tier) return A.tier - B.tier;
        if (A.tier === 0 && effLastTeam) {
          if (A.key === effLastTeam && B.key !== effLastTeam) return -1;
          if (B.key === effLastTeam && A.key !== effLastTeam) return 1;
        }
        if (B.totalScore !== A.totalScore) return B.totalScore - A.totalScore;
        return naturalCompare(A.key, B.key);
      }

      var dir = sortObj.asc ? 1 : -1;
      var diff = 0;

      if (sortObj.col === 'score') {
        diff = (A.totalScore - B.totalScore) * dir;
        if (diff !== 0) return diff;
        return naturalCompare(A.key, B.key);
      }
      if (sortObj.col === 'bonus') {
        diff = (A.bonus - B.bonus) * dir;
        if (diff !== 0) return diff;
        if (B.totalScore !== A.totalScore) return B.totalScore - A.totalScore;
        return naturalCompare(A.key, B.key);
      }
      if (sortObj.col === 'name') {
        diff = naturalCompare(A.key, B.key) * dir;
        if (diff !== 0) return diff;
        return B.totalScore - A.totalScore;
      }
      if (sortObj.col === 'status') {
        diff = (A.statusRank - B.statusRank) * dir;
        if (diff !== 0) return diff;
        if (B.totalScore !== A.totalScore) return B.totalScore - A.totalScore;
        return naturalCompare(A.key, B.key);
      }

      return naturalCompare(A.key, B.key);
    }

    function decorateAndSortTeamLobbyDOM() {
      injectMjTurnBlockStyles();
      var cont = document.getElementById('mj-team-lobby-list');
      if (!cont) return;

      var hdrCols = cont.querySelectorAll('.sort-header.grid-team .sort-col');
      Array.prototype.forEach.call(hdrCols, function(colEl) {
        var baseTitle = (colEl.getAttribute('title') || '').split(' — ')[0];
        colEl.setAttribute('title', baseTitle + ' — 1er clic: trier • 2e clic: inverser • 3e clic: tri auto (Dernier buzz + Points)');
      });

      var gMode = getActiveGameMode();
      var curBz = (typeof currentBuzzerId !== 'undefined') ? currentBuzzerId : null;
      var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;
      var effLastTeam = getEffectiveLastBuzzedTeam();
      var tSort = getMjSortState('team');

      var rows = cont.querySelectorAll('.hub-line.grid-team');
      var records = [];

      Array.prototype.forEach.call(rows, function(row) {
        var arrow = row.querySelector('.hub-arrow[id^="team-arrow-"]');
        if (!arrow) return;
        var tKey = arrow.id.slice('team-arrow-'.length);
        var nextSib = row.nextElementSibling;
        var detailsEl = (nextSib && nextSib.classList && nextSib.classList.contains('hub-details')) ? nextSib : null;

        var rec = computeTeamSortRecord(tKey, row, detailsEl, curBz, curGs);
        records.push(rec);

        var tObj = rec.tObj;
        if (!tObj || tObj.banned || tObj.active === false || rec.tier !== 0 || gMode === 'solo_only') {
          row.classList.remove('mj-team-last-buzz');
          var oldL = row.querySelector('.mj-last-buzz-pill');
          if (oldL) oldL.remove();
          return;
        }

        var sum = rec.blockSummary;
        var cells = row.children;

        var oldBlk = row.querySelector('.mj-turn-blocked-pill');
        if (oldBlk) oldBlk.remove();
        var oldPart = row.querySelector('.mj-turn-partial-pill');
        if (oldPart) oldPart.remove();
        var oldLast = row.querySelector('.mj-last-buzz-pill');
        if (oldLast) oldLast.remove();
        row.classList.remove('mj-team-turn-blocked', 'mj-team-turn-partial', 'mj-team-last-buzz');

        if (rec.hasLiveBuzzer && !rec.hasEmergency) {
          row.style.border = '2px solid #2ecc71';
          row.style.background = 'rgba(46,204,113,0.1)';
        }

        var isPinnedLastTeam = (tSort.col === 'default' && effLastTeam && tKey === effLastTeam);
        if (isPinnedLastTeam && !rec.hasLiveBuzzer) {
          row.classList.add('mj-team-last-buzz');
          if (cells && cells[2]) {
            var lbTeamPill = document.createElement('span');
            lbTeamPill.className = 'mj-last-buzz-pill';
            lbTeamPill.innerText = (sum.isFullyBlocked || sum.isPartiallyBlocked) ? '⚡' : '⚡ DERNIER BUZZ';
            lbTeamPill.title = 'Dernière équipe à avoir buzzé (épinglée en tête)';
            cells[2].appendChild(lbTeamPill);
          }
        }

        if (sum.isFullyBlocked && !rec.hasLiveBuzzer) {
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

      if (records.length > 1) {
        records.sort(function(A, B) {
          return compareTeamsForMjSort(A, B, tSort, effLastTeam);
        });
        records.forEach(function(rec) {
          cont.appendChild(rec.row);
          if (rec.details) cont.appendChild(rec.details);
        });
      }
    }

    function decorateAndSortAccordionMembersDOM(teamName) {
      injectMjTurnBlockStyles();
      if (!teamName) return;
      var list = document.getElementById('list-member-' + teamName);
      if (!list) return;
      var innerWrap = list.firstElementChild || list;

      var hdrCols = innerWrap.querySelectorAll('.sort-header.grid-member .sort-col');
      Array.prototype.forEach.call(hdrCols, function(colEl) {
        var baseTitle = (colEl.getAttribute('title') || '').split(' — ')[0];
        colEl.setAttribute('title', baseTitle + ' — 1er clic: trier • 2e clic: inverser • 3e clic: tri auto');
      });

      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var curBz = (typeof currentBuzzerId !== 'undefined') ? currentBuzzerId : null;
      var curGs = (typeof currentGameState !== 'undefined') ? currentGameState : liveStatus;
      var effLastUid = getEffectiveLastBuzzedUid();
      var mSort = getMjSortState('member');

      var rows = innerWrap.querySelectorAll('.score-row.grid-member');
      var items = [];

      Array.prototype.forEach.call(rows, function(row) {
        var menuBtn = row.querySelector('button[onclick*="openMemberMenu"]');
        if (!menuBtn) return;
        var m = (menuBtn.getAttribute('onclick') || '').match(/openMemberMenu\([^,]+,\s*'([^']+)'/);
        if (!m || !m[1]) return;
        var uid = m[1];
        var p = pMap[uid];
        if (!p) return;

        items.push({ uid: uid, p: p, row: row });

        if (p.banned || p.active === false || p.waitlisted) return;

        var isBlk = isPlayerBlockedOnThisTurn(uid, p);
        var isTakingHand = (uid === curBz && curGs === 'taken');
        var isPinnedLast = (mSort.col === 'default' && effLastUid && uid === effLastUid);
        var cells = row.children;

        var oldPill = row.querySelector('.mj-turn-blocked-pill');
        if (oldPill) oldPill.remove();
        var oldLast = row.querySelector('.mj-last-buzz-pill');
        if (oldLast) oldLast.remove();

        if (isPinnedLast && !isTakingHand && cells && cells[2]) {
          var lbM = document.createElement('span');
          lbM.className = 'mj-last-buzz-pill';
          lbM.innerText = '⚡';
          lbM.title = 'Dernier joueur à avoir buzzé';
          var rec0 = cells[2].querySelector('.recovery-actions');
          if (rec0) cells[2].insertBefore(lbM, rec0);
          else cells[2].appendChild(lbM);
        }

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

      if (items.length > 1) {
        items.sort(function(x, y) {
          var a = x.p, b = y.p;
          var recA = !!(a.recoveryRequest && a.recoveryRequest !== 'validated');
          var recB = !!(b.recoveryRequest && b.recoveryRequest !== 'validated');
          if (recA !== recB) return recA ? -1 : 1;

          var ptsA = Number(a.pts) || 0;
          var ptsB = Number(b.pts) || 0;

          if (mSort.col === 'default') {
            var inactA = (a.active === false) ? 1 : 0;
            var inactB = (b.active === false) ? 1 : 0;
            if (inactA !== inactB) return inactA - inactB;
            if (inactA === 0 && effLastUid) {
              if (x.uid === effLastUid && y.uid !== effLastUid) return -1;
              if (y.uid === effLastUid && x.uid !== effLastUid) return 1;
            }
            if (ptsB !== ptsA) return ptsB - ptsA;
            if (!!a.isCaptain !== !!b.isCaptain) return a.isCaptain ? -1 : 1;
            return naturalCompare(a.name || "", b.name || "");
          }

          var dir = mSort.asc ? 1 : -1;
          var diff = 0;
          if (mSort.col === 'pts') {
            diff = (ptsA - ptsB) * dir;
            if (diff !== 0) return diff;
            return naturalCompare(a.name || "", b.name || "");
          }
          if (mSort.col === 'name') {
            diff = naturalCompare(a.name || "", b.name || "") * dir;
            if (diff !== 0) return diff;
            return ptsB - ptsA;
          }
          if (mSort.col === 'captain') {
            diff = ((a.isCaptain ? 1 : 0) - (b.isCaptain ? 1 : 0)) * dir;
            if (diff !== 0) return diff;
            if (ptsB !== ptsA) return ptsB - ptsA;
            return naturalCompare(a.name || "", b.name || "");
          }
          if (mSort.col === 'status') {
            var rA = (a.active === false) ? 2 : ((x.uid === curBz && curGs === 'taken') ? -1 : (isPlayerBlockedOnThisTurn(x.uid, a) ? 1 : 0));
            var rB = (b.active === false) ? 2 : ((y.uid === curBz && curGs === 'taken') ? -1 : (isPlayerBlockedOnThisTurn(y.uid, b) ? 1 : 0));
            diff = (rA - rB) * dir;
            if (diff !== 0) return diff;
            return ptsB - ptsA;
          }
          return naturalCompare(a.name || "", b.name || "");
        });

        items.forEach(function(it) {
          innerWrap.appendChild(it.row);
        });
      }
    }

    if (typeof window.renderLobby === 'function') {
      var origMjRenderLobby = window.renderLobby;
      window.renderLobby = function() {
        applyMjCachedAvatarsToMemory(boundRoomId, false);
        var res = origMjRenderLobby.apply(this, arguments);
        decorateAndSortLobbyPlayersDOM();
        refreshTurnRemainingBadge();
        return res;
      };
    }

    if (typeof window.renderTeamLobby === 'function') {
      var origMjRenderTeamLobby = window.renderTeamLobby;
      window.renderTeamLobby = function() {
        applyMjCachedAvatarsToMemory(boundRoomId, false);
        var res = origMjRenderTeamLobby.apply(this, arguments);
        decorateAndSortTeamLobbyDOM();
        if (typeof currentOpenTeam !== 'undefined' && currentOpenTeam) {
          decorateAndSortAccordionMembersDOM(currentOpenTeam);
        }
        refreshTurnRemainingBadge();
        return res;
      };
    }

    if (typeof window.renderTeamMembers === 'function') {
      var origMjRenderTeamMembers = window.renderTeamMembers;
      window.renderTeamMembers = function(teamName) {
        applyMjCachedAvatarsToMemory(boundRoomId, false);
        var res = origMjRenderTeamMembers.apply(this, arguments);
        decorateAndSortAccordionMembersDOM(teamName);
        return res;
      };
    }

    if (typeof window.savePlayerEdit === 'function') {
      var origMjSavePlayerEdit = window.savePlayerEdit;
      window.savePlayerEdit = function() {
        var uid = (typeof editingPlayerUid !== 'undefined') ? editingPlayerUid : null;
        var nextAv = (typeof editingPlayerCurrentAvatar !== 'undefined') ? editingPlayerCurrentAvatar : "";
        if (!window.isSandboxMode && uid && boundRoomId && isSafeFbKey(boundRoomId) && isSafeFbKey(uid) && typeof db !== 'undefined' && db) {
          if (isHeavyDataImage(nextAv)) {
            mjEphemeralAvatarsCache[uid] = nextAv;
            db.ref(EPHEMERAL_AVATARS_NODE + '/' + boundRoomId + '/' + uid).set(nextAv).catch(function() {});
            try { editingPlayerCurrentAvatar = ""; } catch (e) {}
          } else {
            delete mjEphemeralAvatarsCache[uid];
            db.ref(EPHEMERAL_AVATARS_NODE + '/' + boundRoomId + '/' + uid).remove().catch(function() {});
          }
        }
        var res = origMjSavePlayerEdit.apply(this, arguments);
        if (!window.isSandboxMode && uid && mjEphemeralAvatarsCache[uid] && typeof allPlayersData !== 'undefined' && allPlayersData[uid]) {
          allPlayersData[uid].avatar = mjEphemeralAvatarsCache[uid];
        }
        return res;
      };
    }

    if (typeof window.deletePlayerDefinitive === 'function') {
      var origDelPlayerDef = window.deletePlayerDefinitive;
      window.deletePlayerDefinitive = function(u, n) {
        var res = origDelPlayerDef.apply(this, arguments);
        if (!window.isSandboxMode && u && boundRoomId && isSafeFbKey(boundRoomId) && isSafeFbKey(u) && typeof db !== 'undefined' && db) {
          setTimeout(function() {
            if (typeof roomRef !== 'undefined' && roomRef) {
              roomRef.child('players/' + u).once('value').then(function(sn) {
                if (!sn.exists()) {
                  delete mjEphemeralAvatarsCache[u];
                  db.ref(EPHEMERAL_AVATARS_NODE + '/' + boundRoomId + '/' + u).remove().catch(function() {});
                }
              }).catch(function() {});
            }
          }, 1500);
        }
        return res;
      };
    }

    if (typeof window.backupAndDestroyRoom === 'function') {
      var origBackupDestroyNet = window.backupAndDestroyRoom;
      window.backupAndDestroyRoom = function(targetRoomID) {
        if (targetRoomID) {
          purgeEphemeralRoomAvatarsInFirebase(targetRoomID, null);
        }
        return origBackupDestroyNet.apply(this, arguments);
      };
    }

    if (typeof window.activateSandboxPlayerForStep5 === 'function') {
      var origActivateSandboxStep5 = window.activateSandboxPlayerForStep5;
      window.activateSandboxPlayerForStep5 = function(uid) {
        var p = (typeof allPlayersData !== 'undefined' && allPlayersData && uid) ? allPlayersData[uid] : null;
        if (p) {
          recordMjLastBuzzer(uid, p.name, p.teamName, true);
        }
        return origActivateSandboxStep5.apply(this, arguments);
      };
    }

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
          recordMjLastBuzzer(uid, allPlayersData[uid].name, allPlayersData[uid].teamName, true);
        }
        return origSimuClickBuzzer.apply(this, arguments);
      };
    }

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

      if (effTeam && effTeam !== 'Solo' && liveBlockedTeams[effTeam] === true) {
        if (!(uid && liveUnblockedUids[uid] === true)) {
          return { valid: false, stale: false };
        }
      }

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

    function applyMjEndGameReadOnlyUI(rId) {
      cancelPendingArbitration();
      var dash = document.getElementById('screen-dashboard');
      if (dash && !dash.classList.contains('readonly-mode')) {
        dash.classList.add('readonly-mode');
      }
      var roB = document.getElementById('readonly-banner');
      if (roB) roB.style.display = 'block';
      var pBox = document.getElementById('player-box');
      if (pBox) pBox.style.display = 'none';
      if (rId) {
        purgeEphemeralRoomAvatarsInFirebase(rId, (typeof allPlayersData !== 'undefined') ? allPlayersData : null);
        if (typeof db !== 'undefined' && db) {
          try {
            var pubRef = db.ref('activeRooms/' + rId);
            pubRef.remove().catch(function() {});
            pubRef.onDisconnect().cancel().catch(function() {});
          } catch (e) {}
        }
      }
      refreshTurnRemainingBadge();
    }

    function attachHardenedMjRoomListeners(rRef, rId) {
      if (!rRef) return;
      boundRoomId = String(rId || "");
      realLastSeenMap = {};
      liveBlockedTeams = {};
      liveUnblockedUids = {};
      liveBuzzAttemptsCache = {};
      liveLastBuzzedUid = "";
      liveLastBuzzedPseudo = "";
      liveLastBuzzedTeam = "";
      resetAllMjSortsToDefault();
      clearAllCaptainGraceTimers();
      cancelPendingArbitration();
      attachMjEphemeralAvatarListeners(boundRoomId);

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

        if (st === 'ready') {
          try { currentPlayer = null; currentBuzzerId = null; } catch (e) {}
          var pBoxReady = document.getElementById('player-box');
          if (pBoxReady) pBoxReady.style.display = 'none';
        }

        if (st !== 'ready' && st !== 'processing') {
          cancelPendingArbitration();
        }

        if (st === 'endGame') {
          applyMjEndGameReadOnlyUI(boundRoomId);
        }

        refreshTurnRemainingBadge();
      });

      rRef.child('lastBuzzer').on('value', function(snap) {
        if (window.isSandboxMode) return;
        var lb = snap.val();
        if (lb && (lb.id || lb.pseudo)) {
          recordMjLastBuzzer(lb.id || "", lb.pseudo || "", lb.teamName || "", false);
          refreshBothMjLobbiesSafe();
        }
      });

      rRef.child('buzzers').on('value', function(snap) {
        if (window.isSandboxMode) return;
        var b = snap.val();
        if (b && (b.id || b.pseudo)) {
          recordMjLastBuzzer(b.id || "", b.pseudo || "", b.teamName || "", false);
        }
        refreshBothMjLobbiesSafe();
      });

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

      rRef.child('players').on('value', function() {
        syncProtectedLastSeenInMemory();
        applyMjCachedAvatarsToMemory(boundRoomId, true);
      });

      try { rRef.child('buzzAttempts').off('value'); } catch (e) {}

      rRef.child('buzzAttempts').on('value', function(snap) {
        if (window.isSandboxMode) return;
        var dash = document.getElementById('screen-dashboard');
        if (dash && dash.classList.contains('readonly-mode')) return;

        var attempts = snap.val();
        liveBuzzAttemptsCache = attempts || {};
        if (!attempts) return;

        if (liveStatus !== 'ready') {
          if (liveStatus === 'processing') return;
          liveBuzzAttemptsCache = {};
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

        liveStatus = 'processing';

        scheduleUnthrottledArb(mySession, ARB_WINDOW_MS, function() {
          if (mySession !== arbSessionCounter) return;
          if (liveStatus !== 'processing' && liveStatus !== 'ready') {
            try { buzzProcessing = false; } catch (e) {}
            return;
          }

          var finalAttempts = liveBuzzAttemptsCache;
          if (!finalAttempts || Object.keys(finalAttempts).length === 0) {
            try { buzzProcessing = false; } catch (e) {}
            liveStatus = 'ready';
            return;
          }

          var bestWinner = null;
          var bestTs = Infinity;
          var bestReaction = Infinity;

          Object.keys(finalAttempts).forEach(function(k) {
            var att = finalAttempts[k];
            var chk = isAttemptEligibleForCurrentRound(k, att, roundSeq, roundOpenedAt);
            if (!chk.valid) return;

            var reac = (typeof att.reactionMs === 'number' && att.reactionMs >= 0) ? att.reactionMs : Infinity;
            var ts = (typeof att.clientTs === 'number') ? att.clientTs : ((typeof att.timestamp === 'number') ? att.timestamp : Infinity);

            var isFaster = false;
            if (reac !== Infinity && bestReaction !== Infinity) {
              isFaster = (reac < bestReaction) || (reac === bestReaction && ts < bestTs);
            } else {
              isFaster = (ts < bestTs) || (ts === bestTs && reac < bestReaction);
            }

            if (isFaster) {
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
          liveBuzzAttemptsCache = {};

          if (bestWinner) {
            liveStatus = 'taken';
            var reacInfo = (bestWinner.reactionMs !== null) ? (" (" + bestWinner.reactionMs + " ms)") : "";
            if (typeof window.logEvent === 'function') {
              window.logEvent('BUZZ', "⚡ " + bestWinner.pseudo + " a pris la main !" + reacInfo);
            }
            recordMjLastBuzzer(bestWinner.id, bestWinner.pseudo, bestWinner.teamName, false);
            var lbUpdate = {
              id: bestWinner.id,
              pseudo: bestWinner.pseudo,
              teamName: (bestWinner.teamName && bestWinner.teamName !== 'Solo') ? bestWinner.teamName : (liveLastBuzzedTeam || 'Solo'),
              at: firebase.database.ServerValue.TIMESTAMP
            };
            rRef.update({
              'gameState': {
                status: 'taken',
                openSeq: roundSeq
              },
              'buzzers': {
                id: bestWinner.id,
                pseudo: bestWinner.pseudo,
                teamName: bestWinner.teamName,
                openSeq: roundSeq
              },
              'lastBuzzer': lbUpdate,
              'buzzAttempts': null
            }).catch(function() {});
          } else {
            liveStatus = 'ready';
            rRef.child('buzzAttempts').remove().catch(function() {});
          }
        });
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
        sandboxLastBuzzedUid = "";
        sandboxLastBuzzedTeam = "";
        resetAllMjSortsToDefault();
        return origInjectFakeTuto.apply(this, arguments);
      };
    }

    if (typeof window.triggerEndGame === 'function') {
      var origTriggerEndGame = window.triggerEndGame;
      window.triggerEndGame = function() {
        if (window.isSandboxMode) {
          return origTriggerEndGame.apply(this, arguments);
        }
        window.mjConfirm(
          "🏁 Fin de Partie",
          "Clôturer la partie maintenant ?\n\nCela affichera le Podium Final sur l'Écran Géant, archivera cette salle et effacera automatiquement les selfies des joueurs de Firebase (les logos d'équipes sont conservés).",
          function() {
            if (typeof roomRef === 'undefined' || !roomRef) return;
            cancelPendingArbitration();
            liveOpenSeq = 0;
            liveStatus = 'endGame';
            var nowEnd = Date.now();
            if (typeof window.logEvent === 'function') {
              window.logEvent('SYSTEM', "🏁 MJ a déclenché la FIN DE PARTIE (Purge auto des photos joueurs)");
            }
            roomRef.update({
              'isArchived': true,
              'buzzers': null,
              'buzzAttempts': null,
              'blockedPlayers': null,
              'blockedTeams': null,
              'unblockedPlayerUids': null,
              'gameState': {
                status: 'endGame',
                openSeq: 0,
                timestamp: nowEnd
              },
              'screenControl': {
                qrZoomed: false,
                podiumView: 'podium',
                relaunchSeq: nowEnd,
                updatedAt: firebase.database.ServerValue.TIMESTAMP
              }
            }).catch(function() {});

            var curId = (typeof roomID !== 'undefined' && roomID) ? roomID : boundRoomId;
            applyMjEndGameReadOnlyUI(curId);
          },
          "🏁 Afficher le Podium",
          "var(--gold)"
        );
      };
    }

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
        liveStatus = 'ready';
        liveBuzzAttemptsCache = {};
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
          liveStatus = 'ready';
          liveBuzzAttemptsCache = {};
          try { currentPlayer = null; currentBuzzerId = null; } catch (e) {}
          var pBox = document.getElementById('player-box');
          if (pBox) pBox.style.display = 'none';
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
          liveStatus = 'waiting';
          liveBuzzAttemptsCache = {};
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
        liveStatus = 'waiting';
        liveBuzzAttemptsCache = {};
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

        var sVal = (typeof window.roomSettings !== 'undefined' && window.roomSettings) ? window.roomSettings : {};
        var seq = generateNextOpenSeq();
        liveStatus = 'ready';
        liveBuzzAttemptsCache = {};
        try { currentPlayer = null; currentBuzzerId = null; } catch (e) {}
        var pBox = document.getElementById('player-box');
        if (pBox) pBox.style.display = 'none';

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
          liveBlockedTeams[pTeam] = true;
          if (typeof window.logEvent === 'function') {
            window.logEvent('PUNISH', "Erreur : L'équipe entière " + pTeam + " est bloquée pour la suite du tour");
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
            window.logEvent('PUNISH', "Erreur : " + pName + " bloqué(e) en individuel pour la suite du tour");
          }
        }

        roomRef.update(updates);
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

        if (m === 'finish') {
          liveOpenSeq = 0;
          liveStatus = 'waiting';
          liveBuzzAttemptsCache = {};
          liveBlockedTeams = {};
          liveUnblockedUids = {};
          try { currentBlocked = {}; } catch (e) {}
          var pBoxFin = document.getElementById('player-box');
          if (pBoxFin) pBoxFin.style.display = 'none';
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
          var sVal = (typeof window.roomSettings !== 'undefined' && window.roomSettings) ? window.roomSettings : {};
          var seq = generateNextOpenSeq();
          liveStatus = 'ready';
          liveBuzzAttemptsCache = {};
          try { currentPlayer = null; currentBuzzerId = null; } catch (e) {}
          var pBoxPart = document.getElementById('player-box');
          if (pBoxPart) pBoxPart.style.display = 'none';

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
            liveBlockedTeams[pTeam] = true;
            if (typeof window.logEvent === 'function') {
              window.logEvent('SYSTEM', "+" + pts + " (On continue) : L'équipe entière " + pTeam + " est bloquée pour la suite du tour");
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
              window.logEvent('SYSTEM', "+" + pts + " (On continue) : " + pName + " bloqué(e) en individuel pour la suite du tour");
            }
          }

          roomRef.update(updates);
        }

        roomRef.child('players/' + uid + '/pts').transaction(function(curr) {
          return (curr || 0) + pts;
        }, function(err, committed, snap) {
          if (committed && snap && typeof window.logEvent === 'function') {
            window.logEvent('SCORE', "➕ " + pName + " gagne " + pts + " pts (Total: " + snap.val() + ")");
          }
        });

        if (uid.indexOf('u_') !== 0 && typeof db !== 'undefined' && db) {
          setTimeout(function() {
            db.ref('users_crm/' + uid).once('value').then(function(snap) {
              if (snap.exists()) {
                db.ref('users_crm/' + uid + '/stats/totalPoints').transaction(function(curr) {
                  return (curr || 0) + pts;
                });
              }
            }).catch(function() {});
          }, 250);
        }
      };
    }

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

        if (typeof roomRef !== 'undefined' && roomRef && u) {
          var teamHasCap = false;
          if (newTeam !== "Solo") {
            Object.keys(allPlayersData || {}).forEach(function(pId) {
              if (pId !== u && allPlayersData[pId] && allPlayersData[pId].teamName === newTeam && !allPlayersData[pId].banned && allPlayersData[pId].isCaptain) {
                teamHasCap = true;
              }
            });
          }
          var isCapNow = (newTeam !== "Solo" && !teamHasCap);
          if (typeof window.logEvent === 'function') {
            window.logEvent('SYSTEM', "MJ a déplacé " + (pName || "Un joueur") + " vers : " + newTeam + (isCapNow ? " (Couronné)" : ""));
          }
          var moveUpd = {};
          moveUpd['players/' + u + '/teamName'] = newTeam;
          moveUpd['players/' + u + '/teamIcon'] = "";
          moveUpd['players/' + u + '/isCaptain'] = isCapNow;
          moveUpd['players/' + u + '/captainMessage'] = isCapNow ? ("👑 Vous avez été nommé capitaine de l'équipe " + newTeam + " !") : null;

          if (oldTeam !== newTeam && oldTeam !== 'Solo' && liveBlockedTeams[oldTeam] && pName && isSafeFbKey(pName)) {
            if (!(currentBlocked && currentBlocked['__uid__' + u] === true)) {
              moveUpd['blockedPlayers/' + pName] = null;
            }
          }
          if (liveUnblockedUids[u] && isSafeFbKey(u)) {
            moveUpd['unblockedPlayerUids/' + u] = null;
          }
          roomRef.update(moveUpd).catch(function() {});
          return;
        }
        return origTogglePlayerTeam.apply(this, arguments);
      };
    }

    if (typeof window.expelTeamMember === 'function') {
      var origExpelTeamMember = window.expelTeamMember;
      window.expelTeamMember = function(uid, name, avatar, teamName) {
        var slimAv = isHeavyDataImage(avatar) ? "👤" : (avatar || "👤");
        var res = origExpelTeamMember.call(this, uid, name, slimAv, teamName);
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

    if (typeof window.saveTeamFromModal === 'function') {
      var origSaveTeamModalNet = window.saveTeamFromModal;
      window.saveTeamFromModal = function() {
        var oldKey = (typeof editingTeamKey !== 'undefined') ? editingTeamKey : null;
        var inp = document.getElementById('modal-t-name');
        var newKey = inp ? inp.value.trim() : '';
        var wasTeamBlk = !!(oldKey && (window.isSandboxMode ? sandboxBlockedTeams[oldKey] : liveBlockedTeams[oldKey]));
        var wasLastBuzzTeam = !!(oldKey && (window.isSandboxMode ? (sandboxLastBuzzedTeam === oldKey) : (liveLastBuzzedTeam === oldKey)));

        var res = origSaveTeamModalNet.apply(this, arguments);

        if (oldKey && newKey && oldKey !== newKey && isSafeFbKey(newKey)) {
          if (window.isSandboxMode) {
            if (wasTeamBlk) {
              delete sandboxBlockedTeams[oldKey];
              sandboxBlockedTeams[newKey] = true;
            }
            if (wasLastBuzzTeam) {
              sandboxLastBuzzedTeam = newKey;
            }
            refreshBothMjLobbiesSafe();
          } else if (typeof roomRef !== 'undefined' && roomRef) {
            var mig = {};
            var needM = false;
            if (wasTeamBlk) {
              mig['blockedTeams/' + oldKey] = null;
              mig['blockedTeams/' + newKey] = true;
              needM = true;
            }
            if (wasLastBuzzTeam) {
              liveLastBuzzedTeam = newKey;
              mig['lastBuzzer/teamName'] = newKey;
              needM = true;
            }
            if (needM) roomRef.update(mig).catch(function() {});
            setTimeout(function() {
              applyMjCachedAvatarsToMemory(boundRoomId, true);
            }, 350);
          }
        }
        return res;
      };
    }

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

    if (typeof window.forceBuzzer === 'function') {
      var origForceBuzzer = window.forceBuzzer;
      window.forceBuzzer = function(u) {
        if (window.isSandboxMode) {
          if (typeof allPlayersData !== 'undefined' && allPlayersData[u]) {
            recordMjLastBuzzer(u, allPlayersData[u].name, allPlayersData[u].teamName, true);
          }
          return origForceBuzzer.apply(this, arguments);
        }
        if (typeof roomRef === 'undefined' || !roomRef || typeof allPlayersData === 'undefined') return;
        var p = allPlayersData[u];
        if (!p) return;
        cancelPendingArbitration();
        liveStatus = 'taken';
        liveBuzzAttemptsCache = {};
        if (typeof window.logEvent === 'function') {
          window.logEvent('SYSTEM', "MJ a FORCÉ LE BUZZER pour " + p.name);
        }
        recordMjLastBuzzer(u, p.name, p.teamName || "Solo", false);
        var fSeq = liveOpenSeq || nowMjServerMs();
        roomRef.update({
          'gameState': {
            status: 'taken',
            openSeq: fSeq
          },
          'buzzAttempts': null,
          'buzzers': {
            id: u,
            pseudo: p.name,
            teamName: p.teamName || "Solo",
            openSeq: fSeq
          },
          'lastBuzzer': {
            id: u,
            pseudo: p.name,
            teamName: (p.teamName && p.teamName !== 'Solo') ? p.teamName : (liveLastBuzzedTeam || 'Solo'),
            at: firebase.database.ServerValue.TIMESTAMP
          }
        });
      };
    }

    if (typeof window.executeQuitRoom === 'function') {
      var origExecQuitMj = window.executeQuitRoom;
      window.executeQuitRoom = function() {
        cancelPendingArbitration();
        clearAllCaptainGraceTimers();
        detachMjEphemeralAvatarListeners();
        mjEphemeralAvatarsCache = {};
        migratedLegacyAvatarsForUid = {};
        realLastSeenMap = {};
        liveBlockedTeams = {};
        liveUnblockedUids = {};
        liveBuzzAttemptsCache = {};
        liveLastBuzzedUid = "";
        liveLastBuzzedPseudo = "";
        liveLastBuzzedTeam = "";
        resetAllMjSortsToDefault();
        return origExecQuitMj.apply(this, arguments);
      };
    }

    injectMjTurnBlockStyles();
    if (typeof roomRef !== 'undefined' && roomRef && typeof roomID !== 'undefined' && roomID && !boundRoomId) {
      attachHardenedMjRoomListeners(roomRef, roomID);
    }
  }

  // ========================================================================
  // VOLET 3 — REMOTE ANIMATEUR : RÉACTIVITÉ 0 MS + ENCART ÉQUIPES EN LICE (v1.172)
  // ========================================================================
  function initRemoteNetGuard() {
    var remoteSrvOffset = 0;
    var remoteLiveSeq = 0;
    var remoteLastGenSeq = 0;
    var watchedRemoteRoom = "";
    var remoteQrZoomed = false;
    var remoteEndGame = false;
    var remoteLiveStatus = "waiting";
    var remotePodiumView = "podium";
    var podiumArmTimer = null;
    var remoteSettingsCache = { gameMode: 'mixed', teamLock: 'individual' };
    var remoteEphemeralAvatars = {};
    var remoteBlockedPlayers = {};
    var remoteBlockedTeams = {};
    var remoteUnblockedUids = {};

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

    function computeRemoteEligibility() {
      var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
      var tMap = (typeof teamsData !== 'undefined' && teamsData) ? teamsData : {};
      return computeLiveRoundEligibilitySnapshot(
        pMap,
        tMap,
        remoteBlockedPlayers,
        remoteBlockedTeams,
        remoteUnblockedUids,
        remoteSettingsCache
      );
    }

    function syncRemoteOpenButtonCounter(elig) {
      var btn = document.getElementById('btn-open-buzz');
      if (!btn || remoteEndGame) return;
      var st = remoteLiveStatus || ((typeof currentGameState !== 'undefined') ? currentGameState : 'waiting');
      if (st === 'ready' || st === 'taken' || st === 'processing') {
        if (!elig) elig = computeRemoteEligibility();
        var suffix = (elig && elig.totalContestants > 0 && elig.countTextCompact) ? (' (' + elig.countTextCompact + ')') : '';
        if (st === 'processing') {
          btn.innerText = "⏳ ANALYSE...";
          btn.style.background = "#e67e22";
        } else if (elig && elig.zeroLeft && st === 'ready') {
          btn.innerText = "⛔ 0 EN LICE" + suffix;
          btn.style.background = "#b91c1c";
        } else {
          btn.innerText = "✅ BUZZERS OUVERTS" + suffix;
          btn.style.background = "var(--mj-color)";
        }
        btn.classList.add('active');
        btn.disabled = true;
      } else {
        btn.innerText = "🔊 OUVRIR BUZZERS";
        btn.classList.remove('active');
        btn.style.background = "var(--blue)";
        btn.disabled = false;
      }
    }

    // Construit l'encart « Zéro Place Perdue » dans #zone-player lorsque aucun joueur n'est affiché
    function renderRemoteIdleZoneStatus() {
      if (remoteEndGame) return;
      var hasPlayerDisplayed = (typeof currentPlayer !== 'undefined' && currentPlayer && currentPlayer.id);
      if (hasPlayerDisplayed) {
        syncRemoteOpenButtonCounter(null);
        return;
      }
      var zone = document.getElementById('zone-player');
      if (!zone) return;

      var st = remoteLiveStatus || ((typeof currentGameState !== 'undefined') ? currentGameState : 'waiting');
      var elig = computeRemoteEligibility();
      syncRemoteOpenButtonCounter(elig);

      var box = document.getElementById('remote-live-turn-box');
      var waitMsg = zone.querySelector('.waiting-msg');

      if (st !== 'ready' && st !== 'processing') {
        // État fermé (`waiting`) — Option B validée par Cédrik : « ⏸️ EN ATTENTE DU PROCHAIN TOUR »
        if (box) box.remove();
        if (waitMsg) {
          waitMsg.className = 'waiting-msg remote-waiting-pill';
          waitMsg.innerHTML = '⏸️ EN ATTENTE DU PROCHAIN TOUR';
        }
        return;
      }

      if (waitMsg) waitMsg.style.display = 'none';
      if (!box) {
        box = document.createElement('div');
        box.id = 'remote-live-turn-box';
        zone.insertBefore(box, zone.firstChild);
      }

      if (elig.totalContestants === 0) {
        box.className = 'rltb-wrap is-open';
        box.innerHTML = '<div class="rltb-headline is-open">🟢 BUZZERS OUVERTS</div>' +
                        '<div class="rltb-sub">En attente de participants actifs...</div>';
        return;
      }

      if (elig.zeroLeft) {
        var allBlkChips = [];
        elig.blockedTeamNames.forEach(function(n) {
          allBlkChips.push('<span class="rltb-chip is-blk">⛔ ' + escapeHtmlSafe(n) + '</span>');
        });
        elig.blockedSoloNames.forEach(function(n) {
          allBlkChips.push('<span class="rltb-chip is-blk">⛔ ' + escapeHtmlSafe(n) + '</span>');
        });
        box.className = 'rltb-wrap is-zero';
        box.innerHTML =
          '<div class="rltb-headline is-zero">⛔ PLUS PERSONNE EN LICE (0 RESTANT)</div>' +
          '<div class="rltb-sub">Appuie sur 🔄 RESET BUZZERS pour clôturer ce tour</div>' +
          (allBlkChips.length > 0 ? ('<div class="rltb-chips">' + allBlkChips.join('') + '</div>') : '');
        return;
      }

      if (!elig.anyBlockAtAll) {
        box.className = 'rltb-wrap is-open';
        box.innerHTML =
          '<div class="rltb-headline is-open">🟢 BUZZERS OUVERTS</div>' +
          '<div class="rltb-count">' + escapeHtmlSafe(elig.countTextLong) + '</div>';
        return;
      }

      // Il y a eu Erreur ou +1 (On continue) : affiche clairement en VERT qui peut encore buzzer et en ROUGE qui est bloqué !
      var freeChips = [];
      elig.freeTeamNames.forEach(function(n) {
        freeChips.push('<span class="rltb-chip is-free">🟢 ' + escapeHtmlSafe(n) + '</span>');
      });
      elig.partialTeamItems.forEach(function(it) {
        freeChips.push('<span class="rltb-chip is-partial">🟠 ' + escapeHtmlSafe(it.name) + ' (' + it.free + '/' + it.total + ')</span>');
      });
      elig.freeSoloNames.forEach(function(n) {
        freeChips.push('<span class="rltb-chip is-free">🟢 ' + escapeHtmlSafe(n) + '</span>');
      });

      var blkChips = [];
      elig.blockedTeamNames.forEach(function(n) {
        blkChips.push('<span class="rltb-chip is-blk">⛔ ' + escapeHtmlSafe(n) + '</span>');
      });
      elig.blockedSoloNames.forEach(function(n) {
        blkChips.push('<span class="rltb-chip is-blk">⛔ ' + escapeHtmlSafe(n) + '</span>');
      });

      box.className = 'rltb-wrap is-filtered';
      box.innerHTML =
        '<div class="rltb-headline is-open">🟢 EN LICE : ' + escapeHtmlSafe(elig.countTextCompact) + '</div>' +
        '<div class="rltb-chips">' + freeChips.join('') + '</div>' +
        (blkChips.length > 0 ? ('<div class="rltb-chips is-blk-row">' + blkChips.join('') + '</div>') : '');
    }

    function applyOptimisticRemoteClear(targetState) {
      remoteLiveStatus = targetState;
      try {
        currentGameState = targetState;
        currentPlayer = null;
      } catch (e) {}
      if (typeof window.updatePlayerZone === 'function') {
        try { window.updatePlayerZone(null); } catch (e) {}
      }
      renderRemoteIdleZoneStatus();
    }

    function applyOptimisticRemoteFinishWaiting() {
      // Sur `+3 / +1 (Terminé)`, on GARDE le joueur affiché en haut de la Remote (consigne Cédrik pour bonus),
      // mais on réarme immédiatement le bouton `🔊 OUVRIR BUZZERS` en bas !
      remoteLiveStatus = 'waiting';
      remoteBlockedPlayers = {};
      remoteBlockedTeams = {};
      remoteUnblockedUids = {};
      try { currentGameState = 'waiting'; } catch (e) {}
      syncRemoteOpenButtonCounter(null);
    }

    function injectRemoteTopAndFinalStyles() {
      if (document.getElementById('buz-remote-qr-styles')) return;
      var st = document.createElement('style');
      st.id = 'buz-remote-qr-styles';
      st.textContent = [
        '#zone-player { padding-top: 38px !important; box-sizing: border-box !important; }',
        '.btn-remote-qr {',
        '  position: absolute; top: 9px; left: 9px; z-index: 20;',
        '  background: rgba(15, 23, 42, 0.78); color: #38bdf8;',
        '  border: 1px solid #38bdf8; padding: 5px 9px; border-radius: 6px;',
        '  font-size: 0.77rem; font-weight: 800; cursor: pointer;',
        '  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);',
        '  display: flex; align-items: center; gap: 4px;',
        '  transition: all 0.16s ease; user-select: none; white-space: nowrap;',
        '}',
        '.btn-remote-qr:active { transform: scale(0.95); }',
        '.btn-remote-qr.is-zoomed {',
        '  background: linear-gradient(135deg, #facc15, #eab308);',
        '  color: #0f172a; border-color: #fef08a;',
        '  box-shadow: 0 0 14px rgba(250, 204, 21, 0.55), 0 2px 6px rgba(0, 0, 0, 0.45);',
        '}',
        '.btn-remote-endgame {',
        '  position: absolute; top: 9px; left: 50%; transform: translateX(-50%); z-index: 20;',
        '  background: linear-gradient(135deg, rgba(234, 179, 8, 0.22), rgba(161, 98, 7, 0.28));',
        '  color: #fde047; border: 1px solid rgba(250, 204, 21, 0.72);',
        '  padding: 5px 10px; border-radius: 6px; font-size: 0.77rem; font-weight: 800;',
        '  cursor: pointer; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);',
        '  display: flex; align-items: center; gap: 4px;',
        '  transition: all 0.16s ease; user-select: none; white-space: nowrap;',
        '}',
        '.btn-remote-endgame:active { transform: translateX(-50%) scale(0.95); }',
        '.btn-toggle-teams {',
        '  top: 9px !important; right: 9px !important; padding: 5px 9px !important;',
        '  font-size: 0.77rem !important; font-weight: 800 !important; white-space: nowrap;',
        '}',
        '.btn-remote-qr:disabled, .btn-remote-endgame:disabled {',
        '  background: #64748b !important; border-color: #94a3b8 !important;',
        '  color: #cbd5e1 !important; opacity: 0.65 !important;',
        '  box-shadow: none !important; cursor: not-allowed !important;',
        '}',
        'body.day-mode .btn-remote-qr:not(.is-zoomed):not(:disabled) {',
        '  background: #eff6ff; color: #1d4ed8; border-color: #2563eb;',
        '}',
        'body.day-mode .btn-remote-endgame:not(:disabled) {',
        '  background: #fef9c3; color: #854d0e; border-color: #ca8a04;',
        '}',
        /* Encart d'état du tour & équipes en lice dans #zone-player */
        '.remote-waiting-pill {',
        '  font-style: normal !important; font-weight: 800; font-size: 0.86rem !important;',
        '  color: #cbd5e1 !important; background: rgba(15, 23, 42, 0.72);',
        '  border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 999px;',
        '  padding: 7px 14px; letter-spacing: 0.3px;',
        '}',
        'body.day-mode .remote-waiting-pill {',
        '  background: #f1f5f9; color: #334155 !important; border-color: #94a3b8;',
        '}',
        '#remote-live-turn-box {',
        '  width: 100%; max-height: 100%; overflow-y: auto; text-align: center;',
        '  display: flex; flex-direction: column; align-items: center; justify-content: center;',
        '  gap: 5px; padding: 2px 4px; box-sizing: border-box;',
        '}',
        '.rltb-headline {',
        '  font-size: 0.88rem; font-weight: 900; letter-spacing: 0.4px; text-transform: uppercase;',
        '  padding: 3px 11px; border-radius: 999px;',
        '}',
        '.rltb-headline.is-open {',
        '  background: rgba(34, 197, 94, 0.22); color: #4ade80; border: 1px solid rgba(74, 222, 128, 0.65);',
        '}',
        'body.day-mode .rltb-headline.is-open {',
        '  background: #dcfce7; color: #15803d; border-color: #16a34a;',
        '}',
        '.rltb-headline.is-zero {',
        '  background: rgba(239, 68, 68, 0.28); color: #fecaca; border: 1px solid #f87171;',
        '  animation: rltbPulseZero 1.2s infinite ease-in-out;',
        '}',
        'body.day-mode .rltb-headline.is-zero {',
        '  background: #fee2e2; color: #b91c1c; border-color: #ef4444;',
        '}',
        '@keyframes rltbPulseZero {',
        '  0%, 100% { transform: scale(1); }',
        '  50% { transform: scale(1.03); }',
        '}',
        '.rltb-count {',
        '  font-size: 0.92rem; font-weight: 800; color: #f8fafc;',
        '}',
        'body.day-mode .rltb-count { color: #0f172a; }',
        '.rltb-sub {',
        '  font-size: 0.76rem; color: #cbd5e1; font-weight: 600;',
        '}',
        'body.day-mode .rltb-sub { color: #475569; }',
        '.rltb-chips {',
        '  display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; width: 100%;',
        '}',
        '.rltb-chips.is-blk-row { margin-top: 1px; }',
        '.rltb-chip {',
        '  font-size: 0.73rem; font-weight: 800; padding: 2px 8px; border-radius: 999px;',
        '  max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
        '}',
        '.rltb-chip.is-free {',
        '  background: rgba(34, 197, 94, 0.22); color: #86efac; border: 1px solid rgba(74, 222, 128, 0.65);',
        '}',
        'body.day-mode .rltb-chip.is-free {',
        '  background: #dcfce7; color: #166534; border-color: #22c55e;',
        '}',
        '.rltb-chip.is-partial {',
        '  background: rgba(249, 115, 22, 0.22); color: #fdba74; border: 1px solid rgba(251, 146, 60, 0.65);',
        '}',
        'body.day-mode .rltb-chip.is-partial {',
        '  background: #ffedd5; color: #c2410c; border-color: #f97316;',
        '}',
        '.rltb-chip.is-blk {',
        '  background: rgba(239, 68, 68, 0.16); color: #fca5a5; border: 1px solid rgba(248, 113, 113, 0.45);',
        '  opacity: 0.85;',
        '}',
        'body.day-mode .rltb-chip.is-blk {',
        '  background: #fee2e2; color: #991b1b; border-color: #fca5a5;',
        '}',
        /* Modale Podium & Régie Finale */
        '#remote-podium-safety-modal {',
        '  display: none; position: fixed; inset: 0; z-index: 10050;',
        '  background: rgba(2, 6, 23, 0.86); backdrop-filter: blur(8px);',
        '  align-items: center; justify-content: center; padding: 18px; box-sizing: border-box;',
        '}',
        '#remote-podium-safety-modal.open { display: flex; }',
        '.rpsm-card {',
        '  width: 100%; max-width: 350px; background: rgba(15, 23, 42, 0.98);',
        '  border: 2px solid #facc15; border-radius: 18px; padding: 20px 18px;',
        '  text-align: center; box-shadow: 0 18px 45px rgba(0, 0, 0, 0.75); color: #f8fafc;',
        '}',
        'body.day-mode .rpsm-card { background: #ffffff; color: #0f172a; border-color: #ca8a04; }',
        '.rpsm-title { margin: 0 0 8px 0; font-size: 1.15rem; font-weight: 900; color: #facc15; }',
        'body.day-mode .rpsm-title { color: #b45309; }',
        '.rpsm-desc { margin: 0 0 16px 0; font-size: 0.88rem; line-height: 1.4; color: #cbd5e1; }',
        'body.day-mode .rpsm-desc { color: #334155; }',
        '.rpsm-actions { display: flex; gap: 10px; }',
        '.rpsm-btn {',
        '  flex: 1; padding: 13px 10px; border-radius: 12px; font-size: 0.9rem;',
        '  font-weight: 900; cursor: pointer; border: none; transition: all 0.15s ease;',
        '}',
        '.rpsm-btn-cancel {',
        '  background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #ffffff;',
        '  border: 1px solid #60a5fa; box-shadow: 0 4px 0 #1e3a8a;',
        '}',
        '.rpsm-btn-cancel:active { transform: translateY(2px); box-shadow: 0 2px 0 #1e3a8a; }',
        '.rpsm-btn-confirm {',
        '  background: linear-gradient(135deg, #facc15, #eab308); color: #0f172a;',
        '  border: 1px solid #fef08a; box-shadow: 0 4px 0 #a16207, 0 0 16px rgba(250,204,21,0.35);',
        '}',
        '.rpsm-btn-confirm:active:not(:disabled) { transform: translateY(2px); box-shadow: 0 2px 0 #a16207; }',
        '.rpsm-btn-confirm:disabled {',
        '  background: #64748b !important; border-color: #94a3b8 !important;',
        '  color: #cbd5e1 !important; box-shadow: none !important; cursor: not-allowed !important;',
        '  opacity: 0.72 !important; transform: none !important;',
        '}',
        '#remote-final-regie-card {',
        '  background: linear-gradient(180deg, rgba(30, 41, 59, 0.95), rgba(15, 23, 42, 0.98));',
        '  border: 2px solid rgba(250, 204, 21, 0.7); border-radius: 14px;',
        '  padding: 10px 10px 11px 10px; margin-bottom: 12px; flex-shrink: 0;',
        '  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);',
        '}',
        'body.day-mode #remote-final-regie-card {',
        '  background: #f8fafc; border-color: #ca8a04;',
        '}',
        '.rfrc-head {',
        '  display: flex; align-items: center; justify-content: space-between;',
        '  margin-bottom: 8px; gap: 6px;',
        '}',
        '.rfrc-title { font-size: 0.76rem; font-weight: 900; color: #facc15; letter-spacing: 0.4px; text-transform: uppercase; }',
        'body.day-mode .rfrc-title { color: #b45309; }',
        '.rfrc-live-pill {',
        '  font-size: 0.7rem; font-weight: 800; padding: 2px 8px; border-radius: 10px;',
        '  background: rgba(250, 204, 21, 0.18); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.5);',
        '}',
        '.rfrc-live-pill.is-scores {',
        '  background: rgba(59, 130, 246, 0.22); color: #93c5fd; border-color: rgba(96, 165, 250, 0.6);',
        '}',
        'body.day-mode .rfrc-live-pill { background: #fef9c3; color: #854d0e; border-color: #eab308; }',
        'body.day-mode .rfrc-live-pill.is-scores { background: #dbeafe; color: #1e40af; border-color: #3b82f6; }',
        '.rfrc-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 7px; }',
        '.rfrc-btn {',
        '  padding: 10px 6px; border-radius: 10px; font-size: 0.8rem; font-weight: 900;',
        '  cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center;',
        '  gap: 3px; border: 1px solid rgba(255,255,255,0.18); color: #ffffff;',
        '  transition: transform 0.1s ease, box-shadow 0.15s ease, filter 0.15s ease;',
        '}',
        '.rfrc-btn:active { transform: translateY(2px); }',
        '.rfrc-btn-podium { background: linear-gradient(135deg, #ca8a04, #a16207); box-shadow: 0 3px 0 #713f12; }',
        '.rfrc-btn-podium.is-active {',
        '  background: linear-gradient(135deg, #facc15, #eab308); color: #0f172a; border-color: #fef08a;',
        '  box-shadow: 0 3px 0 #a16207, 0 0 14px rgba(250, 204, 21, 0.55);',
        '}',
        '.rfrc-btn-scores { background: linear-gradient(135deg, #1d4ed8, #1e3a8a); box-shadow: 0 3px 0 #172554; }',
        '.rfrc-btn-scores.is-active {',
        '  background: linear-gradient(135deg, #3b82f6, #2563eb); color: #ffffff; border-color: #93c5fd;',
        '  box-shadow: 0 3px 0 #1e3a8a, 0 0 14px rgba(59, 130, 246, 0.55);',
        '}',
        '.rfrc-btn-relaunch { background: linear-gradient(135deg, #16a34a, #15803d); border-color: #4ade80; box-shadow: 0 3px 0 #14532d; }'
      ].join('\n');
      document.head.appendChild(st);
    }

    function ensureRemotePodiumSafetyModal() {
      injectRemoteTopAndFinalStyles();
      var modal = document.getElementById('remote-podium-safety-modal');
      if (modal) return modal;

      modal = document.createElement('div');
      modal.id = 'remote-podium-safety-modal';
      modal.innerHTML = [
        '<div class="rpsm-card">',
        '  <h3 class="rpsm-title">🏁 FIN DE PARTIE & PODIUM</h3>',
        '  <p class="rpsm-desc">Clôturer la partie maintenant, projeter le <b>Podium Final</b> et purger automatiquement les selfies joueurs de Firebase ?</p>',
        '  <div class="rpsm-actions">',
        '    <button type="button" id="rpsm-cancel-btn" class="rpsm-btn rpsm-btn-cancel" title="Annuler">Annuler</button>',
        '    <button type="button" id="rpsm-confirm-btn" class="rpsm-btn rpsm-btn-confirm" disabled title="Lancer le Podium">⏳ 1s...</button>',
        '  </div>',
        '</div>'
      ].join('');
      document.body.appendChild(modal);

      document.getElementById('rpsm-cancel-btn').onclick = function(ev) {
        if (ev) ev.stopPropagation();
        closeRemotePodiumSafetyModal();
      };
      modal.addEventListener('click', function(ev) {
        if (ev.target === modal) closeRemotePodiumSafetyModal();
      });
      document.getElementById('rpsm-confirm-btn').onclick = function(ev) {
        if (ev) ev.stopPropagation();
        if (this.disabled) return;
        closeRemotePodiumSafetyModal();
        executeAtomicRemoteEndGame();
      };
      return modal;
    }

    function closeRemotePodiumSafetyModal() {
      if (podiumArmTimer) {
        clearTimeout(podiumArmTimer);
        podiumArmTimer = null;
      }
      var modal = document.getElementById('remote-podium-safety-modal');
      if (modal) modal.classList.remove('open');
    }

    window.openRemoteEndGameModal = function() {
      if (remoteEndGame) return;
      var modal = ensureRemotePodiumSafetyModal();
      var confirmBtn = document.getElementById('rpsm-confirm-btn');
      if (podiumArmTimer) clearTimeout(podiumArmTimer);

      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.innerText = '⏳ Patientez 1s...';
      }
      modal.classList.add('open');

      podiumArmTimer = setTimeout(function() {
        podiumArmTimer = null;
        var btnNow = document.getElementById('rpsm-confirm-btn');
        if (btnNow && modal.classList.contains('open')) {
          btnNow.disabled = false;
          btnNow.innerText = '🏆 LANCER PODIUM';
        }
      }, 1000);
    };

    function executeAtomicRemoteEndGame() {
      if (typeof roomRef === 'undefined' || !roomRef) return;
      attachRemoteStateSeqWatcher();
      remoteLiveSeq = 0;
      remoteEndGame = true;
      remoteLiveStatus = 'endGame';
      remotePodiumView = 'podium';
      var nowTs = Date.now();

      if (typeof window.logEvent === 'function') {
        window.logEvent('SYSTEM', "🏁 FIN DE PARTIE lancée depuis la Remote Animateur (Purge auto des photos joueurs)");
      }

      roomRef.update({
        'isArchived': true,
        'buzzers': null,
        'buzzAttempts': null,
        'blockedPlayers': null,
        'blockedTeams': null,
        'unblockedPlayerUids': null,
        'gameState': {
          status: 'endGame',
          openSeq: 0,
          timestamp: nowTs
        },
        'screenControl': {
          qrZoomed: false,
          podiumView: 'podium',
          relaunchSeq: nowTs,
          updatedAt: firebase.database.ServerValue.TIMESTAMP
        }
      }).catch(function() {});

      if (typeof roomID !== 'undefined' && roomID) {
        purgeEphemeralRoomAvatarsInFirebase(roomID, (typeof allPlayersData !== 'undefined') ? allPlayersData : null);
        if (typeof db !== 'undefined' && db) {
          try {
            var pubRef = db.ref('activeRooms/' + roomID);
            pubRef.remove().catch(function() {});
            pubRef.onDisconnect().cancel().catch(function() {});
          } catch (e) {}
        }
      }

      ensureRemoteFinalRegiePanel();
      refreshRemoteFinalRegieUI();
    }

    function ensureRemoteFinalRegiePanel() {
      injectRemoteTopAndFinalStyles();
      var lbZone = document.getElementById('zone-leaderboard');
      if (!lbZone) return;

      var oldBtn = lbZone.querySelector('button[onclick*="relaunchPodium"]');
      if (oldBtn) {
        oldBtn.style.display = 'none';
      }

      if (document.getElementById('remote-final-regie-card')) return;

      var card = document.createElement('div');
      card.id = 'remote-final-regie-card';
      card.innerHTML = [
        '<div class="rfrc-head">',
        '  <span class="rfrc-title">📺 ÉCRAN GÉANT (FIN DE PARTIE)</span>',
        '  <span id="rfrc-live-badge" class="rfrc-live-pill">🏆 Podium affiché</span>',
        '</div>',
        '<div class="rfrc-grid">',
        '  <button type="button" id="rfrc-btn-podium" class="rfrc-btn rfrc-btn-podium is-active" title="Afficher le Podium Top 3 sur l\'Écran Géant">',
        '    <span style="font-size:1.15rem;">🏆</span><span>PODIUM</span>',
        '  </button>',
        '  <button type="button" id="rfrc-btn-scores" class="rfrc-btn rfrc-btn-scores" title="Basculer l\'Écran Géant sur le tableau complet des scores">',
        '    <span style="font-size:1.15rem;">📋</span><span>SCORES</span>',
        '  </button>',
        '  <button type="button" id="rfrc-btn-relaunch" class="rfrc-btn rfrc-btn-relaunch" title="Relancer l\'animation des trophées et les confettis">',
        '    <span style="font-size:1.15rem;">🎉</span><span id="rfrc-relaunch-lbl">RELANCER</span>',
        '  </button>',
        '</div>'
      ].join('');
      lbZone.insertBefore(card, lbZone.firstChild);

      document.getElementById('rfrc-btn-podium').onclick = function() {
        window.setRemoteFinalScreenView('podium');
      };
      document.getElementById('rfrc-btn-scores').onclick = function() {
        window.setRemoteFinalScreenView('leaderboard');
      };
      document.getElementById('rfrc-btn-relaunch').onclick = function() {
        window.relaunchPodium();
      };
    }

    function refreshRemoteFinalRegieUI() {
      ensureRemoteFinalRegiePanel();
      var badge = document.getElementById('rfrc-live-badge');
      var bPod = document.getElementById('rfrc-btn-podium');
      var bScr = document.getElementById('rfrc-btn-scores');
      var isScores = (remotePodiumView === 'leaderboard');

      if (badge) {
        badge.className = isScores ? 'rfrc-live-pill is-scores' : 'rfrc-live-pill';
        badge.innerText = isScores ? '📋 Scores affichés' : '🏆 Podium affiché';
      }
      if (bPod) bPod.classList.toggle('is-active', !isScores);
      if (bScr) bScr.classList.toggle('is-active', isScores);
    }

    window.setRemoteFinalScreenView = function(viewMode) {
      if (typeof roomRef === 'undefined' || !roomRef) return;
      var target = (viewMode === 'leaderboard') ? 'leaderboard' : 'podium';
      remotePodiumView = target;
      refreshRemoteFinalRegieUI();

      roomRef.child('screenControl').update({
        podiumView: target,
        qrZoomed: false,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      }).catch(function() {});

      if (typeof window.logEvent === 'function') {
        window.logEvent('SYSTEM', target === 'podium' ? "Affichage Podium Écran Géant" : "Affichage Tableau des Scores Écran Géant");
      }
    };

    function refreshRemoteTopButtonsUI() {
      injectRemoteTopAndFinalStyles();
      var zone = document.getElementById('zone-player');
      if (!zone) return;

      var btnQr = document.getElementById('btn-remote-qr-zoom');
      if (!btnQr) {
        btnQr = document.createElement('button');
        btnQr.type = 'button';
        btnQr.id = 'btn-remote-qr-zoom';
        btnQr.className = 'btn-remote-qr';
        btnQr.onclick = function(ev) {
          if (ev) ev.stopPropagation();
          window.toggleRemoteQrZoom();
        };
        zone.appendChild(btnQr);
      }

      var btnEnd = document.getElementById('btn-remote-endgame-trigger');
      if (!btnEnd) {
        btnEnd = document.createElement('button');
        btnEnd.type = 'button';
        btnEnd.id = 'btn-remote-endgame-trigger';
        btnEnd.className = 'btn-remote-endgame';
        btnEnd.innerHTML = '🏁 Podium';
        btnEnd.title = "Clôturer la partie et lancer le Podium Final (sécurité 1s)";
        btnEnd.onclick = function(ev) {
          if (ev) ev.stopPropagation();
          window.openRemoteEndGameModal();
        };
        zone.appendChild(btnEnd);
      }

      if (remoteEndGame) {
        btnQr.disabled = true;
        btnQr.classList.remove('is-zoomed');
        btnQr.innerHTML = '🔍 QR Écran';
        btnEnd.disabled = true;
        return;
      }

      btnEnd.disabled = false;
      btnQr.disabled = false;
      if (remoteQrZoomed) {
        btnQr.classList.add('is-zoomed');
        btnQr.innerHTML = '🔍 Réduire QR';
        btnQr.title = "Réduire le QR Code géant sur l'Écran 2";
      } else {
        btnQr.classList.remove('is-zoomed');
        btnQr.innerHTML = '🔍 QR Écran';
        btnQr.title = "Agrandir le QR Code en plein centre sur l'Écran 2";
      }
    }

    window.toggleRemoteQrZoom = function() {
      if (typeof roomRef === 'undefined' || !roomRef) return;
      if (remoteEndGame) return;
      attachRemoteStateSeqWatcher();
      var nextZ = !remoteQrZoomed;
      remoteQrZoomed = nextZ;
      refreshRemoteTopButtonsUI();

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
      remoteEphemeralAvatars = {};
      remoteBlockedPlayers = {};
      remoteBlockedTeams = {};
      remoteUnblockedUids = {};

      roomRef.child('settings').on('value', function(snap) {
        remoteSettingsCache = snap.val() || { gameMode: 'mixed', teamLock: 'individual' };
        renderRemoteIdleZoneStatus();
      });

      roomRef.child('blockedPlayers').on('value', function(snap) {
        remoteBlockedPlayers = snap.val() || {};
        renderRemoteIdleZoneStatus();
      });

      roomRef.child('blockedTeams').on('value', function(snap) {
        remoteBlockedTeams = snap.val() || {};
        renderRemoteIdleZoneStatus();
      });

      roomRef.child('unblockedPlayerUids').on('value', function(snap) {
        remoteUnblockedUids = snap.val() || {};
        renderRemoteIdleZoneStatus();
      });

      if (typeof db !== 'undefined' && db && isSafeFbKey(watchedRemoteRoom)) {
        var rAvRef = db.ref(EPHEMERAL_AVATARS_NODE + '/' + watchedRemoteRoom);
        var onRemAv = function(snap) {
          var uid = snap.key;
          var val = snap.val();
          if (!uid || !val || typeof val !== 'string') return;
          remoteEphemeralAvatars[uid] = val;
          if (typeof allPlayersData !== 'undefined' && allPlayersData && allPlayersData[uid] && allPlayersData[uid].avatarCensored !== true) {
            allPlayersData[uid].avatar = val;
          }
          if (typeof currentPlayer !== 'undefined' && currentPlayer && currentPlayer.id === uid && typeof window.updatePlayerZone === 'function') {
            window.updatePlayerZone(currentPlayer);
          }
        };
        rAvRef.on('child_added', onRemAv);
        rAvRef.on('child_changed', onRemAv);
        rAvRef.on('child_removed', function(snap) {
          if (remoteEndGame) return;
          if (snap.key && remoteEphemeralAvatars[snap.key]) delete remoteEphemeralAvatars[snap.key];
        });
      }

      roomRef.child('gameState').on('value', function(snap) {
        var val = snap.val();
        var st = (val && val.status) ? val.status : 'waiting';
        remoteLiveStatus = st;
        remoteEndGame = (st === 'endGame');
        if (remoteEndGame) {
          closeRemotePodiumSafetyModal();
          ensureRemoteFinalRegiePanel();
          refreshRemoteFinalRegieUI();
        } else if (st === 'ready') {
          try {
            if (typeof currentPlayer !== 'undefined' && currentPlayer) {
              currentPlayer = null;
              if (typeof window.updatePlayerZone === 'function') window.updatePlayerZone(null);
            }
          } catch (e) {}
        }
        if (val && typeof val.openSeq === 'number' && val.openSeq > 0) {
          remoteLiveSeq = val.openSeq;
          if (val.openSeq > remoteLastGenSeq) remoteLastGenSeq = val.openSeq;
        } else if (!val || (st !== 'ready' && st !== 'processing' && st !== 'taken')) {
          remoteLiveSeq = 0;
        }
        refreshRemoteTopButtonsUI();
        renderRemoteIdleZoneStatus();
      });

      roomRef.child('screenControl').on('value', function(snap) {
        var sc = snap.val() || {};
        remoteQrZoomed = (sc.qrZoomed === true);
        if (sc.podiumView === 'leaderboard' || sc.podiumView === 'podium') {
          remotePodiumView = sc.podiumView;
        }
        refreshRemoteTopButtonsUI();
        if (remoteEndGame) {
          refreshRemoteFinalRegieUI();
        }
      });

      roomRef.child('players').on('value', function() {
        if (typeof allPlayersData !== 'undefined' && allPlayersData) {
          Object.keys(allPlayersData).forEach(function(uid) {
            var p = allPlayersData[uid];
            if (p && (!p.avatar || p.avatar === "") && p.avatarCensored !== true && remoteEphemeralAvatars[uid]) {
              p.avatar = remoteEphemeralAvatars[uid];
            }
          });
        }
        renderRemoteIdleZoneStatus();
        if (remoteEndGame && typeof window.renderLeaderboard === 'function') {
          try { window.renderLeaderboard(); } catch (e) {}
        }
      });

      roomRef.child('teams').on('value', function() {
        renderRemoteIdleZoneStatus();
        if (remoteEndGame && typeof window.renderLeaderboard === 'function') {
          try { window.renderLeaderboard(); } catch (e) {}
        }
      });
    }

    if (typeof window.launchRemote === 'function') {
      var origLaunchRemote = window.launchRemote;
      window.launchRemote = function() {
        var res = origLaunchRemote.apply(this, arguments);
        attachRemoteStateSeqWatcher();
        enforceRemoteVersionDisplay();
        ensureRemoteFinalRegiePanel();
        refreshRemoteTopButtonsUI();
        renderRemoteIdleZoneStatus();
        return res;
      };
    }

    if (typeof window.updatePlayerZone === 'function') {
      var origUpdatePlayerZone = window.updatePlayerZone;
      window.updatePlayerZone = function(b) {
        if (b && b.id) {
          var p = (typeof allPlayersData !== 'undefined' && allPlayersData && allPlayersData[b.id]) ? allPlayersData[b.id] : null;
          var resolvedAv = (p && p.avatar && p.avatar.length > 0)
            ? p.avatar
            : ((p && p.avatarCensored === true) ? "👤" : (remoteEphemeralAvatars[b.id] || b.avatar || "👤"));
          if (p && (!p.avatar || p.avatar === "") && remoteEphemeralAvatars[b.id] && p.avatarCensored !== true) {
            p.avatar = remoteEphemeralAvatars[b.id];
          }
          b = {
            id: b.id,
            pseudo: (p && p.name) ? p.name : (b.pseudo || "Joueur"),
            avatar: resolvedAv,
            teamName: (p && p.teamName) ? p.teamName : (b.teamName || "Solo")
          };
        }
        var res = origUpdatePlayerZone.call(this, b);
        refreshRemoteTopButtonsUI();
        if (!b || !b.id) {
          renderRemoteIdleZoneStatus();
        } else {
          syncRemoteOpenButtonCounter(null);
        }
        return res;
      };
    }

    window.relaunchPodium = function() {
      if (typeof roomRef === 'undefined' || !roomRef) return;
      var nowSeq = Date.now();
      remotePodiumView = 'podium';
      refreshRemoteFinalRegieUI();

      roomRef.child('screenControl').update({
        podiumView: 'podium',
        qrZoomed: false,
        relaunchSeq: nowSeq,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      }).catch(function() {});

      if (typeof window.logEvent === 'function') {
        window.logEvent('SYSTEM', "Relance animation Podium & Confettis");
      }

      var lbl = document.getElementById('rfrc-relaunch-lbl');
      if (lbl) {
        lbl.innerText = 'ENVOYÉ !';
        setTimeout(function() { lbl.innerText = 'RELANCER'; }, 1200);
      }
    };

    window.openBuzzers = function() {
      if (typeof roomRef === 'undefined' || !roomRef) return;
      attachRemoteStateSeqWatcher();
      var seq = nextRemoteOpenSeq();
      remoteBlockedPlayers = {};
      remoteBlockedTeams = {};
      remoteUnblockedUids = {};
      applyOptimisticRemoteClear('ready');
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
      if (typeof window.logEvent === 'function') {
        window.logEvent('SYSTEM', "Ouverture des buzzers");
      }
    };

    window.reopenBuzzersKeepBlocked = function() {
      if (typeof roomRef === 'undefined' || !roomRef) return;
      attachRemoteStateSeqWatcher();
      var seq = nextRemoteOpenSeq();
      applyOptimisticRemoteClear('ready');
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
        applyOptimisticRemoteClear('ready');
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
        remoteLiveStatus = 'waiting';
        remoteBlockedPlayers = {};
        remoteBlockedTeams = {};
        remoteUnblockedUids = {};
        renderRemoteIdleZoneStatus();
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
      remoteBlockedPlayers = {};
      remoteBlockedTeams = {};
      remoteUnblockedUids = {};
      applyOptimisticRemoteClear('waiting');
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
      if (typeof window.logEvent === 'function') {
        window.logEvent('SYSTEM', "Reset global des buzzers et blocages");
      }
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

      var sVal = remoteSettingsCache || {};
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
        remoteBlockedPlayers['__uid__' + uid] = true;
        delete remoteUnblockedUids[uid];
      }
      if (pseudo && isSafeFbKey(pseudo)) {
        updates['blockedPlayers/' + pseudo] = true;
        remoteBlockedPlayers[pseudo] = true;
      }

      var logMsg = "";
      if (isTeamLock && isSafeFbKey(pTeam)) {
        logMsg = "Erreur : L'équipe entière " + pTeam + " est bloquée pour la suite du tour";
        updates['blockedTeams/' + pTeam] = true;
        remoteBlockedTeams[pTeam] = true;
        Object.keys(pMap).forEach(function(k) {
          var p = pMap[k];
          if (p && p.teamName === pTeam && !p.banned) {
            if (p.name && isSafeFbKey(p.name)) {
              updates['blockedPlayers/' + p.name] = true;
              remoteBlockedPlayers[p.name] = true;
            }
            if (isSafeFbKey(k)) {
              updates['unblockedPlayerUids/' + k] = null;
              delete remoteUnblockedUids[k];
            }
          }
        });
      } else {
        logMsg = "Erreur : " + pseudo + " bloqué(e) en individuel pour la suite du tour";
      }

      applyOptimisticRemoteClear('ready');
      roomRef.update(updates);
      if (logMsg && typeof window.logEvent === 'function') {
        window.logEvent('PUNISH', logMsg);
      }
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

      if (mode === 'partial') {
        var sVal = remoteSettingsCache || {};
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
          remoteBlockedPlayers['__uid__' + uid] = true;
          delete remoteUnblockedUids[uid];
        }
        if (pseudo && isSafeFbKey(pseudo)) {
          updates['blockedPlayers/' + pseudo] = true;
          remoteBlockedPlayers[pseudo] = true;
        }

        var partLog = "";
        if (isTeamLock && isSafeFbKey(pTeam)) {
          partLog = "+" + pts + " (On continue) : L'équipe entière " + pTeam + " est bloquée pour la suite du tour";
          updates['blockedTeams/' + pTeam] = true;
          remoteBlockedTeams[pTeam] = true;
          Object.keys(pMap).forEach(function(k) {
            var p = pMap[k];
            if (p && p.teamName === pTeam && !p.banned) {
              if (p.name && isSafeFbKey(p.name)) {
                updates['blockedPlayers/' + p.name] = true;
                remoteBlockedPlayers[p.name] = true;
              }
              if (isSafeFbKey(k)) {
                updates['unblockedPlayerUids/' + k] = null;
                delete remoteUnblockedUids[k];
              }
            }
          });
        } else {
          partLog = "+" + pts + " (On continue) : " + pseudo + " bloqué(e) en individuel pour la suite du tour";
        }

        applyOptimisticRemoteClear('ready');
        roomRef.update(updates);
        if (partLog && typeof window.logEvent === 'function') {
          window.logEvent('SYSTEM', partLog);
        }
      } else {
        remoteLiveSeq = 0;
        applyOptimisticRemoteFinishWaiting();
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

      roomRef.child('players/' + uid + '/pts').transaction(function(x) {
        return (x || 0) + pts;
      }, function(err, committed, snap) {
        if (committed && snap && typeof window.logEvent === 'function') {
          window.logEvent('SCORE', "➕ " + pseudo + " gagne " + pts + " pts (Total: " + snap.val() + ")");
        }
      });

      if (uid.indexOf('u_') !== 0 && typeof db !== 'undefined' && db) {
        setTimeout(function() {
          db.ref('users_crm/' + uid).once('value').then(function(snap) {
            if (snap.exists()) {
              db.ref('users_crm/' + uid + '/stats/totalPoints').transaction(function(curr) {
                return (curr || 0) + pts;
              });
            }
          }).catch(function() {});
        }, 300);
      }
    };

    attachRemoteStateSeqWatcher();
    ensureRemoteFinalRegiePanel();
    refreshRemoteTopButtonsUI();
    renderRemoteIdleZoneStatus();
  }

  // ========================================================================
  // VOLET 4 — ÉCRAN GÉANT SCORES : BANDEAU & CARTES EN LICE / BLOQUÉES (v1.200)
  // ========================================================================
  function initScoresNetGuard() {
    var scoresEndShieldUntil = 0;
    var lastKnownScoresStatus = "";
    var syncingFromFirebase = false;
    var watchedScoresRoom = "";
    var scoresEphemeralAvatars = {};
    var scoresBlockedPlayers = {};
    var scoresBlockedTeams = {};
    var scoresUnblockedUids = {};

    function getActiveScoresRoomId() {
      if (typeof roomID !== 'undefined' && roomID) return String(roomID);
      try {
        return (new URLSearchParams(window.location.search || '')).get('room') || '';
      } catch (e) {
        return '';
      }
    }

    function injectScoresTurnStatusStyles() {
      if (document.getElementById('scores-turn-live-styles')) return;
      var st = document.createElement('style');
      st.id = 'scores-turn-live-styles';
      st.textContent = [
        '#scores-turn-banner-row {',
        '  display: none; justify-content: center; align-items: center;',
        '  margin: 2.2vh 0 0.6vh 0; flex-shrink: 0; z-index: 25; pointer-events: none;',
        '}',
        '.blur-active #scores-turn-banner-row {',
        '  filter: blur(15px); transition: filter 0.5s ease;',
        '}',
        '#scores-turn-banner-pill {',
        '  display: inline-flex; align-items: center; justify-content: center; gap: 0.7vw;',
        '  padding: 0.65vh 2.2vw; border-radius: 999px;',
        '  font-size: clamp(0.85rem, 2.05vh, 1.55rem); font-weight: 900;',
        '  letter-spacing: 0.7px; text-transform: uppercase; white-space: nowrap;',
        '  backdrop-filter: blur(12px); transition: all 0.25s ease;',
        '  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);',
        '}',
        '#scores-turn-banner-pill.state-waiting {',
        '  background: rgba(15, 23, 42, 0.78); color: #cbd5e1;',
        '  border: 1.5px solid rgba(148, 163, 184, 0.45);',
        '}',
        'body.day-mode #scores-turn-banner-pill.state-waiting {',
        '  background: rgba(255, 255, 255, 0.92); color: #334155; border-color: #94a3b8;',
        '}',
        '#scores-turn-banner-pill.state-open {',
        '  background: linear-gradient(135deg, rgba(22, 163, 74, 0.92), rgba(21, 128, 61, 0.95));',
        '  color: #ffffff; border: 2px solid #86efac;',
        '  box-shadow: 0 0 24px rgba(34, 197, 94, 0.55), 0 6px 18px rgba(0, 0, 0, 0.5);',
        '}',
        '#scores-turn-banner-pill.state-taken {',
        '  background: linear-gradient(135deg, rgba(234, 179, 8, 0.92), rgba(180, 83, 9, 0.95));',
        '  color: #0f172a; border: 2px solid #fef08a;',
        '  box-shadow: 0 0 22px rgba(250, 204, 21, 0.5), 0 6px 18px rgba(0, 0, 0, 0.5);',
        '}',
        '#scores-turn-banner-pill.state-zero {',
        '  background: linear-gradient(135deg, rgba(185, 28, 28, 0.95), rgba(127, 29, 29, 0.96));',
        '  color: #ffffff; border: 2px solid #fca5a5;',
        '  box-shadow: 0 0 28px rgba(239, 68, 68, 0.7), 0 6px 18px rgba(0, 0, 0, 0.55);',
        '  animation: scoresZeroPulse 1.15s infinite ease-in-out;',
        '}',
        '@keyframes scoresZeroPulse {',
        '  0%, 100% { transform: scale(1); }',
        '  50% { transform: scale(1.035); }',
        '}',
        /* Marquage visuel des cartes Joueurs & Classement Général pendant un tour ouvert */
        '.card.turn-card-eligible:not(.last-buzzed):not(.inactive-card) {',
        '  border-left: 0.55vw solid #22c55e !important;',
        '  border-color: rgba(74, 222, 128, 0.55) !important;',
        '  box-shadow: 0 0 14px rgba(34, 197, 94, 0.25), 0 6px 18px rgba(0, 0, 0, 0.3) !important;',
        '}',
        'body.day-mode .card.turn-card-eligible:not(.last-buzzed):not(.inactive-card) {',
        '  background: rgba(220, 252, 231, 0.92) !important;',
        '  border-color: #16a34a !important; border-left: 0.55vw solid #16a34a !important;',
        '}',
        '.card.turn-card-partial:not(.last-buzzed):not(.inactive-card) {',
        '  border-left: 0.55vw solid #f97316 !important;',
        '  border-color: rgba(251, 146, 60, 0.6) !important;',
        '}',
        'body.day-mode .card.turn-card-partial:not(.last-buzzed):not(.inactive-card) {',
        '  background: rgba(255, 237, 213, 0.92) !important;',
        '  border-color: #ea580c !important; border-left: 0.55vw solid #ea580c !important;',
        '}',
        '.card.turn-card-blocked:not(.last-buzzed) {',
        '  background: rgba(127, 29, 29, 0.44) !important;',
        '  border: 1px solid rgba(239, 68, 68, 0.65) !important;',
        '  border-left: 0.55vw solid #ef4444 !important;',
        '  box-shadow: none !important;',
        '  opacity: 0.72;',
        '}',
        'body.day-mode .card.turn-card-blocked:not(.last-buzzed) {',
        '  background: rgba(254, 226, 226, 0.9) !important;',
        '  border-color: #ef4444 !important; border-left: 0.55vw solid #dc2626 !important;',
        '  color: #7f1d1d !important; opacity: 0.84;',
        '}',
        '.scores-turn-badge {',
        '  display: inline-flex; align-items: center; gap: 0.3vw;',
        '  padding: 0.35vh 0.75vw; border-radius: 999px; margin-right: 0.7vw;',
        '  font-size: clamp(0.62rem, 1.45vh, 0.98rem); font-weight: 900;',
        '  letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap; flex-shrink: 0;',
        '}',
        '.scores-turn-badge.is-free {',
        '  background: rgba(34, 197, 94, 0.24); color: #86efac; border: 1px solid rgba(74, 222, 128, 0.7);',
        '}',
        'body.day-mode .scores-turn-badge.is-free {',
        '  background: #dcfce7; color: #166534; border-color: #16a34a;',
        '}',
        '.scores-turn-badge.is-partial {',
        '  background: rgba(249, 115, 22, 0.24); color: #fed7aa; border: 1px solid rgba(251, 146, 60, 0.75);',
        '}',
        'body.day-mode .scores-turn-badge.is-partial {',
        '  background: #ffedd5; color: #9a3412; border-color: #ea580c;',
        '}',
        '.scores-turn-badge.is-blk {',
        '  background: rgba(239, 68, 68, 0.3); color: #fecaca; border: 1px solid rgba(248, 113, 113, 0.8);',
        '}',
        'body.day-mode .scores-turn-badge.is-blk {',
        '  background: #fee2e2; color: #991b1b; border-color: #dc2626;',
        '}'
      ].join('\n');
      document.head.appendChild(st);
    }

    function ensureScoresTurnBannerElement() {
      injectScoresTurnStatusStyles();
      var row = document.getElementById('scores-turn-banner-row');
      if (row) return row;
      var mainView = document.getElementById('main-view');
      if (!mainView || !mainView.parentNode) return null;

      row = document.createElement('div');
      row.id = 'scores-turn-banner-row';
      row.innerHTML = '<div id="scores-turn-banner-pill" class="state-waiting">⏸️ EN ATTENTE DU PROCHAIN TOUR</div>';
      mainView.parentNode.insertBefore(row, mainView);
      return row;
    }

    function decorateScoresTurnLiveDOM() {
      var rId = getActiveScoresRoomId();
      if (!rId) return;
      var row = ensureScoresTurnBannerElement();
      var pill = document.getElementById('scores-turn-banner-pill');
      var podScreen = document.getElementById('podium-screen');
      var onPodium = !!(podScreen && podScreen.style.display === 'flex');

      var st = (typeof currentGameState !== 'undefined' && currentGameState) ? currentGameState : (lastKnownScoresStatus || 'waiting');
      var endActive = (st === 'endGame' || st === 'closing' || (typeof isGameFinished !== 'undefined' && isGameFinished === true));

      if (row) {
        row.style.display = (endActive || onPodium) ? 'none' : 'flex';
      }
      if (endActive) return;

      var pMap = (typeof scoresData !== 'undefined' && scoresData) ? scoresData : {};
      var tMap = (typeof teamsData !== 'undefined' && teamsData) ? teamsData : {};
      var sObj = (typeof window.roomSettings !== 'undefined' && window.roomSettings) ? window.roomSettings : { gameMode: 'mixed', teamLock: 'individual' };
      var elig = computeLiveRoundEligibilitySnapshot(pMap, tMap, scoresBlockedPlayers, scoresBlockedTeams, scoresUnblockedUids, sObj);

      var isTurnActive = (st === 'ready' || st === 'processing' || st === 'taken');

      // 1. Mise à jour du bandeau supérieur (Option B validée : « ⏸️ EN ATTENTE DU PROCHAIN TOUR »)
      if (pill) {
        if (!isTurnActive) {
          pill.className = 'state-waiting';
          pill.innerText = '⏸️ EN ATTENTE DU PROCHAIN TOUR';
        } else if (st === 'taken') {
          var bzName = (typeof currentBuzzer !== 'undefined' && currentBuzzer) ? String(currentBuzzer).toUpperCase() : 'UN JOUEUR';
          pill.className = 'state-taken';
          pill.innerText = '🎤 ' + bzName + ' A LA MAIN' + (elig.totalContestants > 0 ? (' • ' + elig.countTextLong) : '');
        } else if (elig.zeroLeft) {
          pill.className = 'state-zero';
          pill.innerText = '⛔ PLUS PERSONNE EN LICE (0 RESTANT)';
        } else {
          pill.className = 'state-open';
          pill.innerText = '🟢 BUZZERS OUVERTS' + (elig.totalContestants > 0 ? (' — ' + elig.countTextLong) : '');
        }
      }

      // 2. Décoration des cartes Joueurs & Classement Général (uniquement pendant un tour ouvert !)
      var allCards = document.querySelectorAll('#player-list .card, #global-list .card');
      Array.prototype.forEach.call(allCards, function(card) {
        card.classList.remove('turn-card-eligible', 'turn-card-partial', 'turn-card-blocked');
        var oldBadge = card.querySelector('.scores-turn-badge');
        if (oldBadge) oldBadge.remove();

        if (!isTurnActive) return;
        if (card.classList.contains('inactive-card')) return;

        var dataId = card.getAttribute('data-id') || '';
        var ptsEl = card.querySelector('.pts');
        var badgeState = null; // 'free' | 'partial' | 'blk'
        var badgeText = '';

        if (dataId.indexOf('player-') === 0) {
          var uid = dataId.slice('player-'.length);
          var pStat = elig.playerStatusByUid[uid];
          if (!pStat) return;
          if (pStat.blocked) {
            card.classList.add('turn-card-blocked');
            badgeState = 'blk';
            badgeText = '⛔ BLOQUÉ';
          } else {
            card.classList.add('turn-card-eligible');
            if (elig.anyBlockAtAll) {
              badgeState = 'free';
              badgeText = '🟢 EN LICE';
            }
          }
        } else if (dataId.indexOf('team-') === 0) {
          var tKey = dataId.slice('team-'.length);
          var tStat = elig.teamStatsByKey[tKey];
          if (!tStat || tStat.activeCount === 0) return;
          if (tStat.isFullyBlocked) {
            card.classList.add('turn-card-blocked');
            badgeState = 'blk';
            badgeText = '⛔ BLOQUÉE';
          } else if (tStat.isPartiallyBlocked) {
            card.classList.add('turn-card-partial');
            badgeState = 'partial';
            badgeText = '🟠 ' + tStat.freeCount + '/' + tStat.activeCount + ' EN LICE';
          } else {
            card.classList.add('turn-card-eligible');
            badgeState = 'free';
            badgeText = '🟢 EN LICE';
          }
        } else if (dataId.indexOf('solo-') === 0) {
          var soloName = dataId.slice('solo-'.length);
          var isSoloBlk = elig.blockedSoloNames.indexOf(soloName) !== -1;
          var isSoloFree = elig.freeSoloNames.indexOf(soloName) !== -1;
          if (!isSoloBlk && !isSoloFree) return;
          if (isSoloBlk) {
            card.classList.add('turn-card-blocked');
            badgeState = 'blk';
            badgeText = '⛔ BLOQUÉ';
          } else {
            card.classList.add('turn-card-eligible');
            badgeState = 'free';
            badgeText = '🟢 EN LICE';
          }
        }

        if (badgeState && badgeText && ptsEl && ptsEl.parentNode === card && !card.classList.contains('last-buzzed')) {
          var bEl = document.createElement('span');
          bEl.className = 'scores-turn-badge is-' + badgeState;
          bEl.innerText = badgeText;
          card.insertBefore(bEl, ptsEl);
        }
      });
    }

    function hydrateScoresAvatarsInMemory() {
      if (typeof scoresData === 'undefined' || !scoresData) return;
      Object.keys(scoresData).forEach(function(uid) {
        var p = scoresData[uid];
        if (!p) return;
        if ((!p.avatar || p.avatar === "") && p.avatarCensored !== true && scoresEphemeralAvatars[uid]) {
          p.avatar = scoresEphemeralAvatars[uid];
        }
      });
    }

    function attachScoresEndGameShield() {
      var rId = getActiveScoresRoomId();
      if (!rId || watchedScoresRoom === rId || typeof db === 'undefined' || !db) return;
      watchedScoresRoom = rId;
      scoresEphemeralAvatars = {};
      scoresBlockedPlayers = {};
      scoresBlockedTeams = {};
      scoresUnblockedUids = {};

      ensureScoresTurnBannerElement();

      if (isSafeFbKey(rId)) {
        var sAvRef = db.ref(EPHEMERAL_AVATARS_NODE + '/' + rId);
        var onScoresAv = function(snap) {
          var uid = snap.key;
          var val = snap.val();
          if (!uid || !val || typeof val !== 'string') return;
          scoresEphemeralAvatars[uid] = val;
          hydrateScoresAvatarsInMemory();
          if (lastKnownScoresStatus === 'endGame') {
            var podEl = document.getElementById('podium-screen');
            if (podEl && podEl.style.display === 'flex') return;
          }
          if (typeof window.updateDisplay === 'function') {
            try { window.updateDisplay(); } catch (e) {}
          }
        };
        sAvRef.on('child_added', onScoresAv);
        sAvRef.on('child_changed', onScoresAv);
        sAvRef.on('child_removed', function(snap) {
          if (lastKnownScoresStatus === 'endGame' || (typeof isGameFinished !== 'undefined' && isGameFinished)) {
            return;
          }
          if (snap.key && scoresEphemeralAvatars[snap.key]) {
            delete scoresEphemeralAvatars[snap.key];
          }
        });
      }

      db.ref('rooms/' + rId + '/blockedPlayers').on('value', function(snap) {
        scoresBlockedPlayers = snap.val() || {};
        decorateScoresTurnLiveDOM();
      });

      db.ref('rooms/' + rId + '/blockedTeams').on('value', function(snap) {
        scoresBlockedTeams = snap.val() || {};
        decorateScoresTurnLiveDOM();
      });

      db.ref('rooms/' + rId + '/unblockedPlayerUids').on('value', function(snap) {
        scoresUnblockedUids = snap.val() || {};
        decorateScoresTurnLiveDOM();
      });

      var initialGs = true;
      db.ref('rooms/' + rId + '/gameState').on('value', function(snap) {
        var val = snap.val();
        var st = (val && val.status) ? val.status : 'waiting';
        if (!initialGs && st === 'endGame' && lastKnownScoresStatus !== 'endGame') {
          scoresEndShieldUntil = Date.now() + 2500;
        } else if (initialGs && st === 'endGame') {
          db.ref('rooms/' + rId + '/screenControl/podiumView').once('value').then(function(pvSnap) {
            if (pvSnap.val() === 'podium') {
              syncingFromFirebase = true;
              try {
                if (typeof window.showPodium === 'function') window.showPodium();
              } finally {
                syncingFromFirebase = false;
              }
            }
          }).catch(function() {});
        }
        lastKnownScoresStatus = st;
        initialGs = false;
        decorateScoresTurnLiveDOM();
      });

      var lastRelaunchSeen = 0;
      var firstSc = true;
      db.ref('rooms/' + rId + '/screenControl').on('value', function(snap) {
        var sc = snap.val();
        if (!sc) {
          firstSc = false;
          return;
        }
        var endActive = (typeof isGameFinished !== 'undefined' && isGameFinished === true) ||
                        (typeof currentGameState !== 'undefined' && currentGameState === 'endGame') ||
                        (lastKnownScoresStatus === 'endGame');

        if (firstSc) {
          if (sc.relaunchSeq) lastRelaunchSeen = sc.relaunchSeq;
          firstSc = false;
          if (!endActive) return;
        }
        if (!endActive) return;

        syncingFromFirebase = true;
        try {
          if (sc.relaunchSeq && sc.relaunchSeq !== lastRelaunchSeen) {
            lastRelaunchSeen = sc.relaunchSeq;
            scoresEndShieldUntil = Date.now() + 1800;
            if (typeof window.relaunchPodiumAnimation === 'function') {
              window.relaunchPodiumAnimation();
            } else if (typeof window.showPodium === 'function') {
              window.showPodium();
            }
          } else if (sc.podiumView === 'podium') {
            var podEl = document.getElementById('podium-screen');
            if (!podEl || podEl.style.display !== 'flex') {
              if (typeof window.showPodium === 'function') window.showPodium();
            }
          } else if (sc.podiumView === 'leaderboard') {
            if (Date.now() < scoresEndShieldUntil) {
              return;
            }
            var podEl2 = document.getElementById('podium-screen');
            if (podEl2 && podEl2.style.display === 'flex') {
              if (typeof window.showLeaderboard === 'function') window.showLeaderboard();
            }
          }
        } finally {
          syncingFromFirebase = false;
        }
      });
    }

    function wrapScoresViewFunctions() {
      if (typeof window.calculateGlobalScores === 'function' && !window.__netGuardWrappedCalcScoresAv) {
        window.__netGuardWrappedCalcScoresAv = true;
        var prevCalcG = window.calculateGlobalScores;
        window.calculateGlobalScores = function() {
          hydrateScoresAvatarsInMemory();
          return prevCalcG.apply(this, arguments);
        };
      }

      if (typeof window.updateDisplay === 'function' && !window.__netGuardWrappedUpdDispAv) {
        window.__netGuardWrappedUpdDispAv = true;
        var prevUpdD = window.updateDisplay;
        window.updateDisplay = function() {
          hydrateScoresAvatarsInMemory();
          var res = prevUpdD.apply(this, arguments);
          decorateScoresTurnLiveDOM();
          return res;
        };
      }

      if (typeof window.__orig_showLeaderboard === 'function' && !window.__netGuardWrappedOrigLb) {
        window.__netGuardWrappedOrigLb = true;
        var prevOrigLb = window.__orig_showLeaderboard;
        window.__orig_showLeaderboard = function() {
          if (Date.now() < scoresEndShieldUntil && lastKnownScoresStatus === 'endGame') {
            return;
          }
          var r = prevOrigLb.apply(this, arguments);
          decorateScoresTurnLiveDOM();
          return r;
        };
      }

      if (typeof window.showLeaderboard === 'function' && !window.__netGuardWrappedLb) {
        window.__netGuardWrappedLb = true;
        var prevShowLb = window.showLeaderboard;
        window.showLeaderboard = function() {
          if (syncingFromFirebase && Date.now() < scoresEndShieldUntil && lastKnownScoresStatus === 'endGame') {
            return;
          }
          if (!syncingFromFirebase && lastKnownScoresStatus === 'endGame') {
            scoresEndShieldUntil = 0;
            var rId = getActiveScoresRoomId();
            if (rId && typeof db !== 'undefined' && db) {
              try { db.ref('rooms/' + rId + '/screenControl').update({ podiumView: 'leaderboard', updatedAt: Date.now() }); } catch (e) {}
            }
          }
          var r = prevShowLb.apply(this, arguments);
          decorateScoresTurnLiveDOM();
          return r;
        };
      }

      if (typeof window.showPodium === 'function' && !window.__netGuardWrappedPod) {
        window.__netGuardWrappedPod = true;
        var prevShowPod = window.showPodium;
        window.showPodium = function() {
          hydrateScoresAvatarsInMemory();
          if (!syncingFromFirebase && lastKnownScoresStatus === 'endGame') {
            var rId = getActiveScoresRoomId();
            if (rId && typeof db !== 'undefined' && db) {
              try { db.ref('rooms/' + rId + '/screenControl').update({ podiumView: 'podium', qrZoomed: false, updatedAt: Date.now() }); } catch (e) {}
            }
          }
          var r = prevShowPod.apply(this, arguments);
          decorateScoresTurnLiveDOM();
          return r;
        };
      }
    }

    attachScoresEndGameShield();
    wrapScoresViewFunctions();
    decorateScoresTurnLiveDOM();
    setTimeout(function() {
      attachScoresEndGameShield();
      wrapScoresViewFunctions();
      decorateScoresTurnLiveDOM();
    }, 350);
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
    } else if (document.getElementById('giant-buzzer-wrapper') && document.getElementById('podium-screen')) {
      initScoresNetGuard();
    }
  }

  if (document.readyState === 'loading') {
    origDocAddEvent('DOMContentLoaded', bootNetGuard, false);
  } else {
    bootNetGuard();
  }
})();
