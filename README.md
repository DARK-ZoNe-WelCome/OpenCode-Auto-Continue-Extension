<div align="center">

# OpenCode Auto Continue

**A safe Chrome/Edge extension that auto-sends your next prompt when OpenCode actually finishes.**

<p>
  <img alt="Manifest V3" src="https://img.shields.io/badge/Manifest-V3-2ea44f?style=for-the-badge" />
  <img alt="Chrome / Edge" src="https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge-4285F4?style=for-the-badge" />
  <img alt="OpenCode Web" src="https://img.shields.io/badge/Target-OpenCode%20Web-111827?style=for-the-badge" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge" />
</p>

<p>
  <b>Auto-continue workflows</b> ? <b>API-first idle detection</b> ? <b>Multi-session support</b> ? <b>No mid-run spam</b>
</p>

</div>

---

## Preview

<p align="center">
  <img src="docs/panel-preview.svg" alt="OpenCode Auto Continue panel preview" width="100%" />
</p>

<p align="center">
  <img src="docs/usage-demo.svg" alt="OpenCode Auto Continue usage demo" width="100%" />
</p>

> The visuals above are lightweight UI previews included in the repo. You can replace them with real screenshots/GIFs from your browser anytime (`docs/`).

---

## Why this exists

When OpenCode finishes a task, you often want to send the next instruction automatically (for long workflows, iterative coding, or multi-step project work).

This extension does that **safely**:

- it waits for OpenCode to be **truly idle/stopped**
- it avoids sending while OpenCode is still running
- it avoids sending during permission/form prompts
- it uses cooldown + confirmation guards to prevent duplicate sends

---

## ? Features

### Smart & safe auto-send
- **API-first detection** using OpenCode local API/SSE state
- **DOM fallback** (conservative) when API is unavailable
- Blocks sends while:
  - OpenCode is running
  - permission is pending
  - a form/input prompt is pending
  - connection/API state is unsafe
- Post-send **run/stop-cycle guard** (prevents repeated sends on the same idle state)

### Per-conversation control
- Custom message
- Auto Continue ON/OFF
- Max sends
- Duration limit (minutes)
- Sent counter + status + last reason

### Multi-session workflow
- Works across multiple OpenCode tabs (each tab can handle its own conversation)
- Optional **Multi-session manager** to track multiple sessions
- Per-session settings:
  - message
  - max sends
  - duration
  - arm/reset/enable

### Polished UI
- Draggable floating panel
- Mouse resize (width + height)
- Fullscreen mode
- Minimize / close / reopen launcher
- `Mini + Expand` and `Wide 2-Column` layouts

---

## ?? How it works

1. You arm Auto Continue (or track sessions in Multi-session mode).
2. The extension watches OpenCode state (API-first).
3. When a run finishes and idle is confirmed, it sends your custom message.
4. It waits for the next real run/stop cycle before sending again.

This makes it suitable for both short replies and long tasks (including multi-hour runs), as long as OpenCode state is detectable.

---

## ?? Installation (Chrome / Edge)

1. Open `chrome://extensions` (or `edge://extensions`)
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select this project folder
5. Open OpenCode Web: `http://127.0.0.1:28894/`

---

## ?? Usage

### Option A ? Single conversation (normal mode)
1. Open an OpenCode conversation.
2. Turn **Auto Continue** ON.
3. Write your custom message.
4. Set **Max sends** and **Duration (min)**.
5. Click **Start**.
6. The extension will send only after OpenCode stops and idle is confirmed.

### Option B ? Multiple tabs (recommended)
Use this when you have multiple conversations open in separate tabs.

1. Open each conversation in its own tab.
2. In each tab, configure Auto Continue and click **Start**.
3. Each tab manages its own session independently.

### Option C ? Multi-session manager (one tab controls multiple sessions)
1. Keep at least one OpenCode tab open.
2. Turn **Multi-session** ON.
3. Click **Add current** or **Refresh list**.
4. For each session: **Edit** ? set message/max/min ? **Save**.
5. Click **Arm** (or enable the checkbox).
6. Use **Run now** for an immediate check.

> Tip: If a session is already idle and you want Multi-session to continue it, use **Arm**.

---

## ??? Safety behavior (important)

The extension is intentionally conservative.

It will **not** auto-send when:
- OpenCode is still running
- a permission prompt is waiting
- a form prompt is waiting
- API/connection state is not safe
- cooldown/confirmation window has not passed

After a send, it waits for the next run/stop cycle (with safe recovery logic) before sending again.

---

## ?? Project structure

```text
.
??? manifest.json      # MV3 extension manifest
??? bridge-main.js     # Page-context bridge for API/SSE access
??? content.js         # Main UI + detection + auto-send logic
??? styles.css         # Panel styling
??? docs/              # README preview/demo assets
??? README.md
??? LICENSE
??? .gitignore
```

---

## ?? Local development

1. Edit the code
2. Go to `chrome://extensions` / `edge://extensions`
3. Click **Reload** on the extension
4. Refresh the OpenCode tab

---

## ?? Troubleshooting

### The extension doesn't send
- Make sure Auto Continue is ON and you clicked **Start**
- Check the panel status/reason text
- Confirm OpenCode is actually idle (not waiting for permission/form)
- Click **Detect** to refresh state

### Multi-session is not continuing
- Keep at least one OpenCode tab open
- Turn Multi-session ON
- Add/refresh sessions, then **Save** + **Arm**
- If a row says "Handled by current tab", that tab is already managing that session

### Max sends looks wrong
- Set your value in **Max sends**
- Click **Save** (or **Start**) to apply

---

## ??? Roadmap ideas

- Real screenshots/GIFs from live usage
- Per-session message presets/templates
- Optional export/import of settings
- Better session labels/grouping

---

## ?? Contributing

Issues and pull requests are welcome.

If you report a bug, please include:
- browser version
- OpenCode Web version/context
- what you expected vs what happened
- the panel status/reason text

---

## ?? License

MIT ? see [LICENSE](LICENSE).
