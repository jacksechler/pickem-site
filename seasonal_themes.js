/* Presentation only: no account, pick, scoring, or league data operations. */
(() => {
  const model = window.SeasonalThemesModel;
  if (!model) return;
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  const originalColor = meta?.getAttribute('content') || '#10151e';
  let timer;
  let mounted = false;
  let rendered;
  let removeFireworks;
  let playoffRound = 0;
  const playoffs = { id: 'playoffs', color: '#08172d' };
  const themes = [...model.seasons, playoffs];
  const stages = [
    ['Opening round', '8 players', 'Eight players. Six advance.'],
    ['Quarterfinals', '6 players', 'Six players. Four semifinal spots.'],
    ['Semifinals', '4 players', 'Four players. Two spots in the final.'],
    ['Championship', '2 players', 'Two finalists. One week. Both start at zero.']
  ];

  function playoffMarkup(signedIn) {
    const deck = stages[playoffRound - 1]?.[2] || 'Eight players. Four rounds. One champion.';
    const rail = stages.map(([title, field], i) => {
      const current = i + 1 === playoffRound ? ' aria-current="step"' : '';
      return '<li><button type="button" data-playoff-stage="' + (i + 1) + '"' + current +
        '><small>' + field + '</small><span>' + title + '</span></button></li>';
    }).join('');
    return '<div class="po-hero-copy"><div class="po-edition">2026–27 Pick’em postseason</div>' +
      '<h2><small>The</small> <span>Playoffs</span></h2><p class="po-deck">' + deck + '</p></div>' +
      '<img class="po-cup" src="playoff-assets/championship-cup.svg" alt="" width="600" height="544">' +
      (signedIn ? '<ol class="po-rounds" aria-label="Playoff rounds">' + rail + '</ol>' : '');
  }

  function openRound(event) {
    const button = event.target.closest('button[data-playoff-stage]');
    if (!button) return;
    const round = Number(button.dataset.playoffStage);
    const page = round === 4 ? 'championship' : 'playoffs';
    window.showPage(page, document.querySelector('.navbtn[data-page="' + page + '"]'));
    if (page === 'playoffs') window.PlayoffRace?.showRound(round);
  }

  const thanksgiving = '<div class="tg-garland" aria-hidden="true">🍁 🍂 🌽 🍁 🥧 🍂 🍁</div><div class="tg-feast-body"><span class="tg-turkey" aria-hidden="true">🦃</span><div class="tg-copy"><div class="tg-kicker">NOVEMBER 19–26</div><h2>Thanksgiving Week</h2></div><span class="tg-harvest" aria-hidden="true">🎃<span>🏈 🍁</span></span></div>';
  const christmas = '<div class="holiday-art" aria-hidden="true"><img class="holiday-lights" src="holiday-assets/christmas-party-lights.svg" alt=""></div><div class="holiday-copy"><div class="holiday-date">DECEMBER 1–25</div><h2>Christmas at Pick’em</h2><div class="christmas-party" aria-hidden="true">🎄 🎁 🎅 🎁 🎄</div></div>';
  const newyear = '<div class="holiday-art" aria-hidden="true"><img class="holiday-firework holiday-firework-left" src="holiday-assets/newyear-firework.svg" alt=""><img class="holiday-firework holiday-firework-right" src="holiday-assets/newyear-firework.svg" alt=""></div><div class="holiday-copy"><div class="holiday-date">DECEMBER 31–JANUARY 1</div><h2>Happy New Year</h2><div class="holiday-year">2027</div></div>';
  function openerMarkup() {
    const values = model.remaining(Date.now());
    const units = ['Days', 'Hours', 'Min', 'Sec'].map((label, i) =>
      '<span><b data-opener-unit="' + i + '">' + values[i] + '</b><small>' + label + '</small></span>'
    ).join('');
    return '<div class="opener-copy"><div class="opener-kicker">Pick’em playoffs</div>' +
      '<h2>Week 1 opens in</h2><time datetime="2027-01-11T10:00:00-05:00">Mon, Jan 11 · 10 AM ET</time></div>' +
      '<img src="playoff-assets/championship-cup.svg" width="600" height="544" alt="">' +
      '<div class="opener-clock" role="timer" aria-label="Time until Playoff Week 1 questions open">' + units + '</div>';
  }
  const designs = {
    opener: { name: 'Playoff Week 1 countdown' },
    playoffs: { name: 'Pick’em Playoffs' },
    thanksgiving: { name: 'Thanksgiving Week', markup: thanksgiving },
    christmas: { name: 'Christmas at Pick’em', markup: christmas },
    newyear: { name: 'Happy New Year 2027', markup: newyear }
  };

  // Reserve the artwork's space before the animation module arrives. These
  // anchors survive data refreshes, unlike the lists rendered inside them.
  function newYearScenes() {
    const scenes = [];
    function place(selector, position, kind) {
      const anchor = document.querySelector(selector);
      if (!anchor) return;
      const scene = document.createElement('div');
      scene.className = 'ny-show ny-' + kind;
      scene.setAttribute('aria-hidden', 'true');
      anchor.insertAdjacentElement(position, scene);
      scenes.push(scene);
    }
    place('#home .home-week', 'afterbegin', 'corner');
    place('#leagueCentral', 'beforebegin', 'midnight');
    place('#leagueCentral', 'afterend', 'salute');
    place('#seasonTieRules', 'beforebegin', 'midnight');
    place('#rules-playoffs', 'beforebegin', 'salute');
    place('#mainContent', 'beforeend', 'finale');
    let stop;
    if (scenes.length && window.IntersectionObserver) {
      import('./holiday-assets/newyear-show.js').then(({ play }) => {
        if (scenes[0].isConnected) stop = play(scenes);
      }).catch(() => { /* The still artwork works without the animation. */ });
    }
    return () => {
      stop?.();
      scenes.forEach(scene => scene.remove());
    };
  }

  function render(id, preview) {
    const key = [id, preview, id === 'playoffs' ? playoffRound : 0].join(':');
    if (!mounted || rendered === key) return;
    removeFireworks?.();
    removeFireworks = null;
    for (const node of document.querySelectorAll('[data-seasonal-banner]')) node.remove();
    rendered = key;
    if (!id) return;
    const design = designs[id];
    for (const target of ['mainContent', 'auth']) {
      const parent = document.getElementById(target);
      if (!parent) continue;
      const banner = document.createElement('aside');
      banner.id = target === 'mainContent' ? 'seasonalBanner' : 'seasonalWelcome';
      banner.className = (id === 'thanksgiving' ? 'tg-feast' : 'holiday-banner holiday-' + id) + (target === 'auth' ? ' holiday-welcome' : '');
      banner.setAttribute('data-seasonal-banner', id);
      banner.setAttribute('aria-label', design.name);
      if (id === 'opener') {
        banner.className = 'opener-banner' + (target === 'auth' ? ' opener-welcome' : '');
        banner.innerHTML = openerMarkup();
      } else if (id === 'playoffs') {
        banner.className = 'po-hero';
        banner.innerHTML = playoffMarkup(target === 'mainContent');
        if (target === 'mainContent') banner.addEventListener('click', openRound);
      } else {
        banner.innerHTML = design.markup;
      }
      if (id === 'thanksgiving' && target === 'auth') {
        banner.className = 'tg-welcome';
        banner.innerHTML = '<span aria-hidden="true">🍁 🦃 🥧 🎃 🍂</span><strong>Thanksgiving Week</strong><small>November 19–26</small>';
      }
      if (preview) {
        const controls = document.createElement('div');
        controls.className = 'seasonal-preview-controls';
        const label = document.createElement('span');
        label.textContent = 'Theme preview';
        const exit = document.createElement('a');
        exit.textContent = 'Exit preview';
        const params = new URLSearchParams(window.location.search);
        params.delete('themePreview');
        exit.href = window.location.pathname + (params.size ? '?' + params.toString() : '') + window.location.hash;
        controls.append(label, exit);
        banner.append(controls);
      }
      parent.prepend(banner);
    }
    if (id === 'newyear') removeFireworks = newYearScenes();
  }

  function sync() {
    const now = Date.now();
    // URL-only preview: does not persist or affect any other visitor's theme.
    const previewId = new URLSearchParams(window.location?.search || '').get('themePreview');
    const preview = themes.find(candidate => candidate.id === previewId);
    const scheduled = model.at(now);
    // Opening a private playoff draft must not interrupt New Year’s or the countdown.
    const season = preview || (scheduled?.id === 'opener' || scheduled?.id === 'newyear'
      ? scheduled : playoffRound ? playoffs : scheduled);
    for (const candidate of themes) root.classList.toggle(candidate.id, season?.id === candidate.id);
    if (meta) meta.setAttribute('content', season?.color || originalColor);
    render(season?.id || null, Boolean(preview));
    clearTimeout(timer);
    // Wake exactly at a boundary, and also recheck for a changed device clock.
    const boundary = model.nextBoundary(now);
    let delay = Math.min(60000, (boundary ?? Infinity) - now);
    if (season?.id === 'opener' && !document.hidden) {
      const values = model.remaining(now);
      for (const node of document.querySelectorAll('[data-opener-unit]')) {
        const value = values[node.dataset?.openerUnit];
        if (value && node.textContent !== value) node.textContent = value;
      }
      delay = Math.min(delay, 1000 - now % 1000);
    }
    timer = setTimeout(sync, Math.max(1, delay));
  }

  window.PickemPlayoffTheme = {
    setRound(round) {
      if (!Number.isInteger(round) || round < 0 || round > 4 || round === playoffRound) return;
      playoffRound = round;
      sync();
    }
  };
  sync(); // Set the palette in the head before the page paints.
  function mount() { mounted = true; sync(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pageshow', sync);
  window.addEventListener('popstate', sync);
})();
