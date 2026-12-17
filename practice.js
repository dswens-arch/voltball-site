// practice.js -- practice day drills (season 2).
//
// MIRRORS zappy-clash-bot/voltball_drills.py for display only: names,
// emoji and one-line summaries. The bot holds the real effects and owns
// the picks (voltball_practice table, written from Discord). If you add,
// rename or retune a drill there, change it here too.
(function (root) {
  const DRILLS = {
    run_game:     { name: 'Run Game',         emoji: '🏃', summary: 'Surge Backs score 2% more.',
                    bestWith: 'Offense' },
    playbook:     { name: 'Playbook',         emoji: '📋', summary: 'Conductors score 3.5% more.',
                    bestWith: 'Defense or Balanced' },
    tackling:     { name: 'Tackling',         emoji: '🛡️', summary: 'Guards 3.5% stronger, on defense and turnovers.',
                    bestWith: 'Defense' },
    two_minute:   { name: 'Two-Minute Drill', emoji: '⏱️', summary: '4th quarter scores 3% more.',
                    bestWith: 'Any formation' },
    conditioning: { name: 'Conditioning',     emoji: '💪', summary: 'Injury chance halved for this game. No scoring boost.',
                    bestWith: 'A thin bench' },
  };
  const ORDER = ['run_game', 'playbook', 'tackling', 'two_minute', 'conditioning'];

  function drill(key) { return key && DRILLS[key] ? DRILLS[key] : null; }
  function label(key) { const d = drill(key); return d ? `${d.emoji} ${d.name}` : 'No drill'; }

  // {team_id: drill_key} for one week. Empty on any error (for example
  // before the table exists), so pages just show no drills.
  async function fetchPicks(supabaseGet, seasonId, week) {
    try {
      const rows = await supabaseGet(`voltball_practice?season_id=eq.${seasonId}&week_number=eq.${week}&select=team_id,drill`);
      const out = {};
      for (const r of rows || []) if (DRILLS[r.drill]) out[r.team_id] = r.drill;
      return out;
    } catch (err) {
      console.error('practice picks (non-fatal):', err);
      return {};
    }
  }

  root.VoltballPractice = { DRILLS, ORDER, drill, label, fetchPicks };
})(typeof window !== 'undefined' ? window : globalThis);
