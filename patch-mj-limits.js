/* ============================================================================
 * MODULE QUOTAS, ABONNEMENTS & FILE D'ATTENTE — patch-mj-limits.js (v1.320)
 * - 3 Jauges dynamiques : Joueurs max, Équipes max, Joueurs max / équipe
 *   (masquage et neutralisation automatiques des jauges équipes en 100 % Solo)
 * - Plafonds d'abonnement par compte MJ dans l'interface Super Admin
 * - Moteur FIFO de Liste d'Attente & Remplacement auto (Joueurs & Équipes)
 * - Onglets « ⏳ Attente » dans les Lobbies + Badges temps réel sur la Régie
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_MJ_LIMITS_PATCH_LOADED) return;
    window.__BUZ_MJ_LIMITS_PATCH_LOADED = true;

    var origDocAddEvent = window.__buzOrigDocAddEvent || document.addEventListener.bind(document);

    var PRESETS_PLAYERS = [0, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200];
    var PRESETS_TEAMS = [0, 2, 4, 6, 8, 10, 12, 15, 20, 25, 30];
    var PRESETS_PER_TEAM = [0, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20];
    var WAITLIST_STALE_MS = 9500;

    function initMjLimitsAndQueueModule() {
        var mjServerOffset = 0;
        var mjConnected = true;
        var arbitratorTimer = null;
        var isArbitrating = false;
        var watchedRoomKey = '';
        var pendingCreateLimits = null;
        var mjCreatedTeamGrace = {};

        try {
            if (typeof db !== 'undefined' && db) {
                db.ref('.info/serverTimeOffset').on('value', function(s) {
                    mjServerOffset = s.val() || 0;
                });
                db.ref('.info/connected').on('value', function(s) {
                    mjConnected = (s.val() === true);
                });
            }
        } catch (e) {}

        function toPosInt(val) {
            var n = parseInt(val, 10);
            return (isNaN(n) || n <= 0) ? 0 : n;
        }

        // Plafonds issus de l'abonnement du MJ connecté (0 = illimité ; SuperAdmin = toujours illimité)
        function getCurrentMjSubscriptionCaps() {
            if (typeof isSuperAdmin !== 'undefined' && isSuperAdmin) {
                return { maxPlayers: 0, maxTeams: 0, maxPlayersPerTeam: 0 };
            }
            var prof = (typeof mjProfileData !== 'undefined' && mjProfileData) ? mjProfileData : {};
            return {
                maxPlayers: toPosInt(prof.subMaxPlayers),
                maxTeams: toPosInt(prof.subMaxTeams),
                maxPlayersPerTeam: toPosInt(prof.subMaxPerTeam)
            };
        }

        function clampToCap(val, cap) {
            var v = toPosInt(val);
            var c = toPosInt(cap);
            if (c > 0) {
                if (v === 0 || v > c) return c;
            }
            return v;
        }

        function getActiveRoomLimits() {
            var s = (typeof window.roomSettings !== 'undefined' && window.roomSettings) ? window.roomSettings : {};
            var isSolo = (s.gameMode === 'solo_only');
            return {
                isSolo: isSolo,
                maxPlayers: toPosInt(s.maxPlayers),
                maxTeams: isSolo ? 0 : toPosInt(s.maxTeams),
                maxPlayersPerTeam: isSolo ? 0 : toPosInt(s.maxPlayersPerTeam)
            };
        }

        // ====================================================================
        // 1. STYLES & INJECTION UI (MODALES CRÉATION / RÈGLES / SUPER ADMIN)
        // ====================================================================
        function injectLimitsStyles() {
            if (document.getElementById('mj-limits-queue-styles')) return;
            var st = document.createElement('style');
            st.id = 'mj-limits-queue-styles';
            st.textContent = [
                '.mj-limit-group { margin-top: 10px; text-align: left; }',
                '.mj-limit-lbl { font-size: 0.8rem; color: #bdc3c7; margin-bottom: 5px; font-weight: bold; display:flex; justify-content:space-between; align-items:center; }',
                '.mj-limit-cap-hint { font-size: 0.7rem; color: #facc15; font-weight: 800; }',
                '.mj-limit-custom-inp {',
                '  display: none; margin-top: 6px !important; margin-bottom: 0 !important;',
                '  padding: 7px 10px !important; font-size: 0.9rem !important;',
                '  border: 1px solid #facc15 !important; background: rgba(15,23,42,0.85) !important; color: #ffffff !important;',
                '  border-radius: 8px !important; width: 100% !important; box-sizing: border-box !important;',
                '}',
                'body.day-mode .mj-limit-custom-inp { background: #ffffff !important; color: #1e293b !important; border-color: #ca8a04 !important; }',
                '#live-rules-display { flex-wrap: wrap !important; row-gap: 6px !important; }',
                '.mj-quota-badge {',
                '  font-size: 0.7rem; padding: 4px 8px; border-radius: 12px; font-weight: 800;',
                '  text-transform: uppercase; box-shadow: 0 2px 4px rgba(0,0,0,0.25); white-space: nowrap;',
                '}',
                '.mj-quota-ok { background: #0f766e; color: #ffffff; border: 1px solid rgba(94,234,212,0.45); }',
                '.mj-quota-full { background: #dc2626; color: #ffffff; border: 1px solid #fca5a5; }',
                '.mj-quota-wait { background: #d97706; color: #ffffff; border: 1px solid #fde68a; cursor: pointer; }',
                '#waitlist-section {',
                '  display: none; margin-bottom: 10px; padding: 10px;',
                '  background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(250, 204, 21, 0.65); border-radius: 12px;',
                '}',
                'body.day-mode #waitlist-section { background: rgba(254, 243, 199, 0.9); border-color: #d97706; }',
                '.waitlist-rank-pill {',
                '  background: #facc15; color: #0f172a; font-weight: 900; font-size: 0.7rem;',
                '  padding: 2px 6px; border-radius: 6px; display: inline-block;',
                '}',
                '.btn-vip-admit {',
                '  width: auto !important; margin: 0 !important; padding: 3px 8px !important;',
                '  font-size: 0.72rem !important; font-weight: 800 !important; border-radius: 6px !important;',
                '  background: linear-gradient(135deg, #16a34a, #15803d) !important; color: #ffffff !important;',
                '  border: 1px solid #4ade80 !important; cursor: pointer; white-space: nowrap;',
                '}',
                '.btn-vip-admit:hover { filter: brightness(1.12); }',
                '.sa-limits-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 8px; }',
                '@media (max-width: 560px) { .sa-limits-grid { grid-template-columns: 1fr; } }'
            ].join('\n');
            document.head.appendChild(st);
        }

        function populateSelectOptions(selEl, customInp, presets, unitLabel, capVal, selectedVal) {
            if (!selEl) return;
            var cap = toPosInt(capVal);
            var target = clampToCap(selectedVal, cap);
            var html = [];

            if (cap === 0) {
                html.push('<option value="0">∞ Illimité</option>');
            }

            var hasTargetInPresets = (target === 0 && cap === 0);
            presets.forEach(function(p) {
                if (p === 0) return;
                if (cap > 0 && p > cap) return;
                if (p === target) hasTargetInPresets = true;
                html.push('<option value="' + p + '">Max ' + p + ' ' + unitLabel + '</option>');
            });

            if (cap > 0 && presets.indexOf(cap) === -1) {
                if (cap === target) hasTargetInPresets = true;
                html.push('<option value="' + cap + '">Max ' + cap + ' ' + unitLabel + ' (Plafond abo.)</option>');
            }

            html.push('<option value="custom">✏️ Nombre personnalisé...</option>');
            selEl.innerHTML = html.join('');

            if (target > 0 && !hasTargetInPresets) {
                selEl.value = 'custom';
                if (customInp) {
                    customInp.style.display = 'block';
                    customInp.value = String(target);
                    if (cap > 0) customInp.max = String(cap);
                    else customInp.removeAttribute('max');
                }
            } else {
                selEl.value = String(target);
                if (customInp) {
                    customInp.style.display = 'none';
                    customInp.value = target > 0 ? String(target) : '';
                    if (cap > 0) customInp.max = String(cap);
                    else customInp.removeAttribute('max');
                }
            }
        }

        function readLimitFieldValue(prefix, key, capVal) {
            var sel = document.getElementById(prefix + '-limit-' + key);
            var inp = document.getElementById(prefix + '-limit-' + key + '-custom');
            if (!sel) return clampToCap(0, capVal);
            if (sel.value === 'custom') {
                var customNum = toPosInt(inp ? inp.value : 0);
                return clampToCap(customNum > 0 ? customNum : 10, capVal);
            }
            return clampToCap(toPosInt(sel.value), capVal);
        }

        function syncLimitsVisibilityByMode(prefix) {
            var modeSel = document.getElementById(prefix + '-room-mode');
            var isSolo = !!(modeSel && modeSel.value === 'solo_only');
            var tWrap = document.getElementById(prefix + '-wrap-limit-teams');
            var ptWrap = document.getElementById(prefix + '-wrap-limit-per-team');
            if (tWrap) tWrap.style.display = isSolo ? 'none' : 'block';
            if (ptWrap) ptWrap.style.display = isSolo ? 'none' : 'block';
        }

        function buildLimitGroupDOM(prefix, key, titleText, presets, unitLabel, onEnterSubmit) {
            var wrap = document.createElement('div');
            wrap.className = 'mj-limit-group';
            wrap.id = prefix + '-wrap-limit-' + key;

            var lbl = document.createElement('div');
            lbl.className = 'mj-limit-lbl';
            lbl.innerHTML = '<span>' + titleText + '</span><span id="' + prefix + '-cap-hint-' + key + '" class="mj-limit-cap-hint"></span>';

            var sel = document.createElement('select');
            sel.id = prefix + '-limit-' + key;
            sel.style.cssText = (prefix === 'new')
                ? 'font-size: 0.9rem; padding: 8px; margin-bottom: 0;'
                : 'font-size: 0.95rem; padding: 9px; margin-bottom: 0;';

            var inp = document.createElement('input');
            inp.type = 'number';
            inp.min = '1';
            inp.step = '1';
            inp.id = prefix + '-limit-' + key + '-custom';
            inp.className = 'mj-limit-custom-inp';
            inp.placeholder = 'Saisir le maximum (' + unitLabel + ') + Entrée';

            sel.onchange = function() {
                if (sel.value === 'custom') {
                    inp.style.display = 'block';
                    if (!inp.value) inp.value = '10';
                    setTimeout(function() { inp.focus(); inp.select(); }, 30);
                } else {
                    inp.style.display = 'none';
                }
            };

            sel.addEventListener('keypress', function(ev) {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    onEnterSubmit();
                }
            });

            inp.addEventListener('input', function() {
                inp.value = inp.value.replace(/[^0-9]/g, '');
            });

            inp.addEventListener('keypress', function(ev) {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    var caps = getCurrentMjSubscriptionCaps();
                    var capForThis = (key === 'players') ? caps.maxPlayers : (key === 'teams' ? caps.maxTeams : caps.maxPlayersPerTeam);
                    if (capForThis > 0 && toPosInt(inp.value) > capForThis) {
                        inp.value = String(capForThis);
                    }
                    onEnterSubmit();
                }
            });

            wrap.appendChild(lbl);
            wrap.appendChild(sel);
            wrap.appendChild(inp);
            return wrap;
        }

        function injectLimitsIntoRoomModal(prefix) {
            if (document.getElementById(prefix + '-limits-master-box')) return;
            var lockContainer = document.getElementById(prefix + '-team-lock-container');
            if (!lockContainer || !lockContainer.parentNode) return;

            var parentCard = lockContainer.parentNode;
            var box = document.createElement('div');
            box.id = prefix + '-limits-master-box';
            box.style.cssText = 'margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.12);';

            var submitFn = function() {
                if (prefix === 'new' && typeof window.confirmCreateRoom === 'function') window.confirmCreateRoom();
                if (prefix === 'edit' && typeof window.saveRoomSettings === 'function') window.saveRoomSettings();
            };

            box.appendChild(buildLimitGroupDOM(prefix, 'players', '👥 JOUEURS MAX (SALLE)', PRESETS_PLAYERS, 'joueurs', submitFn));
            box.appendChild(buildLimitGroupDOM(prefix, 'teams', '🛡️ ÉQUIPES MAX AUTORISÉES', PRESETS_TEAMS, 'équipes', submitFn));
            box.appendChild(buildLimitGroupDOM(prefix, 'per-team', '👤 JOUEURS MAX PAR ÉQUIPE', PRESETS_PER_TEAM, 'joueurs / éq.', submitFn));

            // Insère juste avant le bloc Photo Obligatoire ou Auto Écran 2 s'ils existent, sinon à la fin
            var photoBlk = document.getElementById(prefix + '-require-photo-block');
            var autoS2Blk = document.getElementById(prefix + '-auto-screen2-block');
            var refNode = photoBlk || autoS2Blk || null;
            if (refNode && refNode.parentNode === parentCard) {
                parentCard.insertBefore(box, refNode);
            } else {
                parentCard.appendChild(box);
            }

            var modeSel = document.getElementById(prefix + '-room-mode');
            if (modeSel && !modeSel.__limitsModeHooked) {
                modeSel.__limitsModeHooked = true;
                modeSel.addEventListener('change', function() {
                    syncLimitsVisibilityByMode(prefix);
                }, false);
            }
        }

        function hydrateRoomModalLimits(prefix, vals, isDisabled) {
            injectLimitsIntoRoomModal(prefix);
            var caps = getCurrentMjSubscriptionCaps();
            var vPlayers = vals ? toPosInt(vals.maxPlayers) : 0;
            var vTeams = vals ? toPosInt(vals.maxTeams) : 0;
            var vPerTeam = vals ? toPosInt(vals.maxPlayersPerTeam) : 0;

            populateSelectOptions(
                document.getElementById(prefix + '-limit-players'),
                document.getElementById(prefix + '-limit-players-custom'),
                PRESETS_PLAYERS, 'joueurs', caps.maxPlayers, vPlayers
            );
            populateSelectOptions(
                document.getElementById(prefix + '-limit-teams'),
                document.getElementById(prefix + '-limit-teams-custom'),
                PRESETS_TEAMS, 'équipes', caps.maxTeams, vTeams
            );
            populateSelectOptions(
                document.getElementById(prefix + '-limit-per-team'),
                document.getElementById(prefix + '-limit-per-team-custom'),
                PRESETS_PER_TEAM, 'joueurs / éq.', caps.maxPlayersPerTeam, vPerTeam
            );

            var hP = document.getElementById(prefix + '-cap-hint-players');
            var hT = document.getElementById(prefix + '-cap-hint-teams');
            var hPT = document.getElementById(prefix + '-cap-hint-per-team');
            if (hP) hP.innerText = caps.maxPlayers > 0 ? ('Forfait max: ' + caps.maxPlayers) : '';
            if (hT) hT.innerText = caps.maxTeams > 0 ? ('Forfait max: ' + caps.maxTeams) : '';
            if (hPT) hPT.innerText = caps.maxPlayersPerTeam > 0 ? ('Forfait max: ' + caps.maxPlayersPerTeam) : '';

            ['players', 'teams', 'per-team'].forEach(function(k) {
                var s = document.getElementById(prefix + '-limit-' + k);
                var inp = document.getElementById(prefix + '-limit-' + k + '-custom');
                if (s) s.disabled = !!isDisabled;
                if (inp) inp.disabled = !!isDisabled;
            });

            syncLimitsVisibilityByMode(prefix);
        }

        // Injection dans la Fiche Super Admin (#modal-sa-mj-details) pour gérer les forfaits MJ
        function injectSuperAdminQuotaBox() {
            if (document.getElementById('sa-mj-quotas-box')) return;
            var daysInput = document.getElementById('sa-det-days-input');
            if (!daysInput) return;
            var subCard = daysInput.closest('div[style*="background:rgba(0,0,0,0.4)"]');
            if (!subCard || !subCard.parentNode) return;

            var qBox = document.createElement('div');
            qBox.id = 'sa-mj-quotas-box';
            qBox.style.cssText = 'background:rgba(0,0,0,0.4); padding:15px; border-radius:8px; margin-bottom:15px; border:1px solid rgba(250,204,21,0.3); text-align:left;';
            qBox.innerHTML = [
                '<h4 style="margin:0 0 6px 0; color:var(--gold);">📊 Plafonds de l\'Abonnement (0 = ∞ Illimité)</h4>',
                '<p style="margin:0 0 8px 0; font-size:0.76rem; color:#bdc3c7;">Bride automatiquement les jauges maximales que ce MJ peut choisir dans ses salles :</p>',
                '<div class="sa-limits-grid">',
                '  <div>',
                '    <label style="font-size:0.74rem; color:#cbd5e1; font-weight:bold; display:block; margin-bottom:4px;">👥 Joueurs max</label>',
                '    <input type="number" min="0" step="1" id="sa-det-max-players" placeholder="0 = Illimité" style="margin:0; padding:8px; font-size:0.9rem; text-align:center;">',
                '  </div>',
                '  <div>',
                '    <label style="font-size:0.74rem; color:#cbd5e1; font-weight:bold; display:block; margin-bottom:4px;">🛡️ Équipes max</label>',
                '    <input type="number" min="0" step="1" id="sa-det-max-teams" placeholder="0 = Illimité" style="margin:0; padding:8px; font-size:0.9rem; text-align:center;">',
                '  </div>',
                '  <div>',
                '    <label style="font-size:0.74rem; color:#cbd5e1; font-weight:bold; display:block; margin-bottom:4px;">👤 Max / équipe</label>',
                '    <input type="number" min="0" step="1" id="sa-det-max-per-team" placeholder="0 = Illimité" style="margin:0; padding:8px; font-size:0.9rem; text-align:center;">',
                '  </div>',
                '</div>'
            ].join('');

            subCard.parentNode.insertBefore(qBox, subCard.nextSibling);

            ['sa-det-max-players', 'sa-det-max-teams', 'sa-det-max-per-team'].forEach(function(id) {
                var el = document.getElementById(id);
                if (!el) return;
                el.addEventListener('input', function() {
                    el.value = el.value.replace(/[^0-9]/g, '');
                });
                el.addEventListener('keypress', function(ev) {
                    if (ev.key === 'Enter' && typeof window.saveSAMjDetails === 'function') {
                        ev.preventDefault();
                        window.saveSAMjDetails();
                    }
                });
            });
        }

        // Injection des onglets "⏳ Attente" et des badges de jauge dans le Dashboard MJ
        function injectDashboardQueueElements() {
            var liveRules = document.getElementById('live-rules-display');
            if (liveRules && !document.getElementById('badge-limit-players')) {
                var bp = document.createElement('span');
                bp.id = 'badge-limit-players';
                bp.className = 'mj-quota-badge mj-quota-ok';
                bp.style.display = 'none';
                liveRules.appendChild(bp);

                var bt = document.createElement('span');
                bt.id = 'badge-limit-teams';
                bt.className = 'mj-quota-badge mj-quota-ok';
                bt.style.display = 'none';
                liveRules.appendChild(bt);

                var bpt = document.createElement('span');
                bpt.id = 'badge-limit-per-team';
                bpt.className = 'mj-quota-badge mj-quota-ok';
                bpt.style.display = 'none';
                liveRules.appendChild(bpt);

                var bw = document.createElement('span');
                bw.id = 'badge-waitlist-count';
                bw.className = 'mj-quota-badge mj-quota-wait';
                bw.style.display = 'none';
                bw.title = 'Cliquez pour afficher les joueurs en liste d\'attente';
                bw.onclick = function() {
                    if (typeof window.setPlayerFilter === 'function') {
                        window.setPlayerFilter('waitlist');
                    }
                };
                liveRules.appendChild(bw);
            }

            // Filtre "⏳ Attente" dans le Lobby Joueurs
            var pFilters = document.getElementById('player-filters');
            var btnInact = document.getElementById('filter-btn-inactive');
            if (pFilters && btnInact && !document.getElementById('filter-btn-waitlist')) {
                var bWaitP = document.createElement('button');
                bWaitP.id = 'filter-btn-waitlist';
                bWaitP.className = 'hub-tab';
                bWaitP.style.cssText = 'margin:0; width:auto; flex:1; padding:8px 5px; font-size:0.8rem;';
                bWaitP.innerText = '⏳ Attente (0)';
                bWaitP.onclick = function() {
                    window.setPlayerFilter('waitlist');
                };
                pFilters.insertBefore(bWaitP, btnInact);
            }

            // Section dédiée "#waitlist-section" juste au-dessus de "#inactive-section"
            var inactSec = document.getElementById('inactive-section');
            if (inactSec && inactSec.parentNode && !document.getElementById('waitlist-section')) {
                var wSec = document.createElement('div');
                wSec.id = 'waitlist-section';
                wSec.innerHTML = '<h4 style="color:#facc15; margin:0 0 8px 0; font-size:0.9rem; display:flex; align-items:center; justify-content:space-between;"><span>⏳ File d\'Attente (Ordre d\'arrivée)</span><small style="font-weight:normal; color:#fde68a; font-size:0.75rem;">Entrée auto dès qu\'une place se libère</small></h4><div id="waitlist-list"></div>';
                inactSec.parentNode.insertBefore(wSec, inactSec);
            }

            // Filtre "⏳ Attente" dans le Lobby des Équipes
            var tFilters = document.getElementById('mj-team-filters');
            var tBtnInact = document.getElementById('tfilter-btn-inactive');
            if (tFilters && tBtnInact && !document.getElementById('tfilter-btn-waitlist')) {
                var bWaitT = document.createElement('button');
                bWaitT.id = 'tfilter-btn-waitlist';
                bWaitT.className = 'hub-tab';
                bWaitT.style.cssText = 'margin:0; width:auto; flex:1; padding:8px 5px; font-size:0.8rem;';
                bWaitT.innerText = '⏳ Attente (0)';
                bWaitT.onclick = function() {
                    window.setMjTeamFilter('waitlist');
                };
                tFilters.insertBefore(bWaitT, tBtnInact);
            }
        }

        // ====================================================================
        // 2. CALCUL TEMPS RÉEL DES COMPTEURS & BADGES RÉGIE
        // ====================================================================
        function computeRoomCapacitySnapshot() {
            var lim = getActiveRoomLimits();
            var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
            var tMap = (typeof globalTeams !== 'undefined' && globalTeams) ? globalTeams : {};

            var activePlayers = [];
            var waitlistedPlayers = [];
            var teamActiveCounts = {};
            var teamWaitCounts = {};

            Object.keys(pMap).forEach(function(uid) {
                var p = pMap[uid];
                if (!p || !p.name || p.name === 'undefined' || p.banned === true) return;
                var tName = (!lim.isSolo && p.teamName && p.teamName !== 'Solo') ? p.teamName : 'Solo';

                if (p.waitlisted === true) {
                    waitlistedPlayers.push({ uid: uid, team: tName, data: p });
                    if (tName !== 'Solo') teamWaitCounts[tName] = (teamWaitCounts[tName] || 0) + 1;
                } else if (p.active !== false) {
                    activePlayers.push({ uid: uid, team: tName, data: p });
                    if (tName !== 'Solo') teamActiveCounts[tName] = (teamActiveCounts[tName] || 0) + 1;
                }
            });

            waitlistedPlayers.sort(function(a, b) {
                var ta = a.data.waitlistAt || a.data.joinTimestamp || 0;
                var tb = b.data.waitlistAt || b.data.joinTimestamp || 0;
                return ta - tb;
            });

            var activeTeamKeys = [];
            var waitlistedTeamKeys = [];
            Object.keys(tMap).forEach(function(k) {
                if (k === 'Solo') return;
                var t = tMap[k];
                if (!t || t.banned === true) return;
                var aC = teamActiveCounts[k] || 0;
                var wC = teamWaitCounts[k] || 0;
                var graceUntil = mjCreatedTeamGrace[k] || 0;
                if (t.waitlisted === true || (aC === 0 && wC > 0)) {
                    waitlistedTeamKeys.push(k);
                } else if (t.active !== false && (aC > 0 || Date.now() < graceUntil)) {
                    activeTeamKeys.push(k);
                }
            });

            return {
                limits: lim,
                activePlayersCount: activePlayers.length,
                waitlistedPlayers: waitlistedPlayers,
                activeTeamKeys: activeTeamKeys,
                waitlistedTeamKeys: waitlistedTeamKeys,
                teamActiveCounts: teamActiveCounts,
                teamWaitCounts: teamWaitCounts
            };
        }

        function refreshLiveQuotaBadges() {
            injectDashboardQueueElements();
            var snap = computeRoomCapacitySnapshot();
            var lim = snap.limits;

            var bp = document.getElementById('badge-limit-players');
            var bt = document.getElementById('badge-limit-teams');
            var bpt = document.getElementById('badge-limit-per-team');
            var bw = document.getElementById('badge-waitlist-count');

            if (bp) {
                if (lim.maxPlayers > 0) {
                    bp.style.display = 'inline-block';
                    bp.innerText = '👥 ' + snap.activePlayersCount + '/' + lim.maxPlayers + ' Joueurs';
                    bp.className = 'mj-quota-badge ' + (snap.activePlayersCount >= lim.maxPlayers ? 'mj-quota-full' : 'mj-quota-ok');
                } else {
                    bp.style.display = 'none';
                }
            }

            if (bt) {
                if (!lim.isSolo && lim.maxTeams > 0) {
                    bt.style.display = 'inline-block';
                    bt.innerText = '🛡️ ' + snap.activeTeamKeys.length + '/' + lim.maxTeams + ' Équipes';
                    bt.className = 'mj-quota-badge ' + (snap.activeTeamKeys.length >= lim.maxTeams ? 'mj-quota-full' : 'mj-quota-ok');
                } else {
                    bt.style.display = 'none';
                }
            }

            if (bpt) {
                if (!lim.isSolo && lim.maxPlayersPerTeam > 0) {
                    bpt.style.display = 'inline-block';
                    bpt.innerText = '👤 Max ' + lim.maxPlayersPerTeam + '/éq.';
                    bpt.className = 'mj-quota-badge mj-quota-ok';
                } else {
                    bpt.style.display = 'none';
                }
            }

            var totalWaiting = snap.waitlistedPlayers.length;
            if (bw) {
                if (totalWaiting > 0) {
                    bw.style.display = 'inline-block';
                    bw.innerText = '⏳ ' + totalWaiting + ' en attente';
                } else {
                    bw.style.display = 'none';
                }
            }
        }

        // ====================================================================
        // 3. MOTEUR D'ARBITRAGE FIFO & REMPLACEMENT AUTOMATIQUE (PLAYERS/TEAMS)
        // ====================================================================
        function scheduleQueueArbitration(delayMs) {
            if (arbitratorTimer) clearTimeout(arbitratorTimer);
            arbitratorTimer = setTimeout(runMjQueueArbitrator, typeof delayMs === 'number' ? delayMs : 220);
        }

        function runMjQueueArbitrator() {
            arbitratorTimer = null;
            if (isArbitrating) return;
            if (window.isSandboxMode) {
                refreshLiveQuotaBadges();
                return;
            }
            if (!mjConnected) return;
            if (typeof roomID === 'undefined' || !roomID || typeof roomRef === 'undefined' || !roomRef) return;

            var dash = document.getElementById('screen-dashboard');
            if (!dash || dash.style.display === 'none' || dash.classList.contains('readonly-mode')) return;
            if (typeof currentGameState !== 'undefined' && (currentGameState === 'endGame' || currentGameState === 'closing')) return;

            isArbitrating = true;
            try {
                var lim = getActiveRoomLimits();
                var pMap = (typeof allPlayersData !== 'undefined' && allPlayersData) ? allPlayersData : {};
                var tMap = (typeof globalTeams !== 'undefined' && globalTeams) ? globalTeams : {};
                var nowServer = Date.now() + mjServerOffset;

                var rootUpdates = {};
                var hasUpdates = false;
                var promotedNames = [];

                // A. Nettoyage des joueurs en file d'attente qui ont verrouillé/fermé leur téléphone (> 9.5s)
                Object.keys(pMap).forEach(function(uid) {
                    var p = pMap[uid];
                    if (!p || p.waitlisted !== true) return;
                    if (p.banned === true) {
                        rootUpdates['players/' + uid + '/waitlisted'] = null;
                        rootUpdates['players/' + uid + '/waitlistReason'] = null;
                        hasUpdates = true;
                        return;
                    }
                    var beat = (typeof p.lastSeen === 'number') ? p.lastSeen : (p.waitlistAt || 0);
                    if (beat > 0 && (nowServer - beat) > WAITLIST_STALE_MS) {
                        p.waitlisted = false;
                        rootUpdates['players/' + uid + '/waitlisted'] = null;
                        rootUpdates['players/' + uid + '/waitlistReason'] = null;
                        hasUpdates = true;
                    }
                });

                // B. Comptage précis des joueurs actifs et en attente
                var activeList = [];
                var waitList = [];
                var teamActCnt = {};
                var teamWaitCnt = {};
                var teamEarliestWait = {};
                var teamHasCap = {};

                Object.keys(pMap).forEach(function(uid) {
                    var p = pMap[uid];
                    if (!p || !p.name || p.name === 'undefined' || p.banned === true) return;
                    var tName = (!lim.isSolo && p.teamName && p.teamName !== 'Solo') ? p.teamName : 'Solo';

                    if (tName !== 'Solo' && p.isCaptain) {
                        teamHasCap[tName] = true;
                    }

                    if (p.waitlisted === true) {
                        var wTs = p.waitlistAt || p.joinTimestamp || nowServer;
                        waitList.push({ uid: uid, team: tName, wTs: wTs, p: p });
                        if (tName !== 'Solo') {
                            teamWaitCnt[tName] = (teamWaitCnt[tName] || 0) + 1;
                            if (!teamEarliestWait[tName] || wTs < teamEarliestWait[tName]) {
                                teamEarliestWait[tName] = wTs;
                            }
                        }
                    } else if (p.active !== false) {
                        var joinOrd = p.reconnectedAt || p.joinTimestamp || 0;
                        activeList.push({ uid: uid, team: tName, joinOrd: joinOrd, p: p });
                        if (tName !== 'Solo') {
                            teamActCnt[tName] = (teamActCnt[tName] || 0) + 1;
                        }
                    }
                });

                // C. Mise en attente / sommeil des équipes tombées à 0 joueur actif
                var activeTeamSet = {};
                Object.keys(tMap).forEach(function(k) {
                    if (k === 'Solo') return;
                    var t = tMap[k];
                    if (!t || t.banned === true) return;
                    var aC = teamActCnt[k] || 0;
                    var wC = teamWaitCnt[k] || 0;
                    var inGrace = (Date.now() < (mjCreatedTeamGrace[k] || 0));

                    if (aC > 0 || (t.active !== false && !t.waitlisted && inGrace)) {
                        activeTeamSet[k] = true;
                        if (t.waitlisted === true || t.autoSleeping === true) {
                            rootUpdates['teams/' + k + '/waitlisted'] = null;
                            rootUpdates['teams/' + k + '/waitlistAt'] = null;
                            rootUpdates['teams/' + k + '/autoSleeping'] = null;
                            hasUpdates = true;
                        }
                    } else if (wC > 0) {
                        // Équipe avec 0 actif mais des membres en file d'attente -> l'équipe est en file d'attente
                        if (t.waitlisted !== true) {
                            rootUpdates['teams/' + k + '/waitlisted'] = true;
                            rootUpdates['teams/' + k + '/waitlistAt'] = teamEarliestWait[k] || nowServer;
                            hasUpdates = true;
                        }
                    } else {
                        // 0 joueur actif et 0 joueur en attente : nettoie un éventuel drapeau waitlisted orphelin
                        if (t.waitlisted === true) {
                            rootUpdates['teams/' + k + '/waitlisted'] = null;
                            rootUpdates['teams/' + k + '/waitlistAt'] = null;
                            hasUpdates = true;
                        }
                        if (lim.maxTeams > 0 && t.active !== false && !inGrace && t.autoSleeping !== true) {
                            rootUpdates['teams/' + k + '/autoSleeping'] = true;
                            hasUpdates = true;
                        }
                    }
                });

                var activeTeamsCount = Object.keys(activeTeamSet).length;
                var curActPlayers = activeList.length;

                // D. Filet de sécurité Anti-Débordement (si 2 joueurs ont scanné à la même milliseconde)
                // 1) Dépassement Joueurs max par équipe
                if (!lim.isSolo && lim.maxPlayersPerTeam > 0) {
                    Object.keys(teamActCnt).forEach(function(tName) {
                        if (teamActCnt[tName] > lim.maxPlayersPerTeam) {
                            var members = activeList.filter(function(item) {
                                return item.team === tName && item.uid !== currentBuzzerId && !item.p.manualVipAdmit;
                            }).sort(function(a, b) { return b.joinOrd - a.joinOrd; });

                            while (teamActCnt[tName] > lim.maxPlayersPerTeam && members.length > 0) {
                                var late = members.shift();
                                teamActCnt[tName]--;
                                curActPlayers--;
                                activeList = activeList.filter(function(x) { return x.uid !== late.uid; });
                                rootUpdates['players/' + late.uid + '/active'] = false;
                                rootUpdates['players/' + late.uid + '/waitlisted'] = true;
                                rootUpdates['players/' + late.uid + '/waitlistAt'] = late.p.waitlistAt || nowServer;
                                rootUpdates['players/' + late.uid + '/waitlistReason'] = 'team_full';
                                hasUpdates = true;
                            }
                        }
                    });
                }

                // 2) Dépassement Équipes max actives
                if (!lim.isSolo && lim.maxTeams > 0 && activeTeamsCount > lim.maxTeams) {
                    var activeTeamsArr = Object.keys(activeTeamSet).map(function(k) {
                        var members = activeList.filter(function(x) { return x.team === k; });
                        var latestJoin = 0;
                        var hasBz = false;
                        var hasVip = false;
                        members.forEach(function(m) {
                            if (m.joinOrd > latestJoin) latestJoin = m.joinOrd;
                            if (m.uid === currentBuzzerId) hasBz = true;
                            if (m.p.manualVipAdmit) hasVip = true;
                        });
                        return { key: k, latestJoin: latestJoin, hasBz: hasBz, hasVip: hasVip, members: members };
                    }).filter(function(tObj) { return !tObj.hasBz && !tObj.hasVip; })
                      .sort(function(a, b) { return b.latestJoin - a.latestJoin; });

                    while (activeTeamsCount > lim.maxTeams && activeTeamsArr.length > 0) {
                        var demoteTeam = activeTeamsArr.shift();
                        delete activeTeamSet[demoteTeam.key];
                        activeTeamsCount--;
                        rootUpdates['teams/' + demoteTeam.key + '/waitlisted'] = true;
                        rootUpdates['teams/' + demoteTeam.key + '/waitlistAt'] = nowServer;
                        demoteTeam.members.forEach(function(m) {
                            curActPlayers--;
                            teamActCnt[demoteTeam.key] = Math.max(0, (teamActCnt[demoteTeam.key] || 1) - 1);
                            activeList = activeList.filter(function(x) { return x.uid !== m.uid; });
                            rootUpdates['players/' + m.uid + '/active'] = false;
                            rootUpdates['players/' + m.uid + '/waitlisted'] = true;
                            rootUpdates['players/' + m.uid + '/waitlistAt'] = m.p.waitlistAt || nowServer;
                            rootUpdates['players/' + m.uid + '/waitlistReason'] = 'teams_max';
                        });
                        hasUpdates = true;
                    }
                }

                // 3) Dépassement Joueurs max global dans la salle
                if (lim.maxPlayers > 0 && curActPlayers > lim.maxPlayers) {
                    var candidates = activeList.filter(function(item) {
                        return item.uid !== currentBuzzerId && !item.p.manualVipAdmit;
                    }).sort(function(a, b) { return b.joinOrd - a.joinOrd; });

                    while (curActPlayers > lim.maxPlayers && candidates.length > 0) {
                        var extra = candidates.shift();
                        curActPlayers--;
                        if (extra.team !== 'Solo') {
                            teamActCnt[extra.team] = Math.max(0, (teamActCnt[extra.team] || 1) - 1);
                            if (teamActCnt[extra.team] === 0 && activeTeamSet[extra.team]) {
                                delete activeTeamSet[extra.team];
                                activeTeamsCount--;
                                rootUpdates['teams/' + extra.team + '/waitlisted'] = true;
                                rootUpdates['teams/' + extra.team + '/waitlistAt'] = nowServer;
                            }
                        }
                        rootUpdates['players/' + extra.uid + '/active'] = false;
                        rootUpdates['players/' + extra.uid + '/waitlisted'] = true;
                        rootUpdates['players/' + extra.uid + '/waitlistAt'] = extra.p.waitlistAt || nowServer;
                        rootUpdates['players/' + extra.uid + '/waitlistReason'] = 'room_full';
                        hasUpdates = true;
                    }
                }

                // E. Promotion FIFO automatique dès qu'une place (Joueur ou Équipe) est disponible !
                waitList.sort(function(a, b) { return a.wTs - b.wTs; });

                for (var i = 0; i < waitList.length; i++) {
                    var cand = waitList[i];
                    var uid = cand.uid;
                    var tName = cand.team;

                    // Vérifie d'abord la jauge globale de joueurs de la salle
                    if (lim.maxPlayers > 0 && curActPlayers >= lim.maxPlayers) {
                        if (cand.p.waitlistReason !== 'room_full') {
                            rootUpdates['players/' + uid + '/waitlistReason'] = 'room_full';
                            hasUpdates = true;
                        }
                        continue;
                    }

                    // Cas Solo (ou salle 100% Solo)
                    if (lim.isSolo || tName === 'Solo') {
                        curActPlayers++;
                        rootUpdates['players/' + uid + '/active'] = true;
                        rootUpdates['players/' + uid + '/waitlisted'] = null;
                        rootUpdates['players/' + uid + '/waitlistAt'] = null;
                        rootUpdates['players/' + uid + '/waitlistReason'] = null;
                        rootUpdates['players/' + uid + '/promotedAt'] = nowServer;
                        if (lim.isSolo && cand.p.teamName && cand.p.teamName !== 'Solo') {
                            rootUpdates['players/' + uid + '/teamName'] = 'Solo';
                            rootUpdates['players/' + uid + '/teamIcon'] = '';
                            rootUpdates['players/' + uid + '/isCaptain'] = false;
                        }
                        promotedNames.push(cand.p.name);
                        hasUpdates = true;
                        continue;
                    }

                    // Cas Équipe
                    var tObj = tMap[tName];
                    if (tObj && tObj.banned === true) continue;

                    var isTeamAlreadyActive = !!activeTeamSet[tName];
                    if (isTeamAlreadyActive) {
                        var curInTeam = teamActCnt[tName] || 0;
                        if (lim.maxPlayersPerTeam > 0 && curInTeam >= lim.maxPlayersPerTeam) {
                            if (cand.p.waitlistReason !== 'team_full') {
                                rootUpdates['players/' + uid + '/waitlistReason'] = 'team_full';
                                hasUpdates = true;
                            }
                            continue;
                        }
                        curActPlayers++;
                        teamActCnt[tName] = curInTeam + 1;
                        rootUpdates['players/' + uid + '/active'] = true;
                        rootUpdates['players/' + uid + '/waitlisted'] = null;
                        rootUpdates['players/' + uid + '/waitlistAt'] = null;
                        rootUpdates['players/' + uid + '/waitlistReason'] = null;
                        rootUpdates['players/' + uid + '/promotedAt'] = nowServer;
                        if (!teamHasCap[tName]) {
                            teamHasCap[tName] = true;
                            rootUpdates['players/' + uid + '/isCaptain'] = true;
                        }
                        promotedNames.push(cand.p.name + ' (' + tName + ')');
                        hasUpdates = true;
                    } else {
                        // L'équipe du joueur n'est pas encore active : vérifie le quota d'équipes max
                        if (lim.maxTeams > 0 && activeTeamsCount >= lim.maxTeams) {
                            if (cand.p.waitlistReason !== 'teams_max') {
                                rootUpdates['players/' + uid + '/waitlistReason'] = 'teams_max';
                                hasUpdates = true;
                            }
                            continue;
                        }
                        // On active l'équipe ET ce premier membre (les coéquipiers suivants dans waitList suivront dans la foulée !)
                        activeTeamSet[tName] = true;
                        activeTeamsCount++;
                        curActPlayers++;
                        teamActCnt[tName] = 1;

                        rootUpdates['teams/' + tName + '/active'] = true;
                        rootUpdates['teams/' + tName + '/waitlisted'] = null;
                        rootUpdates['teams/' + tName + '/waitlistAt'] = null;
                        rootUpdates['teams/' + tName + '/autoSleeping'] = null;
                        rootUpdates['teams/' + tName + '/frozenScore'] = null;

                        rootUpdates['players/' + uid + '/active'] = true;
                        rootUpdates['players/' + uid + '/waitlisted'] = null;
                        rootUpdates['players/' + uid + '/waitlistAt'] = null;
                        rootUpdates['players/' + uid + '/waitlistReason'] = null;
                        rootUpdates['players/' + uid + '/promotedAt'] = nowServer;
                        if (!teamHasCap[tName]) {
                            teamHasCap[tName] = true;
                            rootUpdates['players/' + uid + '/isCaptain'] = true;
                        }
                        promotedNames.push(cand.p.name + ' (Équipe ' + tName + ' activée)');
                        hasUpdates = true;
                    }
                }

                if (hasUpdates) {
                    roomRef.update(rootUpdates).then(function() {
                        isArbitrating = false;
                        if (promotedNames.length > 0 && typeof logEvent === 'function') {
                            logEvent('SYSTEM', '⏳➔🟢 Entrée auto depuis la file d\'attente : ' + promotedNames.join(', '));
                        }
                        refreshLiveQuotaBadges();
                    }).catch(function() {
                        isArbitrating = false;
                    });
                } else {
                    isArbitrating = false;
                    refreshLiveQuotaBadges();
                }
            } catch (err) {
                isArbitrating = false;
            }
        }

        // Action manuelle VIP côté MJ : faire entrer un joueur ou une équipe immédiatement
        window.admitWaitlistedPlayerNow = function(uid) {
            if (!uid || typeof roomRef === 'undefined' || !roomRef || typeof allPlayersData === 'undefined') return;
            var p = allPlayersData[uid];
            if (!p) return;
            var upd = {};
            upd['players/' + uid + '/active'] = true;
            upd['players/' + uid + '/waitlisted'] = null;
            upd['players/' + uid + '/waitlistAt'] = null;
            upd['players/' + uid + '/waitlistReason'] = null;
            upd['players/' + uid + '/manualVipAdmit'] = true;
            upd['players/' + uid + '/promotedAt'] = firebase.database.ServerValue.TIMESTAMP;
            if (p.teamName && p.teamName !== 'Solo') {
                upd['teams/' + p.teamName + '/active'] = true;
                upd['teams/' + p.teamName + '/waitlisted'] = null;
                upd['teams/' + p.teamName + '/waitlistAt'] = null;
                upd['teams/' + p.teamName + '/autoSleeping'] = null;
            }
            if (typeof logEvent === 'function') {
                logEvent('SYSTEM', '⚡ MJ a fait entrer manuellement depuis la file d\'attente : ' + (p.name || uid));
            }
            roomRef.update(upd);
        };

        window.admitWaitlistedTeamNow = function(teamName) {
            if (!teamName || typeof roomRef === 'undefined' || !roomRef || typeof allPlayersData === 'undefined') return;
            var upd = {};
            upd['teams/' + teamName + '/active'] = true;
            upd['teams/' + teamName + '/waitlisted'] = null;
            upd['teams/' + teamName + '/waitlistAt'] = null;
            upd['teams/' + teamName + '/autoSleeping'] = null;

            var lim = getActiveRoomLimits();
            var admittedInTeam = 0;
            Object.keys(allPlayersData).forEach(function(uid) {
                var p = allPlayersData[uid];
                if (p && p.teamName === teamName && p.waitlisted === true && !p.banned) {
                    if (lim.maxPlayersPerTeam > 0 && admittedInTeam >= lim.maxPlayersPerTeam) return;
                    admittedInTeam++;
                    upd['players/' + uid + '/active'] = true;
                    upd['players/' + uid + '/waitlisted'] = null;
                    upd['players/' + uid + '/waitlistAt'] = null;
                    upd['players/' + uid + '/waitlistReason'] = null;
                    upd['players/' + uid + '/manualVipAdmit'] = true;
                    upd['players/' + uid + '/promotedAt'] = firebase.database.ServerValue.TIMESTAMP;
                }
            });
            if (typeof logEvent === 'function') {
                logEvent('SYSTEM', '⚡ MJ a activé manuellement l\'équipe en attente : ' + teamName);
            }
            roomRef.update(upd);
        };

        // ====================================================================
        // 4. SURCHARGE PROPRE DE renderLobby & renderTeamLobby (ONGLET ATTENTE)
        // ====================================================================
        function formatWaitReasonLabel(reason, teamName) {
            if (reason === 'team_full') return 'Équipe « ' + (teamName || '') + ' » complète';
            if (reason === 'teams_max') return 'Quota d\'équipes atteint' + (teamName && teamName !== 'Solo' ? (' (' + teamName + ')') : '');
            return 'Salle complète';
        }

        if (typeof window.renderLobby === 'function') {
            var origRenderLobby = window.renderLobby;
            window.renderLobby = function() {
                injectDashboardQueueElements();
                // Extrait temporairement les joueurs en file d'attente de allPlayersData pour que renderLobby natif
                // ne les mélange pas aux joueurs "🟠 Inactifs / Partis" !
                var savedWaiters = {};
                var waitArr = [];
                if (typeof allPlayersData !== 'undefined' && allPlayersData) {
                    Object.keys(allPlayersData).forEach(function(uid) {
                        var p = allPlayersData[uid];
                        if (p && p.waitlisted === true && !p.banned) {
                            savedWaiters[uid] = p;
                            waitArr.push({ uid: uid, data: p });
                            delete allPlayersData[uid];
                        }
                    });
                }

                try {
                    origRenderLobby.apply(this, arguments);
                } finally {
                    Object.keys(savedWaiters).forEach(function(uid) {
                        allPlayersData[uid] = savedWaiters[uid];
                    });
                }

                // Met à jour le compteur Tous (incluant la file d'attente) et l'onglet ⏳ Attente
                var totalAllCount = (typeof allPlayersData !== 'undefined' && allPlayersData) ? Object.keys(allPlayersData).length : 0;
                var btnAll = document.getElementById('filter-btn-all');
                if (btnAll) btnAll.innerText = 'Tous (' + totalAllCount + ')';

                var btnWait = document.getElementById('filter-btn-waitlist');
                if (btnWait) {
                    btnWait.innerText = '⏳ Attente (' + waitArr.length + ')';
                    if (waitArr.length > 0) btnWait.classList.add('tab-pulse');
                    else btnWait.classList.remove('tab-pulse');
                }

                waitArr.sort(function(a, b) {
                    return (a.data.waitlistAt || a.data.joinTimestamp || 0) - (b.data.waitlistAt || b.data.joinTimestamp || 0);
                });

                var searchVal = document.getElementById('player-search') ? document.getElementById('player-search').value.trim().toLowerCase() : '';
                var wHtml = '';
                waitArr.forEach(function(item, idx) {
                    var d = item.data;
                    var safeName = d.name || 'Inconnu';
                    if (searchVal && safeName.toLowerCase().indexOf(searchVal) === -1) return;

                    var aH = (d.avatar && d.avatar.length > 20)
                        ? '<img src="' + d.avatar + '" style="width:20px;height:20px;border-radius:50%;object-fit:cover;flex-shrink:0;">'
                        : '<span style="font-size:1.1rem;flex-shrink:0;width:20px;text-align:center;">' + (d.avatar || '👤') + '</span>';
                    var crown = d.isCaptain ? '<span style="margin-left:4px;">👑</span>' : '';
                    var reasonTxt = formatWaitReasonLabel(d.waitlistReason, d.teamName);
                    var ptsBadge = (d.pts && d.pts > 0) ? (' • <b style="color:var(--accent);">' + d.pts + ' pts</b>') : '';

                    wHtml += [
                        '<div class="score-row grid-player" style="border:1px solid rgba(250,204,21,0.45); background:rgba(245,158,11,0.10);">',
                        '  <div class="grid-cell-center"><span class="waitlist-rank-pill">#' + (idx + 1) + '</span></div>',
                        '  <div class="grid-cell-left" style="gap:6px; width:100%; display:flex;">' + aH + '<b style="overflow:hidden;text-overflow:ellipsis;">' + safeName + crown + '</b></div>',
                        '  <div class="grid-cell-left" style="font-size:0.74rem; color:#fde68a; overflow:hidden; text-overflow:ellipsis;">' + reasonTxt + ptsBadge + '</div>',
                        '  <div class="grid-cell-center"><button type="button" class="btn-vip-admit" onclick="window.admitWaitlistedPlayerNow(\'' + item.uid + '\')" title="Forcer l\'entrée immédiate de ce joueur">⚡ Entrer</button></div>',
                        '  <div class="player-controls"><button class="dropdown-btn" onclick="openPlayerMenu(event, \'' + item.uid + '\')">⋮</button></div>',
                        '</div>'
                    ].join('');
                });

                var wSec = document.getElementById('waitlist-section');
                var wList = document.getElementById('waitlist-list');
                var sl = document.getElementById('score-list');
                var is = document.getElementById('inactive-section');
                var bs = document.getElementById('banned-section');

                if (wList) {
                    wList.innerHTML = wHtml || '<div style="font-size:0.82rem; color:#cbd5e1; font-style:italic; padding:6px;">Aucun joueur en liste d\'attente.</div>';
                }

                if (wSec) {
                    if (typeof currentPlayerFilter !== 'undefined' && currentPlayerFilter === 'waitlist') {
                        wSec.style.display = 'block';
                        if (sl) sl.style.display = 'none';
                        if (is) is.style.display = 'none';
                        if (bs) bs.style.display = 'none';
                    } else if (typeof currentPlayerFilter === 'undefined' || currentPlayerFilter === 'all') {
                        wSec.style.display = (waitArr.length > 0 && wHtml !== '') ? 'block' : 'none';
                    } else {
                        wSec.style.display = 'none';
                    }
                }

                refreshLiveQuotaBadges();
            };
        }

        if (typeof window.renderTeamLobby === 'function') {
            var origRenderTeamLobby = window.renderTeamLobby;
            window.renderTeamLobby = function() {
                injectDashboardQueueElements();
                var snap = computeRoomCapacitySnapshot();
                var lim = snap.limits;

                var btnWaitT = document.getElementById('tfilter-btn-waitlist');
                if (btnWaitT) {
                    btnWaitT.innerText = '⏳ Attente (' + snap.waitlistedTeamKeys.length + ')';
                    if (snap.waitlistedTeamKeys.length > 0) btnWaitT.classList.add('tab-pulse');
                    else btnWaitT.classList.remove('tab-pulse');
                }

                origRenderTeamLobby.apply(this, arguments);

                // Post-enrichissement visuel des lignes d'équipes (jauge X/Max par équipe, badge ⏳ Attente & filtre 'waitlist')
                var container = document.getElementById('mj-team-lobby-list');
                if (!container) return;

                var rows = container.querySelectorAll('.hub-line.grid-team');
                Array.prototype.forEach.call(rows, function(row) {
                    var arrowSpan = row.querySelector('.hub-arrow[id^="team-arrow-"]');
                    if (!arrowSpan) return;
                    var tKey = arrowSpan.id.replace('team-arrow-', '');
                    var tObj = (typeof globalTeams !== 'undefined' && globalTeams) ? globalTeams[tKey] : null;
                    if (!tObj) return;

                    var aC = snap.teamActiveCounts[tKey] || 0;
                    var wC = snap.teamWaitCounts[tKey] || 0;
                    var isWaitTeam = (snap.waitlistedTeamKeys.indexOf(tKey) !== -1);
                    var isSleeping = (!isWaitTeam && tObj.autoSleeping === true && aC === 0);

                    if (typeof currentMjTeamFilter !== 'undefined') {
                        if (currentMjTeamFilter === 'waitlist' && !isWaitTeam) {
                            row.style.display = 'none';
                            var detHide = document.getElementById('team-details-' + tKey);
                            if (detHide) detHide.style.display = 'none';
                            return;
                        }
                        if (currentMjTeamFilter === 'active' && (isWaitTeam || isSleeping)) {
                            row.style.display = 'none';
                            return;
                        }
                        if (currentMjTeamFilter === 'inactive' && isSleeping) {
                            row.style.display = '';
                        }
                    }

                    // Colonne État (2e cellule)
                    var cells = row.children;
                    if (cells && cells.length >= 3) {
                        if (isWaitTeam) {
                            cells[1].innerHTML = '<span title="Équipe en file d\'attente">⏳</span>';
                            row.style.border = '1px solid rgba(250,204,21,0.6)';
                            row.style.background = 'rgba(245,158,11,0.12)';
                        } else if (isSleeping) {
                            cells[1].innerHTML = '<span title="Équipe sans joueur actif (hors quota)">💤</span>';
                        }

                        // Enrichit le compteur de membres avec "/ Max" et les joueurs en attente
                        var statsSpan = cells[2].querySelector('span[style*="font-style:italic"]');
                        if (statsSpan) {
                            var extraParts = [];
                            if (lim.maxPlayersPerTeam > 0) {
                                var col = (aC >= lim.maxPlayersPerTeam) ? '#f87171' : 'var(--success)';
                                extraParts.push('<span style="color:' + col + '; font-weight:bold;">' + aC + '/' + lim.maxPlayersPerTeam + ' actifs</span>');
                            } else if (aC > 0) {
                                extraParts.push('<span style="color:var(--success); font-weight:bold;">' + aC + ' actif' + (aC > 1 ? 's' : '') + '</span>');
                            }
                            if (wC > 0) {
                                extraParts.push('<span style="color:#facc15; font-weight:bold;">⏳ ' + wC + ' att.</span>');
                            }
                            if (isSleeping) {
                                extraParts.push('<span style="color:#94a3b8;">En veille (0 actif)</span>');
                            }
                            if (extraParts.length > 0) {
                                statsSpan.innerHTML = 'Joueurs : ' + extraParts.join(', ');
                            }
                        }

                        // Bouton rapide "⚡ Activer" sur une équipe en file d'attente
                        if (isWaitTeam && cells[4] && !cells[4].querySelector('.btn-vip-admit')) {
                            var btnAdmitT = document.createElement('button');
                            btnAdmitT.type = 'button';
                            btnAdmitT.className = 'btn-vip-admit';
                            btnAdmitT.innerText = '⚡ Activer';
                            btnAdmitT.title = 'Activer immédiatement cette équipe et ses membres';
                            btnAdmitT.onclick = function(ev) {
                                ev.stopPropagation();
                                window.admitWaitlistedTeamNow(tKey);
                            };
                            cells[4].insertBefore(btnAdmitT, cells[4].firstChild);
                        }
                    }
                });

                refreshLiveQuotaBadges();
            };
        }

        // ====================================================================
        // 5. HOOKS SUR LES FONCTIONS NATIVES DE LA CONSOLE MJ
        // ====================================================================
        if (typeof window.toggleTeamLockUI === 'function') {
            var origToggleTeamLock = window.toggleTeamLockUI;
            window.toggleTeamLockUI = function(prefix) {
                var res = origToggleTeamLock.apply(this, arguments);
                syncLimitsVisibilityByMode(prefix);
                return res;
            };
        }

        if (typeof window.askMjNameAndCreate === 'function') {
            var origAskCreate = window.askMjNameAndCreate;
            window.askMjNameAndCreate = function() {
                injectLimitsStyles();
                var res = origAskCreate.apply(this, arguments);
                hydrateRoomModalLimits('new', { maxPlayers: 0, maxTeams: 0, maxPlayersPerTeam: 0 }, !!window.isTutoRunning);
                return res;
            };
        }

        if (typeof window.confirmCreateRoom === 'function') {
            var origConfirmCreate = window.confirmCreateRoom;
            window.confirmCreateRoom = function() {
                var caps = getCurrentMjSubscriptionCaps();
                var modeEl = document.getElementById('new-room-mode');
                var isSolo = !window.isTutoRunning && !!(modeEl && modeEl.value === 'solo_only');
                pendingCreateLimits = window.isTutoRunning
                    ? { maxPlayers: 0, maxTeams: 0, maxPlayersPerTeam: 0 }
                    : {
                        maxPlayers: readLimitFieldValue('new', 'players', caps.maxPlayers),
                        maxTeams: isSolo ? 0 : readLimitFieldValue('new', 'teams', caps.maxTeams),
                        maxPlayersPerTeam: isSolo ? 0 : readLimitFieldValue('new', 'per-team', caps.maxPlayersPerTeam)
                    };
                return origConfirmCreate.apply(this, arguments);
            };
        }

        if (typeof window.openRoomSettings === 'function') {
            var origOpenSettings = window.openRoomSettings;
            window.openRoomSettings = function() {
                injectLimitsStyles();
                var res = origOpenSettings.apply(this, arguments);
                var curSet = (typeof window.roomSettings !== 'undefined' && window.roomSettings) ? window.roomSettings : {};
                hydrateRoomModalLimits('edit', curSet, false);
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    roomRef.child('settings').once('value').then(function(snap) {
                        var sVal = snap.val() || {};
                        hydrateRoomModalLimits('edit', sVal, false);
                    }).catch(function() {});
                }
                return res;
            };
        }

        if (typeof window.saveRoomSettings === 'function') {
            var origSaveSettings = window.saveRoomSettings;
            window.saveRoomSettings = function() {
                var caps = getCurrentMjSubscriptionCaps();
                var modeEl = document.getElementById('edit-room-mode');
                var isSolo = !!(modeEl && modeEl.value === 'solo_only');
                var limObj = {
                    maxPlayers: readLimitFieldValue('edit', 'players', caps.maxPlayers),
                    maxTeams: isSolo ? 0 : readLimitFieldValue('edit', 'teams', caps.maxTeams),
                    maxPlayersPerTeam: isSolo ? 0 : readLimitFieldValue('edit', 'per-team', caps.maxPlayersPerTeam)
                };
                var res = origSaveSettings.apply(this, arguments);
                if (!window.roomSettings) window.roomSettings = {};
                window.roomSettings.maxPlayers = limObj.maxPlayers;
                window.roomSettings.maxTeams = limObj.maxTeams;
                window.roomSettings.maxPlayersPerTeam = limObj.maxPlayersPerTeam;
                if (!window.isSandboxMode && typeof roomRef !== 'undefined' && roomRef) {
                    roomRef.child('settings').update(limObj).then(function() {
                        scheduleQueueArbitration(80);
                    }).catch(function() {});
                }
                refreshLiveQuotaBadges();
                return res;
            };
        }

        // Quand le MJ crée manuellement une équipe avec ➕, accorde 60s de grâce même à 0 joueur
        if (typeof window.saveTeamFromModal === 'function') {
            var origSaveTeamModal = window.saveTeamFromModal;
            window.saveTeamFromModal = function() {
                var tInp = document.getElementById('modal-t-name');
                var tName = tInp ? tInp.value.trim() : '';
                if (tName) mjCreatedTeamGrace[tName] = Date.now() + 60000;
                return origSaveTeamModal.apply(this, arguments);
            };
        }

        // Hooks Super Admin (lecture & sauvegarde des plafonds d'abonnement par compte MJ)
        if (typeof window.updateMjDetailsView === 'function') {
            var origUpdateSaView = window.updateMjDetailsView;
            window.updateMjDetailsView = function() {
                injectLimitsStyles();
                injectSuperAdminQuotaBox();
                var res = origUpdateSaView.apply(this, arguments);
                if (typeof targetMjUid !== 'undefined' && targetMjUid && typeof allUsersData !== 'undefined' && allUsersData[targetMjUid]) {
                    var u = allUsersData[targetMjUid];
                    var pIn = document.getElementById('sa-det-max-players');
                    var tIn = document.getElementById('sa-det-max-teams');
                    var ptIn = document.getElementById('sa-det-max-per-team');
                    if (pIn) pIn.value = toPosInt(u.subMaxPlayers);
                    if (tIn) tIn.value = toPosInt(u.subMaxTeams);
                    if (ptIn) ptIn.value = toPosInt(u.subMaxPerTeam);
                }
                return res;
            };
        }

        if (typeof window.saveSAMjDetails === 'function') {
            var origSaveSaDetails = window.saveSAMjDetails;
            window.saveSAMjDetails = function() {
                var uidTarget = (typeof targetMjUid !== 'undefined') ? targetMjUid : null;
                var subQuotas = null;
                if (uidTarget) {
                    var pIn = document.getElementById('sa-det-max-players');
                    var tIn = document.getElementById('sa-det-max-teams');
                    var ptIn = document.getElementById('sa-det-max-per-team');
                    subQuotas = {
                        subMaxPlayers: toPosInt(pIn ? pIn.value : 0),
                        subMaxTeams: toPosInt(tIn ? tIn.value : 0),
                        subMaxPerTeam: toPosInt(ptIn ? ptIn.value : 0)
                    };
                }
                var res = origSaveSaDetails.apply(this, arguments);
                if (uidTarget && subQuotas && typeof db !== 'undefined' && db) {
                    db.ref('users/' + uidTarget).update(subQuotas).catch(function() {});
                }
                return res;
            };
        }

        // Affiche aussi les plafonds éventuels dans la liste Super Admin
        if (typeof window.renderSAMjList === 'function') {
            var origRenderSaList = window.renderSAMjList;
            window.renderSAMjList = function() {
                var res = origRenderSaList.apply(this, arguments);
                var cont = document.getElementById('sa-mj-list');
                if (!cont || typeof allUsersData === 'undefined') return res;
                var rows = cont.querySelectorAll('.score-row');
                var uids = Object.keys(allUsersData);
                Array.prototype.forEach.call(rows, function(r, idx) {
                    var uid = uids[idx];
                    var u = uid ? allUsersData[uid] : null;
                    if (!u || u.email === 'contact@prestapuce.com') return;
                    var tags = [];
                    if (toPosInt(u.subMaxPlayers) > 0) tags.push('👥 Max ' + toPosInt(u.subMaxPlayers));
                    if (toPosInt(u.subMaxTeams) > 0) tags.push('🛡️ Max ' + toPosInt(u.subMaxTeams) + ' éq.');
                    if (toPosInt(u.subMaxPerTeam) > 0) tags.push('👤 ' + toPosInt(u.subMaxPerTeam) + '/éq.');
                    if (tags.length > 0 && r.firstElementChild) {
                        var sm = document.createElement('div');
                        sm.style.cssText = 'font-size:0.72rem; color:#facc15; margin-top:2px; font-weight:700;';
                        sm.innerText = 'Forfait : ' + tags.join(' • ');
                        r.firstElementChild.appendChild(sm);
                    }
                });
                return res;
            };
        }

        function attachRoomQueueWatchers(rRef, idStr, isArchived) {
            if (!rRef || isArchived || watchedRoomKey === String(idStr)) return;
            watchedRoomKey = String(idStr);

            rRef.child('players').on('value', function() {
                scheduleQueueArbitration(180);
            });
            rRef.child('teams').on('value', function() {
                scheduleQueueArbitration(200);
            });
            rRef.child('settings').on('value', function() {
                refreshLiveQuotaBadges();
                scheduleQueueArbitration(150);
            });
        }

        if (typeof window.launchDashboard === 'function') {
            var origLaunchDashLim = window.launchDashboard;
            window.launchDashboard = function(id, mjNameArg, eventNameArg, isArchivedArg) {
                injectLimitsStyles();
                injectDashboardQueueElements();
                watchedRoomKey = '';
                var res = origLaunchDashLim.apply(this, arguments);
                if (typeof roomRef !== 'undefined' && roomRef) {
                    if (pendingCreateLimits !== null && !isArchivedArg) {
                        var initLim = pendingCreateLimits;
                        pendingCreateLimits = null;
                        if (!window.roomSettings) window.roomSettings = {};
                        window.roomSettings.maxPlayers = initLim.maxPlayers;
                        window.roomSettings.maxTeams = initLim.maxTeams;
                        window.roomSettings.maxPlayersPerTeam = initLim.maxPlayersPerTeam;
                        roomRef.child('settings').update(initLim).catch(function() {});
                    }
                    attachRoomQueueWatchers(roomRef, id, isArchivedArg === true);
                }
                setTimeout(refreshLiveQuotaBadges, 200);
                return res;
            };
        }

        // Boucle périodique légère (2.5s) pour purger les attentes expirées et promouvoir immédiatement
        setInterval(function() {
            runMjQueueArbitrator();
        }, 2500);

        injectLimitsStyles();
        injectLimitsIntoRoomModal('new');
        injectLimitsIntoRoomModal('edit');
        injectSuperAdminQuotaBox();
        injectDashboardQueueElements();
    }

    function bootMjLimitsPatch() {
        if (document.getElementById('screen-dashboard') && document.getElementById('mj-team-lobby-list') && typeof window.launchDashboard === 'function') {
            initMjLimitsAndQueueModule();
        }
    }

    if (document.readyState === 'loading') {
        origDocAddEvent('DOMContentLoaded', bootMjLimitsPatch, false);
    } else {
        bootMjLimitsPatch();
    }
})();
