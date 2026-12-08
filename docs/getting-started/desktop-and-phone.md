---
title: Install the desktop and phone apps
description: Install Liaison on macOS, Windows, Linux, iPhone or Android, connect it to your organization and sign in.
---

The desktop app wraps the same web app you use in the browser, and also lets agent sessions run on your own computer. The iPhone, iPad and Android apps are native apps built for the phone.

## Install the desktop app

1. In the web app, click **Get the desktop app** in the left bar.
2. Pick your installer:

   | Installer | For |
   |---|---|
   | **macOS (Apple silicon and Intel)** | a `.dmg` |
   | **Windows** | a setup `.exe` |
   | **Linux (AppImage)** | an AppImage |
   | **Linux (deb package)** | a Debian package |

The menu marks the one **Recommended for this computer**. The app checks for updates itself and asks before installing one.

On a Mac, open the `.dmg` and drag **Liaison** onto the **Applications** folder beside it, then open Liaison from Applications. A copy opened from the disk image or straight from Downloads cannot update itself: when an update comes out, it tells you to move it to Applications first.

On Linux, the AppImage updates itself when it sits in a folder you can write to, such as your home folder. The Debian package does not: when an update comes out, the app links to the new package, which you install the same way.

## Connect the desktop app to your organization

1. Open the app. It asks for **Your workspace** on Liaison Cloud: type your workspace name, for example `acme` for `acme.liaison.sh`, and click **Continue**. Pasting the whole address works too.
2. On your own server instead, click **Use a self-hosted server**. At **Enter your Liaison org URL:**, type your Liaison address, for example `https://liaison.resonantaudiolabs.example`, and click **Connect**. **Use Liaison Cloud** goes back.
3. Sign in as you do in the browser: enter your email, then the 6-digit code.

Forgot your workspace name? **Forgot it? Email me my workspaces** opens the Liaison Cloud sign-in page in your browser, which emails it to you. **Create a workspace** opens the signup page. If the app says **That workspace was not found. Check the name and try again.**, check the spelling.

You can also open a connect link instead; the app shows the workspace or address and asks before it uses it (**Connect to this Liaison Cloud workspace?** or **Connect to this Liaison org?**).

To use another organization, use **Change server**. **Remove this server** signs you out of it and the app forgets it.

To reload the window (a page that stopped updating), use **View › Reload** on a Mac, or Ctrl+R or F5 on Windows and Linux; you stay signed in. When a message you have not sent, an attached file or unsaved settings would be lost, the app first asks **Reload and lose unsaved work?** and lists them: **Keep editing** cancels, **Discard and reload** goes ahead.

## Microphone, camera and screen

The desktop app asks macOS for the microphone the first time you dictate a message or join a call, for the camera when you turn your video on in a call, and for **Screen Recording** when you share your screen. Only the system asks: the app adds no prompt of its own. A ring shows as a system notification with **Answer** and **Decline**.

## Run agent sessions on this computer

The desktop app can run a conversation's agent on your machine, in a folder you choose.

1. When a session starts for the first time, the app shows **Approve this device**.
2. In your browser, enter the 8 character code shown in the app, review what it will be able to do, and click **Approve** (or **Deny**).

Approving starts a session on your computer that acts as you, with your access. Only approve a code you asked for. The local assistant needs you signed in to Claude on that computer.

When a chat runs on this computer from the web or your phone, the app sends each step the agent takes back to the chat as it happens, so the chat shows the turn live. An app older than this shows only that the turn is running. See [Run a conversation on your computer](../computers/run-work.md#run-a-conversation-on-your-computer).

The app's icon shows the badge, the unread things that ask for you (direct messages, mentions, approvals you decide), the same number as on your phone; direct messages and mentions play the system's sound. See [Notifications](../notifications.md#the-badge).

On Windows, local tools that run shell commands expect bash: install Git Bash or enable WSL.

See [Connect a computer](../computers/connect.md) and [Agent sessions](../computers/sessions.md).

## Use Liaison on your phone

The iPhone, iPad and Android apps are native apps, not a wrapper around the web app. The iPhone and iPad app needs iOS 26 or later; the Android app needs Android 9 or later. They open the same workspace as the browser: the same people, conversations, tickets and files.

### Sign in

1. Open the app. It asks for your work email. For a Liaison Cloud workspace, it sends you a code; enter it. If your email belongs to several workspaces, pick one under **Choose a workspace**.
2. On your own server, tap **Use a self-hosted server**, type your address at **Enter your Liaison org URL:** and tap **Connect**, then sign in with your email and the code your server sends. **Use Liaison Cloud** goes back.
3. **Sign in with a password** is one tap away on both screens. If your account has two-factor authentication, the app then asks for the authenticator code, or a recovery code.

A connect link from the web app opens the app and asks before it saves anything: **Connect to this Liaison org?** or **Connect to this Liaison Cloud workspace?** A server that is not on Liaison Cloud says so: **This is not a Liaison Cloud address. Connect only if you trust it.**

The Android app can also create a Liaison Cloud workspace: **Create a workspace**, then activate it from the email it sends. The iPhone app does not create workspaces or accounts: an admin invites you first (see [Invite and manage users](../admin/users.md)).

### What is in the app

The app has five tabs: **Home**, **Threads**, **Work**, **Search** and **You**. On an iPad the tabs are a sidebar, with **Approvals** beside them. On an iPad, an app's list stays beside what you open from it: a conversation beside **Threads**, a ticket beside the **Tickets** inbox, a mail beside **Mail**, a project, dashboard, page or admin section beside its list; **Back** at the top of the list returns to **Work** or **You**. Dashboards there place their blocks in the same grid as the web, a wide block across two or three columns when the screen has room.

On an Android tablet or an unfolded foldable, **Threads**, **Tickets**, **Mail**, **Contacts** (people and companies), **Knowledge** and **Projects** show the list beside what you open, and **Choose an item** until you pick one; a knowledge page keeps the web's reading width. Dashboards there place their blocks in the same grid as the web, a wide block across two or three columns when the screen has room.

- **Home** shows what needs you now: approvals and access requests you can decide in place, mentions, each app's queue and what your agents did. **Mark as read** clears a row.
- **Threads** holds your conversations with people and agents. Start one with **New conversation**, reply in a thread, react, edit or delete your message, mention people and agents, and attach a photo, a picture from your library or a file. You can dictate a message. To send a file or a photo from another app, share it to **Liaison** (on Android also text): **Chats** asks which conversation it goes to, and it waits in that conversation's message box until you send it.
- **Work** lists **Sessions** (your agent sessions on your computers, see [Agent sessions](../computers/sessions.md#on-your-phone)), **Contacts**, **Tickets**, **Mail**, **Calendar**, **Projects**, **Dashboards**, **Knowledge** (when your role can read it) and **Agents**.
- **Search** searches your workspace and remembers your recent searches.
- **You** holds your profile, **Notifications**, **Security**, **App lock**, **Language**, **App settings**, **Connections and AI**, **Apps**, **Workspace admin** (when your role opens it), **Servers**, **About**, **Report a bug** and **Sign out**.

What you do in each:

- **Tickets**: the inbox, a ticket's conversation, replies and internal notes, assigning, priority, closing and reopening, merging, and **New ticket**. A reply that needs approval says **Your reply waits for approval. It is not sent yet.**
- **Mail** reads, writes, archives, stars and searches mail, including encrypted mailboxes: see [Mail on the phone apps](../apps/mail.md#mail-on-the-phone-apps).
- **Calendar**: your agenda (a tablet, iPad or Android, also draws month, week and day views), an event with its repeats and guests, your answer (**Yes**, **Maybe**, **No**), and **Today** on Home.
- **Projects**: the projects, their boards, a task with its subtasks and checklist, and **New project** and **New task**.
- **Contacts**: people and companies, and **Read and sign** for a document a client or you must sign.
- **Knowledge**: browse, read, edit and share pages and folders, import, and see a page's history and the trash.
- **Dashboards**: dashboards and tables. The layout, filters and title are changed in the desktop or web app (**Edit on desktop or web**).
- **Agents**: your own agent and the agents directory, with their skills, routines, runs and memory.
- **Workspace admin** (only the sections your role opens): **Usage**, **Organization**, **Documents**, **Users**, **Roles & Scopes** and **System**.
- **Connections and AI** (under **You**): **Computers** (each computer's status, folders and agents, and **Remove**), **Connected tools** (the address and snippets to connect Claude Code or Claude Desktop, the clients you connected with **Revoke**, and your own MCP servers with **Add a connection**) and **Connectors** (each connector's accounts with **Connect** and **Disconnect**, and the organization's **MCP servers** for workspace admins). Workspace admins also see **Models** (Auto, the default reasoning level, provider keys, the models switched on, voice dictation, conversation history and blocked hosts) and **Agent behavior**. A key, token or password you type there is stored encrypted and never shown again. Models from OpenRouter or your own model server, and an MCP server's address or who can use it, are changed on desktop or web.
- **Calls**: in a call you can mute, turn your video on, choose the speaker, and pick the **Auto**, **Tiled** or **Spotlight** layout. **Minimise call** keeps it in a strip while you use the app. You can't share your screen from the iPhone and iPad app yet: use the Android app, the web or the desktop app.

Some things open in your browser instead: a provider's sign-in when you connect an account (a mailbox, a calendar, a connector or an MCP server), which comes back to the app when you are done, and a screen the app does not show yet says **Open in browser**.

### Apps added to your workspace

**You** > **Apps** lists the apps your workspace added that have views. A view opens in the app, in a sandboxed frame (see [Apps your organization installed](#apps-your-organization-installed)), and an app can add its own entries to a screen under **From your apps**. **App settings** shows the settings pages of the apps you use. The Android app has an **App store** for workspace admins, to install, update or go back to a version of an app. The iPhone app has no **App store**: apps are added from a browser or the desktop app, and the apps already in the workspace keep working on the phone. Neither phone app has a **Plan** or **Billing** page or a way to add credits or change the plan; do that in a browser or the desktop app.

### Notifications

After you sign in, the app offers **Turn on notifications**: Liaison tells you when someone mentions you, writes to you or waits for your approval. You can turn it off at any time. **You** > **Notifications** shows whether they are on and opens the system settings. A notification that carries no text (see [Notifications](../notifications.md#what-a-push-may-say)) reads **You were mentioned**, **You have a new message** (**New message** on Android), **An approval is waiting for you**, **Something needs your attention** or **A session needs you**. On Android, the system settings list a channel for each kind: **Messages**, **Mentions**, **Approvals**, **Other activity**, **Incoming calls** and **Ongoing call**. On iPhone, the app's icon shows the badge. Tapping a notification from another server you are signed in to switches to that server first. Signing out stops notifications to that phone for that server.

### Offline

With no connection, the app shows **Offline. You are seeing what is saved on this device.** and keeps showing what it loaded last. A message you send offline is not sent: **You are offline. The message was not sent; your text is still in the composer.** Other changes made offline are not kept for later: the app says nothing was changed, so try again when you are back.

When the connection drops, after sleep, a network change or the app coming back to the foreground, the app notices within about 10 seconds and reconnects on its own, in the browser, the desktop app and the phone apps alike. The open pages then catch up on what happened while you were away.

The desktop app also repairs its own connections. When its requests keep going unanswered (in the two minutes after it wakes from sleep or a pause, a single one is enough), it checks your server on a new connection and, when the server answers, drops the connections it held and makes new ones; you stay signed in and nothing is shown. Waking up alone changes nothing. If that does not help, it restarts itself, but only when nothing you typed would be lost. This works on a Mac.

### Lock, language and permissions

**App lock** asks for Face ID or your passcode each time you come back to the iPhone app, and for your fingerprint, face or screen lock when the Android app opens; a phone with no screen lock cannot turn it on. The apps follow the phone's language; pick another one for Liaison in the system settings. The apps ask for the microphone only while you dictate or speak in a call, for the camera only when you take a photo or turn your video on, and for your photo library only when you pick a picture.

### Servers

**You** > **Servers** lists the servers and workspaces you are signed in to on this phone. Tap one to switch to it, or **Add a server or workspace**. **Sign out** forgets your session on that server on this phone, even when the server cannot be reached; your data stays on the server.

### Delete your account

The delete-account row under **You** > **Security** erases your account in that workspace. The app emails you a code (or, if you sign in with a password and no two-step verification, you can type that password instead), then asks once more before it deletes. If you are the only member, it deletes the workspace too and says when. If you are the only admin of a workspace with other members, make one of them an admin first. It needs a connection.

## Apps your organization installed

In the desktop app, an app your organization installed runs in a sandboxed frame, apart from the rest of Liaison. A desktop app that cannot open the frame does not load the installed app at all, rather than running the server's code in its own page. The phone apps open an installed app's views in a sandboxed frame too, and show Tickets, Mail, Calendar and the other apps that come with Liaison as native screens. On Android, an installed app's views need a recent Android System WebView: if yours is too old, the app says **Update Android System WebView** and asks you to update it from Google Play.

Apps that come with Liaison come from your server too, at the version it runs:

- The desktop app checks that an app is exactly what Liaison released before it runs it in its own page. It downloads the app from your server, checks Liaison's signature with the keys built into the desktop app, and refuses a version Liaison withdrew. If any check fails, or your server runs a version Liaison did not sign, the app still works: it runs in the sandboxed frame.

## The desktop app runs your server's own version

The desktop app can run the version of Liaison your server runs, instead of the one it was installed with. When it connects to a server, it asks which version the server runs and checks that Liaison signed it: Liaison's signature with the keys built into the desktop app, every file, and that the version suits this desktop app and was not withdrawn. It keeps the checked files and uses them from the next time it opens, switches server or reloads.

- When your server moves to a newer version, the app switches to it at that next start, switch or reload, or on its own once you have not used it for 10 minutes and nothing you typed would be lost. It never asks.
- When any check fails, your server runs a version Liaison did not sign, or the app cannot reach the list of withdrawn versions for 3 days, it runs the version it was installed with.
- When Liaison withdraws the version the app is running, or it is turned off for your server or for every server, the app goes back to its installed version at once and reloads its window, even if you are typing. It checks every 15 minutes, when its window comes forward, and when it opens.
- A version that does not start properly twice is not used again on this computer; the app goes back to the last one that worked.
- A reload that leaves the window blank is tried once more; after a second blank reload in a row the app goes back to the last version that worked, until it is next opened.
- A server operator can turn this off with `LIAISON_SERVED_SHELL=false` (see [Environment variables](../reference/env.md)).

While the app runs your server's version, no app runs in compatibility mode.

## When some apps run in compatibility mode

Your organization's server may be updated before your app is. When an app's settings use something your desktop app cannot show yet, that app keeps working in compatibility mode, and the app says **Some apps run in compatibility mode until you update Liaison.** An app in compatibility mode shows the icon its publisher gave it, or a tile with its initial when it has none. A setting the app cannot show yet says **This setting needs a newer version of Liaison. Update Liaison to change it.**

- On the desktop app, the app checks for an update right away and asks before installing it. **Check for updates** runs the check again.

**Not now** hides the notice until another app, or another version of one, runs in compatibility mode. The browser never shows it: it always loads the server's own version.

The phone apps have no compatibility mode. When an app's settings page uses something the phone app cannot show yet and gives no note of its own for it, the page shows what it can, with one row, **Update the app to see every setting**; a view that needs a newer app says **Update the app to use everything in this view**. Update Liaison from the App Store or Google Play.

## When the server needs a newer app

Your server sets the oldest desktop, iPhone and Android app it supports (`LIAISON_MIN_CLIENT_DESKTOP`, `LIAISON_MIN_CLIENT_IOS`, `LIAISON_MIN_CLIENT_ANDROID`, see [Environment variables](../reference/env.md)). The desktop app asks once when it starts. An app older than that says **This server needs a newer version of Liaison.**

- On the desktop app, **Check for updates** runs the update check, which asks before installing.
- The browser never asks and never shows it.

A phone app older than the minimum shows **Update required**: **This version of the app is no longer supported by your workspace. Update Liaison to continue.** **Update** opens the App Store on an iPhone or iPad, and Google Play on Android. The server tells an app below the minimum to update, even when its sign-in has expired. The reverse also happens: when a server is too old for the phone app, the app says **This server needs an update** and **Ask the person who manages the server to update it.**; **Use another server** goes back to the sign-in. The app's version (for example 2.0.0) is under **You** > **About**.

## If the desktop app cannot run a session

If the app says the server does not allow the desktop app to run conversations, the server's `DEVICE_FLOW_CLIENTS` is empty. The desktop client `liaison-desktop` is admitted whenever it is set; the shipped example sets it to `mcp-cli`. See [Run Liaison with Docker](../self-hosting/docker.md).

The local assistant's log is `sidecar.log`:

| OS | File |
|---|---|
| macOS | `~/Library/Logs/sh.liaison.desktop/sidecar.log` |
| Windows | `%LOCALAPPDATA%\sh.liaison.desktop\logs\sidecar.log` |
| Linux | `~/.local/share/sh.liaison.desktop/logs/sidecar.log` |
