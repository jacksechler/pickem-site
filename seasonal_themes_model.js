/* 2026–27 league calendar in Eastern Time. The playoff opener is at 10 a.m. */
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SeasonalThemesModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const opener = Object.freeze({ id: 'opener', start: Date.parse('2027-01-02T00:00:00-05:00'), end: Date.parse('2027-01-11T10:00:00-05:00'), color: '#08172d' });
  const seasons = Object.freeze([
    Object.freeze({ id: 'thanksgiving', start: Date.parse('2026-11-19T00:00:00-05:00'), end: Date.parse('2026-11-27T00:00:00-05:00'), color: '#21140f' }),
    Object.freeze({ id: 'christmas', start: Date.parse('2026-12-01T00:00:00-05:00'), end: Date.parse('2026-12-26T00:00:00-05:00'), color: '#101b17' }),
    Object.freeze({ id: 'newyear', start: Date.parse('2026-12-31T00:00:00-05:00'), end: opener.start, color: '#0b1321' }),
    opener
  ]);
  function at(time) {
    const now = Number(time);
    return seasons.find(season => now >= season.start && now < season.end) || null;
  }
  function nextBoundary(time) {
    const now = Number(time);
    return seasons.flatMap(season => [season.start, season.end]).find(boundary => boundary > now) ?? null;
  }
  function remaining(time) {
    const total = Math.max(0, Math.ceil((opener.end - time) / 1000));
    return [Math.floor(total / 86400), Math.floor(total / 3600) % 24, Math.floor(total / 60) % 60, total % 60]
      .map(n => String(n).padStart(2, '0'));
  }
  return Object.freeze({ seasons, at, nextBoundary, opener, remaining });
});
