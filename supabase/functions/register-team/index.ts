// supabase/functions/register-team/index.ts
//
// Real wallet-authenticated team registration — the website equivalent
// of Discord's /voltball_team_register. Same signature-verification
// pattern as submit-lineup (proven working in production), but with
// one important difference in what gets trusted:
//
// submit-lineup trusts the client's claimed asset_ids, because
// get_locked_lineup_team() in the Python resolution job ALREADY
// re-verifies live wallet holdings at match time — a lie there gets
// caught downstream. Hero/collab ownership has NO equivalent
// downstream re-check anywhere in the system: it's checked once, at
// registration, and trusted for the entire season. So THIS function
// cannot skip live verification the way submit-lineup does — it
// queries the real Algorand indexer directly before writing anything.
//
// ── SCHEMA NOTE ──
// owner_discord_id is nullable — website registration has no Discord
// login of its own. Instead, this function reverse-looks-up the
// `wallets` table (the same one your bot's /link flow already
// populates) to see if this wallet is already associated with a
// Discord user, and auto-fills owner_discord_id if so. If nobody's
// linked this wallet on Discord, it just stays null — the team still
// works fine, wallet-only. Either way, uniqueness for website-
// registered teams is enforced by
// UNIQUE(guild_id, wallet_address, season_id) — see the migration note
// in voltball_schema.sql. Discord-registered teams are untouched; both
// paths coexist and can resolve to the same team automatically.
//
// ── VERIFICATION MECHANISM — broadcast, not raw signature check ──
// The client signs a real, harmless 0-ALGO self-payment transaction
// (not arbitrary data) with the canonical payload in the note field.
// Verification here is a real broadcast to algod — if it's accepted,
// the signature (and rekey authority, if any) was cryptographically
// valid, because that's algod's own consensus-level job, not custom
// code here. Rekeying is core Algorand protocol behavior, so this
// needs no special-casing for it at all, unlike arbitrary-data signing
// (signData), which needed a specific newer Pera SDK build for rekey
// support that proved too fragile to load reliably via esm.sh.
//
// Confirmed working end-to-end against a real rekeyed test wallet
// (see chat) after two rounds of fixing the client-side transaction
// construction (sender/receiver field names, then letting algosdk's
// own Algodv2 client shape suggestedParams instead of hand-building
// it) — both were genuine bugs, not rekey-specific, caught via a
// live on-page debug harness in lineup.html.
//
// ── 8-ZAPPY CHECK (season 2) ──
// Nobody can join without being able to field a full team. The wallet
// must hold at least MIN_ROSTER_ZAPPIES roster-eligible Zappies (main
// collection only, not Heroes/collabs) at registration time. lineup.html
// checks this too, but only this check can't be skipped. If a coach
// drops below 8 later, the bot fills the empty spots with random
// Zappies and the 18% no-lineup penalty (see fill_in_players in
// voltball_lineup_service.py), so this is the only hard gate.

import { withSupabase } from 'npm:@supabase/server@^1'
import algosdk from 'npm:algosdk@^3.5.2'

// Mirrors algorand_lookup.py's HERO_ASSET_IDS / COLLAB_ASSET_IDS. Small,
// stable, rarely-changing data — duplicated here for the same reason
// FORMATIONS is duplicated in submit-lineup: this function can't import
// Python. Update both places if a new Hero/collab is ever added.
const HERO_ASSET_IDS: Record<number, string> = {
  2742429215: 'Bear',
  2742451787: 'Crocodile',
  2779491623: 'Cat',
  3091046425: 'Rabbit',
  3509675278: 'Wolf',
  3509678849: 'Frog',
  3565577964: 'Eagle',
  3575335199: 'Buck',
  3627099067: 'Snake',
  3627104888: 'Shark',
  3672860859: 'Alien',
  3684236824: 'Bat',
  3686974146: 'Bison',
  3817139074: 'Tree',   // custom Hero, placeholder name
  // GORILLA_ASA_PLACEHOLDER: add the Gorilla Hero's ASA ID here once it's minted, e.g.
  // 1234567890: 'Gorilla',
}
const COLLAB_ASSET_IDS: Record<number, string> = {
  2647684790: 'ShittyKitties',
}

const INDEXER_URL = 'https://mainnet-idx.algonode.cloud'
const INDEXER_URL_FALLBACK = 'https://mainnet-idx.4160.nodely.io'
const ALGOD_URL = 'https://mainnet-api.algonode.cloud'
const ALGOD_URL_FALLBACK = 'https://mainnet-api.4160.nodely.io'
const FRESHNESS_WINDOW_SECONDS = 120
const MAX_TEAM_NAME_LENGTH = 100
const MIN_ROSTER_ZAPPIES = 8
// Fallback list of collection asset_ids if this season has no stat
// allocation rows yet -- the same file lineup.html uses.
const ZAPPY_STATS_URL = 'https://voltball.xyz/zappy_stats.json'

interface HeldHeroAsset {
  asset_id: number
  hero_type: string
  is_collab: boolean
}

type ChosenHero = HeldHeroAsset | null

interface RegisterTeamPayload {
  guild_id: string
  team_name: string
  hero_asset_id?: number
  timestamp: number
}

interface HeldAssets {
  heroes: HeldHeroAsset[]
  assetIds: number[] // every asset this wallet holds (amount > 0)
}

async function fetchHeldHeroAssets(address: string): Promise<HeldAssets> {
  // Paginates via next-token, mirroring algorand_lookup.py's
  // verify_wallet_owns_zappy -- fixes a real bug where a wallet
  // holding enough other assets could push a held Hero past the first
  // page and silently miss it (confirmed case: Wolf).
  const bases = [INDEXER_URL, INDEXER_URL_FALLBACK]
  let lastError: unknown = null

  for (const base of bases) {
    try {
      const held: HeldHeroAsset[] = []
      const assetIds: number[] = []
      let nextToken: string | undefined
      while (true) {
        const url = new URL(`${base}/v2/accounts/${address}/assets`)
        url.searchParams.set('limit', '1000')
        if (nextToken) url.searchParams.set('next', nextToken)
        const res = await fetch(url.toString())
        if (!res.ok) throw new Error(`Indexer returned ${res.status}`)
        const data = await res.json()
        for (const asset of data.assets ?? []) {
          if ((asset.amount ?? 0) <= 0) continue
          const id = asset['asset-id']
          assetIds.push(id)
          if (HERO_ASSET_IDS[id]) held.push({ asset_id: id, hero_type: HERO_ASSET_IDS[id], is_collab: false })
          else if (COLLAB_ASSET_IDS[id]) held.push({ asset_id: id, hero_type: COLLAB_ASSET_IDS[id], is_collab: true })
        }
        nextToken = data['next-token']
        if (!nextToken) break
      }
      return { heroes: held, assetIds }
    } catch (e) {
      lastError = e
    }
  }
  throw lastError ?? new Error('Both indexers failed')
}

// How many of these held assets are roster-eligible Zappies. Uses this
// season's stat allocation (voltball_season_zappy_stats has one row per
// collection Zappy) when it exists, otherwise the site's zappy_stats.json.
// Throws if neither can be read, so the caller fails closed.
async function countRosterZappies(ctx: any, seasonId: string, assetIds: number[]): Promise<number> {
  if (assetIds.length === 0) return 0

  const { count: allocated, error: countError } = await ctx.supabaseAdmin
    .from('voltball_season_zappy_stats')
    .select('asset_id', { count: 'exact', head: true })
    .eq('season_id', seasonId)

  if (!countError && (allocated ?? 0) > 0) {
    let found = 0
    const CHUNK = 200 // keep each .in() filter short enough for a URL
    for (let i = 0; i < assetIds.length; i += CHUNK) {
      const { data, error } = await ctx.supabaseAdmin
        .from('voltball_season_zappy_stats')
        .select('asset_id')
        .eq('season_id', seasonId)
        .in('asset_id', assetIds.slice(i, i + CHUNK))
      if (error) throw error
      found += data?.length ?? 0
    }
    return found
  }

  const res = await fetch(ZAPPY_STATS_URL)
  if (!res.ok) throw new Error(`zappy_stats.json returned ${res.status}`)
  const stats = await res.json()
  return assetIds.filter((id) => stats[String(id)]).length
}

// Reject anything that isn't a harmless 0-amount self-payment BEFORE
// broadcasting -- broadcasting is the correctness check, not a blank
// check to submit whatever the client sent to real mainnet.
async function verifySignedTransaction(signedTxnBase64: string): Promise<{ sender: string; note: any } | null> {
  let signedTxnBytes: Uint8Array
  try {
    signedTxnBytes = Uint8Array.from(atob(signedTxnBase64), (c) => c.charCodeAt(0))
  } catch (e) {
    console.error('Could not base64-decode signed_txn:', e)
    return null
  }

  let decoded: any
  try {
    decoded = algosdk.decodeSignedTransaction(signedTxnBytes)
  } catch (e) {
    console.error('Could not decode signed transaction:', e)
    return null
  }

  const txn = decoded.txn
  // Diagnostic safety net -- if sender/receiver below turns out wrong
  // too, this log line shows the REAL property names instead of
  // needing another guess-and-redeploy cycle. Uses a custom replacer
  // since Uint8Array/BigInt fields don't survive plain JSON.stringify.
  console.log('Decoded txn keys:', Object.keys(txn ?? {}))
  console.log('Decoded txn (safe-stringified):', JSON.stringify(txn, (_k, v) => {
    if (typeof v === 'bigint') return v.toString() + 'n'
    if (v instanceof Uint8Array) return `Uint8Array(${v.length})`
    return v
  }))

  if (!txn || txn.type !== 'pay') return null
  const amount = txn.amount ?? 0
  if (amount !== 0 && amount !== 0n) return null
  // sender/receiver, not from/to -- confirmed via a real server log:
  // "Cannot read properties of undefined (reading 'publicKey')" at
  // txn.from, meaning the decoded Transaction object uses the same
  // modern field names as the constructor this txn came from (see
  // lineup.html's signPayloadViaTransaction, fixed the same way).
  const sender = algosdk.encodeAddress(txn.sender.publicKey)
  const receiver = txn.receiver ? algosdk.encodeAddress(txn.receiver.publicKey) : sender
  if (sender !== receiver) return null // must be a SELF-payment, never moves funds between accounts

  // Broadcasting can fail at the NETWORK level (timeout, DNS,
  // connectivity), not just with a non-OK HTTP response -- an
  // unhandled failure here previously could crash the whole function
  // before it ever returned a Response, which the client sees as a
  // generic, undiagnosable "Load failed" rather than a real error
  // message. Wrapped now, with the same dual-endpoint fallback pattern
  // already used for indexer calls elsewhere in this codebase.
  const algodUrls = [ALGOD_URL, ALGOD_URL_FALLBACK]
  let broadcastOk = false
  let lastBroadcastError = ''
  for (const base of algodUrls) {
    try {
      const res = await fetch(`${base}/v2/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-binary' },
        body: signedTxnBytes,
      })
      if (res.ok) {
        broadcastOk = true
        break
      }
      lastBroadcastError = await res.text().catch(() => `HTTP ${res.status}`)
      console.error(`Broadcast rejected by ${base}:`, res.status, lastBroadcastError)
    } catch (e) {
      lastBroadcastError = e instanceof Error ? e.message : String(e)
      console.error(`Broadcast fetch itself failed against ${base}:`, e)
    }
  }
  if (!broadcastOk) {
    console.error('Broadcast failed on all algod endpoints:', lastBroadcastError)
    return null
  }

  let note: any = null
  try {
    if (txn.note) note = JSON.parse(new TextDecoder().decode(txn.note))
  } catch (e) {
    console.error('Could not parse note field as JSON:', e)
    return null
  }
  if (!note) return null

  return { sender, note }
}

export default {
  fetch: withSupabase({ auth: 'none' }, async (req, ctx) => {
    if (req.method !== 'POST') {
      return Response.json({ error: 'Method not allowed' }, { status: 405 })
    }

    let body: { signed_txn?: string }
    try {
      body = await req.json()
    } catch {
      return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
    }
    if (!body.signed_txn) {
      return Response.json({ error: 'Missing signed_txn.' }, { status: 400 })
    }

    const verified = await verifySignedTransaction(body.signed_txn)
    if (!verified) {
      return Response.json({ error: 'Could not verify the signed transaction — it may be malformed, incorrectly signed, or already used.' }, { status: 401 })
    }
    const address = verified.sender
    const { guild_id, team_name, timestamp } = verified.note as RegisterTeamPayload

    if (!guild_id || !team_name || !timestamp) {
      return Response.json({ error: 'Missing required field(s) in signed payload.' }, { status: 400 })
    }
    if (team_name.length > MAX_TEAM_NAME_LENGTH) {
      return Response.json({ error: `Team name too long (max ${MAX_TEAM_NAME_LENGTH} characters).` }, { status: 400 })
    }

    const nowSeconds = Math.floor(Date.now() / 1000)
    if (Math.abs(nowSeconds - timestamp) > FRESHNESS_WINDOW_SECONDS) {
      return Response.json({ error: 'Signed request has expired — try again.' }, { status: 401 })
    }

    const { data: season, error: seasonError } = await ctx.supabaseAdmin
      .from('voltball_seasons')
      .select('id, status')
      .eq('guild_id', guild_id)
      .eq('status', 'upcoming')
      .maybeSingle()

    if (seasonError || !season) {
      return Response.json({ error: 'No season currently open for registration.' }, { status: 404 })
    }

    const { data: existingTeam } = await ctx.supabaseAdmin
      .from('voltball_teams')
      .select('id, team_name')
      .eq('guild_id', guild_id)
      .eq('wallet_address', address)
      .eq('season_id', season.id)
      .maybeSingle()

    if (existingTeam) {
      return Response.json({ error: `This wallet already has a team this season: ${existingTeam.team_name}` }, { status: 409 })
    }

    let held: HeldHeroAsset[]
    let heldAssetIds: number[]
    try {
      const assets = await fetchHeldHeroAssets(address)
      held = assets.heroes
      heldAssetIds = assets.assetIds
    } catch (e) {
      console.error('Indexer lookup failed:', e)
      return Response.json({ error: 'Could not verify wallet holdings right now — try again shortly.' }, { status: 502 })
    }

    let zappyCount: number
    try {
      zappyCount = await countRosterZappies(ctx, season.id, heldAssetIds)
    } catch (e) {
      console.error('Roster Zappy count failed:', e)
      return Response.json({ error: 'Could not check how many Zappies this wallet holds right now — try again shortly.' }, { status: 502 })
    }
    if (zappyCount < MIN_ROSTER_ZAPPIES) {
      return Response.json({
        error: `A team needs ${MIN_ROSTER_ZAPPIES} Zappies to join — this wallet holds ${zappyCount}.`,
        held_zappies: zappyCount,
      }, { status: 403 })
    }

    if (held.length === 0) {
      const chosen: ChosenHero = null
      return await writeTeam(ctx, guild_id, address, team_name, chosen, season.id)
    }

    let chosen: ChosenHero
    const requestedHeroAssetId = (verified.note as RegisterTeamPayload).hero_asset_id
    if (requestedHeroAssetId) {
      const match = held.find((h) => h.asset_id === requestedHeroAssetId)
      if (!match) {
        return Response.json({ error: `Asset ${requestedHeroAssetId} is not held by this wallet.` }, { status: 403 })
      }
      chosen = match
    } else if (held.length === 1) {
      chosen = held[0]
    } else {
      return Response.json({ error: 'Multiple Heroes held — specify hero_asset_id.', options: held }, { status: 300 })
    }

    return await writeTeam(ctx, guild_id, address, team_name, chosen, season.id)
  }),
}

async function writeTeam(
  ctx: any,
  guild_id: string,
  address: string,
  team_name: string,
  chosen: ChosenHero,
  season_id: string
): Promise<Response> {
  let ownerDiscordId: string | null = null
  try {
    const { data: linkedWallet } = await ctx.supabaseAdmin
      .from('wallets')
      .select('discord_user_id')
      .eq('wallet_address', address)
      .maybeSingle()
    ownerDiscordId = linkedWallet?.discord_user_id ?? null
  } catch (e) {
    console.error('wallets lookup failed (non-fatal):', e)
  }

  const { data: team, error: writeError } = await ctx.supabaseAdmin
    .from('voltball_teams')
    .insert({
      guild_id,
      wallet_address: address,
      team_name,
      hero_asset_id: chosen?.asset_id ?? null,
      hero_type: chosen?.hero_type ?? null,
      is_collab_hero: chosen?.is_collab ?? false,
      is_cpu: false,
      season_id,
      owner_discord_id: ownerDiscordId,
    })
    .select()
    .single()

  if (writeError) {
    console.error('Write failed:', writeError)
    return Response.json({ error: 'Could not register team.' }, { status: 500 })
  }

  return Response.json({ success: true, team })
}
