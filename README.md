<p align="center">
  <img src="./icon128.png" alt="Prompt & Leave, ChatGPT Queue" width="128" height="128">
</p>

# Prompt & Leave, ChatGPT Queue

**Queue prompts. Leave the tab. Come back when it is done.**

Prompt & Leave, ChatGPT Queue is a lightweight Chrome extension that adds a reliable prompt queue to ChatGPT. It runs queued prompts in strict FIFO order, tracks multiple ChatGPT tabs, shows live status directly on each tab, and alerts you when responses or entire queues finish.

It is designed for people who keep several ChatGPT conversations running at once and do not want to babysit every response.

## 2.2.3 · Visible answer and activity checks

**Answered** means the latest assistant reply and its action bar are visible, with no clear evidence of active generation. It is excluded from the running counter and never authorizes sending or triggers a completion alert. **Done** still requires a verified finish. An unresolved progress indicator with pending prompts shows **Check activity** and keeps the queue locked. A Stop button, streaming output or a live tool restores the active state. Mode pickers labelled Thinking are excluded from activity labels.

Open **Queue → Why this status?** to see the version and the detected signal on this tab. The explanation uses local labels only. It contains no prompts, file names or message text.

## 2.2.2 · Accurate activity and queue labels

Running tracks active work. **Checking** means the response is being verified and the queue is still locked. **Attention → Check answer** means the page has no conclusive end marker. Open Queue in the chat, inspect the answer and all tool steps and use **Confirm finished…** only if finished. This is available even when no prompt is queued. Renewed activity cancels verification. A stale progress widget or timer before the latest user request and audio playback controls no longer count as generation.

**Reconnect tabs** asks connected busy tabs for a fresh status without reloading pages. Frozen tabs are excluded from live counts and new device snapshots. Neither elapsed time nor a status label alone can authorize a send.

## 2.2.1 · Reconnect without reloading

Install or update the extension once. It checks open local ChatGPT tabs in sequence, attaches missing scripts to loaded pages and leaves sleeping tabs alone. **Reconnect tabs** in the side panel and ↻ on the floating panel repeat this check without navigation. Keep a single copy enabled. Back up pending prompts and attachments before updating. A recovered queue with items is paused for review. An old queue editor containing unsaved text or previews is skipped. Save its contents before clearing it and reconnecting.

**Page recovery → Reload idle tabs one by one** is optional. It requires confirmation, skips foreground, disconnected, busy, sleeping and unverified tabs and checks drafts and queues again in the target document. It waits for a different document with fresh status and a completed load, then waits another five seconds. Failure to reconnect within 45 seconds stops the pass. **Stop** cancels remaining tabs. It cannot undo an in-progress navigation. The extension never forces a disconnected tab to reload. This limits concurrent loads but does not impose a browser memory limit.

## Device sync

Device sync is optional. Choose **Device sync → Sync status & groups**, name this browser and select **Save device sync** on each trusted desktop Chrome profile. Use the same Google account with extension synchronization enabled and the same extension ID. Do not enable it on shared profiles or across different ChatGPT accounts. The extension does not verify that the ChatGPT logins match.

- Chrome Sync receives conversation IDs for saved chats, a device label and random identifier, latest status, timestamps, project and custom group labels, aliases, ordering, pin, hide, fold and Pending preferences. Chat titles are off unless separately enabled. Aliases and group names can contain personal data.
- A device publishes one status per conversation. The most urgent tab wins. Batches are throttled with a two-minute heartbeat. Chrome controls propagation. Older snapshots show Last seen after six minutes and drop out of the list after one day. These are display limits. Disabling removes this device's snapshot and leaves shared organization available on other devices. Chrome storage quotas apply. Large tab lists prioritize running work.
- Choose **Remote** to see other devices. Click to open the saved chat locally. Remote rows cannot send, reload or resume another device's queue. Organizational edits sync by chat. Concurrent changes to the same key follow Chrome's last write.
- The extension has no developer server or analytics. Message text, queued prompts, files, queue execution and the activity log stay local. Never start the same batch on two computers.

## 2.1.1 · Work Mode completion

The extension remembers Work Mode activity for that chat in this tab, including a reload. A Worked label, a single Copy button, a disappearing Stop button, and a quiet interval cannot by themselves release a queue. A normal chat needs the newest assistant answer, its own Copy and rating controls or an explicit end marker, a corresponding user turn and no active tool or error UI.

Once Work activity is detected, automatic continuation requires Copy plus an explicit final channel or successful end state on the latest answer or turn. The extension checks rendered attributes such as `data-turn-status`, `data-turn-complete`, `data-turn-end` and `data-message-channel`. These are conservative checks against possible UI variants. They are not a supported server completion API and a given ChatGPT build may expose none of them. A tool or step finishing does not qualify. The stability interval remains eight seconds.

If the latest answer has Copy but lacks enough evidence, open **Queue** and look for **Confirm finished…**. Only confirm once the final answer is present and all tasks have finished. Review applies to that answer only. A changed answer or renewed work revokes it. **Run Next** cannot bypass this check. When Copy or the response itself is missing, the queue stays on hold. On recovery, check for already sent items and remove those before resuming.

For unpacked updates, replace files in the same folder and select Reload once on the extension in `chrome://extensions`. The extension ID stays the same. The new scripting permission is used only for recovery on chatgpt.com.

## V2.1 floating monitor

The draggable panel sits on ChatGPT pages and lists ChatGPT tabs across windows in the current Chrome profile. Click a row to focus it or **≡** to see its queue. The minus button minimizes it to a counter. **Active only** filters idle and unknown rows. Use **⋯** to edit a display name or group, move a chat up or down within its pin tier, pin, hide or mark Pending. **Hidden** lets you unhide items. Pending is a reminder and never runs or pauses prompts. Working or urgent statuses retain priority over the reminder. Chats open twice can share a label while keeping separate queues.

Project grouping is automatic where the page exposes the project. Click a heading to fold it. The lock freezes organization and positioning. **Undo** restores the last organization change made in the float, including **Reset layout**. Settings offer Auto, Light, Dark or Sand, opacity, compact mode and local sound. The original side panel remains available.

Working, Done, Draft, Pending, Retry, Attention, Error, Stopped and Idle are supplemented by Queued, Sending, Paused and Offline. A timer follows a working chat through a same-tab reload. Named phases depend on the visible UI. Retry, approval, cancellation, failure, or an interrupted send require review. Check whether the message was delivered before removing an already-sent queue item and selecting Run Next.

### When can the next prompt run?

A disappearing Stop button, a quiet interval, or “Worked” alone never completes a task. For a queued submission, the detector looks for a new user turn and a new assistant answer with its own response actions, no active work indicators, and eight seconds of stable output. It rechecks the page and the Send control after staging. A saved conversation with no recognized final answer waits. If the page changes or an answer has no recognizable controls, automation can remain on hold. The extension sees the page only and cannot prove server completion. Never use the queue for actions that require guaranteed delivery or ordering across devices.

### Another computer

1. Back up unfinished items, let active work finish and disable old copies before loading this folder. The bundled public manifest key gives unpacked builds a stable ID and may change the ID from an older install. Local preferences and history from the previous ID do not migrate automatically.
2. On each device open `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select the extracted folder containing `manifest.json`. Wait for automatic reconnection. Compare the extension IDs. Future updates with the same ID can use Reload after replacing the files.
3. Use the same Chrome profile account and enable sync for extensions. Chrome sync storage carries appearance, compact mode, opacity and alert preferences where available. Change the theme to check synchronization. If unavailable, settings stay on that computer. Unpacked builds need installation and updates on each computer.
4. Turn on Device sync separately on each computer to share status and organization. Installing an unpacked folder does not distribute the extension. For personal deployment consider a private Chrome Web Store listing with trusted testers. Web Store and unpacked IDs can differ. Use one distribution channel consistently.

## V2 side panel

Use Chrome 116 or later. Let existing queues finish or copy unfinished prompts before upgrading. Update the existing folder and reload the extension once. Never run two copies at once. Queues belong to the tab and conversation. Closing tabs can lose pending work.

- Click the toolbar icon to open the side panel. Click a title to focus its tab. Use **≡** for the original queue editor, **＋** to enqueue text or images without switching, and **⋯** to rename, pin, hide or group a chat.
- Check the destination name, chat ID suffix and tab number before adding. Switching focus leaves this destination fixed. If the tab reloads or changes chat, cancel the stale draft and reselect. Copy your text before canceling.
- Quick Queue needs a saved conversation. It accepts up to 10 images totaling 25 MB. If a confirmation is missing, check the destination before resubmitting.
- Search by title, alias, space or ID. Drag a row into a space or edit its space name. Automatic project names depend on the visible project links and URL. Spaces are local labels. They do not move conversations in ChatGPT.
- Switch between space, window and priority views. Pinned rows come first. History shows the last 100 observed transitions to done, paused or attention states in this browser session.
- Alt/Option + Q opens the panel (toggle on supported Chrome versions). Alt/Option + 1, 2 and 3 cycle through attention, unread results and working tabs. Adjust collisions in `chrome://extensions/shortcuts`.

### Queue recovery

For uninterrupted batches, send the first message normally, then queue on the saved chat. Starting a batch on a blank page requires review once the URL changes. Only choose **Review remaining new-chat queue** after verifying where the first prompt landed. Check the preview and destination. Remaining items stay paused until **Run Next**.

If a send was interrupted or the composer contains another draft, review the chat and attachments. Remove any item already sent before resuming. A click cannot guarantee server acceptance. The extension cannot undo a sent message. Status detection depends on the ChatGPT interface and may miss prompts for input.

## Tests

Run `node --test tests/*.test.js` with Node 22+. For the Chromium fixture, install Python Playwright 1.55.0, run `python -m playwright install chromium`, then `python tests/dashboard.py`. The test loads this extension in an isolated profile and intercepts ChatGPT pages locally. It opens the panel document directly and does not exercise the browser toolbar, OS alerts or a real account.

## Earlier screenshots

### Multi-tab dashboard

See every open ChatGPT tab at a glance, including current status and quick access to each chat's queue.

<p align="center">
  <img src="./screenshots/dashboard.png" alt="Prompt & Leave multi-tab dashboard" width="720">
</p>

### Settings

Configure completion notifications, background alerts, sound style, volume, repeat count, and attention behavior.

<p align="center">
  <img src="./screenshots/settings.png" alt="Prompt & Leave notification and sound settings" width="720">
</p>

## Features

- **Strict FIFO prompt queue** — prompts run in the same order you add them.
- **Per-chat queues** — every ChatGPT tab keeps its own independent queue.
- **Safe active-item locking** — the current queued item stays locked until its response is actually finished before the next item can run.
- **Image support** — attach, paste, or drag and drop multiple images into queued prompts.
- **Background execution** — continue working in other tabs while ChatGPT finishes.
- **Multi-tab dashboard** — the side panel shows open ChatGPT tabs, queue counts, and live status.
- **Clear tab status** — compact symbols are added before the original chat title without replacing the title itself.
- **Completion notifications** — notifications show queue progress, how many items remain, and when the whole queue is complete.
- **Notification-to-tab routing** — click a completion notification to jump back to the correct ChatGPT tab, even when several queues are running.
- **Automatic notification cleanup** — opening the related tab clears its completed notification and unread state.
- **Custom completion sounds** — choose a sound, volume, and repeat count; gain can be increased up to 400%.
- **No separate backend** — the extension works directly with the ChatGPT web interface.
- **No OpenAI API key required** — it uses your existing ChatGPT session in the browser.

## Tab status

The extension keeps the original ChatGPT conversation title visible and adds only a small status symbol in front:

| Symbol | Meaning |
| --- | --- |
| 🔄 | ChatGPT is working |
| 📥 | Prompts are waiting in the queue |
| ✅ | Response or queue completed and has not been acknowledged yet |

The favicon also changes with queue state so busy tabs are easier to spot when many ChatGPT conversations are open.

## How the queue works

If you add:

```text
A
B
C
```

Prompt & Leave, ChatGPT Queue runs:

```text
A → wait for A to fully finish → B → wait for B → C
```

The active queued item is locked while it is running. It is removed from the queue only after the assistant response has settled, which prevents overlapping sends and out-of-order execution.

## Installation from source

1. Download or clone this repository.
2. Open `chrome://extensions` in Google Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the repository folder.
6. Wait for automatic reconnection or choose **Reconnect tabs**.

The extension currently supports:

- `https://chatgpt.com/*`


## Usage

1. Open a ChatGPT conversation.
2. Click **Queue** in the ChatGPT header.
3. Type a prompt and optionally attach images.
4. Click **Add**.
5. Add more prompts as needed.
6. The queue runs automatically when ChatGPT is ready.

Queued items are shown in execution order. You can reorder or remove waiting items; the currently running item is locked until its response finishes.

## Notifications and sounds

Completion notifications can report both response progress and queue state, for example:

```text
Queue progress — My Chat
1 completed · 2 queues remaining · continuing.
```

When everything is done:

```text
Queue complete — My Chat
All 3 queued tasks completed · 0 remaining.
```

Clicking a notification focuses the ChatGPT tab that produced it. Visiting that tab also clears its outstanding completion notification.

Sound options are available from the extension settings, including sound style, repeat count, and adjustable gain.

> Chrome and macOS can still control whether a system notification appears as a banner or only in Notification Center. The extension can request a notification, sound, and window attention, but it cannot override operating-system notification policy.

## Privacy

Prompt & Leave, ChatGPT Queue does not use a separate application server and does not require an OpenAI API key.

Queue state and settings are stored in the browser. Image attachments are stored locally in browser storage while waiting in the queue and are then passed to the ChatGPT page when their item runs.

The extension requests only the browser permissions needed for queue state, notifications, tab management, local storage, and background audio.

## Permissions

| Permission | Why it is used |
| --- | --- |
| `storage` | Store local settings and optional synchronized metadata |
| `scripting` | Attach missing local scripts on existing ChatGPT pages |
| `alarms` | Refresh remote status snapshots while device sync is enabled |
| `notifications` | Show completion notifications |
| `sidePanel` | Keep the dashboard open across tabs |
| `offscreen` | Play completion sounds reliably in the background |
| `chatgpt.com` | Add the queue UI and send queued prompts on ChatGPT pages |

## Limitations

Prompt & Leave, ChatGPT Queue works by integrating with the ChatGPT website, so major changes to ChatGPT's page structure can occasionally require an extension update.

Chrome may also suspend or discard background tabs under heavy memory pressure. The extension uses DOM observation plus fallback checks to improve reliability, but it cannot fully override Chrome's tab lifecycle behavior.

## Current version

**v2.2.3**

Current focus:

- strict FIFO execution
- safe response-completion detection
- stable multi-tab queue handling
- reliable notification routing
- minimal interference with normal ChatGPT typing and navigation

## Contributing

Bug reports and pull requests are welcome. When reporting a queue-order or completion-detection issue, include:

- Chrome version
- extension version
- whether the ChatGPT tab was active or in the background
- queue size
- whether the queued item included images
- the sequence of events that caused the problem

## Disclaimer

This is an independent, unofficial project and is not affiliated with, endorsed by, or sponsored by OpenAI.

ChatGPT is a trademark of OpenAI.

