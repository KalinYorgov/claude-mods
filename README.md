# kalin-mods

Claude Code mods (plugins that change Claude Code itself), written from scratch and small enough to read in one sitting. Each one is a single hooks module under `mods/<name>/hooks/register.tsx`. Read it before you install it.

Built and tested on Claude Code 2.1.332, in the terminal (the desktop app's Code tab draws most of them too).

## The mods

| Mod | What it does | Commands |
| --- | --- | --- |
| **file-tree** | A panel beside the chat (opens itself the first time Claude touches a file) listing every file Claude reads or edits this session, as a tree. Files being read or edited light up; edited files are marked `M` and turn green `✓` once git shows them committed. | `/files`, `/files clear` |
| **savvy-progress** | A progress bar above the prompt while Claude works: task-list done/total when Claude keeps one, else elapsed time and tool calls. A live **Agents** panel lists every subagent with its model, tokens, elapsed time and estimated cost. | `/agents-panel` |
| **cache-tax** | After the prompt cache has gone cold (5 minutes on an API key, 1 hour on a Claude plan), asks before you send a message that would re-read the whole conversation, with a token count and a cost estimate. A band warns 10 minutes before it goes cold. Keep-warm pings the cache just before it expires while you are away, and stops after 4 h idle. By default (`auto`) it pings only a 1-hour cache (a Claude plan: a few pings an idle afternoon), never a 5-minute one (an API key: a full-context read every few minutes). `/keepwarm on` pings either. | `/keepwarm [on\|off\|auto\|status]` |
| **browser-pane** | A browser pane beside the chat: renders an http, https or file page with headless Chrome (or Chromium, Brave, Edge) and shows it inline. Claude can open it too (`browser_preview` tool) after building a page. Address bar (URL or search words), numbered clickable links, back/forward, reload, scroll down up to 6 screens (macOS; the first screen is exact, lower ones approximate), desktop/mobile with real user agents, open in your real browser. Pages get 10s to load. It is screenshots, not a live page: no typing into forms or logging in. | `/browse <url \| search \| link no. \| back \| forward> [mobile]` |
| **usage-meter** | Five-hour and weekly limit usage in the status line, with a toast at 80% and 95%. | — |

Cost figures are client-side estimates at Anthropic API list prices. On a Claude plan a cold message costs usage limits rather than dollars.

The browser pane draws pictures through the kitty graphics protocol or iTerm2 inline images: Ghostty, kitty or iTerm2 3.5+. Other terminals show the page's alt text.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install file-tree --marketplace KalinYorgov/claude-mods
/plugin install savvy-progress --marketplace KalinYorgov/claude-mods
/plugin install cache-tax --marketplace KalinYorgov/claude-mods
/plugin install browser-pane --marketplace KalinYorgov/claude-mods
/plugin install usage-meter --marketplace KalinYorgov/claude-mods
```

Answer `y` to add the marketplace the first time, then pick a scope (user scope loads it in every session).

From a shell:

```
claude plugin install file-tree --marketplace KalinYorgov/claude-mods
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `KalinYorgov/claude-mods`, then **Add plugin**.

To update later: `claude plugin marketplace update kalin-mods`, then `/reload-plugins`.

## Developing

Each mod has tests: `claude plugin test mods/<name>`. `claude plugin validate mods/<name>` checks it the way the engine loads it.

MIT licensed.
