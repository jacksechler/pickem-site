const test = require("node:test");
const assert = require("node:assert/strict");
const watch = import("../supabase/functions/push-notifications/elimination_watch.mjs");

function card(round, totals, questions) {
  return {
    round,
    field: totals.length,
    cut: [6, 4, 2, 1][round - 1],
    actualKnown: false,
    people: totals.map((base, i) => ({
      id: "p" + i,
      name: ["Jack", "Cade", "Lincoln", "Evan", "Klay", "Jackson", "G", "H"][i],
      seed: i + 1,
      base,
      guess: String(10 + i),
      tieRank: 1,
    })),
    questions,
  };
}
function matchup(picks) {
  return { id: "g", prompt: "Georgia vs. Texas", sport: "CFB", options: ["Georgia", "Texas"], picks };
}

test("a single remaining split decides the last spot even with other games left", async () => {
  const { eliminationWatch } = await watch;
  const input = card(
    2,
    [38, 35, 33, 30, 30, 26],
    [matchup({ p3: "Georgia", p4: "Texas" }), { ...matchup({ p3: "Texas", p4: "Texas" }), id: "g2" }],
  );
  assert.deepEqual(
    eliminationWatch(input)
      .map((e) => e.message)
      .sort(),
    ["If Georgia beats Texas, Klay is eliminated.", "If Texas beats Georgia, Evan is eliminated."],
  );
  input.questions[0].result = "Georgia";
  assert.deepEqual(eliminationWatch(input), []);
  input.questions[0].result = null;
  input.questions[1].picks.p3 = "Georgia";
  assert.deepEqual(eliminationWatch(input), [], "both can still survive via the tiebreaker");
  input.people.pop();
  assert.deepEqual(eliminationWatch(input), [], "partial field");
  assert.deepEqual(eliminationWatch(null), []);
});

test("the final respects tiebreaker distance, equal guesses, seed and missing entries", async () => {
  const { eliminationWatch } = await watch;
  const input = card(4, [1, 0], [matchup({ p0: "Texas", p1: "Georgia" })]);
  const events = () => eliminationWatch(input).map((e) => e.name);
  assert.deepEqual(events(), ["Cade"]);
  input.people[1].guess = input.people[0].guess;
  assert.deepEqual(events(), [], "already out on seed");
  input.people[1].guess = null;
  assert.deepEqual(events(), []);
  input.people[1].guess = "20";
  input.actualKnown = true;
  input.people[1].tieRank = 2;
  assert.deepEqual(events(), []);
  input.people[1].tieRank = 1;
  input.people[0].tieRank = 2;
  assert.deepEqual(events(), ["Jack", "Cade"]);
});

test("specific results distinguish NFL ties, props and typed options", async () => {
  const { eliminationWatch } = await watch;
  const game = matchup({ p0: "Georgia", p1: "Texas" });
  game.sport = "NFL";
  const input = card(4, [0, 0], [game]);
  input.people[1].guess = input.people[0].guess;
  assert.ok(eliminationWatch(input).some((e) => e.outcomeKey === '"Tie / no winner"'));
  game.prompt = "Georgia vs. Texas — who leads at half?";
  game.sport = "CBB";
  assert.ok(eliminationWatch(input).every((e) => !e.message.includes(" beats ")));
  game.options = [true, false];
  game.picks = { p0: true, p1: false };
  assert.deepEqual(
    eliminationWatch(input)
      .map((e) => e.outcomeKey)
      .sort(),
    ["false", "true"],
  );
  game.options = [
    { id: 1, label: "Red" },
    { id: 2, label: "Blue" },
  ];
  game.picks = { p0: { label: "Red", id: 1 }, p1: { id: 2, label: "Blue" } };
  assert.equal(eliminationWatch(input).length, 2);
});

test("exact survival agrees with every outcome in synthetic cards for all four cuts", async () => {
  const { eliminationWatch } = await watch;
  let state = 731;
  const rand = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % n;
  };
  for (let run = 0; run < 200; run++) {
    const round = 1 + (run % 4),
      size = [8, 6, 4, 2][round - 1];
    const input = card(
      round,
      Array.from({ length: size }, () => rand(6)),
      [],
    );
    input.actualKnown = rand(2) === 1;
    for (const p of input.people) {
      p.guess = [null, "1", "2", "3"][rand(4)];
      p.tieRank = p.guess === null ? 5 : 1 + Math.abs(2 - Number(p.guess));
    }
    for (let j = 0; j < 4; j++) {
      const game = { id: "g" + j, prompt: "Test", options: ["A", "B", "C"], picks: {} };
      for (const p of input.people) game.picks[p.id] = [...game.options, null][rand(4)];
      input.questions.push(game);
    }
    const alive = new Set(),
      survive = new Set();
    for (let i = 0; i < 81; i++) {
      const results = input.questions.map((q, j) => q.options[Math.floor(i / 3 ** j) % 3]);
      const totals = input.people.map(
        (p) => p.base + input.questions.filter((q, j) => q.picks[p.id] === results[j]).length,
      );
      for (const actual of input.actualKnown ? [2] : [1, 2, 3]) {
        const dist = (p) => (p.guess === null ? Infinity : Math.abs(Number(p.guess) - actual));
        const ranks = input.people
          .map((p, j) => ({ ...p, total: totals[j] }))
          .sort((a, b) => b.total - a.total || dist(a) - dist(b) || a.seed - b.seed);
        for (const p of ranks.slice(0, input.cut)) {
          alive.add(p.id);
          results.forEach((value, j) => survive.add([p.id, "g" + j, JSON.stringify(value)].join("/")));
        }
      }
    }
    const expected = [];
    for (const p of alive)
      for (const q of input.questions)
        for (const value of q.options) {
          const key = [p, q.id, JSON.stringify(value)].join("/");
          if (!survive.has(key)) expected.push(key);
        }
    const computed = eliminationWatch(input).map((e) => [e.userId, e.questionId, e.outcomeKey].join("/"));
    assert.deepEqual(computed.sort(), expected.sort(), "card " + run);
  }
});
