# VoltBall edge functions

The site calls four Supabase edge functions. Until now their source
lived only in Supabase itself, which made fixes hard to review and easy
to lose. This folder is where they belong.

| Function | In this folder? | Notes |
|---|---|---|
| `get-my-team` | Yes | Dec 13 version: finds the season by `active`, `playoffs` or `upcoming`, so coaches can still sign in during the playoffs. |
| `register-team` | Not yet | Needs the live source exported. Then add a server-side check that the wallet holds at least 8 roster-eligible Zappies (the site checks too, but a page check alone can be skipped). |
| `submit-lineup` | Not yet | Needs the live source exported. Its lineup-lock math must keep matching the bot's (kickoff minus 5 minutes). |
| `rename-team` | Not yet | Needs the live source exported. |

To pull the three missing ones down from the live project (read only,
changes nothing live):

```
supabase functions download register-team --project-ref texlxhkzsbvwvptjanhd
supabase functions download submit-lineup --project-ref texlxhkzsbvwvptjanhd
supabase functions download rename-team --project-ref texlxhkzsbvwvptjanhd
```

Deploying (`supabase functions deploy get-my-team`) changes the live
site, so do it on purpose, not as part of a merge.
