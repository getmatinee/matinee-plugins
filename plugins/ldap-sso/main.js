// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Password sign-in provider that checks the login form against LDAP, through a service account or a user DN template

'use strict'

var PRESETS = {
  ad: {
    display_name: 'Active Directory',
    url: 'ldaps://dc1.example.com:636',
    insecure: false,
    start_tls: false,
    bind_dn: 'CN=matinee,OU=Service Accounts,DC=example,DC=com',
    user_base_dn: 'DC=example,DC=com',
    user_filter: '(&(objectClass=user)(objectCategory=person)(sAMAccountName={username}))',
    user_dn_template: '{username}@example.com',
    id_attr: 'objectGUID',
    username_attr: 'sAMAccountName',
    email_attr: 'mail',
    first_name_attr: 'givenName',
    last_name_attr: 'sn',
    admin_group_dn: 'CN=Matinee Admins,OU=Groups,DC=example,DC=com',
    group_attr: 'memberOf'
  },
  freeipa: {
    display_name: 'FreeIPA',
    url: 'ldaps://ipa.example.com:636',
    insecure: false,
    start_tls: false,
    bind_dn: 'uid=matinee,cn=sysaccounts,cn=etc,dc=example,dc=com',
    user_base_dn: 'cn=users,cn=accounts,dc=example,dc=com',
    user_filter: '(&(objectClass=posixAccount)(uid={username}))',
    user_dn_template: 'uid={username},cn=users,cn=accounts,dc=example,dc=com',
    id_attr: 'ipaUniqueID',
    username_attr: 'uid',
    email_attr: 'mail',
    first_name_attr: 'givenName',
    last_name_attr: 'sn',
    admin_group_dn: 'cn=matinee-admins,cn=groups,cn=accounts,dc=example,dc=com',
    group_attr: 'memberOf'
  }
}

var DEFAULTS = {
  id_attr: 'objectGUID',
  username_attr: 'sAMAccountName',
  email_attr: 'mail',
  first_name_attr: 'givenName',
  last_name_attr: 'sn',
  group_attr: 'memberOf'
}

function dbg(msg) {
  if (typeof matinee.debug === 'function') matinee.debug(msg)
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

// The admin's values with the defaults filled in for the attribute names left empty
function settings(raw) {
  var out = {}
  for (var key in raw) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) out[key] = raw[key]
  }
  for (var name in DEFAULTS) {
    if (Object.prototype.hasOwnProperty.call(DEFAULTS, name) && !text(out[name])) out[name] = DEFAULTS[name]
  }
  return out
}

function fill(template, username) {
  return template.split('{username}').join(username)
}

function attr(entry, name) {
  if (!entry || !entry.attributes) return ''
  var values = null
  for (var key in entry.attributes) {
    if (Object.prototype.hasOwnProperty.call(entry.attributes, key) && key.toLowerCase() === name.toLowerCase()) {
      values = entry.attributes[key]
      break
    }
  }
  return values && values.length ? String(values[0]) : ''
}

function attrs(entry, name) {
  if (!entry || !entry.attributes) return []
  for (var key in entry.attributes) {
    if (Object.prototype.hasOwnProperty.call(entry.attributes, key) && key.toLowerCase() === name.toLowerCase()) {
      return entry.attributes[key] || []
    }
  }
  return []
}

function sameDN(a, b) {
  return text(a).replace(/\s*,\s*/g, ',').toLowerCase() === text(b).replace(/\s*,\s*/g, ',').toLowerCase()
}

// Leaves admin unset unless an administrator group is configured, so Matinee keeps its own verdict
function identityFromEntry(entry, cfg, fallbackUsername) {
  var username = attr(entry, cfg.username_attr) || fallbackUsername
  var identity = {
    id: attr(entry, cfg.id_attr) || entry.dn,
    username: username,
    email: attr(entry, cfg.email_attr),
    first_name: attr(entry, cfg.first_name_attr),
    last_name: attr(entry, cfg.last_name_attr)
  }
  var adminGroup = text(cfg.admin_group_dn)
  if (adminGroup) {
    var groups = attrs(entry, cfg.group_attr)
    var isAdmin = false
    for (var i = 0; i < groups.length; i++) {
      if (sameDN(groups[i], adminGroup)) isAdmin = true
    }
    identity.admin = isAdmin
  }
  return identity
}

function searchAttributes(cfg) {
  return [cfg.id_attr, cfg.username_attr, cfg.email_attr, cfg.first_name_attr, cfg.last_name_attr, cfg.group_attr]
}

function connectOptions(cfg, dn, password) {
  return {
    url: text(cfg.url),
    bindDn: dn,
    password: password,
    insecure: Boolean(cfg.insecure),
    startTls: Boolean(cfg.start_tls)
  }
}

function findUser(conn, cfg, username) {
  var entries = conn.search({
    baseDn: text(cfg.user_base_dn),
    filter: fill(text(cfg.user_filter), matinee.ldap.escapeFilter(username)),
    attributes: searchAttributes(cfg),
    sizeLimit: 2
  })
  if (entries.length > 1) {
    matinee.log('user filter matched ' + entries.length + ' entries for ' + username + ', refusing the ambiguous sign-in')
    return null
  }
  return entries.length === 1 ? entries[0] : null
}

// Every login goes through a registered provider, so the plugin registers only once a sign-in can work
function configured(cfg) {
  if (!text(cfg.url) || !text(cfg.user_base_dn) || !text(cfg.user_filter)) return false
  return text(cfg.bind_dn) ? Boolean(cfg.bind_password) : Boolean(text(cfg.user_dn_template))
}

// The identity of an entry whose own DN accepts the password, or false
function signInAs(entry, cfg, username, password) {
  var conn = matinee.ldap.connect(connectOptions(cfg, entry.dn, password))
  if (!conn) {
    dbg('password refused for ' + entry.dn)
    return false
  }
  conn.close()
  return identityFromEntry(entry, cfg, username)
}

// Returns an identity to sign in, null for an unknown name, false for a refused password, and throws when the directory is unreachable
function authenticate(username, password) {
  var cfg = settings(matinee.getConfig())
  username = text(username)
  if (!username || !password) return false

  if (text(cfg.bind_dn)) {
    var service = matinee.ldap.connect(connectOptions(cfg, text(cfg.bind_dn), String(cfg.bind_password || '')))
    if (!service) throw new Error('The directory refused the service account. Check the service account DN and password.')
    var entry
    try {
      entry = findUser(service, cfg, username)
    } finally {
      service.close()
    }
    if (!entry) {
      dbg('no directory entry for ' + username)
      return null
    }
    return signInAs(entry, cfg, username, password)
  }

  var own = matinee.ldap.connect(connectOptions(cfg, fill(text(cfg.user_dn_template), matinee.ldap.escapeDN(username)), password))
  if (!own) {
    // Direct binds cannot tell an unknown name from a wrong password, so this answers false and a local account stays reachable through the switch
    dbg('bind refused for ' + username)
    return false
  }
  var found
  try {
    found = findUser(own, cfg, username)
  } finally {
    own.close()
  }
  if (!found) {
    matinee.log('bound as ' + username + ' but the user filter found no entry, check the user filter and base DN')
    return false
  }
  // The template and the filter can name two different people, so the password has to open the entry the filter found
  return signInAs(found, cfg, username, password)
}

function jsonResponse(body) {
  return { status: 200, body: JSON.stringify(body), contentType: 'application/json' }
}

function preset(key) {
  return function () {
    var values = {}
    for (var name in PRESETS[key]) {
      if (Object.prototype.hasOwnProperty.call(PRESETS[key], name)) values[name] = PRESETS[key][name]
    }
    return jsonResponse({ config: values, message: 'The example values are filled in. Replace the host, base DN and service account, then save.' })
  }
}

function testConnection() {
  var cfg = settings(matinee.getConfig())
  if (!text(cfg.url)) return jsonResponse({ message: 'Enter the directory URL first.' })
  if (!text(cfg.bind_dn)) {
    return jsonResponse({ message: 'No service account is set. Sign in as a directory user to test the user DN template.' })
  }
  var conn = matinee.ldap.connect(connectOptions(cfg, text(cfg.bind_dn), String(cfg.bind_password || '')))
  if (!conn) return jsonResponse({ message: 'The directory refused the service account credentials.' })
  try {
    var entries = conn.search({
      baseDn: text(cfg.user_base_dn),
      filter: fill(text(cfg.user_filter), '*'),
      attributes: [cfg.username_attr],
      sizeLimit: 500
    })
    var count = entries.length >= 500 ? '500 or more users' : entries.length === 1 ? '1 user' : entries.length + ' users'
    return jsonResponse({ message: 'Connected. The user filter matches ' + count + '.' })
  } finally {
    conn.close()
  }
}

var initial = settings(matinee.getConfig())
if (configured(initial)) {
  matinee.auth.registerProvider({
    name: text(initial.display_name) || matinee.manifest.name,
    authenticate: authenticate
  })
}
matinee.http.onRequest('preset-ad', preset('ad'))
matinee.http.onRequest('preset-freeipa', preset('freeipa'))
matinee.http.onRequest('test', testConnection)
matinee.log('ldap-sso v' + matinee.manifest.version + ' loaded' + (configured(initial) ? ' for ' + text(initial.url) : ', not configured yet'))

// Only Node sees this, during the repo's tests, because goja has no module object
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { authenticate: authenticate, configured: configured, identityFromEntry: identityFromEntry, settings: settings, fill: fill, sameDN: sameDN }
}
