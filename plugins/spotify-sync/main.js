// Copyright (C) 2023-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Mirrors selected Spotify playlists into Matinee, keeping unmatched tracks as unavailable entries until a music scan matches them

'use strict'

var SOURCE = 'spotify'
var PAGE_SIZE = 40
var MAX_PLAYLIST_RETRIES = 3
var AUTO_SYNC_MS = 48 * 60 * 60 * 1000
var PENDING_MAX_AGE_MS = 10 * 60 * 1000
var ACCOUNTS = 'https://accounts.spotify.com'
var API = 'https://api.spotify.com'
var OAUTH_SCOPE = 'playlist-read-private playlist-read-collaborative'
var TICK_BUDGET_MS = 20000
// Raised whenever the stored form of a sync changes, so a sync another plugin version left behind starts over
var SYNC_FORMAT = 2

function dbg(msg) {
  if (typeof matinee.debug === 'function') matinee.debug(msg)
}

function act(def) {
  if (typeof matinee.activity === 'function') matinee.activity(def)
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many)
}

function loadJSON(key) {
  var raw = matinee.storage.get(key)
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch (e) {
    return null
  }
}

function saveJSON(key, value) {
  matinee.storage.set(key, JSON.stringify(value))
}

// Grows a value over numbered keys, since one key holds at most 64 KiB. The count is written last, so an interrupted write leaves the earlier parts intact
function appendPart(key, value) {
  var count = Number(matinee.storage.get(key)) || 0
  saveJSON(key + '.' + count, value)
  matinee.storage.set(key, String(count + 1))
}

function loadParts(key) {
  var count = Number(matinee.storage.get(key)) || 0
  var parts = []
  for (var i = 0; i < count; i++) parts.push(loadJSON(key + '.' + i))
  return parts
}

function deleteParts(key) {
  var count = Number(matinee.storage.get(key)) || 0
  for (var i = 0; i < count; i++) matinee.storage.delete(key + '.' + i)
  matinee.storage.delete(key)
}

function qs(obj) {
  var parts = []
  for (var key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(obj[key])))
    }
  }
  return parts.join('&')
}

function rateBlocked() {
  var until = Number(matinee.storage.get('rate.retryAfter') || '0')
  return until > Date.now()
}

// HTTP 429 sets `rateLimited` with a retry deadline and 401 sets `expired`. Any other failure throws
function spotifyGet(url, tokens) {
  var res = matinee.http.fetch(url, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + tokens.access_token }
  })
  if (res.status === 429) {
    var retryAfter = Number(res.headers['retry-after'])
    if (!isFinite(retryAfter) || retryAfter < 1) retryAfter = 5
    matinee.storage.set('rate.retryAfter', String(Date.now() + (retryAfter + 1) * 1000))
    throw { rateLimited: true }
  }
  if (res.status === 401) {
    throw { expired: true }
  }
  if (res.status >= 400) {
    var err = new Error('Spotify API error ' + res.status + ' for ' + url.split('?')[0] + ': ' + String(res.body).slice(0, 200))
    err.status = res.status
    throw err
  }
  return JSON.parse(res.body)
}

function tokenRequest(params) {
  var cfg = matinee.getConfig()
  var headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
  params.client_id = String(cfg.client_id || '')
  if (cfg.client_secret) {
    headers['Authorization'] = 'Basic ' + matinee.crypto.base64(String(cfg.client_id || '') + ':' + String(cfg.client_secret))
  }
  return matinee.http.fetch(ACCOUNTS + '/api/token', {
    method: 'POST',
    headers: headers,
    body: qs(params)
  })
}

// Answers null without a usable login and throws when Spotify could not be asked, which leaves the login for the next attempt
function ensureTokens() {
  var tokens = loadJSON('oauth.tokens')
  if (!tokens || !tokens.access_token) return null
  if (Date.now() < Number(tokens.expires_at || 0) - 60000) return tokens
  if (!tokens.refresh_token) {
    matinee.storage.delete('oauth.tokens')
    return null
  }

  var res = tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })
  var data = null
  try {
    data = JSON.parse(res.body)
  } catch (e) {
  }
  if (data && data.error === 'invalid_grant') {
    matinee.storage.delete('oauth.tokens')
    matinee.log('Spotify withdrew the access of this server, connect the account again')
    return null
  }
  if (res.status !== 200 || !data || !data.access_token) {
    throw new Error('Could not renew the Spotify login (' + res.status + '): ' + String(res.body).slice(0, 200))
  }
  tokens = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || tokens.refresh_token,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000
  }
  saveJSON('oauth.tokens', tokens)
  return tokens
}

function redirectUriFor(req) {
  return req.baseUrl + '/plugins/spotify-sync/callback'
}

matinee.http.onRequest('connect', function (req) {
  var cfg = matinee.getConfig()
  if (!cfg.client_id) {
    return { status: 400, body: JSON.stringify({ error: 'Enter the client ID first.' }) }
  }

  var state = matinee.crypto.randomToken(32)
  var verifier = matinee.crypto.randomToken(48)
  var redirectUri = redirectUriFor(req)
  saveJSON('oauth.pending', {
    state: state,
    verifier: verifier,
    redirectUri: redirectUri,
    createdAt: Date.now()
  })

  var params = {
    response_type: 'code',
    client_id: String(cfg.client_id),
    redirect_uri: redirectUri,
    state: state,
    scope: OAUTH_SCOPE,
    show_dialog: 'true'
  }
  if (!cfg.client_secret) {
    params.code_challenge_method = 'S256'
    params.code_challenge = matinee.crypto.sha256(verifier, 'base64url')
  }
  return { redirect: ACCOUNTS + '/authorize?' + qs(params) }
})

matinee.http.onCallback(function (req) {
  var fail = { redirect: (req.webUrl || '') + '/settings/plugins?spotify=error' }

  var pending = loadJSON('oauth.pending')
  var query = req.query || {}
  // Only the answer to the connect in progress may end it, so a stray hit on the public callback cannot cancel it
  if (!pending || !pending.state || !pending.verifier || query.state !== pending.state) return fail
  matinee.storage.delete('oauth.pending')
  if (query.error || !query.code) return fail
  if (Date.now() - Number(pending.createdAt || 0) > PENDING_MAX_AGE_MS) return fail

  var cfg = matinee.getConfig()
  var params = {
    grant_type: 'authorization_code',
    code: query.code,
    redirect_uri: pending.redirectUri
  }
  if (!cfg.client_secret) {
    params.code_verifier = pending.verifier
  }
  var res = tokenRequest(params)
  if (res.status !== 200) {
    matinee.log('token exchange failed (' + res.status + '): ' + String(res.body).slice(0, 200))
    return fail
  }

  var data
  try {
    data = JSON.parse(res.body)
  } catch (e) {
    matinee.log('token exchange returned invalid JSON')
    return fail
  }
  if (!data.access_token) return fail

  saveJSON('oauth.tokens', {
    access_token: data.access_token,
    refresh_token: data.refresh_token || '',
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000
  })

  // The profile lookup is cosmetic and a failure does not matter
  try {
    var me = spotifyGet(API + '/v1/me', { access_token: data.access_token })
    saveJSON('oauth.profile', { id: me.id || '', name: me.display_name || me.id || '' })
  } catch (e) {
  }

  matinee.log('Spotify account connected')
  return { redirect: (req.webUrl || '') + '/settings/plugins?spotify=connected' }
})

function syncablePlaylist(p, ownerId) {
  if (!ownerId) return true
  if (p.collaborative === true) return true
  return !!(p.owner && String(p.owner.id) === ownerId)
}

matinee.http.onRequest('playlists', function () {
  if (rateBlocked()) {
    return { status: 503, body: JSON.stringify({ error: 'Spotify is limiting requests. Try again in a moment.' }) }
  }
  var tokens
  try {
    tokens = ensureTokens()
  } catch (e) {
    matinee.log(e.message)
    return { status: 503, body: JSON.stringify({ error: 'Could not renew the Spotify login. The reason is under "Logs".' }) }
  }
  if (!tokens) {
    return { status: 400, body: JSON.stringify({ error: 'Connect your Spotify account first.' }) }
  }

  var profile = loadJSON('oauth.profile')
  if (!profile || !profile.id) {
    try {
      var me = spotifyGet(API + '/v1/me', tokens)
      profile = { id: me.id || '', name: me.display_name || me.id || '' }
      saveJSON('oauth.profile', profile)
    } catch (e) {
    }
  }
  var ownerId = profile && profile.id ? String(profile.id) : ''

  var options = []
  var url = API + '/v1/me/playlists?limit=50'
  var pages = 0
  try {
    while (url && pages < 10) {
      var page = spotifyGet(url, tokens)
      var items = page.items || []
      for (var i = 0; i < items.length; i++) {
        var p = items[i]
        if (!p || !p.id) continue
        if (!syncablePlaylist(p, ownerId)) continue
        var counts = p.items || p.tracks
        var total = counts && typeof counts.total === 'number' ? counts.total : 0
        options.push({ value: p.id, label: (p.name || p.id) + ' (' + plural(total, 'track', 'tracks') + ')' })
      }
      url = page.next || null
      pages++
    }
  } catch (e) {
    if (e && e.rateLimited) {
      return { status: 503, body: JSON.stringify({ error: 'Spotify is limiting requests. Try again in a moment.' }) }
    }
    if (e && e.expired) {
      return { status: 400, body: JSON.stringify({ error: 'The Spotify session expired. Reconnect your account.' }) }
    }
    throw e
  }
  return { body: JSON.stringify({ options: options }) }
})

function formatTime(ms) {
  try {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
  } catch (e) {
    return String(ms)
  }
}

matinee.http.onRequest('status', function (req) {
  var tokens = loadJSON('oauth.tokens')
  if (tokens && tokens.access_token) {
    var profile = loadJSON('oauth.profile')
    return { body: JSON.stringify({ text: 'Connected as ' + (profile && profile.name ? profile.name : 'Spotify user') + '.' }) }
  }
  return { body: JSON.stringify({ text: 'Not connected to Spotify.\nRedirect URI for your Spotify app:\n' + redirectUriFor(req) }) }
})

matinee.http.onRequest('sync-status', function () {
  var lines = []
  var cursor = loadJSON('sync.cursor')
  var queued = !cursor && matinee.storage.get('sync.request') === '1'
  if (queued) {
    lines.push('A sync is queued.')
  }
  if (cursor && cursor.playlists) {
    var line = 'Syncing playlist ' + (cursor.idx + 1) + ' of ' + cursor.playlists.length
    if (cursor.total >= 0) {
      line += ', track ' + Math.min(cursor.offset, cursor.total) + ' of ' + cursor.total
    }
    lines.push(line)
  }

  var last = loadJSON('sync.last')
  if (last && last.completedAt) {
    lines.push(
      'Last sync: ' + formatTime(last.completedAt) + ', ' +
      (last.stats ? last.stats.matched : 0) + ' matched, ' +
      (last.stats ? last.stats.ghosts : 0) + ' not available'
    )
  }

  if (rateBlocked()) {
    lines.push('Spotify is limiting requests. The sync waits until ' + formatTime(Number(matinee.storage.get('rate.retryAfter'))) + '.')
  }
  if (!lines.length) lines.push('No sync has run yet.')

  var payload = { text: lines.join('\n'), busy: !!cursor || queued }
  if (cursor && cursor.playlists) {
    payload.progress = Math.min(99, Math.floor((cursor.idx / cursor.playlists.length) * 100))
  } else if (queued) {
    payload.progress = 0
  }
  return { body: JSON.stringify(payload) }
})

// During a run the playlists ticked since it started join it, so they need no second run
matinee.http.onRequest('sync-now', function () {
  var cursor = loadJSON('sync.cursor')
  if (!cursor) {
    matinee.storage.set('sync.request', '1')
    return { body: JSON.stringify({}) }
  }
  var selected = matinee.getConfig().playlists || []
  var added = 0
  for (var i = 0; i < selected.length; i++) {
    var id = String(selected[i])
    if (cursor.playlists.indexOf(id) === -1) {
      cursor.playlists.push(id)
      added++
    }
  }
  if (!added) {
    return { body: JSON.stringify({ message: 'A sync is already running.' }) }
  }
  saveJSON('sync.cursor', cursor)
  matinee.log('sync extended by ' + plural(added, 'playlist', 'playlists'))
  return { body: JSON.stringify({ message: 'Added ' + plural(added, 'playlist', 'playlists') + ' to the running sync.' }) }
})

// The server tries ISRC before title, artist and duration
function matchTrack(tr, ownerUsername) {
  var artists = []
  var credits = tr.artists || []
  for (var i = 0; i < credits.length; i++) {
    if (credits[i] && credits[i].name) artists.push(credits[i].name)
  }
  var isrc = tr.external_ids && tr.external_ids.isrc ? String(tr.external_ids.isrc) : ''
  return matinee.music.matchTrack({
    title: tr.name || '',
    artists: artists,
    album: (tr.album && tr.album.name) || '',
    duration_ms: Number(tr.duration_ms) || 0,
    isrc: isrc,
    username: ownerUsername
  })
}

// Starts on a manual request, or with auto sync on once the last completed run is older than the interval
function startSync() {
  var cfg = matinee.getConfig()
  var requested = matinee.storage.get('sync.request') === '1'

  var due = false
  if (!requested && cfg.auto_sync) {
    var last = loadJSON('sync.last')
    due = !last || !last.completedAt || Date.now() - Number(last.completedAt) > AUTO_SYNC_MS
  }
  if (!requested && !due) return null

  var selected = cfg.playlists
  if (!selected || !selected.length) {
    if (requested) {
      matinee.storage.delete('sync.request')
      matinee.log('sync skipped: no playlists selected')
    }
    return null
  }
  if (!cfg.owner_username) {
    if (requested) {
      matinee.storage.delete('sync.request')
      matinee.log('sync skipped: no playlist owner configured')
    }
    return null
  }
  var tokens
  try {
    tokens = ensureTokens()
  } catch (e) {
    matinee.log(e.message)
    return null
  }
  if (!tokens) {
    if (requested) {
      matinee.storage.delete('sync.request')
      matinee.log('sync skipped: Spotify account not connected')
    }
    return null
  }

  matinee.storage.delete('sync.request')
  var playlists = []
  for (var i = 0; i < selected.length; i++) playlists.push(String(selected[i]))
  var cursor = {
    format: SYNC_FORMAT,
    playlists: playlists,
    idx: 0,
    offset: 0,
    total: -1,
    matineePlaylistId: null,
    spotifyName: '',
    stats: { matched: 0, ghosts: 0 },
    startedAt: Date.now()
  }
  deleteParts('sync.seen')
  adoptByName(loadJSON('sync.last') ? playlists : [])
  saveJSON('sync.cursor', cursor)
  matinee.log('sync started for ' + plural(playlists.length, 'playlist', 'playlists'))
  return cursor
}

// Playlists synced before any link was stored get the link null, which lets each take over the Matinee playlist of its name
function adoptByName(spotifyIds) {
  if (loadJSON('sync.links')) return
  var links = {}
  for (var i = 0; i < spotifyIds.length; i++) links[spotifyIds[i]] = null
  saveJSON('sync.links', links)
}

function hasSpotifyGhosts(playlistId) {
  return matinee.playlists.get(playlistId).ghost_tracks.some(function (ghost) { return ghost.source === SOURCE })
}

// The Matinee playlist that mirrors a Spotify playlist, linked by id because names repeat and change
function targetPlaylist(spotifyId, name, owner) {
  var links = loadJSON('sync.links') || {}
  var byName = Object.create(null)
  var ids = {}
  var lists = matinee.playlists.list()
  for (var i = 0; i < lists.length; i++) {
    ids[lists[i].id] = true
    if (String(lists[i].owner_username).toLowerCase() !== owner.trim().toLowerCase()) continue
    if (lists[i].id === links[spotifyId]) return lists[i].id
    byName[lists[i].name] = lists[i].id
  }

  var kept = {}
  var claimed = {}
  for (var id in links) {
    if (links[id] !== null && !ids[links[id]]) continue
    kept[id] = links[id]
    if (id !== spotifyId) claimed[links[id]] = true
  }

  name = name.trim() || 'Spotify playlist'
  var target = byName[name]
  if (!target || claimed[target] || (links[spotifyId] !== null && !hasSpotifyGhosts(target))) {
    var free = name
    for (var n = 2; byName[free]; n++) free = name + ' (' + n + ')'
    target = matinee.playlists.create(owner, free)
  }
  kept[spotifyId] = target
  saveJSON('sync.links', kept)
  return target
}

function advancePlaylist(cursor) {
  cursor.idx++
  cursor.offset = 0
  cursor.total = -1
  cursor.matineePlaylistId = null
  cursor.spotifyName = ''
  cursor.retries = 0
  deleteParts('sync.seen')
  if (cursor.idx < cursor.playlists.length) {
    saveJSON('sync.cursor', cursor)
    return false
  }
  saveJSON('sync.last', { completedAt: Date.now(), stats: cursor.stats })
  matinee.storage.delete('sync.cursor')
  matinee.log('sync complete: ' + cursor.stats.matched + ' matched, ' + cursor.stats.ghosts + ' not available')
  act({ key: 'sync', done: true, message: 'Spotify sync finished, ' + cursor.stats.matched + ' matched and ' + cursor.stats.ghosts + ' not available' })
  return true
}

// Only a complete pass knows which entries Spotify dropped, so all of them stay until then
function dropUnlisted(playlistId) {
  var matched = []
  var ghosts = {}
  loadParts('sync.seen').forEach(function (part) {
    matched = matched.concat(part.matched)
    part.ghosts.forEach(function (id) { ghosts[id] = true })
  })
  var removed = matinee.playlists.reconcileTracks(playlistId, SOURCE, matched)
  matinee.playlists.get(playlistId).ghost_tracks.forEach(function (ghost) {
    if (ghost.source !== SOURCE || ghosts[ghost.external_id]) return
    matinee.playlists.removeGhostTrack(ghost.id)
    removed++
  })
  return removed
}

function syncStep(cursor) {
  if (rateBlocked()) return false

  var tokens
  try {
    tokens = ensureTokens()
  } catch (e) {
    matinee.log('sync paused: ' + e.message)
    return false
  }
  if (!tokens) {
    matinee.storage.delete('sync.cursor')
    deleteParts('sync.seen')
    matinee.log('sync aborted: Spotify account no longer connected')
    return false
  }

  var cfg = matinee.getConfig()
  try {
    var spotifyId = cursor.playlists[cursor.idx]

    var starting = !cursor.matineePlaylistId
    if (starting) {
      var meta = spotifyGet(API + '/v1/playlists/' + encodeURIComponent(spotifyId) + '?fields=name', tokens)
      cursor.spotifyName = meta.name || 'Spotify playlist'
    }

    var page = spotifyGet(
      API + '/v1/playlists/' + encodeURIComponent(spotifyId) + '/items?' + qs({
        limit: PAGE_SIZE,
        offset: cursor.offset,
        fields: 'total,items(item(id,name,type,duration_ms,external_ids(isrc),artists(name),album(name)))'
      }),
      tokens
    )
    cursor.total = Number(page.total) || 0

    if (starting) {
      cursor.matineePlaylistId = targetPlaylist(spotifyId, cursor.spotifyName, String(cfg.owner_username || ''))
      saveJSON('sync.cursor', cursor)
      dbg('playlist "' + cursor.spotifyName + '" (' + (cursor.idx + 1) + ' of ' + cursor.playlists.length + '): starting')
    }

    var items = page.items || []
    var matched = []
    var ghosts = []
    for (var k = 0; k < items.length; k++) {
      var tr = items[k] && (items[k].item || items[k].track)
      if (!tr || !tr.id) continue
      if (tr.type && tr.type !== 'track') continue

      var match = matchTrack(tr, String(cfg.owner_username || ''))
      if (match) {
        matinee.playlists.addTrack(cursor.matineePlaylistId, match.media_file_id, {
          source: SOURCE,
          external_id: tr.id,
          position: cursor.offset + k
        })
        matched.push(tr.id)
      } else {
        var artistNames = []
        var artists = tr.artists || []
        for (var a = 0; a < artists.length; a++) {
          if (artists[a] && artists[a].name) artistNames.push(artists[a].name)
        }
        matinee.playlists.addGhostTrack(cursor.matineePlaylistId, {
          title: tr.name || 'Unknown',
          artist: artistNames.join(', '),
          album: (tr.album && tr.album.name) || '',
          source: SOURCE,
          external_id: tr.id,
          position: cursor.offset + k,
          duration_ms: Number(tr.duration_ms) || 0,
          isrc: (tr.external_ids && tr.external_ids.isrc) || ''
        })
        ghosts.push(tr.id)
      }
    }
    appendPart('sync.seen', { matched: matched, ghosts: ghosts })
    cursor.stats.matched += matched.length
    cursor.stats.ghosts += ghosts.length
    var used = matched.length + ghosts.length

    if (items.length > 0 && used === 0) {
      matinee.log('warning: Spotify returned ' + items.length + ' unreadable entries for "' + cursor.spotifyName + '", the API response format may have changed')
    }

    dbg(
      'playlist "' + cursor.spotifyName + '": ' + used + ' of ' + items.length + ' entries at offset ' + cursor.offset +
      ' of ' + cursor.total + ' (' + cursor.stats.matched + ' matched, ' + cursor.stats.ghosts + ' not available)'
    )
    // Spotify signals the end with a short page
    cursor.offset += items.length
    if (cursor.offset >= cursor.total || items.length < PAGE_SIZE) {
      var removed = dropUnlisted(cursor.matineePlaylistId)
      if (removed > 0) {
        dbg('dropped ' + plural(removed, 'track', 'tracks') + ' from "' + cursor.spotifyName + '" that Spotify no longer lists')
      }
      matinee.log('synced "' + cursor.spotifyName + '" (' + cursor.total + ' tracks)')
      return !advancePlaylist(cursor)
    }
    cursor.retries = 0
    saveJSON('sync.cursor', cursor)
    return true
  } catch (e) {
    if (e && (e.rateLimited || e.expired)) {
      saveJSON('sync.cursor', cursor)
      dbg('sync paused: ' + (e.rateLimited ? 'rate limited' : 'token expired'))
      return false
    }

    var label = '"' + (cursor.spotifyName || cursor.playlists[cursor.idx]) + '"'
    var reason = e && e.status === 403
      ? 'Spotify only serves the tracks of playlists you own or collaborate on'
      : (e && e.message ? e.message : String(e)) + ' at offset ' + cursor.offset

    cursor.retries = (cursor.retries || 0) + 1
    if (cursor.retries >= MAX_PLAYLIST_RETRIES || (e && e.status === 403)) {
      matinee.log('skipping ' + label + ': ' + reason)
      return !advancePlaylist(cursor)
    }
    saveJSON('sync.cursor', cursor)
    matinee.log('sync error on ' + label + ' (attempt ' + cursor.retries + ' of ' + MAX_PLAYLIST_RETRIES + ', will retry): ' + reason)
    return false
  }
}

// Reserves time for the next page before the host's 60-second interrupt, with a decaying estimate so one slow page cannot throttle the sync
matinee.schedule(1, function () {
  var cursor = loadJSON('sync.cursor')
  if (cursor && cursor.format !== SYNC_FORMAT) {
    adoptByName(cursor.playlists.concat(matinee.getConfig().playlists || []))
    matinee.storage.delete('sync.cursor')
    matinee.storage.set('sync.request', '1')
    matinee.log('starting the unfinished sync over')
    cursor = null
  }
  if (!cursor) {
    cursor = startSync()
    if (!cursor) return
  }
  var start = Date.now()
  var maxStep = 5000
  while (true) {
    var reserve = maxStep * 1.5
    if (Date.now() - start + reserve > TICK_BUDGET_MS) break
    var t0 = Date.now()
    var ok = syncStep(cursor)
    var took = Date.now() - t0
    maxStep = took > maxStep ? took : maxStep * 0.7 + took * 0.3
    if (!ok) break
    cursor = loadJSON('sync.cursor')
    if (!cursor) break
  }
  if (cursor && loadJSON('sync.cursor')) {
    act({
      key: 'sync',
      title: cursor.spotifyName
        ? 'Syncing "' + cursor.spotifyName + '" (' + (cursor.idx + 1) + ' of ' + cursor.playlists.length + ')'
        : 'Syncing playlist ' + (cursor.idx + 1) + ' of ' + cursor.playlists.length,
      progress: Math.min(99, Math.floor((cursor.idx / cursor.playlists.length) * 100))
    })
  }
})

matinee.log('spotify-sync v' + matinee.manifest.version + ' loaded')

// Only Node sees this, during the repo's tests, because goja has no module object
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { matchTrack: matchTrack }
}
