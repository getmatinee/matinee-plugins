// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Fills one Matinee library per TubeArchivist server, with channels as series, years as seasons and videos as episodes

'use strict'

var CHECK_MINUTES = 15
var CONNECTION_AGE_MS = 60 * 1000
var FETCH_ATTEMPTS = 3
// Cancelling a scan ends it without a word, so a run that got no step for this long is over
var RUN_IDLE_MS = 2 * 60 * 1000
// The web app waits 30 seconds for a hook, and a hook waits for the running step
var STEP_BUDGET_MS = 20000
// Keeps a list of 11-character video ids below the 64 KiB a stored value may have
var IDS_PER_CHUNK = 4000

// Everything here is keyed by the id of the server entry and starts empty after each saved setting
var connections = {}
var libraries = {}
var runs = {}

function servers() {
  var list = matinee.getConfig().servers
  return Array.isArray(list) ? list : []
}

function serverById(id) {
  return servers().filter(function (server) { return server.id === id })[0]
}

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

function plural(count, one, many) {
  return count + ' ' + (count === 1 ? one : many)
}

function activeRun(id) {
  var run = runs[id]
  return run && Date.now() - run.at < RUN_IDLE_MS ? run : null
}

function missingFields(server) {
  var missing = []
  if (!text(server.name)) missing.push('the library name')
  if (!text(server.url)) missing.push('the address')
  if (!text(server.token)) missing.push('the API token')
  return missing
}

function baseUrl(server) {
  return text(server.url).replace(/\/+$/, '')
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

function failure(message, final) {
  var error = new Error(message)
  error.final = final
  return error
}

function request(server, path, options) {
  options = options || {}
  options.insecure = server.insecure === true
  options.headers = { Authorization: 'Token ' + text(server.token), Accept: 'application/json' }
  if (options.body) options.headers['Content-Type'] = 'application/json'
  var answer
  try {
    answer = matinee.http.fetch(baseUrl(server) + path, options)
  } catch (e) {
    // The message starts with the method and the address, which the settings show already
    throw failure('Could not reach the server. ' + String((e && e.message) || e).replace(/^[A-Z]+ \S+: /, ''))
  }
  if (answer.status === 400) throw failure('TubeArchivist refuses this address. Add it to TA_HOST on that server.', true)
  if (answer.status === 401 || answer.status === 403) throw failure('TubeArchivist refuses the API token.', true)
  if (answer.status === 404) return null
  if (answer.status < 200 || answer.status > 299) throw failure('TubeArchivist answered ' + answer.status + ' for ' + path.split('?')[0] + '.')
  try {
    return JSON.parse(answer.body)
  } catch (e) {
    throw failure('The address answers, but not as TubeArchivist.', true)
  }
}

// Opens the library on the first answer of a new server, so a mistyped address never leaves an empty one behind
function connect(server) {
  var known = connections[server.id]
  if (known && Date.now() - known.at < CONNECTION_AGE_MS) return known
  var state = { at: Date.now() }
  connections[server.id] = state
  try {
    var pong = request(server, '/api/ping/')
    if (!pong || pong.response !== 'pong') throw failure('The address answers, but not as TubeArchivist.')
    state.version = text(pong.version).replace(/^v/, '')
  } catch (e) {
    state.error = e.message
    return state
  }
  if (!libraries[server.id]) {
    try {
      open(server)
    } catch (e) {
      state.error = String((e && e.message) || e)
    }
  }
  return state
}

function open(server) {
  var library = matinee.libraries.open({
    key: server.id,
    name: text(server.name),
    baseUrl: baseUrl(server),
    folder: text(server.folder),
    squarePosters: true,
    newestFirst: true,
    headers: { Authorization: 'Token ' + text(server.token) },
    insecure: server.insecure === true
  })
  // Marks of a library that was deleted would tell TubeArchivist that every video is unwatched again
  if (library.created) forget(server.id)
  libraries[server.id] = library
  saveJSON('opened.' + server.id, 1)
  var last = loadJSON('last.' + server.id)
  if (!last || last.settings !== readSettings(server) || (text(server.watch_user) && !syncedMarks(server))) {
    matinee.libraries.sync(server.id, { asked: true })
  }
}

// What decides which videos a sync writes, so a change of it asks for a new one
function readSettings(server) {
  return JSON.stringify([server.skip_shorts === true, server.skip_streams === true, text(server.folder), baseUrl(server)])
}

function videoType(video) {
  return text(video.vid_type)
}

function wanted(server, video) {
  if (server.skip_shorts === true && videoType(video) === 'shorts') return false
  return !(server.skip_streams === true && videoType(video) === 'streams')
}

function subtitles(video) {
  var byLanguage = {}
  var list = video.subtitles || []
  for (var i = 0; i < list.length; i++) {
    var subtitle = list[i]
    if (subtitle.ext !== 'vtt' || !subtitle.lang) continue
    if (!byLanguage[subtitle.lang] || subtitle.source === 'user') byLanguage[subtitle.lang] = subtitle
  }
  return Object.keys(byLanguage).sort().map(function (language) {
    return { language: language, url: byLanguage[language].media_url }
  })
}

function episode(video) {
  var date = /^\d{4}-\d{2}-\d{2}/.exec(text(video.published))
  var streams = video.streams || []
  var picture = streams.filter(function (stream) { return stream.type === 'video' })[0] || {}
  var player = video.player || {}
  return {
    id: video.youtube_id,
    season: date ? Number(date[0].slice(0, 4)) : 0,
    title: text(video.title) || video.youtube_id,
    overview: text(video.description),
    date: date ? date[0] : '',
    added: Number(video.date_downloaded) || 0,
    version: Number(video.date_downloaded) || 0,
    duration: Number(player.duration) || 0,
    url: video.media_url,
    file: decodeURIComponent(text(video.media_url).replace(/^\/media\/stream\//, '')),
    size: Number(video.media_size) || 0,
    image: video.vid_thumb_url,
    videoCodec: text(picture.codec),
    width: Number(picture.width) || 0,
    height: Number(picture.height) || 0,
    audio: streams.filter(function (stream) { return stream.type === 'audio' }).map(function (stream) {
      return { index: Number(stream.index) || 0, codec: text(stream.codec) }
    }),
    subtitles: subtitles(video)
  }
}

function series(channel) {
  return {
    id: channel.channel_id,
    title: text(channel.channel_name) || channel.channel_id,
    overview: text(channel.channel_description),
    poster: channel.channel_thumb_url || '',
    backdrop: channel.channel_tvart_url || channel.channel_banner_url || ''
  }
}

// Pages past the end answer 404, the first one of an empty list included
function page(server, path) {
  var answer = request(server, path)
  var paginate = (answer && answer.paginate) || {}
  return {
    data: (answer && answer.data) || [],
    total: Number(paginate.total_hits) || 0,
    capped: paginate.max_hits === true,
    last: !paginate.last_page
  }
}

function newRun() {
  return { phase: 'count', page: 1, channels: [], channel: 0, seen: {}, kept: {}, marks: {}, read: 0, local: 0, complete: true, failures: 0, line: '' }
}

function readCount(server, run) {
  var answer = page(server, '/api/video/?sort=downloaded&order=desc')
  run.total = answer.total
  run.capped = answer.capped
  run.newest = answer.data.length ? Number(answer.data[0].date_downloaded) || 0 : 0
  run.phase = 'channels'
}

function readChannels(server, run) {
  var answer = page(server, '/api/channel/?page=' + run.page)
  run.channels = run.channels.concat(answer.data.filter(function (channel) { return channel.channel_id }))
  run.page++
  if (!answer.last && answer.data.length) return
  run.page = 1
  run.phase = run.channels.length ? 'videos' : 'finish'
}

// Videos that move between two pages would be missed, so a channel counts as read only when every video it reports was seen
function readVideos(server, run) {
  var channel = run.channels[run.channel]
  var path = '/api/video/?channel=' + encodeURIComponent(channel.channel_id) + '&sort=published&order=asc&page=' + run.page
  var answer = page(server, path)
  if (run.page === 1) {
    run.seen = {}
    run.seenLocal = 0
    run.expected = answer.total
  }
  var episodes = []
  answer.data.forEach(function (video) {
    if (!video.youtube_id || !video.media_url) return
    run.seen[video.youtube_id] = true
    run.marks[video.youtube_id] = { watched: Boolean((video.player || {}).watched), at: Number((video.player || {}).watched_date || video.date_downloaded) || 0 }
    if (!wanted(server, video)) return
    run.kept[video.youtube_id] = true
    episodes.push(episode(video))
  })
  if (episodes.length) {
    var stored = matinee.libraries.put(server.id, { series: series(channel), episodes: episodes })
    run.seenLocal += stored.local
  }
  if (!answer.last && answer.data.length && answer.total === run.expected) {
    run.page++
    return
  }
  run.page = 1
  var found = Object.keys(run.seen).length
  if (found !== answer.total || answer.total !== run.expected) {
    if (!run.again) {
      run.again = true
      return
    }
    run.complete = false
    run.line = 'Could not read "' + text(channel.channel_name) + '" completely, so no video is removed this time'
  }
  run.again = false
  run.read += found
  run.local += run.seenLocal
  run.seen = {}
  run.channel++
  if (run.channel === run.channels.length) run.phase = 'finish'
}

function finish(server, run) {
  var kept = Object.keys(run.kept)
  var all = run.capped ? run.read >= run.total : run.read === run.total
  if (kept.length && run.complete && all) {
    matinee.libraries.prune(server.id, kept)
  } else if (run.complete) {
    run.line = kept.length
      ? 'TubeArchivist reports ' + plural(run.total, 'video', 'videos') + ' and lists ' + run.read + ', so no video is removed this time'
      : 'TubeArchivist lists no videos, so nothing was changed'
  }
  saveJSON('last.' + server.id, {
    total: run.total, newest: run.newest, videos: kept.length, channels: run.channels.length, local: run.local, settings: readSettings(server)
  })
  run.phase = 'marks'
}

function sync(call) {
  var server = serverById(call.key)
  if (!server) throw new Error('The server is no longer in the settings')
  if (call.step === 0 || !runs[server.id]) runs[server.id] = newRun()
  var run = runs[server.id]
  run.at = Date.now()
  run.line = ''
  try {
    if (run.phase === 'count') readCount(server, run)
    else if (run.phase === 'channels') readChannels(server, run)
    else if (run.phase === 'videos') readVideos(server, run)
    else if (run.phase === 'finish') finish(server, run)
    else if (mergeMarks(server, run.marks, Date.now() + STEP_BUDGET_MS)) run.phase = 'done'
    run.failures = 0
  } catch (e) {
    run.failures++
    if (e.final || run.failures === FETCH_ATTEMPTS) {
      delete runs[server.id]
      throw e
    }
    matinee.log(text(server.name) + ': trying again after an error. ' + e.message)
  }
  if (run.phase === 'done') {
    delete runs[server.id]
    return { done: true, message: 'Read ' + plural(Object.keys(run.kept).length, 'video', 'videos') + ' in ' + plural(run.channels.length, 'channel', 'channels') }
  }
  var current = run.channels[run.channel]
  return {
    progress: run.total ? Math.min(99, Math.floor((run.read + Object.keys(run.seen).length) / run.total * 100)) : 0,
    item: run.phase === 'videos' && current ? text(current.channel_name) : '',
    message: run.line
  }
}

// The ids both sides showed as watched after the last sync, or null when this user was never synced
function syncedMarks(server) {
  var head = loadJSON('marks.' + server.id)
  if (!head || head.user !== text(server.watch_user)) return null
  var marks = {}
  for (var i = 0; i < head.chunks; i++) {
    (loadJSON('marks.' + server.id + '.' + i) || []).forEach(function (id) { marks[id] = true })
  }
  return marks
}

function forgetMarks(id) {
  var head = loadJSON('marks.' + id)
  if (!head) return
  for (var i = 0; i < head.chunks; i++) matinee.storage.delete('marks.' + id + '.' + i)
  matinee.storage.delete('marks.' + id)
}

function saveMarks(server, marks) {
  var ids = Object.keys(marks)
  forgetMarks(server.id)
  var chunks = Math.ceil(ids.length / IDS_PER_CHUNK)
  for (var i = 0; i < chunks; i++) {
    saveJSON('marks.' + server.id + '.' + i, ids.slice(i * IDS_PER_CHUNK, (i + 1) * IDS_PER_CHUNK))
  }
  saveJSON('marks.' + server.id, { user: text(server.watch_user), chunks: chunks })
}

function setWatched(server, id, watched) {
  request(server, '/api/watched/', { method: 'POST', body: JSON.stringify({ id: id, is_watched: watched }) })
}

// Marks count on both sides, so the side that differs from the last sync is the one that changed. True once every video was compared
function mergeMarks(server, remote, until) {
  var user = text(server.watch_user)
  if (!user) {
    forgetMarks(server.id)
    return true
  }
  var synced = syncedMarks(server)
  // Deleted users have watched nothing, which must not reach TubeArchivist
  var exists = matinee.users.list().some(function (known) { return known.id === user })
  if (!exists || (!synced && !remote)) return true
  var marks = synced || {}
  var files = matinee.libraries.files(server.id)
  var ids = {}
  Object.keys(files).forEach(function (id) { ids[files[id]] = id })
  var here = {}
  matinee.watch.getStates(user).forEach(function (state) {
    if (state.watched && ids[state.media_file_id]) here[ids[state.media_file_id]] = true
  })
  var changed = !synced
  Object.keys(marks).forEach(function (id) {
    if (files[id]) return
    delete marks[id]
    changed = true
  })
  var finished = true
  try {
    Object.keys(files).some(function (id) {
      var was = marks[id] === true
      var local = here[id] === true
      var mark = remote ? remote[id] : null
      if (remote ? !mark || (local === was && mark.watched === was) : local === was) return false
      if (Date.now() > until) {
        finished = false
        return true
      }
      if (!mark) {
        var video = request(server, '/api/video/' + encodeURIComponent(id) + '/')
        if (!video) return false
        mark = { watched: Boolean((video.player || {}).watched), at: 0 }
      }
      var watched = local !== was ? local : mark.watched
      if (local !== watched) {
        matinee.watch.setState(user, files[id], watched
          ? { watched: true, lastPlayedAt: new Date(mark.at * 1000).toISOString() }
          : { watched: false, positionSeconds: 0 })
      }
      // Every post renews the watched date, which the auto delete of TubeArchivist counts from
      if (mark.watched !== watched) {
        setWatched(server, id, watched)
        mark.watched = watched
      }
      if (watched) marks[id] = true
      else delete marks[id]
      changed = true
      return false
    })
  } finally {
    if (changed) saveMarks(server, marks)
  }
  return finished
}

function check(server) {
  var state = connect(server)
  if (state.error || !libraries[server.id] || activeRun(server.id)) return
  mergeMarks(server, null, Date.now() + STEP_BUDGET_MS)
  var last = loadJSON('last.' + server.id)
  var answer = page(server, '/api/video/?sort=downloaded&order=desc')
  var newest = answer.data.length ? Number(answer.data[0].date_downloaded) || 0 : 0
  if (!last || last.total !== answer.total || last.newest !== newest) matinee.libraries.sync(server.id)
}

function eachServer(what, fn) {
  servers().forEach(function (server) {
    if (!server.id || missingFields(server).length) return
    try {
      fn(server)
    } catch (e) {
      matinee.log(text(server.name) + ': could not ' + what + '. ' + String((e && e.message) || e))
    }
  })
}

function answer(body) {
  return { status: 200, body: JSON.stringify(body) }
}

function statusText(server) {
  var missing = missingFields(server)
  if (missing.length) return 'Enter ' + (missing.length > 1 ? missing.slice(0, -1).join(', ') + ' and ' : '') + missing[missing.length - 1] + '.'
  if (!/^https?:\/\//i.test(text(server.url))) return 'The address must start with http:// or https://.'
  var state = connect(server)
  if (state.error) return state.error
  var lines = ['Connected to TubeArchivist ' + state.version + '.']
  var last = loadJSON('last.' + server.id)
  if (last) lines.push(plural(last.videos, 'video', 'videos') + ' in ' + plural(last.channels, 'channel', 'channels') + '.')
  if (text(server.folder)) {
    if (!libraries[server.id].folderFound) lines.push('Matinee does not find the media folder, so the videos come over the network.')
    else if (last && last.local < last.videos) lines.push(last.local + ' of them are read from the media folder, the others come over the network.')
    else if (last) lines.push('All of them are read from the media folder.')
  }
  return lines.join('\n')
}

matinee.http.onRequest('status', function (req) {
  var server = serverById(req.query.item)
  if (!server) return answer({ text: '' })
  var run = activeRun(server.id)
  if (!run) return answer({ text: statusText(server) })
  var current = run.channels[run.channel]
  return answer({
    text: current && run.phase === 'videos' ? 'Reading "' + text(current.channel_name) + '", channel ' + (run.channel + 1) + ' of ' + run.channels.length : 'Reading the library',
    busy: true
  })
})

matinee.http.onRequest('users', function () {
  return answer({ options: matinee.users.list().map(function (user) { return { value: user.id, label: user.username } }) })
})

matinee.http.onRequest('sync', function (req) {
  var server = serverById(req.query.item)
  if (!server || missingFields(server).length) return answer({ message: 'Fill in the library name, the address and the API token first' })
  delete connections[server.id]
  var state = connect(server)
  if (state.error) return answer({ message: state.error })
  matinee.libraries.sync(server.id, { asked: true })
  return answer({ message: 'The sync starts. The activities panel shows its progress.' })
})

function forget(id) {
  matinee.storage.delete('opened.' + id)
  matinee.storage.delete('last.' + id)
  forgetMarks(id)
  delete libraries[id]
  delete runs[id]
}

matinee.http.onRequest('remove', function (req) {
  var id = text(req.query.item)
  if (libraries[id]) matinee.libraries.remove(id)
  if (id) forget(id)
  return answer({})
})

matinee.libraries.onSync(sync)
matinee.schedule(CHECK_MINUTES, function () { eachServer('check for new videos', check) })

// Known servers open without a question, so their videos play again right after a restart
eachServer('open the library', function (server) {
  if (matinee.storage.get('opened.' + server.id)) open(server)
})

matinee.log('tubearchivist v' + matinee.manifest.version + ' loaded')
