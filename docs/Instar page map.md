# Instar page map

Every page of Web Instar (instar.maggotclawgames.com), who sees it and what it does. For people and for AIs. The AI side of each page is in the last column; an AI with a full-access sign-in may do what its person may do, never more.

Roles. **Reader** reads finished chapters. **Editor** also reads drafts and the Codex, checks chapters out and proposes changes. **Owner** is the author and does everything.

| Page | Address | Who | What it does | Same thing for an AI |
| --- | --- | --- | --- | --- |
| Signed out | `/` | anyone | "Invite only". Sign in with MaggotClaw, or read Chapter One free. | `/llms.txt` |
| Invitation | `/invite#<code>` | anyone with a link | Says the role offered, then sign in to accept. | none, people only |
| Request access | `#/request` | signed in, not on the list | Ask the author to be let in, then wait. | none, people only |
| Chapters | `#/` | everyone | The chapter list. Read and Listen. Editors also see Draft, Blueprint, segments and Check out. | `list_chapters`, `/ai/index.md` |
| Read | `#/read/N` | everyone (readers the Reader Copy only) | Reading view with read-aloud. Click a sentence to comment on it. Editors answer or hide comments. | `read_chapter`, `add_comment`, `list_comments`, `answer_comment` |
| Check out and edit | `#/edit/N` | editor, owner | Check the chapter out, edit, Propose this change, Check in. Check canon and Look up in the ID Registry. | `checkout_chapter`, `propose_change`, `checkin_chapter`, `canon_names`, `registry_search`, `who_has` |
| Codex | `#/codex`, `#/codex/<key>` | editor, owner | The book's reference set, newest version of each document. | `list_codex`, `read_codex` |
| Proposed changes | `#/review` | owner | Waiting changes with a line diff, Approve or Turn down, comments without an answer, the last 30 decided. | `list_changes`, `read_change`, `decide_change` |
| People | `#/people` | owner | Access requests, Invite someone, people and roles, open invitations, the book sync key. | `list_people`, `invite_person`, `change_person`, `cancel_invite`, `list_access_requests`, `decide_access_request` |
| Log | `#/log` | owner | What people and AIs did, newest first. | `read_log` |
| Settings | `#/settings` | everyone | **Give your AI access** (make a pairing code, your AIs, What it did, New code, Switch off) and **Appearance** (Light, Dark, System). | none, people only |

| Connect an AI app | `/authorize` | everyone, when an AI app asks | Says which app wants in and where you go back to. Pick Full access or Read only, press Allow or Cancel. | the app does this with OAuth, see below |

A page someone may not open, or one that does not exist, shows a short note and the chapter list.

## Doors for AI apps

| Address | What |
| --- | --- |
| `/mcp` | The MCP server. Needs a key; without one it answers 401 and points to the sign-in pages. |
| `/.well-known/oauth-protected-resource/mcp` | Says `/mcp` is signed in through Instar. |
| `/.well-known/oauth-authorization-server` | Where to register, ask and trade the code. |
| `/register`, `/authorize`, `/token` | Sign in with Instar (OAuth 2.1, PKCE S256). Each Allow is one AI sign-in in Settings. |
| `/ai/pair` | Trade a pairing code for a key. |
| `/ai/index.md`, `/llms.txt` | Plain text for AIs. |

## Never open to an AI

Making, changing or removing an owner, inviting an owner, and making pairing codes or keys. Those stay with people.

## Words

- **AI key** or **sign-in**. What an AI gets for a pairing code. Shown once. Switched off in Settings.
- **Pairing code**. One-time code from Settings, works for 10 minutes, traded at `/ai/pair`.
- **Proposed change**. New text for a chapter part. Never overwrites the book. Approved ones reach the author's PC on the next sync, in `04 Proposed Changes\web\`.
- **Turn down**. The word for saying no, to a proposed change or an access request (`turn_down` in the API).
- **Chapter parts**. Reader Copy (`reader`), Chapter Draft (`draft`), Blueprint (`blueprint`), Draft Segment N (`segment`).

More for AIs at https://instar.maggotclawgames.com/llms.txt. How a person gives their AI access is in `Giving your AI access to Instar.md`.
