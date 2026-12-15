// conditions.js -- weekly match-day conditions (season 2).
//
// MIRRORS zappy-clash-bot/voltball_conditions.py EXACTLY. The bot picks
// each week's condition from SHA-256("<season_id>:<week>") with the same
// weights and order as below; this file repeats that so the site can show
// the condition without any database column. If you change the table,
// weights, ORDER or pick logic in one place, change it in the other, and
// check `node conditions.js` prints the same lines as
// `python3 voltball_conditions.py`.
(function (root) {
  const CLEAR = 'clear';
  const CONDITIONS = {
    clear:        { name: 'Clear Skies',       emoji: '☀️', weight: 30,
                    summary: 'Perfect conditions. Nothing changes this week.',
                    tip: 'Play your usual game.' },
    rain:         { name: 'Rain-Soaked Pitch', emoji: '🌧️', weight: 14,
                    summary: 'Guards +5%, Surge Backs -3%.',
                    tip: 'Defense-heavy lineups get the edge.' },
    fast_turf:    { name: 'Fast Turf',         emoji: '💨', weight: 14,
                    summary: 'Surge Backs +5%, defenses 8% weaker.',
                    tip: 'A good week to try Offense.' },
    floodlights:  { name: 'Floodlights',       emoji: '🔦', weight: 14,
                    summary: "The QB's effect is 1.75x stronger.",
                    tip: 'Put your best SPK Zappy at QB.' },
    thunderstorm: { name: 'Thunderstorm',      emoji: '⛈️', weight: 14,
                    summary: 'Big plays are 60% more likely, for both sides.',
                    tip: 'Aggressive Tempo becomes a fair bet.' },
    heat_wave:    { name: 'Heat Wave',         emoji: '🥵', weight: 14,
                    summary: 'From the 3rd quarter, Tempo 8+ teams score 5% less and Tempo 3 or lower 2% more.',
                    tip: 'Controlled Tempo holds up in the heat.' },
  };
  // Fixed pick order -- must match ORDER in voltball_conditions.py.
  const ORDER = [CLEAR, 'rain', 'fast_turf', 'floodlights', 'thunderstorm', 'heat_wave'];

  async function roll(seasonId, week, salt) {
    const key = `${seasonId}:${week}` + (salt ? `:${salt}` : '');
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    // First 4 bytes == first 8 hex digits, as in the Python version.
    return new DataView(buf).getUint32(0, false) / 0x100000000;
  }

  function weighted(r, keys) {
    const total = keys.reduce((s, k) => s + CONDITIONS[k].weight, 0);
    const target = r * total;
    let acc = 0;
    for (const k of keys) {
      acc += CONDITIONS[k].weight;
      if (target < acc) return k;
    }
    return keys[keys.length - 1];
  }

  async function rawPick(seasonId, week, previous) {
    const first = weighted(await roll(seasonId, week), ORDER);
    if (first === CLEAR || first !== previous) return first;
    const others = ORDER.filter(k => k !== previous);
    return weighted(await roll(seasonId, week, 'repeat'), others);
  }

  // Condition key for a season's week (1-based); never the same
  // non-clear condition two weeks running.
  async function conditionKeyForWeek(seasonId, week) {
    let previous = null, key = CLEAR;
    const last = Math.max(1, parseInt(week, 10) || 1);
    for (let w = 1; w <= last; w++) {
      key = await rawPick(String(seasonId), w, previous);
      previous = key;
    }
    return key;
  }

  async function conditionForWeek(seasonId, week) {
    const key = await conditionKeyForWeek(seasonId, week);
    return { key, ...CONDITIONS[key] };
  }

  // For a match row already played: the bot stored the key in recap.condition.
  // Matches from before conditions existed have none and played in Clear Skies.
  function conditionFromKey(key) {
    const k = CONDITIONS[key] ? key : CLEAR;
    return { key: k, ...CONDITIONS[k] };
  }

  const api = { CLEAR, CONDITIONS, ORDER, conditionKeyForWeek, conditionForWeek, conditionFromKey };
  root.VoltballConditions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // `node conditions.js` -- prints the same known answers as voltball_conditions.py.
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    (async () => {
      for (const sid of ['test-season', '00000000-0000-0000-0000-000000000000']) {
        const keys = [];
        for (let w = 1; w <= 14; w++) keys.push(await conditionKeyForWeek(sid, w));
        console.log(sid, JSON.stringify(keys));
      }
    })();
  }
})(typeof window !== 'undefined' ? window : globalThis);
