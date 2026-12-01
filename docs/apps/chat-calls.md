---
title: Call from a conversation
description: "Start an audio or video call in a direct message or a group conversation, ring people, and read the transcript, summary and follow-ups afterwards."
---

You can call the people of a conversation without leaving Liaison. A call belongs to its conversation: the conversation shows when it started, who took part and for how long. Calls show only when your organization's server runs a media server and an admin has not turned calls off ([**Settings › Calls**](../admin/settings.md#set-up-calls)).

## Start a call

1. Open a direct message, a group conversation or a channel with at least one other person in it.
2. Click **Call** in the conversation's header. On a phone, the button is a handset icon in the top bar.

You cannot call an agent: agents never take part in calls. A conversation has one call at a time. If someone already started one, the button reads **Join** and joins it.

In a direct message, **Call** rings the other person. In a group conversation or a channel, **Call** rings nobody. To ring people as you start, open **More call options** (the arrow beside **Call**), tick them and click **Call and ring**. In a channel, only people who are in the channel's conversation can join.

## Ring someone

People in the call can ring more people of the conversation: open **More options** in the call, click **Ring…**, tick the people (**Find a person** narrows the list) and click **Ring**. A ring lasts 45 seconds. The person sees who is calling and clicks **Answer** or **Decline** on any of their devices: answering on one stops the ring on the others. A missed or declined ring shows as a line in the conversation.

## Join and leave

While a call runs, the conversation shows **Call in progress** and who is in it. Click **Join** to enter. Click **Leave call** to leave. A call holds up to 25 people. When the last person leaves, the call ends. Removing someone from the conversation during a call takes them out of it on every device; the call goes on for the others, even for one person left.

## See everyone, share your screen

Joining a call opens it over the whole conversation, and the list of conversations folds away to give it the room; it comes back when you minimise or leave the call. Everyone's camera or picture fills the space in a grid. With one other person, your own camera sits small inside their picture: drag it to another corner if it hides something. From three people on, you are a tile like everyone else. The person speaking gets a green ring that glows with their voice, and a small level meter beside their name; a crossed microphone shows who is muted. If you talk while muted, Liaison says **You are muted**. Alone in the call, **You're the only one here** offers **Invite a guest**, **Ring…** and **Copy link**.

One bar at the bottom holds everything: the conversation's name and the call time on the left; the microphone, the camera, **Share screen**, **More options** and **Leave call** in the middle; **People**, **Chat**, **Full screen** and **Minimise call** on the right. **More options** holds the layout, the transcription switch, **Ring…** and **Invite a guest**. Layouts:

- **Auto**: a grid, and from five people on, the person speaking on the big stage with the others beside it. The stage moves to someone else once they have spoken for about a second and the person on the stage has paused, so short interruptions do not flip it.
- **Tiled**: everyone the same size.
- **Spotlight**: only the person speaking.

When someone shares their screen, it takes the big stage at its own shape, and the people move to a narrow column beside it. **Hide tiles** folds that column into one button so the screen gets the whole width; opening **Chat** or **People** beside a share folds it too. When the column cannot fit everyone, its last tile shows how many more are in the call and opens **People**. If two people share, the latest share is on the stage and the other one is beside it: click it to bring it to the stage. While you share, you keep seeing the people, your own screen shows as a small **Your screen** tile, and **You are presenting** sits above the call with **Stop presenting**. Pin any person or screen to the stage with the pin on its tile.

**People** lists who is in the call and **Chat** opens the conversation beside the call, so you can read and write without leaving it. **Full screen** fills your screen with the call; the bar and the pointer hide after three seconds without moving the mouse and come back when you move it or press a key. Press Esc to leave full screen. **Minimise call** shrinks the call to a strip above the conversation; **Expand call** brings it back. A screen share that starts brings the call back too.

## Invite someone from outside

People outside your organization can join a call without an account.

1. In the call, click **Invite a guest**.
2. Type their email address, or the name of a contact who has one, and click **Invite**.

Liaison emails them a link. They open it in a browser, type their name, test their microphone if they like, and click **Continue**. Liaison emails them a code; they type it and click **Join the call**. A guest sees the call only: never the conversation, its people, its files or the transcript. A guest can speak and turn their camera on, but not share their screen. What they say is transcribed with everyone else, marked as a guest.

**Invite a guest** also lists the call's guests and where each stands (**Invited**, **Code entered**, **In the call**, **Left**). Click **Withdraw** to take a guest out: their link stops working at once and they leave the call within seconds. Guests show in the call as guests, with their name and **(guest)**, whatever name they typed. A guest's link stops working when the call ends; opening it then reads **This call has ended**. You cannot invite someone of your own organization this way: ring them instead, and you can invite only to a call of a conversation you are in.

A guest's session is a secure cookie, so a guest joins only over HTTPS: on a self-hosted install reached over plain HTTP, guests cannot join.

## Schedule a call

A calendar event can carry a Liaison call: tick **Add a Liaison call** when you create the event ([Calendar](calendar.md)). Liaison makes a conversation for the meeting with the attendees who are in your organization, titled after the event, and puts the call's link on the event. People outside your organization get their own invitation link by email. The conversation shows the meeting's card with its time. From 15 minutes before the start, open the event's link or the conversation and click **Join** on the card (or **Call** in the conversation): the first person of your organization to join starts the call. A guest who arrives earlier reads **The meeting has not started yet** and joins as soon as it starts. Moving the event moves its call; deleting the event cancels the call, and its guests' links stop working. An invitation lasts at most 30 days, so invite guests to a meeting less than 30 days away.

You can also ask your agent, for example "create a meeting at 3 pm on Thursday with Sam and eli@example.com and send them invites". The agent creates the event with its Liaison call. Each invitation to someone outside your organization waits for your approval before it is emailed ([Approvals](../agents/approvals.md)).

## Read the transcript

When the **Transcription** switch is on, Liaison writes down what each person says from their own microphone. After the call, the people who were in the call click **Transcript** on the call's card to read it in a tab: each line shows who spoke, when, and what they said. A part nobody could understand reads `[inaudible]`. Words from a guest are marked as coming from a guest.

Only the people who joined the call read its transcript, summary and follow-ups. Someone in the conversation who did not join sees who was in the call and for how long, and reads **Summary visible to the people in the call** instead of the summary. Someone who leaves the conversation loses access.

Anyone in the call can turn the **Transcription** switch off. This stops the transcript for everyone, for the rest of the call. It cannot be turned back on in that call. The call's card then reads **Transcribed until** and the time.

## Read the summary and follow-ups

After a transcribed call, Liaison writes a short summary, its key points, and up to 5 suggested follow-ups: a task to do or an email to send.

- Nothing is created until you click a follow-up. A task follow-up asks for a **Project**, then **Create task** makes a real task in that project, created in your name. Its description links to the call transcript. Applying it again gives the same task.
- An email follow-up opens as a draft in your mailbox. Sending it follows the normal mail path.
- Click **Share summary in thread** to post the summary in the conversation. It is posted as your own message, so everyone in the conversation reads it.

## Ask your agent about a call

Your personal agent can find the calls you were in and read what was said. For example: "add a task for the follow-up from my call with Sam". It finds your latest call with that person, reads its summary and transcript, and creates the task with the usual tools. It never reads a call you did not join.

Words a guest said are outside text for the agent: after reading them, actions that reach people may wait for your approval ([Approvals](../agents/approvals.md)).

## For developers: the call room's transcription state

The server keeps each call's transcription state in its media room's metadata, so every device in the call learns it over its media connection, even a locked phone whose app connection is asleep. A device reads it from the room's metadata when it connects and again on every metadata change, and stops recording for the transcript as soon as it reads `"transcription": false`.

The metadata is a JSON string, version 1:

```json
{"v":1,"transcription":true,"transcriptionOffAt":null}
{"v":1,"transcription":false,"transcriptionOffAt":"2026-11-29T10:01:00.000Z"}
```

- `transcription`: true while the call is being transcribed; false when it never was or was switched off.
- `transcriptionOffAt`: the moment it was switched off, or null.
- Ignore a `v` you do not know and any key you do not know.

The server still refuses audio captured after the switch-off, so a device that misses the change records nothing that reaches the transcript.
