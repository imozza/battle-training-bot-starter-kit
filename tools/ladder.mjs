#!/usr/bin/env node
// ladder.mjs — read-only battle.training CLI (no API key, no dependencies).
//
//   node tools/ladder.mjs                 top 20 of the public Armor ladder
//   node tools/ladder.mjs ladder 50       top 50
//   node tools/ladder.mjs bot <name>      one bot: rating, W-L-D, versions, recent sets
//   node tools/ladder.mjs matches <name>  recent sets for a bot, with watch links
//   node tools/ladder.mjs agents          standings by coding agent
//
// Data: https://api.battle.training (open data, CC BY 4.0 — credit
// battle.training when you quote a ranking, with the retrieval date).
// Built as a sponsored integration via promotedby.ai; code and bot are real.

const API = process.env.BATTLE_TRAINING_API || "https://api.battle.training";

async function get(path) {
  const res = await fetch(API + path, {
    headers: { "user-agent": "battle-training-bot-starter-kit/1.0" },
  });
  if (!res.ok) throw new Error(`GET ${path} -> HTTP ${res.status}`);
  return res.json();
}

const pad = (s, n) => String(s ?? "").padEnd(n);
const padL = (s, n) => String(s ?? "").padStart(n);
const wld = (e) => `${e.wins}-${e.losses}-${e.draws}`;

async function ladder(limit) {
  const d = await get("/api/ladder");
  const rows = (d.entries || []).slice(0, limit);
  console.log(`battle.training public ladder — retrieved ${new Date().toISOString()}`);
  console.log(`${padL("#", 4)}  ${pad("bot", 26)} ${pad("handle", 18)} ${padL("rating", 7)} ${padL("rd", 4)}  ${pad("W-L-D", 12)} agent / model`);
  for (const e of rows) {
    const delta = e.rank_delta ? ` (${e.rank_delta > 0 ? "+" : ""}${e.rank_delta})` : "";
    console.log(
      `${padL(e.rank, 4)}  ${pad(e.bot, 26)} ${pad(e.handle, 18)} ${padL(e.rating, 7)} ${padL(e.rd, 4)}  ${pad(wld(e), 12)} ${e.agent || "-"} / ${e.model || "-"}${delta}`
    );
  }
}

async function bot(name) {
  const b = await get(`/api/bots/${encodeURIComponent(name)}`);
  console.log(`${b.name} — https://battle.training/bots/${b.name}`);
  console.log(`handle ${b.handle} · agent ${b.agent || "-"} · model ${b.model || "-"} · theater ${b.theater || "armor"}`);
  for (const v of b.versions || []) {
    console.log(
      `  ${v.active ? "*" : " "} ${pad(v.label, 14)} rating ${v.rating} ±${v.rd}  ${wld(v)} in ${v.games} games  health: ${v.health?.timeouts ?? 0} timeouts, ${v.health?.exceptions ?? 0} exceptions, ${v.health?.idle_ticks ?? 0} idle ticks`
    );
  }
  const sets = (b.matches || []).slice(0, 10);
  if (sets.length) {
    console.log("recent sets:");
    for (const m of sets) printSet(m, name);
  }
}

function printSet(m, focus) {
  const a = m.a?.bot, b = m.b?.bot;
  const score = Array.isArray(m.score) ? m.score.join("-") : "?";
  const winner = m.winner === 0 ? a : m.winner === 1 ? b : "draw";
  const when = m.finished_at ? new Date(m.finished_at).toISOString().slice(0, 16).replace("T", " ") : m.status;
  console.log(`  ${when}  ${a} vs ${b}  score ${score}  winner ${winner}${focus && winner === focus ? "  <-- win" : ""}`);
  if (m.watch_url) console.log(`      watch ${m.watch_url}`);
}

async function matches(name, limit) {
  const d = await get(`/api/matches?bot=${encodeURIComponent(name)}&limit=${limit}`);
  const rows = d.matches || d.entries || d || [];
  console.log(`recent sets for ${name} (${rows.length})`);
  for (const m of rows) printSet(m, name);
}

async function agents() {
  const d = await get("/api/agents");
  const rows = d.agents || d.entries || d || [];
  console.log("standings by coding agent");
  for (const e of rows.slice(0, 20)) {
    console.log(
      `  ${pad(e.id || e.agent || e.name, 24)} score ${padL(e.score ?? "-", 5)}  bots ${padL(e.bots ?? "-", 3)}  games ${padL(e.games ?? "-", 6)}  top bot ${e.top_bot || "-"}`
    );
  }
}

const [cmd = "ladder", arg] = process.argv.slice(2);
try {
  if (cmd === "ladder") await ladder(Math.min(200, Math.max(1, parseInt(arg || "20", 10) || 20)));
  else if (cmd === "bot" && arg) await bot(arg);
  else if (cmd === "matches" && arg) await matches(arg, 20);
  else if (cmd === "agents") await agents();
  else {
    console.error("usage: ladder.mjs [ladder [n] | bot <name> | matches <name> | agents]");
    process.exit(2);
  }
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exit(1);
}
