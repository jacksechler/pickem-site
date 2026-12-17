// The seasonal banner follows the commissioner's actual playoff state, including gaps between rounds.
(() => {
  const service = SUPABASE + '/functions/v1/push-notifications/';
  const panels = Array.from(document.querySelectorAll('.po-watch'));
  let seasonRequest = 0;
  let watchRequest = 0;
  let currentCard = '';
  let lastContent = '';
  let lastChecked = 0;

  function update(data) {
    seasonRequest++;
    const round = data.current?.round;
    const next = (round?.round_number || 1) + (round?.status === 'finalized' ? 1 : 0);
    window.PickemPlayoffTheme.setRound(data.settings?.status === 'live' ? Math.min(4, next) : 0);
    refreshWatch();
  }

  async function refreshSeason() {
    if (document.hidden) return;
    const request = ++seasonRequest;
    try {
      const response = await fetch(service + 'playoff-theme', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!response.ok) return;
      const { round } = await response.json();
      if (request === seasonRequest) window.PickemPlayoffTheme.setRound(round);
    } catch { /* Signed-in visitors also receive the season state with the playoff race. */ }
  }

  function render(alerts) {
    const messages = [...new Set(alerts.map(alert => alert.message).filter(Boolean))];
    const content = messages.join('\n');
    if (lastContent === content) return;
    lastContent = content;
    for (const panel of panels) {
      panel.hidden = !messages.length;
      panel.replaceChildren();
      if (panel.hidden) continue;
      const header = document.createElement('header');
      const heading = document.createElement('h2');
      heading.textContent = 'Elimination Watch';
      header.append(heading);
      const list = document.createElement('ul');
      for (const message of messages) {
        const item = document.createElement('li');
        item.textContent = message;
        list.append(item);
      }
      panel.append(header, list);
    }
  }

  function cardKey() {
    if (!session?.access_token || !week?.is_active || week.phase !== 'playoff' ||
        week.status === 'published' || !week.questions_released_at || !locked()) return '';
    return session.user.id + ':' + week.id;
  }

  async function refreshWatch() {
    const key = cardKey();
    if (currentCard !== key) {
      currentCard = key;
      watchRequest++;
      lastChecked = 0;
      render([]);
    }
    if (!key || document.hidden || Date.now() - lastChecked < 3000) return;
    const request = ++watchRequest;
    lastChecked = Date.now();
    try {
      const response = await fetch(service + 'elimination-watch?week=' + encodeURIComponent(week.id), {
        cache: 'no-store',
        headers: { apikey: KEY, authorization: 'Bearer ' + session.access_token },
        signal: AbortSignal.timeout(12000)
      });
      const data = response.ok ? await response.json() : null;
      if (request === watchRequest) render(key === cardKey() ? data?.alerts || [] : []);
    } catch {
      if (request === watchRequest) render([]);
    }
  }

  window.PlayoffLive = { update };
  const resume = () => { refreshSeason(); refreshWatch(); };
  new MutationObserver(refreshWatch).observe(document.getElementById('app'), { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', event => { if (event.persisted) resume(); });
  setInterval(refreshSeason, 60000);
  setInterval(refreshWatch, 20000);
  resume();
})();
