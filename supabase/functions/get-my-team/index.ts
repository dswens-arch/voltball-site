// supabase/functions/get-my-team/index.ts
//
// Returns the caller's OWN team for a guild (active, playoffs, or
// upcoming season), gated by the same wallet-ownership proof as register-team.
// This exists because voltball_teams.wallet_address is deliberately
// NOT exposed via a public read policy (see voltball_schema.sql — a
// public SELECT on the raw table would let anyone map a specific
// Discord user to their wallet in one query). Checking "is this MY
// team" is fine — you already know your own wallet — but it has to be
// proven the same way every other write-adjacent action here is
// proven, not just asked for by address.
//
// ── VERIFICATION MECHANISM — broadcast, not raw signature check ──
// The client signs a real, harmless 0-ALGO self-payment transaction
// (not arbitrary data) with the canonical payload in the note field.
// Verification here is a real broadcast to algod — if it's accepted,
// the signature (and rekey authority, if any) was cryptographically
// valid, because that's algod's own consensus-level job, not custom
// code here. Rekeying is core Algorand protocol behavior, so this
// needs no special-casing for it at all.
//
// Confirmed working end-to-end against a real rekeyed test wallet
// (see chat). Costs a real but tiny network fee (~0.001 ALGO) per
// call — the client caches a successful result for 7 days, so this
// isn't paid on every page load in practice.

import { withSupabase } from 'npm:@supabase/server@^1'
import algosdk from 'npm:algosdk@^3.5.2'

const FRESHNESS_WINDOW_SECONDS = 120
const ALGOD_URL = 'https://mainnet-api.algonode.cloud'
const ALGOD_URL_FALLBACK = 'https://mainnet-api.4160.nodely.io'

interface GetMyTeamPayload {
  guild_id: string
  timestamp: number
}

// Same function as register-team.ts's verifySignedTransaction,
// deliberately duplicated (separate Deno deployments, same reasoning
// already applied elsewhere in this codebase to small stable logic
// that can't be shared via a Python import).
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
  if (sender !== receiver) return null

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
    const { guild_id, timestamp } = verified.note as GetMyTeamPayload

    if (!guild_id || !timestamp) {
      return Response.json({ error: 'Missing required field(s) in signed payload.' }, { status: 400 })
    }

    const nowSeconds = Math.floor(Date.now() / 1000)
    if (Math.abs(nowSeconds - timestamp) > FRESHNESS_WINDOW_SECONDS) {
      return Response.json({ error: 'Signed request has expired — try again.' }, { status: 401 })
    }

    const { data: seasons } = await ctx.supabaseAdmin
      .from('voltball_seasons')
      .select('id, status, current_week, week_count')
      .eq('guild_id', guild_id)
      .in('status', ['active', 'playoffs', 'upcoming'])
      .order('status', { ascending: true })

    const season = seasons?.[0]
    if (!season) {
      return Response.json({ error: 'No active or upcoming season for this guild.' }, { status: 404 })
    }

    const { data: team } = await ctx.supabaseAdmin
      .from('voltball_teams')
      .select('*')
      .eq('guild_id', guild_id)
      .eq('wallet_address', address)
      .eq('season_id', season.id)
      .maybeSingle()

    return Response.json({ season, team: team ?? null })
  }),
}
