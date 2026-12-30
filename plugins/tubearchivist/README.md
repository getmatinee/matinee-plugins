# TubeArchivist Libraries

Shows the videos of one or more [TubeArchivist](https://github.com/tubearchivist/tubearchivist) servers in Matinee. Each server becomes one library, which you share with users like any other library. All Matinee apps play the videos without a change.

| TubeArchivist | Matinee |
|---|---|
| Channel | Series, with its picture, banner and description |
| Year of publication | Season, the newest first |
| Video | Episode, numbered by date within the year |

## Requirements

- Matinee 2.3.0 or newer.
- A TubeArchivist server that Matinee reaches over the network. The plugin is tested against version 0.6.1.
- The address you enter must be listed in the `TA_HOST` variable of the TubeArchivist server. It refuses every other address with status 400.

## Setup

1. Install the plugin from the catalog under **Server settings -> Plugins** and approve its permissions.
2. Click **Configure** on the plugin, then **Add server**.
3. Enter the **Library name**, the **Address**, for example `http://tubearchivist.local:8000`, and the **API token**. TubeArchivist shows the token under Settings, Application, Integrations. Each field saves when you leave it.
4. Check that the **Status** row reads "Connected to TubeArchivist". The library is created with the first successful connection, and its first sync starts at once. The activities panel shows the progress.
5. Give users access to the library under **Users and access**.

Repeat steps 2 to 5 for each further server.

## Settings per server

| Setting | Effect |
|---|---|
| Accept self-signed certificates | Skips certificate verification for this server |
| Leave out Shorts, Leave out livestreams | Videos of that type are not added, and those already in the library are removed with the next sync |
| Media folder | Optional. Path of the TubeArchivist media folder as Matinee sees it, inside the media folder of Matinee. Videos then play straight from disk, also while TubeArchivist is down. Without it, TubeArchivist sends each video over the network. The **Status** row says how many videos it finds there |
| Sync watched marks for | Matinee user whose watched marks are synced with TubeArchivist in both directions |
| Sync now | Reads the whole server again |

The library name is changed here and not in the library settings.

## How the library stays current

The plugin asks TubeArchivist every 15 minutes for new and deleted videos and starts a sync when it finds one. Changed titles, descriptions and pictures arrive with the next sync. **Scan library** and the scheduled scan start one too. Turn off "Detect new videos" in the library settings to stop the 15-minute check from starting syncs.

A video deleted in TubeArchivist leaves the library with the next complete sync. When an answer is missing, empty or incomplete, no video is removed.

## Watched marks

TubeArchivist keeps one watched mark per video for all its users, so the marks can follow only one Matinee user per server. The first sync joins the marks of both sides. After that, the side that changed is copied to the other one. Matinee marks reach TubeArchivist within 15 minutes, and TubeArchivist marks reach Matinee with the next sync. Resume positions are not synced.

If "Auto Delete Watched Videos" is on in TubeArchivist, it also deletes the videos this user finishes in Matinee.

## Removing a server

**Remove** deletes the library with its watch states from Matinee. The videos stay on the TubeArchivist server. When the plugin is uninstalled, its libraries stay without playing. Delete them under **Server settings -> Libraries**.

## Limits

- Most videos of a TubeArchivist server are VP9 or AV1. A device whose decoder keeps up with them plays the original file. For every other device Matinee converts the video while it plays, so plan the playback load of the Matinee server for them.
- Playlists, comments and SponsorBlock segments are not read.
- Seek previews are off for a new library, because creating them reads every video in full. Turn them on in the library settings.
- A channel with more than 10,000 videos shows its oldest 10,000.

## Permissions

The plugin requests the `libraries` scope to create and fill its libraries, the `network` scope to ask TubeArchivist, the `storage` scope for the state of the last sync, and the `watch-states` scope for the watched marks.
