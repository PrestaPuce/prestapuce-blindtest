/* ============================================================================
 * MODULE MANUEL PRO INTERACTIF — patch-guide.js (v1.033)
 * - Documentation complète de la Télécommande « 📺 Écran 2 », Carte de Projection
 *   Plein Écran (1 clic / Entrée), Touche Échap maintenue en Fenêtre sur Écran 2,
 *   Mini-Moniteur 16:9 « Retour Régie » & Duplication Écran 1
 * - Guide de déblocage Pop-up multi-navigateurs (Chrome, Safari Mac, Edge, Firefox)
 * - Nouvelles options : « 📸 Photo obligatoire », « 🔊 Son Buzz : ON/OFF »,
 *   masquage « Solo » en 100% Solo, fermeture auto des modales & « 🧹 Reset Tour »
 * ============================================================================ */
(function() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__BUZ_GUIDE_PATCH_LOADED) return;
    window.__BUZ_GUIDE_PATCH_LOADED = true;

    function applyGuideV1032Enhancements() {
        var ver = (typeof APP_CONFIG !== 'undefined' && APP_CONFIG.VERSIONS && APP_CONFIG.VERSIONS.GUIDE)
            ? String(APP_CONFIG.VERSIONS.GUIDE).replace(new RegExp('^v', 'i'), '')
            : '1.033';

        document.title = "Guide d'utilisation Pro - Presta'Puce (v" + ver + ")";
        var vs = document.getElementById('display-guide-version');
        if (vs) vs.innerText = '• v' + ver;

        // 1. Barre de recherche enrichie
        var sInp = document.getElementById('search-input');
        if (sInp) {
            sInp.placeholder = 'Rechercher une aide (ex: Écran 2, Pop-up, Safari, Photo, Son Buzz, Reset Tour...) + Entrée';
        }

        // 2. ONGLET 1 : Mise à jour des 4 cartes Écosystème (sans toucher au cinéma Canvas ni aux photos HD)
        var ecoSection = document.querySelector('#pane-eco .section-box.guide-block');
        if (ecoSection) {
            ecoSection.setAttribute('data-keywords', 'ecrans ecosysteme tv videoprojecteur ecran 2 retour regie duplication telecommande remote smartphone son buzz photo obligatoire');
            var ecoCards = ecoSection.querySelectorAll('.grid-2 .info-card');
            if (ecoCards.length >= 4) {
                ecoCards[0].innerHTML = [
                    '<h4>💻 1. La Console MJ (Votre ordinateur de régie)</h4>',
                    '<p>Votre cockpit complet : jingle <b>🔊 Son Buzz</b> + double flash lumineux à chaque prise de main, option <b>📸 Photo obligatoire</b>, bouton <b>🧹 Reset Tour</b>, détection temps réel des téléphones en veille et simulateur <b>🎓 Bac à Sable</b>.</p>'
                ].join('');
                ecoCards[1].innerHTML = [
                    '<h4>📺 2. L\'Écran Géant « Scores » &amp; Pilotage Écran 2</h4>',
                    '<p>Pilotage à l\'aveugle depuis votre PC : <b>Carte de Projection Plein Écran sans bordure</b> (1 clic ou touche <b>Entrée</b>), <b>Mini-Retour Régie 16:9</b> déplaçable, <b>Duplication Écran 1</b>, Zoom QR à distance et touche <b>Échap</b> maintenue en fenêtre sur l\'Écran 2 !</p>'
                ].join('');
                ecoCards[3].innerHTML = [
                    '<h4>⚡ 4. Le Buzzer des Joueurs (Smartphones du public)</h4>',
                    '<p>Zéro appli à télécharger : scan QR en 3 secondes, selfie compressé (ou imposé si <b>📸 Photo obligatoire</b> est actif), affichage épuré (sans mention « Solo » inutile en <b>100 % Solo</b>) et présence temps réel ultra-fiable sur Android &amp; iPhone.</p>'
                ].join('');
            }
        }

        // 3. ONGLET 2 : Ajout de la 5e catégorie « 📺 Écran 2 & Retour Vidéo » + enrichissement de ALL_BUTTONS
        if (typeof ALL_BUTTONS !== 'undefined' && Array.isArray(ALL_BUTTONS)) {
            // Retire l'ancien bouton b_scores générique (remplacé par la catégorie complète Écran 2)
            for (var i = ALL_BUTTONS.length - 1; i >= 0; i--) {
                if (ALL_BUTTONS[i].id === 'b_scores') {
                    ALL_BUTTONS.splice(i, 1);
                }
            }

            // Met à jour les boutons existants (Règles, Supprimer, et terminologie « Tour » dans Arbitrage)
            var updatesById = {
                'b_rules': {
                    title: 'Modifier les Règles & la Photo Obligatoire en Pleine Soirée',
                    mj: 'Permet de changer en direct le Parcours (Rapide/Complet), le Mode (Mixte / 100% Solo / 100% Équipes), la Règle de Blocage et l\'option « 📸 Photo obligatoire ».',
                    tv: 'En mode 100 % Solo, masque automatiquement toute mention « Solo » sous le pseudo lors d\'une prise de main sur la Console MJ et sur l\'encart vert géant TV.',
                    ph: 'Les téléphones s\'adaptent immédiatement : si vous activez Photo obligatoire entre deux tours, les joueurs avec un émoji sont invités à prendre un selfie !'
                },
                'b_del': {
                    title: 'Destruction Sécurisée (Maintien 5s) & Nettoyage Intégral',
                    mj: 'Maintenez enfoncé 5 secondes complètes : sauvegarde le palmarès fidélité, ferme automatiquement 100 % des modales/menus ouverts, replie le mini-retour et vous ramène sur un accueil propre.',
                    tv: 'Ferme automatiquement la fenêtre Écran Scores de la salle supprimée pour ne jamais laisser un ancien tableau affiché.',
                    ph: 'Affiche l\'écran de clôture aux invités et les redirige vers votre site web ou vos réseaux sociaux.'
                },
                'a_open': {
                    title: 'Libérer la main pour un nouveau Tour',
                    mj: 'Nettoie automatiquement les blocages du tour précédent, coupe toute alerte sonore/visuelle en cours et arme l\'écoute au millième de seconde.',
                    tv: 'Retire l\'encart du buzzeur précédent pour laisser le classement général parfaitement lisible.',
                    ph: 'Tous les téléphones actifs passent instantanément au VERT pulsant (« BUZZEZ ! ») !'
                },
                'a_p3': {
                    title: 'Réponse Complète (+3 pts) & Fin du Tour',
                    mj: 'Ajoute 3 points au joueur (et à son équipe) et referme l\'encart d\'arbitrage pour préparer le prochain tour.',
                    tv: 'Déclenche l\'animation géante « +3 » et reclasse immédiatement le joueur ou son clan.',
                    ph: 'Tous les téléphones repassent au ROUGE (« Tiens-toi prêt pour le prochain tour ! »).'
                },
                'a_p1': {
                    title: 'Bonne Réponse (+1 pt) & Fin du Tour',
                    mj: 'Ajoute 1 point au joueur et clôt le tour en cours.',
                    tv: 'Fait flasher le compteur de points et met à jour le classement en direct.',
                    ph: 'Tous les buzzers se referment proprement en attendant le prochain tour.'
                },
                'a_cont': {
                    title: 'Réponse Partielle : +1 pt et le Tour continue !',
                    mj: 'Parfait quand l\'invité a trouvé l\'interprète mais pas le titre ! Attribue +1 pt, bloque ce joueur (ou toute sa table) et relance immédiatement l\'écoute.',
                    tv: 'Ajoute le point en direct tout en gardant le suspense ouvert.',
                    ph: 'Le buzzeur (ou son clan) passe en GRIS (« Attends le prochain tour ! »), et TOUS LES AUTRES repassent au VERT !'
                },
                'm_censor': {
                    title: 'Remplacement Éclair d\'un Selfie Inapproprié (Prioritaire)',
                    mj: 'Dans « ✏️ Éditer le joueur », le bouton rouge Censurer remplace sa photo par votre logo officiel — même si « 📸 Photo obligatoire » est activée !',
                    tv: 'La photo déplacée disparaît en moins d\'une seconde de l\'Écran Géant.',
                    ph: 'Affiche votre logo officiel sans renvoyer le joueur vers son appareil photo (il ne reste pas bloqué).'
                },
                'c_qr_zoom': {
                    title: 'Agrandissement Synchronisé du QR Code à 50 %',
                    mj: 'Pilotable sans tourner la tête depuis « 📺 Écran 2 ➔ 🔍 Zoomer le QR Code » ou le bouton « 🔍 QR » du Mini-Retour (ou au clic direct sur la TV).',
                    tv: 'Floute l\'arrière-plan et zoome le QR Code en géant au centre de l\'Écran 2 (et du retour régie).',
                    ph: 'Les tables situées à 30 mètres flashent le code instantanément sans se déplacer !'
                }
            };

            ALL_BUTTONS.forEach(function(btn) {
                var u = updatesById[btn.id];
                if (u) {
                    if (u.title) btn.title = u.title;
                    if (u.mj) btn.mj = u.mj;
                    if (u.tv) btn.tv = u.tv;
                    if (u.ph) btn.ph = u.ph;
                }
            });

            // Ajoute les nouveaux boutons Régie, Arbitrage (« Reset Tour ») et toute la famille « Écran 2 »
            var newButtons = [
                // Nouveaux boutons RÉGIE
                {
                    id: 'b_sound_mj',
                    cat: 'regie',
                    color: '#16a34a',
                    label: '🔊 Son Buzz : ON / OFF',
                    title: 'Alerte Sonore Champion & Flash Régie à la Prise de Main',
                    mj: 'Joue automatiquement le jingle Champion sur votre PC dès qu\'un joueur prend la main, accompagné d\'un double flash vert/or et d\'un halo autour de l\'encart joueur. Cliquez pour couper/réactiver le son.',
                    tv: 'Aucun doublon sonore parasite : le son est géré proprement pour votre régie DJ.',
                    ph: 'Les téléphones conservent leur retour court de clic sans jamais rejouer de faux son de victoire en revenant d\'une mise en veille.'
                },
                {
                    id: "b_quotas_waitlist",
                    cat: "regie",
                    color: "#0f766e",
                    label: "⏳ Jauges & File d'Attente",
                    title: "Limites de Capacité (Joueurs / Équipes / Par Équipe) & File d'Attente FIFO",
                    mj: "Réglez en Illimité ou fixez un plafond sur les Joueurs max, les Équipes max et les Joueurs max par équipe (les jauges équipes s'effacent en 100 % Solo). Onglets « ⏳ Attente » en direct + bouton « ⚡ Entrer » pour faire passer un VIP.",
                    tv: "Garde l'Écran Géant parfaitement propre : les joueurs et équipes en file d'attente à 0 pt restent masqués tant qu'ils ne sont pas entrés en jeu.",
                    ph: "Si une jauge est pleine (nouveau joueur ou retour d'un inactif), affiche un écran « ⏳ Liste d'Attente » avec sa position (#1, #2...) et ouvre automatiquement son buzzer avec vibration dès qu'une place se libère !"
                },
                {
                    id: 'b_req_photo',
                    cat: 'regie',
                    color: '#e11d48',
                    label: '📸 Photo Obligatoire',
                    title: 'Imposer un Vrai Selfie ou une Photo de Galerie',
                    mj: 'Disponible dès « Nouvelle Salle » et dans « ⚙️ Règles du jeu ». Affiche le badge rouge « 📸 PHOTO OBLIG. » sur votre carte centrale.',
                    tv: 'Garantit un tableau des scores 100 % vivant avec les vrais visages des invités à chaque buzz et sur le Podium !',
                    ph: 'Masque la galerie d\'émojis et bloque les avatars par défaut : l\'invité doit prendre un selfie ou choisir une vraie photo de sa galerie pour accéder au buzzer.'
                },

                // Nouveau bouton ARBITRAGE : Reset Tour
                {
                    id: 'a_reset_tour',
                    cat: 'arbitrage',
                    color: '#dc2626',
                    label: '🧹 Reset Tour',
                    title: 'Réinitialiser les Buzzers & Débloquer tout le monde',
                    mj: 'Bouton rouge sur votre carte centrale : remet immédiatement le tour à zéro si tout le monde s\'est trompé ou si vous changez de musique en cours de route.',
                    tv: 'Efface tout buzzeur affiché et remet l\'écran des scores en position d\'attente propre.',
                    ph: 'Lève tous les blocages gris (« BLOQUÉ ») et replace tous les joueurs sur ROUGE (« Tiens-toi prêt pour le prochain tour ! »).'
                },

                // Nouvelle catégorie ÉCRAN 2 & RETOUR VIDÉO (7 boutons)
                {
                    id: 's2_master',
                    cat: 'ecran2',
                    color: '#16a34a',
                    label: '🟢 Écran 2 : Plein ▾',
                    title: 'Bouton-Pilote & Voyant Temps Réel du 2e Écran',
                    mj: 'Affiche en permanence l\'état exact de votre écran public : 🔴 Fermé, 🟡 Fenêtre ou 🟢 Plein Écran sans bordure, ainsi que le nombre d\'écrans HDMI détectés.',
                    tv: 'Renvoie sa télémétrie en temps réel (position, mode plein écran, état du QR Code et du Podium) à votre Console MJ.',
                    ph: 'Totalement transparent pour les joueurs.'
                },
                {
                    id: 's2_fs_proj',
                    cat: 'ecran2',
                    color: '#15803d',
                    label: '⛶ Plein Écran Écran 2',
                    title: 'Carte de Projection 100 % Sans Bordure (1 Clic ou Entrée)',
                    mj: 'Ouvre une carte de lancement au centre de votre Écran 1 (sans aucun flash sur l\'Écran 2) : cliquez sur le bouton vert ou pressez la touche Entrée pour projeter sur l\'Écran 2.',
                    tv: 'Verrouille instantanément le tableau des scores en vrai Plein Écran intégral sans barre d\'adresse ni barre des tâches Windows/Mac !',
                    ph: 'Offre une lisibilité maximale du classement et du QR Code dans toute la salle.'
                },
                {
                    id: 's2_win_esc',
                    cat: 'ecran2',
                    color: '#2563eb',
                    label: '🗗 Mode Fenêtre / Échap',
                    title: 'Sortie du Plein Écran maintenue sur l\'Écran 2',
                    mj: 'Passe l\'affichage en mode fenêtre depuis la régie (inclut aussi « 👁️ Ramener Écran 1 » et « 🚀 Fenêtre Écran 2 » pour déplacer la fenêtre à distance).',
                    tv: 'Même si vous appuyez sur la touche Échap du clavier, la fenêtre reste sagement en mode Fenêtre sur l\'Écran 2 (sans revenir sur votre Écran 1) avec un bouton doré « ⛶ Plein Écran » prêt en haut à droite !',
                    ph: 'Aucune coupure du jeu ni des scores.'
                },
                {
                    id: 's2_pip',
                    cat: 'ecran2',
                    color: '#eab308',
                    textDark: true,
                    label: '📺 Retour Régie 16:9',
                    title: 'Mini-Moniteur Vidéo Temps Réel dans votre Console MJ',
                    mj: 'Vignette 16:9 déplaçable à la souris en bas à gauche de votre écran : 3 boutons carrés style Windows en haut à droite (Réduire ▁, Agrandir □ / Restaurer ❐, Fermer ✕) toujours visibles même une fois replié et raccourcis « 🔍 QR », « 🖥️ Dupliquer » et « ⛶ Écran 2 ».',
                    tv: 'Reproduit fidèlement ce que voit le public dans votre dos sans jamais avoir à vous retourner !',
                    ph: 'Vous permet de vérifier d\'un coup d\'œil si le QR Code géant est encore affiché.'
                },
                {
                    id: 's2_clone1',
                    cat: 'ecran2',
                    color: '#7c3aed',
                    label: '🖥️ Dupliquer Écran 1',
                    title: 'Vue Grand Format sur votre PC sans couper l\'Écran 2',
                    mj: 'Ouvre le tableau des scores en grand format sur votre Écran 1 (en panneau géant ou en fenêtre libre 🗗) avec contrôles directs en haut.',
                    tv: 'L\'Écran 2 public reste 100 % intact en Plein Écran sans bordure pendant que vous consultez les détails sur votre PC !',
                    ph: 'Idéal pour lire confortablement le classement complet au micro.'
                },
                {
                    id: 's2_podium_ctrl',
                    cat: 'ecran2',
                    color: '#d97706',
                    label: '🏆 Pilotage Final TV',
                    title: 'Contrôle à Distance du Podium, Classement & Confettis',
                    mj: 'Triple sécurité : grisé et verrouillé tant que « 🏁 FIN DE PARTIE » n\'est pas lancée. Dès la fin de partie, débloque une barre dorée sur le Dashboard et dans le menu Écran 2.',
                    tv: 'Permet d\'alterner à volonté entre « 📋 Classement complet », « 🏆 Podium » et « 🎉 Relancer Podium & Confettis » au moment de remettre les lots !',
                    ph: 'Synchronisé avec l\'écran de résultat final des joueurs.'
                },
                {
                    id: 's2_popup_help',
                    cat: 'ecran2',
                    color: '#0284c7',
                    label: '❓ Aide Pop-up Navigateur',
                    title: 'Assistant Visuel Chrome, Safari (Mac), Edge & Firefox',
                    mj: 'Affiche un bandeau fléché animé pointant directement sous l\'icône de blocage dans la barre d\'adresse + le guide illustré adapté à votre navigateur avec bouton « 🔄 Réessayer » (touche Entrée).',
                    tv: 'Une fois les pop-ups et la gestion multi-écrans autorisés une seule fois, toutes vos soirées suivantes s\'ouvriront sans blocage !',
                    ph: 'Aucun impact côté public.'
                }
            ];

            // Insère b_sound_mj, b_quotas_waitlist et b_req_photo au début de 'regie', puis le reste des nouvelles commandes
            ALL_BUTTONS.unshift(newButtons[2]);
            ALL_BUTTONS.unshift(newButtons[1]);
            ALL_BUTTONS.unshift(newButtons[0]);
            for (var nb = 3; nb < newButtons.length; nb++) {
                ALL_BUTTONS.push(newButtons[nb]);
            }

            // Met à jour la barre des catégories (.cockpit-selector)
            var selector = document.querySelector('#pane-btns .cockpit-selector');
            if (selector) {
                var countCat = function(c) { return ALL_BUTTONS.filter(function(x) { return x.cat === c; }).length; };
                selector.innerHTML = [
                    '<button class="Zone-btn active" data-cat="regie" onclick="filterButtons(\'regie\', this)">🎛️ Commandes Salle &amp; Réseau (' + countCat('regie') + ')</button>',
                    '<button class="Zone-btn" data-cat="ecran2" onclick="filterButtons(\'ecran2\', this)">📺 Écran 2 &amp; Retour Vidéo (' + countCat('ecran2') + ')</button>',
                    '<button class="Zone-btn" data-cat="arbitrage" onclick="filterButtons(\'arbitrage\', this)">⚖️ Arbitrage &amp; Tour (' + countCat('arbitrage') + ')</button>',
                    '<button class="Zone-btn" data-cat="moderation" onclick="filterButtons(\'moderation\', this)">🛡️ Modération Joueurs (' + countCat('moderation') + ')</button>',
                    '<button class="Zone-btn" data-cat="clans" onclick="filterButtons(\'clans\', this)">👑 Clans &amp; Côté Téléphone (' + countCat('clans') + ')</button>'
                ].join('');
            }

            // Surcharge propre de selectButtonDetail pour gérer les 5 catégories (dont 'ecran2') lors d'une recherche
            window.selectButtonDetail = function(id, switchCategoryIfNeeded) {
                var item = ALL_BUTTONS.find(function(x) { return x.id === id; });
                if (!item) return;
                if (switchCategoryIfNeeded) {
                    var targetZoneBtn = document.querySelector('.Zone-btn[data-cat="' + item.cat + '"]');
                    if (typeof window.filterButtons === 'function') {
                        window.filterButtons(item.cat, targetZoneBtn);
                    }
                }
                document.querySelectorAll('.mock-item-btn').forEach(function(b) { b.classList.remove('selected'); });
                var curBtn = document.getElementById('mbtn-' + id);
                if (curBtn) curBtn.classList.add('selected');

                var box = document.getElementById('button-explain-box');
                if (box) {
                    box.innerHTML = [
                        '<span class="exp-tag">Bouton sélectionné : ' + item.label + '</span>',
                        '<h3>' + item.title + '</h3>',
                        '<div class="impact-row"><b>💻 Sur votre Régie / Remote :</b><br>' + item.mj + '</div>',
                        '<div class="impact-row tv"><b>📺 Sur l\'Écran Géant (Écran 2) :</b><br>' + item.tv + '</div>',
                        '<div class="impact-row ph"><b>📱 Sur les Téléphones du Public :</b><br>' + item.ph + '</div>'
                    ].join('');
                }
            };

            if (typeof window.filterButtons === 'function') {
                window.filterButtons('regie', document.querySelector('.Zone-btn[data-cat="regie"]'));
            }
        }

        // 4. ONGLET 3 : Renommage « 🧹 Reset Tour » et vocabulaire « Tour » dans le Labo n°2
        var lab2ResetBtn = document.querySelector('#pane-sim button[onclick*="lab2Reset"]');
        if (lab2ResetBtn) {
            lab2ResetBtn.innerHTML = '🧹 Reset Tour';
        }
        if (typeof window.lab2Reset === 'function') {
            var origLab2Reset = window.lab2Reset;
            window.lab2Reset = function() {
                origLab2Reset();
                var st = document.getElementById('lab2-status');
                if (st) st.innerText = '📺 État : Reset Tour effectué — tout le monde est débloqué sur ATTENDEZ.';
            };
        }
        if (typeof window.lab2Judge === 'function') {
            var origLab2Judge = window.lab2Judge;
            window.lab2Judge = function(pts, mode) {
                origLab2Judge(pts, mode);
                var st = document.getElementById('lab2-status');
                if (st && st.innerText.indexOf('Manche finie') !== -1) {
                    st.innerText = st.innerText.replace('Manche finie', 'Tour terminé');
                }
            };
        }

        // 5. ONGLET 4 : Guide de Soirée complet (Options Nouvelle Salle + Section dédiée Écran 2 + Pilotage Podium)
        var paneSteps = document.getElementById('pane-steps');
        if (paneSteps) {
            var stepBoxes = paneSteps.querySelectorAll('.section-box.guide-block');
            if (stepBoxes.length >= 3) {
                // Étape 1 enrichie
                stepBoxes[0].setAttribute('data-keywords', 'preparation carte de visite logo blasons fonds salle parcours rapide complet modes 100 solo photo obligatoire selfie auto ecran 2 hdmi');
                var grid1 = stepBoxes[0].querySelector('.grid-3');
                if (grid1) {
                    grid1.className = 'grid-2';
                    grid1.innerHTML = [
                        '<div class="info-card gold">',
                        '  <h4>🎨 Votre Carte de Visite MJ</h4>',
                        '  <p>Cliquez sur le <b>logo animé en haut à gauche</b> de la Console pour enregistrer votre logo, vos fonds d\'écran, vos blasons personnalisés et votre lien web ou Instagram de redirection finale.</p>',
                        '</div>',
                        '<div class="info-card">',
                        '  <h4>🚀 Parcours « Rapide » ou « Complet »</h4>',
                        '  <ul>',
                        '    <li><b>Rapide :</b> Idéal en mariage ou événement ! Pseudo immédiat sans inscription et redirection pro en fin de soirée.</li>',
                        '    <li><b>Complet :</b> Permet aux joueurs réguliers de cumuler leur palmarès via Google en 1 clic.</li>',
                        '  </ul>',
                        '</div>',
                        '<div class="info-card purple">',
                        '  <h4>⚔️ Les 3 Modes de Jeu (modifiables en live)</h4>',
                        '  <ul>',
                        '    <li><b>Mixte :</b> Libre choix entre joueur Solo et Équipe.</li>',
                        '    <li><b>100 % Solo :</b> Jeu purement individuel — la mention « Solo » est automatiquement masquée sur les mobiles, la Console MJ et l\'Écran Géant pour un affichage épuré.</li>',
                        '    <li><b>100 % Équipes :</b> Chaque invité crée ou rejoint obligatoirement une table.</li>',
                        '  </ul>',
                        '</div>',
                        '<div class="info-card green">',
                        '  <h4>📸 Photo des Joueurs &amp; Auto Écran 2</h4>',
                        '  <ul>',
                        '    <li><b>Photo obligatoire (Selfie ou Galerie) :</b> Désactive les émojis et oblige chaque joueur à utiliser une vraie photo pour un écran géant spectaculaire.</li>',
                        '    <li><b>Affichage Scores HDMI :</b> En mode <i>Automatique</i>, prépare l\'ouverture sur votre 2e écran dès le clic sur « Lancer la partie » (touche <b>Entrée</b> prise en charge partout).</li>',
                        '  </ul>',
                        '</div>'
                    ].join('');
                }

                // Nouvelle Étape 2 dédiée au Double Écran HDMI & Retour Vidéo
                if (!document.getElementById('guide-step-screen2')) {
                    var s2Box = document.createElement('div');
                    s2Box.id = 'guide-step-screen2';
                    s2Box.className = 'section-box guide-block';
                    s2Box.setAttribute('data-keywords', 'ecran 2 hdmi videoprojecteur tv plein ecran sans bordure carte projection entree echap mode fenetre retour regie miniature pip dupliquer ecran 1 popup chrome safari mac edge firefox zoom qr');
                    s2Box.innerHTML = [
                        '<div class="section-head">',
                        '  <h2>📺 2. Piloter le 2e Écran HDMI (Écran 2) sans jamais tourner la tête</h2>',
                        '</div>',
                        '<div class="grid-3">',
                        '  <div class="info-card green">',
                        '    <h4>⛶ Projection 100 % Sans Bordure</h4>',
                        '    <ul>',
                        '      <li>Au lancement (ou via <b>📺 Écran 2 ➔ Lancer Plein Écran</b>), une <b>Carte de Projection</b> apparaît au centre de votre Écran 1.</li>',
                        '      <li><b>1 clic sur le bouton vert (ou touche Entrée)</b> projette et verrouille instantanément les scores sans bordure sur votre Écran 2 !</li>',
                        '      <li><b>Touche Échap intelligente :</b> si vous pressez <b>Échap</b>, les scores passent proprement en <b>Mode Fenêtre sur l\'Écran 2</b> sans jamais revenir encombrer votre Écran 1.</li>',
                        '    </ul>',
                        '  </div>',
                        '  <div class="info-card gold">',
                        '    <h4>📺 Mini-Retour 16:9 &amp; Duplication</h4>',
                        '    <ul>',
                        '      <li><b>Retour Régie :</b> la vignette 16:9 en bas à gauche vous montre en direct l\'Écran 2. Déplacez-la à la souris, agrandissez-la (↗) ou repliez-la (➖).</li>',
                        '      <li><b>Dupliquer sur Écran 1 :</b> ouvre une vue grand format sur votre PC portable <b>sans couper le Plein Écran du public</b>.</li>',
                        '      <li><b>🔍 Zoom QR :</b> agrandissez ou rangez le QR Code géant à distance en 1 clic.</li>',
                        '    </ul>',
                        '  </div>',
                        '  <div class="info-card">',
                        '    <h4>🔓 Réglage Navigateur (1 seule fois)</h4>',
                        '    <ul>',
                        '      <li><b>Chrome / Edge :</b> autorisez <i>Pop-ups</i> (icône fenêtre barrée à droite de l\'URL) et <i>Gestion des fenêtres</i> (icône réglages à gauche de l\'URL).</li>',
                        '      <li><b>Safari (Mac) :</b> menu <i>Safari ➔ Réglages… ➔ Sites web ➔ Fenêtres surgissantes ➔ Autoriser</i>.</li>',
                        '      <li>À tout moment, cliquez sur <b>❓ Aide déblocage Pop-up</b> dans le menu <b>📺 Écran 2</b> pour afficher le guide visuel fléché.</li>',
                        '    </ul>',
                        '  </div>',
                        '</div>'
                    ].join('');
                    paneSteps.insertBefore(s2Box, stepBoxes[1]);
                }

                // Renumérotation et enrichissement des étapes 3 et 4
                var hStep3 = stepBoxes[1].querySelector('.section-head h2');
                if (hStep3) hStep3.innerHTML = '📱 3. Guider vos invités sur leur téléphone en un clin d\'œil';
                var cardsStep3 = stepBoxes[1].querySelectorAll('.info-card ul');
                if (cardsStep3[0] && cardsStep3[0].innerHTML.indexOf('Veille') === -1) {
                    var liPres = document.createElement('li');
                    liPres.innerHTML = '<b>Présence Temps Réel :</b> Si un joueur verrouille son téléphone ou quitte son navigateur, il passe automatiquement en <i>Inactif</i> côté régie puis redevient <i>Actif</i> en silence dès son retour.';
                    cardsStep3[0].appendChild(liPres);
                }

                stepBoxes[2].setAttribute('data-keywords', 'fin de partie podium classement confettis pilotage ecran geant verrouille archives supprimer 5 secondes fermeture modales');
                var hStep4 = stepBoxes[2].querySelector('.section-head h2');
                if (hStep4) hStep4.innerHTML = '🏁 4. Clôture en apothéose, Pilotage Podium à distance &amp; Archives';
                var cardsStep4 = stepBoxes[2].querySelectorAll('.info-card');
                if (cardsStep4.length >= 2) {
                    cardsStep4[0].innerHTML = [
                        '<h4>🏆 « FIN DE PARTIE » &amp; Barre de Pilotage du Final</h4>',
                        '<p>Pendant le jeu, les commandes Podium/Confettis sont <b>strictement verrouillées</b> pour éviter toute fausse manipulation. Dès que vous cliquez sur <b>🏁 FIN DE PARTIE</b>, une <b>barre dorée de pilotage</b> apparaît sur votre Console MJ (et dans <b>📺 Écran 2</b>) pour basculer à distance entre <b>📋 Classement complet</b>, <b>🏆 Podium</b> et <b>🎉 Relancer Podium &amp; Confettis</b> !</p>'
                    ].join('');
                    cardsStep4[1].innerHTML = [
                        '<h4>🗂️ Quitter (Sauvegarder) vs Supprimer (5 secondes)</h4>',
                        '<p><b>🚪 Quitter :</b> Ferme votre régie tout en gardant la soirée intacte dans votre accueil pour la reprendre plus tard.<br>',
                        '<b>⚠️ Supprimer (maintien 5s) :</b> Archive les statistiques fidélité, ferme automatiquement <b>toutes les modales ouvertes ainsi que la fenêtre Écran 2</b>, et vous ramène sur un écran d\'accueil parfaitement vierge.</p>'
                    ].join('');
                }
            }
        }

        // 6. ONGLET 5 : Mise à jour et ajout des nouvelles Fiches Réflexes SOS
        var sosGrid = document.querySelector('#pane-sos .grid-2');
        if (sosGrid && !document.getElementById('sos-popup-browser')) {
            // Met à jour la fiche Plein Écran / QR existante
            var existingSos = sosGrid.querySelectorAll('.sos-card');
            existingSos.forEach(function(card) {
                var kw = card.getAttribute('data-keywords') || '';
                if (kw.indexOf('plein ecran') !== -1) {
                    card.setAttribute('data-keywords', 'plein ecran tv ecran 2 echap mode fenetre zoom qr code distance sans bordure');
                    card.innerHTML = [
                        '<div class="sos-title">📺 « J\'ai appuyé sur Échap ou je veux zoomer le QR Code sans tourner la tête ! »</div>',
                        '<p class="sos-step">Avec la touche <b>Échap</b>, l\'Écran Scores reste sagement en <b>Mode Fenêtre sur l\'Écran 2</b> (un bouton doré <b>⛶ Plein Écran</b> s\'affiche en haut à droite). Depuis votre PC, ouvrez <b>📺 Écran 2</b> pour relancer le Plein Écran sans bordure ou cliquez sur <b>🔍 Zoomer le QR Code</b> !</p>',
                        '<span class="sos-badge">⚡ Action : Menu 📺 Écran 2 (ou bouton 🔍 QR du Mini-Retour)</span>'
                    ].join('');
                }
            });

            // Ajoute 3 fiches SOS ciblées (Pop-ups Chrome/Safari, Photo obligatoire, Son Buzz DJ)
            var extraSos = [
                {
                    id: 'sos-popup-browser',
                    kw: 'popup bloque fenetre surgissante chrome safari mac edge firefox autoriser ecran 2',
                    title: '🔓 « Chrome ou Safari (Mac) bloque l\'ouverture de la fenêtre Écran 2 ! »',
                    step: 'Ouvrez <b>📺 Écran 2 ➔ ❓ Aide déblocage Pop-up</b> : sur <b>Chrome/Edge</b>, cliquez sur l\'icône de <b>fenêtre barrée rouge à droite de la barre d\'adresse</b> (<i>Toujours autoriser</i>) + activez <i>Gestion des fenêtres</i> à gauche. Sur <b>Safari Mac</b> : <i>Safari ➔ Réglages ➔ Sites web ➔ Fenêtres surgissantes ➔ Autoriser</i>.',
                    badge: '⚡ Action : Menu 📺 Écran 2 → ❓ Aide déblocage Pop-up'
                },
                {
                    id: "sos-waitlist-quotas",
                    kw: "limite joueurs max equipes max par equipe liste attente file complet remplacer inactif abonnement forfait",
                    title: "⏳ « Comment éviter une équipe de 40 personnes ou gérer une salle pleine avec file d'attente ? »",
                    step: "Dans <b>Nouvelle Salle</b> ou <b>⚙️ RÈGLES DU JEU</b>, réglez <b>Joueurs max</b>, <b>Équipes max</b> et/ou <b>Joueurs max par équipe</b> (ex: Max 10/éq.). Dès qu'un joueur actif quitte ou passe en veille, le n°1 de la file d'attente prend automatiquement sa place ! Vous pouvez aussi forcer l'entrée via <b>⚡ Entrer</b> dans l'onglet <b>⏳ Attente</b>.",
                    badge: "⚡ Action : ⚙️ Règles du jeu → Jauges Max / Onglet ⏳ Attente"
                },
                {
                    id: 'sos-photo-oblig',
                    kw: 'photo obligatoire selfie galerie interdire emojis avatar vrai visage',
                    title: '📸 « Je veux uniquement de vraies photos (selfies) des joueurs sur la TV, sans émojis ! »',
                    step: 'À la création de la salle ou en direct dans <b>⚙️ RÈGLES DU JEU</b>, passez <b>Photo des joueurs</b> sur <b>Photo obligatoire (Selfie ou Galerie)</b>. Les émojis sont aussitôt bloqués ! (Et si vous devez <b>🚫 Censurer</b> une photo, votre logo remplace l\'image sans bloquer le joueur).',
                    badge: '⚡ Action : ⚙️ Règles du jeu → Photo obligatoire'
                },
                {
                    id: 'sos-dj-sound',
                    kw: 'son buzz jingle champion flash logiciel dj virtual dj inactif veille telephone',
                    title: '🔊 « Je mixe sur mon logiciel DJ : comment être sûr d\'entendre dès que ça buzze ? »',
                    step: 'Vérifiez que le bouton en haut à droite affiche <b>🔊 Son Buzz : ON</b> : dès qu\'un invité prend la main, votre PC joue le <b>jingle Champion</b> avec un double flash lumineux ! Et même sous logiciel DJ plein écran, le gardien d\'arrière-plan détecte les téléphones verrouillés en quelques secondes.',
                    badge: '⚡ Action : Bouton 🔊 Son Buzz : ON en haut à droite'
                }
            ];

            extraSos.forEach(function(s) {
                var div = document.createElement('div');
                div.id = s.id;
                div.className = 'sos-card guide-block';
                div.setAttribute('data-keywords', s.kw);
                div.innerHTML = [
                    '<div class="sos-title">' + s.title + '</div>',
                    '<p class="sos-step">' + s.step + '</p>',
                    '<span class="sos-badge">' + s.badge + '</span>'
                ].join('');
                sosGrid.appendChild(div);
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyGuideV1032Enhancements, false);
    } else {
        applyGuideV1032Enhancements();
    }
})();
