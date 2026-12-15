# VoltBall edge functions

The site calls four Supabase edge functions. Until now their source
lived only in Supabase itself, which made fixes hard to review and easy
to lose. This folder is where they belong.

| Function | In this folder? | Notes |
|---|---|---|
| `get-my-team` | Yes | Matches what is live (checked Dec 15): finds the season by `active`, `playoffs` or `upcoming`, so coaches can sign in during the playoffs. |
| `register-team` | Yes | Live source from Dec 15, plus a server-side check that the wallet holds at least 8 roster-eligible Zappies. |
| `submit-lineup` | Not yet | Needs the live source exported. Its lineup-lock math must keep matching the bot's (kickoff minus 5 minutes). |
| `rename-team` | Not yet | Needs the live source exported. |

To pull the two missing ones down from the live project (read only,
changes nothing live):

```
supabase functions download submit-lineup --project-ref texlxhkzsbvwvptjanhd
supabase functions download rename-team --project-ref texlxhkzsbvwvptjanhd
```

Deploying (`supabase functions deploy <name>`) changes the live
site, so do it on purpose, not as part of a merge.
