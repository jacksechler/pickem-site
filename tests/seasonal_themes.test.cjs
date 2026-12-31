const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const model = require('../seasonal_themes_model.js');

test('holidays start and end at Eastern midnight, including the year rollover', () => {
  for (const [time, expected] of [
    ['2026-11-19T04:59:59.999Z', null],
    ['2026-11-19T05:00:00Z', 'thanksgiving'],
    ['2026-11-27T04:59:59.999Z', 'thanksgiving'],
    ['2026-11-27T05:00:00Z', null],
    ['2026-12-01T04:59:59.999Z', null],
    ['2026-12-01T05:00:00Z', 'christmas'],
    ['2026-12-26T04:59:59.999Z', 'christmas'],
    ['2026-12-26T05:00:00Z', null],
    ['2026-12-31T04:59:59.999Z', null],
    ['2026-12-31T05:00:00Z', 'newyear'],
    ['2027-01-02T04:59:59.999Z', 'newyear'],
    ['2027-01-02T05:00:00Z', 'opener'],
    ['2027-01-11T14:59:59.999Z', 'opener'],
    ['2027-01-11T15:00:00Z', null],
    ['2027-12-01T05:00:00Z', null]
  ]) assert.equal(model.at(Date.parse(time))?.id || null, expected, time);
  assert.equal(model.at(NaN), null);
});

test('next boundary supports idle-tab switching without a new deployment', () => {
  assert.equal(model.nextBoundary(Date.parse('2026-11-30T23:59:59-05:00')), Date.parse('2026-12-01T00:00:00-05:00'));
  assert.equal(model.nextBoundary(Date.parse('2026-12-01T00:00:00-05:00')), Date.parse('2026-12-26T00:00:00-05:00'));
  assert.equal(model.nextBoundary(Date.parse('2027-01-02T00:00:00-05:00')), Date.parse('2027-01-11T15:00:00Z'));
  assert.deepEqual(model.remaining(model.opener.start),['09','10','00','00']);
  assert.deepEqual(model.remaining(model.opener.end-1),['00','00','00','01']);
  assert.deepEqual(model.remaining(model.opener.end+2000),['00','00','00','00']);
});

test('open page changes banners once, then restores normal colors and removes decorations', () => {
  let now = Date.parse('2026-11-26T23:59:59-05:00');
  let color = '#10151e';
  let nodes = [], scenes = [];
  const location = { search: '', pathname: '/pickem-site/', hash: '#standings' };
  const classes = new Set(), listeners = {}, timers = new Map();
  let sequence = 0;
  const host = { prepend(node) { nodes.push(node); } };
  const document = {
    documentElement: { classList: { toggle(name, active) { active ? classes.add(name) : classes.delete(name); } } },
    querySelector: selector => selector.startsWith('meta') ?
      { getAttribute: () => color, setAttribute: (_, value) => { color = value; } } :
      { insertAdjacentElement(position, node) { scenes.push({selector, position, node}); } },
    querySelectorAll: () => [...nodes],
    getElementById: () => host,
    createElement: () => ({
      addEventListener() {}, children: [], append(...children) { this.children.push(...children); },
      setAttribute(key, value) { this[key] = value; },
      remove() {
        nodes = nodes.filter(node => node !== this);
        scenes = scenes.filter(scene => scene.node !== this);
      }
    }),
    readyState: 'loading',
    addEventListener(name, fn) { listeners[name] = fn; }
  };
  const window = { location, SeasonalThemesModel: model, addEventListener(name, fn) { listeners[name] = fn; } };
  vm.runInNewContext(fs.readFileSync('seasonal_themes.js', 'utf8'), {
    document, window,
    Date: { now: () => now }, URLSearchParams,
    setTimeout(fn, delay) { timers.set(++sequence, { fn, delay }); return sequence; },
    clearTimeout(id) { timers.delete(id); }
  });
  assert.deepEqual([...classes], ['thanksgiving']);
  assert.equal(nodes.length, 0, 'palette applies in head before the DOM exists');
  listeners.DOMContentLoaded();
  assert.equal(nodes.length, 2);
  assert.match(nodes[0].innerHTML, /Thanksgiving Week/);
  assert.equal([...timers.values()][0].delay, 1000);
  now += 1000;
  [...timers.values()][0].fn();
  assert.equal(nodes.length, 0);
  assert.equal(color, '#10151e');
  for (const [time, expected, heading, themeColor] of [
    ['2026-12-01T00:00:00-05:00', 'christmas', 'Christmas at Pick’em', '#101b17'],
    ['2026-12-26T00:00:00-05:00', null, null, '#10151e'],
    ['2026-12-31T00:00:00-05:00', 'newyear', 'Happy New Year', '#0b1321'],
    ['2027-01-02T00:00:00-05:00', 'opener', 'Week 1 opens in', '#08172d'],
    ['2027-01-11T10:00:00-05:00', null, null, '#10151e']
  ]) {
    now = Date.parse(time);
    listeners.pageshow();
    listeners.visibilitychange();
    assert.deepEqual([...classes], expected ? [expected] : []);
    assert.equal(nodes.length, expected ? 2 : 0, 'one banner each for app and login');
    if (expected === 'newyear') {
      assert.ok(scenes.some(s => s.selector === '#leagueCentral'));
      assert.ok(scenes.some(s => s.selector === '#seasonTieRules'));
      assert.equal(scenes.filter(s => s.node.className.includes('ny-finale')).length, 1);
      assert.ok(scenes.every(s => s.node['aria-hidden'] === 'true'));
    } else assert.equal(scenes.length, 0, 'fireworks disappear with the New Year theme');
    if (heading) assert.ok(nodes[0].innerHTML.includes(heading));
    if (expected === 'opener') {
      assert.match(nodes[1].innerHTML,/Jan 11 · 10 AM ET/);
      assert.equal([...timers.values()][0].delay,1000);
      window.PickemPlayoffTheme.setRound(1);
      assert.match(nodes[0].innerHTML,/Week 1 opens in/);
      window.PickemPlayoffTheme.setRound(0);
    }
    assert.equal(color, themeColor);
    assert.equal(timers.size, 1, 'resume does not accumulate timers');
  }
  location.search = '?themePreview=christmas&view=league';
  listeners.popstate();
  assert.deepEqual([...classes], ['christmas'], 'preview can show Christmas outside its dates');
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].children[0].children[1].href, '/pickem-site/?view=league#standings', 'exit removes only the preview parameter');
  location.search = '?themePreview=unknown';
  listeners.popstate();
  assert.equal(nodes.length, 0, 'unknown preview names are ignored');
  now = Date.parse('2026-12-10T12:00:00-05:00');
  location.search = '?themePreview=christmas';
  listeners.popstate();
  assert.equal(nodes[0].children.length, 1);
  location.search = '';
  listeners.popstate();
  assert.deepEqual([...classes], ['christmas']);
  assert.equal(nodes[0].children.length, 0, 'exit hides preview controls even during the same scheduled holiday');
  location.search = '?themePreview=playoffs&page=league';
  listeners.popstate();
  assert.deepEqual([...classes], ['playoffs']);
  assert.match(nodes[0].innerHTML, /championship-cup.svg/);
  assert.match(nodes[0].innerHTML, /Eight players. Four rounds/);
  assert.doesNotMatch(nodes[1].innerHTML, /<button/);
  assert.equal(nodes[0].children[0].children[1].href, '/pickem-site/?page=league#standings');
  location.search = '';
  listeners.popstate();
  assert.deepEqual([...classes], ['christmas']);
  now = Date.parse('2027-01-15T00:00:00-05:00');
  window.PickemPlayoffTheme.setRound(2);
  assert.match(nodes[0].innerHTML, /Six players. Four semifinal spots./);
  assert.match(nodes[0].innerHTML, /data-playoff-stage="2" aria-current="step"/);
  assert.deepEqual([...classes], ['playoffs']);
  window.PickemPlayoffTheme.setRound(4);
  assert.match(nodes[0].innerHTML, /Both start at zero/);
  assert.equal(nodes.length, 2);
  window.PickemPlayoffTheme.setRound(0);
  assert.equal(nodes.length, 0);
  assert.deepEqual([...classes], []);
  assert.equal(color, '#10151e');
});

test('the commissioner edits in Eastern time even when the phone is elsewhere', () => {
  const window={};
  vm.runInNewContext(fs.readFileSync('playoff_schedule.js','utf8'),{window});
  const {eastern,instant}=window.PlayoffSchedule;
  assert.equal(instant('2027-01-11T10:00'),'2027-01-11T15:00:00.000Z');
  assert.equal(instant('2027-01-11T14:32'),'2027-01-11T19:32:00.000Z');
  assert.equal(eastern('2027-01-11T19:32:00Z'),'2027-01-11T14:32');
  assert.equal(instant('2027-07-12T14:32'),'2027-07-12T18:32:00.000Z');
  assert.throws(()=>instant('2027-03-14T02:10'),/valid Eastern/);
});

test('a waiting tab loads the actual card once and never publishes from the browser', async () => {
  let now=model.opener.end-900, available=false, timer, loads=0;
  const listeners={}, window={SeasonalThemesModel:model, addEventListener(k,f){listeners[k]=f;}};
  const context={
    window,session:{user:{id:'player'}},profile:{role:'player'},week:{phase:'regular',number:20},step:20,
    document:{hidden:false,addEventListener(k,f){listeners[k]=f;},getElementById(){return null;}},
    Date:{now:()=>now},setTimeout(fn,delay){timer={fn,delay};return 1;},clearTimeout(){timer=null;},
    db:async (url,opts)=>{
      assert.equal(opts,undefined);
      assert.match(url,/playoff_round=eq.1&questions_released_at=not.is.null/);
      return available?[{id:'first'}]:[];
    },
    loadData:async()=>{loads++;context.week={id:'first',phase:'playoff',playoff_round:1,questions_released_at:now};},
    renderHome(){},renderPicks(){}
  };
  vm.runInNewContext(fs.readFileSync('question_batch_release.js','utf8'),context);
  assert.equal(timer.delay,1400);
  now+=1400;
  await timer.fn();
  assert.equal(loads,0);
  assert.equal(timer.delay,3000);
  available=true;
  await timer.fn();
  assert.equal(loads,1);
  assert.equal(context.step,0);
  await listeners.pageshow();
  assert.equal(loads,1);
  assert.equal(timer,null);
});
