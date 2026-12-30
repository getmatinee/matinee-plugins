# Emby and Jellyfin Watch-State Migration

Migrates watched flags and resume positions from an Emby or a Jellyfin server into Matinee, per user. You can run it again at any time. By default it only adds progress: it marks items watched and moves resume positions forward, and it never unwatches an item or moves a position back.

Movies and episodes are matched by their TMDB, IMDb or TVDB ids, so both servers must have their libraries matched to metadata.

The plugin reads which of the two servers answers at the URL and sends the API key in the form that server takes. Nothing has to be selected.

| Server | State |
|---|---|
| Jellyfin | Version 1.2.0 of the plugin was run against Jellyfin 12.4.0, which refuses the key header of Emby. Earlier plugin versions cannot read that server. |
| Emby | Asked as in version 1.1 of the plugin. Versions 1.2.0 and later were not run against an Emby server. |

## Setup

1. Install the plugin from the catalog under **Server settings -> Plugins**. The install also enables it.
2. Click **Configure** on the plugin.
3. Enter the **Address**, for example `http://emby.local:8096` or `http://jellyfin.local:8096`, without a trailing slash. LAN addresses work. For an HTTPS server with a self-signed certificate, also turn on **Accept self-signed certificates**. Otherwise the certificate is verified. Each field saves when you leave it.
4. Create an API key and paste it into **API key**. In Emby, create it under Dashboard, Advanced, API Keys. In Jellyfin, create it under Dashboard, API Keys.
5. Check that the **Connection** row names the server and its product, and lists the users that will be migrated.
6. Match users under **Who is who**. Users of the source server whose name equals a Matinee username, ignoring case, are matched automatically. Drag a Matinee user from the pool onto any other user, or pick it from the row's list, to migrate that pair. Unassigned users are skipped. Each assignment saves as you make it.
7. Click **Start** beside **Copy watch states**. The run starts within a minute and works through the library in batches once a minute, with progress in the **Status** row and in the Activities menu. The **Status** row shows the final summary.

**Cancel** beside **Running migration** stops a queued or running migration. Watch states that are already copied stay in Matinee. A user whose library cannot be read is skipped after five failed attempts, one per minute, and named with the reason in the summary and the plugin log. When the list of series cannot be read, the migration ends after five attempts, because no episode can be matched without it.

## Mirroring the source

**Also mark as unwatched** copies the state of the source server as it is, which can move resume positions back in Matinee where the source has less progress, and unwatches every matched item that the source does not mark watched. An item without progress on either side gets no watch state. Leave it off unless that is what you want.

## What is not migrated

Playlists, collections, accounts, passwords and library settings stay on the source server. Only the watched flag, the resume position and the time of the last play are copied.

## Permissions

The plugin requests the `network` scope to reach the source server, the `storage` scope for the progress of a running migration and the last summary, and the `watch-states` scope to read Matinee users and write their watch state.
