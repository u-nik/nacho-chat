---
title: Apps for computer and phone
description: How to install Nacho as an app from the browser, on the Home Screen of an iPhone or Android phone, or as a desktop app for macOS, Windows and Linux.
---

Nacho runs completely in the browser. An app gives it a window and an icon of its own, and on the iPhone it is the only way to get notifications.

| You use | Recommended |
| --- | --- |
| a computer | [Install from the browser](#install-from-the-browser) or the [desktop app](#desktop-app) |
| an iPhone or iPad | [Add to the Home Screen](#iphone-and-ipad) |
| an Android phone | [Install from Chrome](#android) |

Supported are the current versions of Chrome, Firefox, Safari and Edge, on phones Safari on iOS and Chrome on Android.

## Install from the browser

In Chrome and Edge, open the account menu at the bottom left and choose **Install app**. The entry appears only while the browser offers the installation. Other browsers have their own way, for example Safari on the Mac under “File → Add to Dock”.

The icon of the installed app shows how many direct messages and mentions are unread in all your spaces.

## iPhone and iPad

1. Open Nacho in Safari and sign in.
2. Tap the share button and choose “Add to Home Screen”.
3. Open Nacho from the Home Screen.
4. Allow notifications there: [Notifications](../account/notifications.md#turn-on-notifications-in-a-browser).

Notifications need iOS or iPadOS 16.4 or later and work only in the app on the Home Screen, not in the Safari tab.

## Android

Open Nacho in Chrome, then choose “Install app” or “Add to Home screen” in the menu of the browser, or **Install app** in Nacho’s account menu.

## Desktop app

The desktop app for macOS, Windows and Linux keeps running in the menu bar or notification area when you close its window, so messages arrive without an open browser.

1. Get the package for your system from the administrator of your installation or, where one is published, from the [releases on GitHub](https://github.com/u-nik/nacho-chat/releases).
2. Start the app and enter the address of your installation, for example `chat.example.com`.
3. Choose “Sign in”. Your browser opens, and you sign in there.
4. Confirm **Sign in to the app** in the browser. The app takes over.

:::note
The packages are not signed yet. macOS and Windows warn about this at the first start.
:::

Good to know:

- The app can remember several installations and shows one at a time.
- “Start at login” in the menu of the app lets it start with your computer, with its window hidden.
- Links that begin with `nacho://` open in the app.
- On macOS, you can also [call](../messages/calls.md), [record clips](../messages/clips.md) and [share your screen](#share-your-screen-on-macos) in the app. On Windows and Linux, use the browser for that; clips play in the app everywhere.

### Microphone and camera on macOS

The first time you record a clip or join a call, the app asks “Allow chat.example.com to use microphone and camera?”, with the address of your installation. After “Allow”, macOS asks as well, once for the microphone and once for the camera. The app remembers that you allowed it until you remove the installation from it. macOS may ask again after an update of the app.

- After “Don’t Allow”, nothing is recorded, and in a call you only listen. The app asks again the next time you try.
- If macOS does not give the app access, turn on Nacho in the system settings under “Privacy & Security”, in “Microphone” and in “Camera”.
- Closing the window leaves a call and ends a recording. What you have recorded until then waits at the composer. If you minimize the window, the call goes on.
- If the buttons to record and the phone are missing on macOS, your app or your installation is from before this was possible. [Update](#updates) the app first.

### Share your screen on macOS

From macOS 15 on, you share your screen in the app as in the browser, [in a call](../messages/calls.md#during-the-call) and [without one](../messages/calls.md#share-your-screen-without-a-call). macOS asks every time which window or screen the others may see. There is nothing to allow beforehand.

- If you cancel, nothing is shared. macOS asks again the next time you click.
- The others see your screen without its sound. To share sound as well, use a browser that can do that.
- Closing the window of the app ends the sharing. If you minimize it, the sharing goes on.
- If the phone is there but the button to share is missing, your macOS is older than version 15, or your app or your installation is from before this was possible. [Update](#updates) the app first, or use the browser. You can watch the screens of others all the same. If [the phone is missing](../messages/calls.md#if-something-does-not-work) too, there are no calls in that conversation.

### Updates

The desktop app looks for a new version by itself, shortly after it starts and a few times a day. “Check for Updates…” in the menu of the app and in the menu of its icon in the menu bar or notification area looks right away.

- On macOS, on Windows after an installation with the setup program, and as an AppImage on Linux, the app downloads the new version in the background and then asks “Restart Nacho now to update?”. “Restart Now” installs it, and you stay signed in. With “Later” you keep working: the entry in the menu then reads “Restart to Update to …”, and the app asks again after its next start.
- While the window of the app is closed or behind other windows, a notification tells you that the new version is ready. The app asks once you come back to the window, and it never restarts by itself.
- Installed from an `.msi`, a `.deb` or an `.rpm` package, the app does not update itself. It tells you that a new version is available and opens the page with the packages. On a computer that your organization manages, the administrators install the new version.

The app asks GitHub for new versions, not your installation, and sends nothing about you along.

If the menu has no “Check for Updates…”, your app is from before it could update itself. Install the current package over it once.

#### Pre-release versions

“Receive Pre-release Versions” in the menu of the app gets you new versions before everybody else. They may have errors, and they help to find those before the release.

1. Choose “Receive Pre-release Versions” in the menu “Nacho” on macOS, in “File” on Windows and Linux.
2. Confirm with “Turn On”. The app looks for a new version right away.

From then on the app takes the newest version it is offered, whether it is a pre-release or a release, and asks before it restarts as usual. You recognize a pre-release by an addition such as “-rc” in its version.

- There is no way back to an older version. If you turn the entry off, a pre-release that is not installed yet is dropped. If your app already runs one, it stays on it until a release with a higher version is out.
- The app reports no errors by itself. If something goes wrong, tell us in the [issues on GitHub](https://github.com/u-nik/nacho-chat/issues).
- An app from an `.msi`, a `.deb` or an `.rpm` package gets releases only and does not have the entry.
