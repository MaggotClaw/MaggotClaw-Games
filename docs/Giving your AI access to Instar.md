# Giving your AI access to Instar

Instar is a book program. It has a website (instar.maggotclawgames.com) and a desktop program for Windows. This page says how to let an AI such as Claude read your book in Instar, how to check it works, and how to take the access away again. It takes about five minutes.

## The easiest way, claude.ai or Claude app (about one minute)

1. In claude.ai, open **Settings**, **Connectors**, **Add custom connector**.
2. Name it Instar and paste `https://instar.maggotclawgames.com/mcp` as the address. Press **Add**, then **Connect**.
3. Instar opens. Sign in if asked. The page says "Connect Claude to Instar".
4. Pick **Full access** (the default) or **Read only**, and press **Allow**.
5. You are back in Claude, and Instar's tools are on. Ask it "list the chapters of my book".

It shows in Instar under **Settings**, **Your AIs** as "Connected app Claude", with **What it did** and **Switch off**. Connecting the same app again replaces the older sign-in. Any other AI app that can sign in to an MCP server (OAuth) works the same way.

## The quick way with a pairing code (web, about one minute)

1. Sign in at https://instar.maggotclawgames.com and open **Settings**.
2. Under **Give your AI access**, type a name for the AI (for example "Claude on my PC").
3. Pick how much it may do.
   - **Full access** (the default). The AI may do what you may do on the pages, never more. Every change it makes is logged with what, where and which AI.
   - **Read only**. The AI may read and change nothing.
4. Pick how long the sign-in lasts (until you switch it off, or a number of days).
5. Press **Make a code**, then **Copy message for your AI**, and paste that into your chat with your AI.
6. Your AI trades the one-time code for its own sign-in within 10 minutes. It then shows under **Your AIs**. Press **What it did** to see its log, or **Switch off** to stop it at once.

The code works once. If it runs out or gets lost, make a new one. The AI never sees your password.

The rest of this page is the longer way, for keeping a key in Windows Credential Manager and for the offline desktop door. Looking into the desktop program (step 6) lets the AI press the program's buttons, so only turn it on while you want that.

## What the AI can see

| Way in | What it sees | Needs |
| --- | --- | --- |
| claude.ai connector (best for Claude) | What its person sees, as full access or read only | The address above and Allow |
| Web, pairing code | What its person sees, as full access or read only | A code from Settings, Give your AI access |
| Desktop door (offline) | The book copy on your own PC, read only | The desktop program and Node.js |
| Look into the desktop program | The words and a picture of the open Instar window, and it can press its buttons | The desktop program started with instar-start.ps1 |
| Screen (last resort) | Whatever is on your screen | Your AI app's own screen or computer-use permission |

Websites. The AI works in Instar through its own sign-in, not through the web page itself, because the page needs a person to sign in. Other websites are not part of Instar. For those, use your AI's own browser tool (for Claude, the Claude in Chrome extension). Every page and what an AI may do there is in `Instar page map.md`.

## 1. What you install (longer way only)

1. **Claude Code** (the Claude desktop app's Code tab, or `claude` in a terminal). Other AI apps that can add an MCP server with a header also work.
2. **The Instar AI tools**, three small files, in one folder, for example `C:\Tools\instar-ai\`.
   - `instar-key.ps1` keeps your AI key in Windows Credential Manager.
   - `instar-look.mjs` and `instar-start.ps1` let the AI look into the desktop program (only needed for that).
3. **Node.js 22 or newer** from nodejs.org, only for the desktop parts.

## 2. Get an AI key

Make a pairing code in **Settings, Give your AI access** as above, then trade it yourself so the key lands in Credential Manager and not in a chat.

```powershell
$r = Invoke-RestMethod https://instar.maggotclawgames.com/ai/pair -Method Post -ContentType application/json -Body (@{ code = (Get-Clipboard); name = "Claude on my PC" } | ConvertTo-Json); Set-Clipboard $r.key
```

Copy the code first (Copy code only), run the line, and the AI key is on the clipboard for step 3. The key is shown once.

Never paste the key into a chat, an email, a web address or a file.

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

1. In **Settings, Give your AI access**, press **Switch off** next to the AI. It stops at once, everywhere. (Older keys made on the People page are revoked there with **Revoke key**.)
2. On the AI's PC, run `.\instar-key.ps1 -Remove`, then `claude mcp remove instar -s user`.
3. Close Instar and open it normally to shut the look-in port.

## When something goes wrong

| The AI says | What it means | What to do |
| --- | --- | --- |
| An Instar AI key is required | No key was sent | Do step 3 again, then open a new chat |
| That is a one-time pairing code, not a sign-in | The code was sent as a key | The AI trades it at /ai/pair first (step 2) |
| That pairing code ran out, or was already used | Codes last 10 minutes and work once | Make a new code in Settings |
| This Instar AI key is not known | Wrong or cut-off key | Copy all of it, or make a new code |
| This Instar AI sign-in was switched off, or ended | Switched off in Settings, or its end date passed | Make a new code |
| ... is not open to this sign-in | Its person's role does not allow that | Fine as it is, or a person with more access gives it a code |
| This key is read only, so ... is not open to it | A read-only sign-in tried to change something | Make a full-access code if you want that |
| Readers see the finished Reader Copy only | A reader-level sign-in asked for a draft | Fine as it is |
| Chapter N is not ready to read yet | That chapter has no finished Reader Copy | Wait for the author |
| The Codex is for the author and editors | A reader-level sign-in asked for the Codex | Fine as it is |
| The book has not been sent up to the server yet | The server has no book copy | The author runs the book sync on his PC |
| More than 600 (or 120) calls this hour | Hour limit reached | Wait up to an hour |
| No Instar key on this PC | Credential Manager has no key | Step 3 |
| Instar is not open with its look-in port | The desktop program is closed, or was opened from the Start menu | Step 6 |
| Instar may be frozen | The program is open but not answering | Close it and do step 6 again |

Made by MaggotClaw Games, Chris Emmert (MaggotClaw). The book is the author's own work. Please do not copy it elsewhere.
