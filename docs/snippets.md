# Shared helper snippets

Source installs fetch exactly three files and the server has no module loader, so plugins in this repository stay single-file and copy these helpers verbatim instead of importing a shared module. Fix a bug here first, then in every plugin that carries the copy. From the repository root, `grep -l 'function loadJSON' plugins/*/main.js` lists the plugins that carry `loadJSON`, and the same works for every helper below.

## Debug logging

```js
function dbg(msg) {
  if (typeof matinee.debug === 'function') matinee.debug(msg)
}
```

## Storage as JSON

```js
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
```

## Values larger than one key

The server refuses a value above 64 KiB. A list or map that grows with the library is stored in parts, one per page of the source, and read back as an array of those parts. Keep each part well below the limit. A step that fails after `appendPart` and runs again adds its part twice, so the reader has to accept duplicates. The helpers need `loadJSON` and `saveJSON`.

```js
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
```

## Query strings

```js
function qs(obj) {
  var parts = []
  for (var key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(obj[key])))
    }
  }
  return parts.join('&')
}
```

## Random identifiers

Use `matinee.crypto.randomToken()` for OAuth state, PKCE verifiers and nonces. `randToken` builds a lowercase alphanumeric identifier of `n` characters, such as the client identifier migrate-plex sends to plex.tv.

```js
function randToken(n) {
  var alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  var out = ''
  for (var i = 0; i < n; i++) {
    out += alphabet.charAt(Math.floor(Math.random() * alphabet.length))
  }
  return out
}
```

The server draws `Math.random()` from the system's cryptographic random source.
