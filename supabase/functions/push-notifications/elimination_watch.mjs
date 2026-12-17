// Exact locked-card elimination conditions. No probabilities or league writes.
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(value[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}

function optionsOf(q) {
  let choices = q.options;
  if (typeof choices === "string") {
    try {
      choices = JSON.parse(choices);
    } catch {
      choices = null;
    }
  }
  return Array.isArray(choices) ? choices.filter((a) => a != null) : [];
}

function straightOptions(q, options) {
  return (
    options.length === 2 &&
    options.every((x) => typeof x === "string") &&
    !/\bspread\b/i.test([q.prompt, ...options].join(" ")) &&
    options.every(
      (x) => !/\b(?:yes|no|over|under|both|neither)\b/i.test(x) && !/[+-]\s*\d+(?:\.\d+)?\s*$/.test(x),
    )
  );
}

function answerLabel(value) {
  if (value && typeof value === "object")
    return String(value.label ?? value.name ?? value.display_name ?? value.value ?? canonical(value));
  return String(value);
}

function makeGame(q, people) {
  const declared = optionsOf(q),
    ballots = people.map((p) => q.picks?.[p.id]);
  const values = declared.length ? [...declared] : ballots.filter((v) => v != null);
  if (String(q.sport).trim().toUpperCase() === "NFL" && straightOptions(q, declared))
    values.push("Tie / no winner");
  const unique = new Map(values.map((v) => [canonical(v), v]));
  const choices = [...unique].map(([key, value]) => {
    let mask = 0;
    ballots.forEach((v, i) => {
      if (v != null && canonical(v) === key) mask |= 1 << i;
    });
    return { key, value, mask };
  });
  if (!declared.length) choices.push({ key: null, value: null, mask: 0 }); // An unlisted free response can miss every ballot.
  return { q, declared, choices };
}

function addMask(scores, mask) {
  for (let i = 0; mask; i++, mask >>>= 1) if (mask & 1) scores[i]++;
}

function winsTie(target, opponent, known) {
  if (known && target.tieRank !== opponent.tieRank) return target.tieRank < opponent.tieRank;
  if (!known && target.guess !== opponent.guess) {
    // One value of the actual tiebreaker can favor this contender against everyone:
    // their own guess. A valid guess always outranks a missing one.
    if (target.guess != null) return true;
    if (opponent.guess != null) return false;
  }
  return target.seed < opponent.seed;
}

function survivalTester(snapshot, games, start, index) {
  const field = snapshot.people,
    bit = 1 << index;
  // Resolve every tie in the target's best possible scenario.
  const betterTie = field.map((p, i) => i !== index && !winsTie(field[index], p, snapshot.actualKnown));
  const masks = games.map((g) => {
    const mine = g.choices.find((c) => c.mask & bit);
    if (mine) return [mine.mask]; // Giving me this pick never improves any opponent relative to me.
    const options = [...new Set(g.choices.map((c) => c.mask))];
    return options.filter((a) => !options.some((b) => a !== b && (a & b) === b));
  });
  let budget = 65000;
  function ahead(scores, gain) {
    return scores.reduce(
      (n, s, i) =>
        n +
        (i !== index && (s + gain > scores[index] || (s + gain === scores[index] && betterTie[i])) ? 1 : 0),
      0,
    );
  }
  return function test(fixed = -1, outcome = 0) {
    const scores = start.slice(),
      unpicked = [];
    masks.forEach((choices, i) => {
      if (i === fixed) addMask(scores, outcome);
      else if (choices.length === 1) addMask(scores, choices[0]);
      else unpicked.push(choices);
    });
    function visit(values, k) {
      if (ahead(values, 0) >= snapshot.cut) return false;
      if (k === unpicked.length || ahead(values, unpicked.length - k) < snapshot.cut) return true;
      if (--budget < 0) return null; // Never issue an alert from an unfinished proof.
      let unknown = false;
      for (const mask of unpicked[k]) {
        const next = values.slice();
        addMask(next, mask);
        const can = visit(next, k + 1);
        if (can === true) return true;
        if (can === null) unknown = true;
        if (budget < 0) return null;
      }
      return unknown ? null : false;
    }
    return visit(scores, 0);
  };
}

function conditionFor(game, choice) {
  const { q, declared } = game;
  const prompt = String(q.prompt || "This pick").trim();
  if (straightOptions(q, declared) && declared.includes(choice.value)) {
    const [a, b] = declared;
    const label = prompt
      .toLowerCase()
      .replace(/^(?:who (?:will )?wins?(?: the game)?|(?:game|straight.up) winner)\s*[:?–-]?\s*/i, "")
      .replace(/[?.!]$/, "")
      .trim();
    const sides = label
      .split(/\s+(?:vs\.?|versus|at|@)\s+/i)
      .map((x) => x.trim())
      .sort();
    const teams = declared.map((x) => x.trim().toLowerCase()).sort();
    if (!label || (sides.length === 2 && sides[0] === teams[0] && sides[1] === teams[1])) {
      return `${choice.value} beats ${choice.value === a ? b : a}`;
    }
  }
  return `the result for “${prompt}” is ${answerLabel(choice.value)}`;
}

function eliminationWatch(snapshot) {
  const people = snapshot?.people,
    round = snapshot?.round;
  if (
    !Array.isArray(people) ||
    !Array.isArray(snapshot.questions) ||
    ![1, 2, 3, 4].includes(round) ||
    people.length !== [8, 6, 4, 2][round - 1] ||
    snapshot.field !== people.length ||
    snapshot.cut !== [6, 4, 2, 1][round - 1] ||
    new Set(people.map((p) => p.id)).size !== people.length ||
    new Set(people.map((p) => p.seed)).size !== people.length ||
    people.some(
      (p) => !p.id || !Number.isInteger(p.seed) || !Number.isFinite(p.base) || !Number.isInteger(p.tieRank),
    )
  )
    return [];
  const start = people.map((p) => p.base),
    games = [];
  for (const q of snapshot.questions) {
    if (q.result == null) {
      games.push(makeGame(q, people));
      continue;
    }
    const answer = canonical(q.result);
    people.forEach((p, i) => {
      if (q.picks?.[p.id] != null && canonical(q.picks[p.id]) === answer) start[i]++;
    });
  }
  const events = [];
  people.forEach((person, index) => {
    const test = survivalTester(snapshot, games, start, index);
    if (test() !== true) return; // Already out, or no verified path to survive.
    games.forEach((game, g) => {
      for (const choice of game.choices) {
        if (choice.key === null || test(g, choice.mask) !== false) continue;
        const condition = conditionFor(game, choice),
          name = String(person.name || person.username || "This player");
        events.push({
          userId: person.id,
          name,
          username: person.username,
          questionId: game.q.id,
          outcomeKey: choice.key,
          condition,
          message: `If ${condition}, ${name} is eliminated.`,
        });
      }
    });
  });
  return events;
}

export { eliminationWatch };
