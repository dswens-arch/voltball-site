// status.js -- the league status line on Home and Results.
//
// One line that says what's happening right now, worked out from the
// public schedule and match rows (no database changes needed):
//   RUNNING LATE  a kickoff is 5+ minutes past with no result yet
//   LIVE NOW      a game is airing (playback started, recap not posted)
//   ON SCHEDULE   the next kickoff time and matchup
//   OFF-SEASON    no season being played; sign-ups open or season final
// The bot already alerts the league office when a game runs late (the
// voltball_watchdog loop), so the late state just says so.
//
// Usage: <div id="vb-status"></div> plus <script src="status.js"></script>.

(function(){
  const GUILD_ID = "1310425792349601985";
  const SUPABASE_URL = "https://texlxhkzsbvwvptjanhd.supabase.co";
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRleGx4aGt6c2J2d3ZwdGphbmhkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM4NTU3MTYsImV4cCI6MjA4OTQzMTcxNn0.yihmxMxvdnV0zLaT8JVddT0zYd9MB3Ol9mj0Xnfl4KM";
  const LATE_MS = 5 * 60 * 1000;
  const REFRESH_MS = 60 * 1000;

  async function get(path){
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, "Accept-Profile": "public" },
    });
    if (!res.ok) throw new Error(`Supabase read failed: ${res.status}`);
    return res.json();
  }

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));

  // "Sunday 9:00 AM" in the viewer's own time zone, or just the time if
  // it's today.
  function fmtKickoff(iso, now){
    const d = new Date(iso);
    const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay ? `today ${time}` : `${d.toLocaleDateString(undefined, { weekday: "long" })} ${time}`;
  }

  // Pure: decides which state to show. Exported for tests.
  function decideStatus({ seasons, pending, live, teamsById, now }){
    const visible = seasons.filter(s => !s.is_test);
    const playing = visible.find(s => s.status === "active" || s.status === "playoffs");
    if (!playing){
      const upcoming = visible.find(s => s.status === "upcoming");
      if (upcoming) return { kind: "off", text: `${esc(upcoming.name || "The next season")} sign-ups are open · kickoff date to be announced`, link: ["./lineup.html", "Register"] };
      const last = visible[0];
      if (last) return { kind: "off", text: `${esc(last.name || "The season")} is final · see every champion`, link: ["./records.html", "Records"] };
      return null;
    }
    const name = id => esc((teamsById[id] || {}).team_name || "TBD");
    const nowMs = now.getTime();
    const late = pending.find(p => new Date(p.scheduled_kickoff_at).getTime() <= nowMs - LATE_MS);
    const next = pending.find(p => new Date(p.scheduled_kickoff_at).getTime() > nowMs);
    if (late){
      const t = new Date(late.scheduled_kickoff_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      return { kind: "late", text: `The ${t} game (${name(late.team_a_id)} vs ${name(late.team_b_id)}) hasn't started yet. The league office has been alerted.`, link: null };
    }
    if (live){
      const nextBit = next ? ` · next kickoff ${fmtKickoff(next.scheduled_kickoff_at, now)}` : "";
      return { kind: "live", text: `<b>${name(live.team_a_id)} vs ${name(live.team_b_id)}</b> is playing${nextBit}`, link: [`./results.html?live=${encodeURIComponent(live.id)}`, "Watch live"] };
    }
    if (next){
      return { kind: "ok", text: `Next kickoff: <b>${fmtKickoff(next.scheduled_kickoff_at, now)}</b> · ${name(next.team_a_id)} vs ${name(next.team_b_id)}`, link: ["./lineup.html", "Lineup"] };
    }
    return { kind: "ok", text: `${esc(playing.name || "This season")}: no games on the clock right now. Next week's kickoff times post when the week opens.`, link: ["./standings.html", "Standings"] };
  }

  const LABEL = { ok: "On schedule", live: "Live now", late: "Running late", off: "Off-season" };

  function render(mount, st){
    if (!st){ mount.innerHTML = ""; return; }
    mount.innerHTML = `<div class="vb-status ${st.kind}">
      <span class="vb-dot"></span><span class="vb-label">${LABEL[st.kind]}</span>
      <span class="vb-text">${st.text}</span>
      ${st.link ? `<a class="vb-link" href="${st.link[0]}">${st.link[1]} →</a>` : ""}
    </div>`;
  }

  async function load(){
    const seasons = await get(`voltball_seasons?guild_id=eq.${GUILD_ID}&order=created_at.desc&select=id,name,status,is_test`);
    const playing = seasons.find(s => !s.is_test && (s.status === "active" || s.status === "playoffs"));
    let pending = [], live = null, teamsById = {};
    if (playing){
      const nowIso = new Date().toISOString();
      const [sched, liveRows] = await Promise.all([
        get(`voltball_schedule?season_id=eq.${playing.id}&resolved_at=is.null&scheduled_kickoff_at=not.is.null&is_forfeit=not.is.true&order=scheduled_kickoff_at.asc&select=id,team_a_id,team_b_id,scheduled_kickoff_at`),
        get(`voltball_matches?season_id=eq.${playing.id}&recap_posted_at=is.null&playback_starts_at=lte.${encodeURIComponent(nowIso)}&order=playback_starts_at.asc&limit=1&select=id,team_a_id,team_b_id`),
      ]);
      pending = sched;
      live = liveRows[0] || null;
      const ids = [...new Set([...pending.slice(0, 3), ...(live ? [live] : [])].flatMap(r => [r.team_a_id, r.team_b_id]))].filter(Boolean);
      if (ids.length){
        const teams = await get(`voltball_teams_public?id=in.(${ids.join(",")})&select=id,team_name`);
        for (const t of teams) teamsById[t.id] = t;
      }
    }
    return decideStatus({ seasons, pending, live, teamsById, now: new Date() });
  }

  async function refresh(mount){
    try { render(mount, await load()); }
    catch (err){ console.error("Status line failed (non-fatal):", err); }
  }

  const css = `
    .vb-status{ display:flex; flex-wrap:wrap; gap:8px 14px; align-items:center; background:var(--panel, #151827);
      border:1px solid var(--line, #262B40); border-radius:999px; padding:10px 18px; font-size:14px; color:var(--text, #E7E9F2); }
    .vb-status .vb-dot{ width:10px; height:10px; border-radius:50%; background:var(--guard, #2DE1C2); box-shadow:0 0 10px rgba(45,225,194,0.6); flex:none; }
    .vb-status.live .vb-dot{ background:var(--alert, #FF3D6E); box-shadow:0 0 10px rgba(255,61,110,0.7); animation:vbPulse 1.4s infinite; }
    .vb-status.late .vb-dot{ background:#FFB020; box-shadow:0 0 10px rgba(255,176,32,0.7); }
    .vb-status.off .vb-dot{ background:var(--mid, #7B5CFF); box-shadow:0 0 10px rgba(123,92,255,0.6); }
    .vb-status .vb-label{ font-family:'Chakra Petch',sans-serif; font-weight:700; font-size:12px; letter-spacing:0.1em; text-transform:uppercase; }
    .vb-status.live .vb-label{ color:var(--alert, #FF3D6E); }
    .vb-status.late .vb-label{ color:#FFB020; }
    .vb-status.ok .vb-label{ color:var(--guard, #2DE1C2); }
    .vb-status.off .vb-label{ color:#a595ff; }
    .vb-status .vb-text{ color:var(--text-dim, #8A8FA8); }
    .vb-status .vb-text b{ color:var(--text, #E7E9F2); font-weight:600; }
    .vb-status .vb-link{ margin-left:auto; color:var(--striker, #E8FF3C); font-weight:600; text-decoration:none; white-space:nowrap; }
    @keyframes vbPulse{ 50%{ opacity:0.35; } }
    @media (max-width: 640px){ .vb-status{ border-radius:14px; } .vb-status .vb-link{ margin-left:0; } }
  `;

  if (typeof document !== "undefined" && document.getElementById){
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    const mount = document.getElementById("vb-status");
    if (mount){
      refresh(mount);
      setInterval(() => refresh(mount), REFRESH_MS);
    }
  }

  if (typeof window !== "undefined") window.VBStatus = { decideStatus };
})();
