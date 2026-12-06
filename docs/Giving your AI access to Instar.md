# Giving your AI access to Instar

Instar is a book program. It has a website (instar.maggotclawgames.com) and a desktop program for Windows. This page says how to let an AI such as Claude read your book in Instar, how to check it works, and how to take the access away again. It takes about five minutes.

Through the web door and the desktop door your AI only gets **read** access. It cannot change, delete or send anything. Looking into the desktop program (step 6) is different, there the AI can press the program's buttons, so only turn it on while you want that.

## What the AI can see

| Way in | What it sees | Needs |
| --- | --- | --- |
| Web door (best) | Chapter list, finished chapters, and with an editor key also drafts, blueprints and the Codex | An AI key from the People page |
| Desktop door (offline) | The book copy on your own PC | The desktop program and Node.js |
| Look into the desktop program | The words and a picture of the open Instar window, and it can press its buttons | The desktop program started with instar-start.ps1 |
| Screen (last resort) | Whatever is on your screen | Your AI app's own screen or computer-use permission |

Websites. The AI reads Instar through its door, not through the web page itself, because the page needs a person to sign in. Other websites are not part of Instar. For those, use your AI's own browser tool (for Claude, the Claude in Chrome extension).

## 1. What you install

1. **Claude Code** (the Claude desktop app's Code tab, or `claude` in a terminal). Other AI apps that can add an MCP server with a header also work.
2. **The Instar AI tools**, three small files, in one folder, for example `C:\Tools\instar-ai\`.
   - `instar-key.ps1` keeps your key in Windows Credential Manager.
   - `instar-look.mjs` and `instar-start.ps1` let the AI look into the desktop program (only needed for that).
3. **Node.js 22 or newer** from nodejs.org, only for the desktop parts.

## 2. Make a key for your AI (the author does this)

1. Sign in at https://instar.maggotclawgames.com and open **People**.
2. Under **Tokens**, type a name for the AI (for example "Rosie's Claude").
3. Pick the kind.
   - **read-only AI key - finished chapters** is the safe choice.
   - **read-only AI key - drafts and Codex too** also shows unfinished chapters and spoilers. Pick it only for an AI you trust with the whole book.
4. Press **Make token**. The key shows **once**. Press **Copy**.

Never paste the key into a chat, an email, a web address or a file. Hand it over in person or through a password manager.

## 3. Store the key safely on the AI's PC

With the key copied, open PowerShell in the tools folder and run

```powershell
powershell -ExecutionPolicy Bypass -File .\instar-key.ps1 -Save
```

It stores the key in **Windows Credential Manager** under the name **Instar AI key (MCG chats)** and clears the clipboard. Only your Windows user can read it. To see it is there, run `.\instar-key.ps1 -Check` (it never prints the key). Running `.\instar-key.ps1` with nothing after it does print the key, that is how Claude gets it, so do not run it that way while someone watches your screen.

## 4. Connect your AI

For Claude Code, run this once (change the path to your tools folder)

```powershell
claude mcp add-json -s user instar '{"type":"http","url":"https://instar.maggotclawgames.com/mcp","headersHelper":"powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Tools\\instar-ai\\instar-key.ps1"}'
```

Claude asks the helper for the key each time it connects, so the key is never written in Claude's settings. Open a new chat after this.

Optional, the offline desktop door (reads the book copy on this PC)

```powershell
claude mcp add -s user instar-pc -- node --no-warnings "<Instar source folder>\door\server.ts"
```

## 5. Check the AI can see it

1. Run `claude mcp get instar`. It should say **Connected**.
2. In a new chat ask "List the chapters in Instar." The AI should name the chapters and say which key it is using.
3. Without an AI app, test the key from PowerShell

```powershell
$h = (.\instar-key.ps1 | ConvertFrom-Json).Authorization; (Invoke-WebRequest https://instar.maggotclawgames.com/ai/index.md -Headers @{Authorization=$h}).Content
```

## 6. Let the AI look into the desktop program (optional)

1. Close Instar if it is open.
2. Run `powershell -ExecutionPolicy Bypass -File .\instar-start.ps1`. It opens Instar with a look-in port that only this PC can reach.
3. The AI runs `node instar-look.mjs text` to read the window, `node instar-look.mjs shot window.png` for a picture, `node instar-look.mjs click "Next"` to press a button.

Closing Instar and opening it from the Start menu shuts the look-in port again. If the AI app has a screen or computer-use permission, that also works for the desktop program, but it is slower and sees everything on your screen.

## 7. Take the access away

1. On the People page, under Tokens, press **Revoke** next to the AI's key. It stops working at once, everywhere.
2. On the AI's PC, run `.\instar-key.ps1 -Remove`, then `claude mcp remove instar -s user`.
3. Close Instar and open it normally to shut the look-in port.

## When something goes wrong

| The AI says | What it means | What to do |
| --- | --- | --- |
| An Instar AI key is required | No key was sent | Do step 3 again, then open a new chat |
| This Instar AI key is not known, or it was revoked | Wrong or revoked key | Ask the author for a new key, then step 3 |
| Readers see the finished Reader Copy only | A finished-chapters key asked for a draft | Fine as it is, or ask for an editor key |
| More than 120 reads this hour with this key | Read limit reached | Wait up to an hour |
| No Instar key on this PC | Credential Manager has no key | Step 3 |
| Instar is not open with its look-in port | The desktop program is closed, or was opened from the Start menu | Step 6 |
| Instar may be frozen | The program is open but not answering | Close it and do step 6 again |

Made by MaggotClaw Games, Chris Emmert (MaggotClaw). The book is the author's own work. Please do not copy it elsewhere.
