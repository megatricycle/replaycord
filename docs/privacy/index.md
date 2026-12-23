---
layout: page
title: Privacy Policy
permalink: /privacy/
---

**Last updated:** 14 December 2026
**Version:** 1.0.1

Replaycord ("the extension", "we") is a browser extension that keeps a Discord
channel scrolled to the point in time that matches what you are watching on a
supported video site.

It is published by an individual developer.

## The short version

- Replaycord runs entirely in your browser. It has no server.
- Nothing it reads is sent to the developer or to any third party.
- There is no analytics, telemetry, crash reporting, advertising, or tracking.
- There is no account and no login.
- Data it uses is kept in your browser's **session** storage and is discarded
  when you close the browser.

## What the extension handles

Replaycord runs only on the sites it supports, and only in tabs you have open
on them: `youtube.com`, `spwn.jp`, `holodex.net`, and `discord.com`.

| Data                                                                                                  | Where it comes from                  | Why                                                                                                                 | Where it is kept               |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| URLs and titles of supported tabs                                                                     | your open tabs                       | to identify which video, stream, or Discord channel a tab shows, and to tell when a tab navigates to something else | session storage                |
| Video and stream metadata: title, channel or author name, thumbnail URL, start and end time, duration | the page you are viewing             | to calculate the point in time that corresponds to your playback position                                           | session storage                |
| Playback position                                                                                     | the page's video player              | to calculate that point in time as playback advances                                                                | not stored; read and discarded |
| Discord channel and server names                                                                      | the Discord tab's page title and URL | to let you choose a channel and to show which channel is syncing                                                    | session storage                |
| Discord message timestamps                                                                            | the Discord page                     | to decide where to move the conversation view                                                                       | not stored; read and discarded |
| Your settings: time offset and paused/running state                                                   | your input in the popup              | to remember your preferences while you use the extension                                                            | session storage                |

All of the above stays in your browser. None of it is transmitted to the
developer or to any third party, and none of it is sold, rented, or used for
advertising, profiling, or any purpose other than the feature described above.

### What the extension does not read or keep

- It does **not** read, collect, or store the text of Discord messages. It
  reads only the timestamps attached to messages, in order to position the view.
- It does **not** request, download, or keep a copy of message history. Moving
  the view navigates the tab within Discord, the same as following a link;
  whatever Discord then loads happens in your own session, as it would if you
  scrolled there yourself.
- It does **not** access your Discord account, credentials, login tokens, or
  cookies.
- It does **not** send, edit, delete, or react to any message, and it does not
  join or leave anything. It never acts on your account.

## Network requests

Replaycord itself makes **one** kind of outbound request.

On a SPWN page it reads that stream's public record from SPWN's Firestore
database (`firestore.googleapis.com`) to obtain the stream's start time and
duration.

- The request contains only the stream identifier taken from the page you are
  already viewing.
- It is sent without credentials or cookies, and is not authenticated.
- No browsing history, personal data, or identifier of yours is included.

No other network requests are made. The extension does not download or execute
remote code; all of its code is included in the package you installed.

## Logging

The extension may write diagnostic messages about its own internal errors to
your browser's developer console. These are local to your browser, are not
collected, and are not sent anywhere.

## What the extension does not do

- It does not send data to the developer or to any third party.
- It does not use analytics, crash reporting, or any third-party SDK.
- It does not serve advertising or sell data.
- It does not allow any person, including the developer, to read your data.
- It does not use data to determine creditworthiness or for lending.

## Retention and deletion

Everything Replaycord holds is kept in your browser's session storage for the
tabs you have open, and is discarded when you close the browser. It is also
dropped for a tab as soon as that tab closes or leaves a supported site.

To remove it immediately, close the relevant tabs or uninstall the extension.
Uninstalling removes all of it.

## Limited Use

The use of information received from Chrome tabs adheres to the Chrome Web
Store User Data Policy, including the Limited Use requirements.

## Affiliations

Replaycord is not affiliated with, endorsed by, or sponsored by Discord Inc.,
nor by any of the video platforms it supports. The names and logos of those
services are used only to identify the services the extension works with.

## Changes

If this policy changes, the date at the top will change with it. Material
changes will be noted in the extension's release notes.
