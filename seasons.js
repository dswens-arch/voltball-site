// seasons.js -- shared season archive helpers for Standings, Results,
// Bracket and Records.
//
// Before this, every page loaded only the newest season
// (`order=created_at.desc&limit=1`), so the moment season 2 was created
// in "upcoming" status, season 1's standings, results and bracket
// vanished from the site. These helpers let a page:
//   1. load every season for the server,
//   2. pick which one to show (?season=<id> in the URL wins; otherwise
//      the newest season that has actually started, so an upcoming
//      season in sign-ups doesn't blank the page),
//   3. draw a season picker and a "sign-ups are open" banner.
//
// Test seasons (is_test) are left out of the picker and the default
// choice, but still open with an explicit ?season=<id> link.

(function(){
  const STARTED = new Set(["active", "playoffs", "complete"]);

  function fmtSeasonStatus(status){
    return { active: "In season", playoffs: "Playoffs", complete: "Final", upcoming: "Sign-ups open" }[status] || status;
  }

  // All seasons for the server, newest first.
  async function loadSeasons(supabaseGet, guildId){
    return supabaseGet(
      `voltball_seasons?guild_id=eq.${guildId}&order=created_at.desc&select=*`
    );
  }

  function requestedSeasonId(){
    return new URLSearchParams(location.search).get("season");
  }

  // Returns { season, upcoming, visible }:
  //   season   -- the season the page should show (or null)
  //   upcoming -- a newer season still in sign-ups, when the page fell
  //               back to an older started one (for the banner), else null
  //   visible  -- the seasons to list in the picker
  function chooseSeason(seasons){
    const visible = seasons.filter(s => !s.is_test);
    const wanted = requestedSeasonId();
    if (wanted){
      const hit = seasons.find(s => String(s.id) === String(wanted));
      if (hit){
        const list = visible.some(s => s.id === hit.id) ? visible : [hit, ...visible];
        return { season: hit, upcoming: null, visible: list };
      }
    }
    const pool = visible.length ? visible : seasons;
    const newest = pool[0] || null;
    if (newest && newest.status === "upcoming"){
      const started = pool.find(s => STARTED.has(s.status));
      if (started) return { season: started, upcoming: newest, visible };
    }
    return { season: newest, upcoming: null, visible };
  }

  function escapeHtml(s){
    return String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  }

  // Draws the picker (and the sign-ups banner, if any) into `mountId`.
  // Changing the picker reloads the page with ?season=<id>, so every
  // page keeps its own simple "load one season" logic.
  function renderSeasonControls(mountId, choice){
    const mount = document.getElementById(mountId);
    if (!mount || !choice.season) return;
    const options = choice.visible.map(s => {
      const label = `${escapeHtml(s.name || "Season")} · ${fmtSeasonStatus(s.status)}`;
      return `<option value="${escapeHtml(s.id)}"${s.id === choice.season.id ? " selected" : ""}>${label}</option>`;
    }).join("");
    const banner = choice.upcoming
      ? `<div class="season-banner">⚡ <b>${escapeHtml(choice.upcoming.name || "The next season")}</b> sign-ups are open. You're looking at ${escapeHtml(choice.season.name || "last season")} until it kicks off.</div>`
      : "";
    const picker = choice.visible.length > 1 || choice.upcoming
      ? `<label class="season-picker"><span>Season</span><select id="season-select">${options}</select></label>`
      : "";
    mount.innerHTML = banner + picker;
    const sel = document.getElementById("season-select");
    if (sel){
      sel.addEventListener("change", () => {
        const url = new URL(location.href);
        url.searchParams.set("season", sel.value);
        url.searchParams.delete("live");
        location.href = url.toString();
      });
    }
  }

  // Styles live here so the four pages stay in step.
  const css = `
    .season-controls{ margin:14px 0 4px; display:flex; flex-direction:column; gap:10px; }
    .season-banner{ background:rgba(232,255,60,0.08); border:1px solid rgba(232,255,60,0.35); color:var(--text);
      border-radius:10px; padding:10px 14px; font-size:13px; }
    .season-banner b{ color:var(--striker); }
    .season-picker{ display:inline-flex; align-items:center; gap:10px; font-family:'Chakra Petch',sans-serif;
      font-size:11px; letter-spacing:0.08em; text-transform:uppercase; color:var(--text-dim); }
    .season-picker select{ background:var(--panel-2); color:var(--text); border:1px solid var(--line); border-radius:8px;
      padding:8px 12px; font-family:'Inter',sans-serif; font-size:13px; text-transform:none; letter-spacing:0; cursor:pointer; }
  `;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  window.VBSeasons = { loadSeasons, chooseSeason, renderSeasonControls, fmtSeasonStatus, escapeHtml };
})();
