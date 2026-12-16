// bracket-core.js -- season 2+ playoff bracket logic, shared by
// bracket.html (draws the bracket) and records.html (Hall of Champions).
// Plain functions on the page's global scope.

// ─────────────────────────────────────────────
// Season 2+ playoff format. JavaScript copy of the bot's
// voltball_playoffs.py -- keep the two in step. Both brackets use one
// 8-slot template (1v8, 4v5, 2v7, 3v6, no reseeding); a seed the bracket
// doesn't have is a bye. Seeds come from the final regular-season
// standings, which playoff games no longer change.
// ─────────────────────────────────────────────
const SLOT_ORDER = { 4: [1, 4, 2, 3], 8: [1, 8, 4, 5, 2, 7, 3, 6] };

function planForCount(n){
  if (n < 4) return { titleSize: 0, consolationSize: 0, slots: 0, rounds: 0 };
  if (n < 8) return { titleSize: 4, consolationSize: 0, slots: 4, rounds: 2 };
  const title = n >= 14 ? 8 : 6;
  return { titleSize: title, consolationSize: Math.min(8, n - title), slots: 8, rounds: 3 };
}

function roundName(plan, i){
  if (plan.rounds === 3){
    return [plan.titleSize === 6 ? 'Wild Card Round' : 'Quarterfinals', 'Semifinals', 'Championship'][i] || `Round ${i + 1}`;
  }
  return ['Semifinals', 'Championship'][i] || `Round ${i + 1}`;
}

function consolationRoundName(plan, i){
  if (i === plan.rounds - 1) return 'Consolation Final';
  if (i === plan.rounds - 2) return 'Consolation Semifinals';
  return 'Consolation First Round';
}

// Same order as get_standings() in the bot and standings.html: wins,
// point differential (1 decimal), points for, then team id so a full
// tie always lands the same way.
function rankStandings(rows){
  const diff = r => Math.round(((r.points_for ?? 0) - (r.points_against ?? 0)) * 10) / 10;
  return [...rows].sort((a, b) =>
    ((b.wins ?? 0) - (a.wins ?? 0)) ||
    (diff(b) - diff(a)) ||
    ((b.points_for ?? 0) - (a.points_for ?? 0)) ||
    (String(a.team_id) < String(b.team_id) ? -1 : String(a.team_id) > String(b.team_id) ? 1 : 0)
  ).map(r => r.team_id);
}

// winnerOf(roundIndex, a, b) -> { decided, winner, match, forfeit, live }.
// decided with winner null = both sides forfeited (empty seat).
function buildBracketRounds(seededIds, slots, winnerOf){
  if (!seededIds.length || !SLOT_ORDER[slots]) return [];
  const seedOf = {};
  seededIds.forEach((id, i) => { seedOf[id] = i + 1; });
  let seats = SLOT_ORDER[slots].map(s => ({ id: s <= seededIds.length ? seededIds[s - 1] : null, known: true }));
  const rounds = [];
  let r = 0;
  while (seats.length >= 2){
    const entries = [], next = [];
    for (let i = 0; i < seats.length; i += 2){
      const A = seats[i], B = seats[i + 1];
      const e = { a: A.id, b: B.id, seedA: seedOf[A.id] || null, seedB: seedOf[B.id] || null, winner: null };
      if (!(A.known && B.known)){
        e.kind = 'pending'; next.push({ id: null, known: false });
      } else if (A.id && B.id){
        e.kind = 'game';
        const res = winnerOf(r, A.id, B.id);
        e.result = res;
        const w = (res.winner === A.id || res.winner === B.id) ? res.winner : null;
        e.winner = w;
        next.push({ id: w, known: !!w || !!res.decided });
      } else if (A.id || B.id){
        e.kind = 'bye'; e.winner = A.id || B.id; next.push({ id: e.winner, known: true });
      } else {
        e.kind = 'empty'; next.push({ id: null, known: true });
      }
      entries.push(e);
    }
    rounds.push(entries);
    seats = next;
    r += 1;
  }
  return rounds;
}

function bracketChampion(rounds){
  if (!rounds.length) return null;
  const last = rounds[rounds.length - 1][0];
  return (last.kind === 'game' || last.kind === 'bye') ? last.winner : null;
}

// Rebuilds both season 2+ brackets from the database rows. Returns null
// when the season isn't in this format (season 1's top-4 layout) or the
// first playoff round doesn't match what the bot scheduled.
function computeV2Brackets(season, schedule, matches, standings){
  const ranked = rankStandings(standings);
  const plan = planForCount(ranked.length);
  if (!plan.rounds) return null;
  const firstWeek = season.week_count + 1;
  const titleSeeds = ranked.slice(0, plan.titleSize);
  const consSeeds = ranked.slice(plan.titleSize, plan.titleSize + plan.consolationSize);
  const out = ranked.slice(plan.titleSize + plan.consolationSize);

  const samePair = (r, a, b) => (r.team_a_id === a && r.team_b_id === b) || (r.team_a_id === b && r.team_b_id === a);
  const winnerOf = (roundIndex, a, b) => {
    const w = firstWeek + roundIndex;
    const m = matches.find(x => x.week_number === w && samePair(x, a, b));
    // Spoiler gate: a result only shows once its recap has posted in Discord.
    if (m) return m.recap_posted_at ? { decided: true, winner: m.winner_team_id, match: m } : { decided: false, live: true, match: m };
    const sch = schedule.find(x => x.week_number === w && samePair(x, a, b));
    if (sch && sch.is_forfeit) return { decided: true, winner: sch.forfeit_winner_team_id || null, forfeit: true };
    return { decided: false };
  };

  const titleRounds = buildBracketRounds(titleSeeds, plan.slots, winnerOf);
  const consRounds = buildBracketRounds(consSeeds, plan.slots, winnerOf);

  const expected = [...titleRounds[0], ...(consRounds[0] || [])].filter(e => e.kind === 'game');
  const actual = schedule.filter(x => x.week_number === firstWeek);
  const sameRound = expected.length === actual.length && expected.every(e => actual.some(x => samePair(x, e.a, e.b)));
  if (!sameRound) return null;

  return { plan, titleSeeds, consSeeds, out, titleRounds, consRounds };
}
