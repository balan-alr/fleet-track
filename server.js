import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {timingSafeEqual} from 'node:crypto'
import {WebSocketServer, WebSocket} from 'ws'
import {createFleet, depot, ids} from './fleet.js'

const {MAPS_BROWSER_KEY = '', ROUTES_SERVER_KEY, MAP_ID = 'DEMO_MAP_ID',
  PUBLIC_ORIGIN, DISPATCH_TOKEN = ''} = process.env
const driverTokens = new Map(ids.map(id => [id, process.env['DRIVER_' + id + '_TOKEN'] || '']))
const secrets = [DISPATCH_TOKEN, ...driverTokens.values()].filter(Boolean)
if (secrets.some(secret => secret.length < 32) || new Set(secrets).size !== secrets.length) {
  throw Error('Private access tokens must be distinct and at least 32 characters.')
}
const matches = (value, secret) => typeof value === 'string' && !!secret
  && Buffer.byteLength(value) === Buffer.byteLength(secret)
  && timingSafeEqual(Buffer.from(value), Buffer.from(secret))

const fleets = {demo: createFleet(), private: createFleet()}
const cache = new Map()
function route(feed, id) {
  const vehicle = fleets[feed].snapshot().vehicles.find(v => v.id === id)
  if (!vehicle || Date.now() - vehicle.at > 30000 || !ROUTES_SERVER_KEY) return null
  const key = feed + ':' + id
  const cached = cache.get(key)
  if (cached && Date.now() < cached.expires) return cached.result
  const waypoint = ({lat, lng}) => ({location: {latLng: {latitude: lat, longitude: lng}}})
  const result = fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Goog-Api-Key': ROUTES_SERVER_KEY,
      'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline'},
    body: JSON.stringify({origin: waypoint(vehicle), destination: waypoint(depot),
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE'}),
    signal: AbortSignal.timeout(6500)
  }).then(async response => {
    if (!response.ok) throw Error('Google Routes returned ' + response.status)
    const {routes} = await response.json()
    return routes?.[0] ? {...routes[0], at: Date.now()} : null
  }).catch(error => {
    console.warn(error.message)
    return null
  })
  cache.set(key, {expires: Date.now() + 60000, result})
  return result
}

const assets = new Map([
  ['/', ['text/html', readFileSync(new URL('./index.html', import.meta.url))]],
  ['/app.js', ['text/javascript', readFileSync(new URL('./app.js', import.meta.url))]],
  ['/style.css', ['text/css', readFileSync(new URL('./style.css', import.meta.url))]],
  ['/fleet.js', ['text/javascript', readFileSync(new URL('./fleet.js', import.meta.url))]]
])
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('X-Frame-Options', 'DENY')
  const url = new URL(req.url, 'http://localhost')
  function json(status, body) {
    res.writeHead(status, {'Content-Type': 'application/json'})
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'GET') return json(405, {error: 'GET required'})
  if (url.pathname === '/config') return json(200, {key: MAPS_BROWSER_KEY, mapId: MAP_ID})
  if (url.pathname === '/route') {
    const id = url.searchParams.get('id')
    const feed = url.searchParams.get('feed')
    if (!ids.includes(id) || !['demo', 'private'].includes(feed)) return json(400, {error: 'Invalid route'})
    if (feed === 'private' && (!DISPATCH_TOKEN || !matches(req.headers.authorization, 'Bearer ' + DISPATCH_TOKEN))) {
      return json(401, {error: 'Invalid dispatcher token'})
    }
    return json(200, await route(feed, id))
  }
  const asset = assets.get(url.pathname)
  if (!asset) return json(404, {error: 'Not found'})
  res.writeHead(200, {'Content-Type': asset[0] + '; charset=utf-8'})
  res.end(asset[1])
})

const sockets = new WebSocketServer({noServer: true, maxPayload: 1024})
server.on('upgrade', (req, socket, head) => {
  const origin = PUBLIC_ORIGIN || 'http://' + req.headers.host
  if (req.url !== '/live' || req.headers.origin !== origin || sockets.clients.size >= 200) {
    socket.destroy()
    return
  }
  sockets.handleUpgrade(req, socket, head, client => sockets.emit('connection', client))
})

function broadcast(feed) {
  const packet = JSON.stringify({type: 'snapshot', ...fleets[feed].snapshot()})
  for (const client of sockets.clients) {
    if (client.feed === feed && client.readyState === WebSocket.OPEN && client.bufferedAmount < 65536) {
      client.send(packet)
    }
  }
}
sockets.on('connection', client => {
  let authorized = false
  let driver
  let lastUpdate = 0
  const deadline = setTimeout(() => client.close(1008, 'Session required'), 5000)
  client.on('error', () => client.terminate())
  client.on('close', () => clearTimeout(deadline))
  client.on('message', raw => {
    let msg
    try { msg = JSON.parse(raw.toString()) } catch { return client.close(1007, 'Invalid message') }
    if (!msg || typeof msg !== 'object') return client.close(1007, 'Invalid message')
    if (!authorized) {
      if (msg.role === 'demo') client.feed = 'demo'
      else if (msg.role === 'dispatch' && matches(msg.token, DISPATCH_TOKEN)) client.feed = 'private'
      else if (msg.role === 'driver' && matches(msg.token, driverTokens.get(msg.id))) driver = msg.id
      else return client.close(1008, 'Invalid access token')
      authorized = true
      clearTimeout(deadline)
      client.send(JSON.stringify({type: 'ready'}))
      if (client.feed) client.send(JSON.stringify({type: 'snapshot', ...fleets[client.feed].snapshot()}))
      return
    }
    if (!driver || msg.type !== 'position' || Date.now() - lastUpdate < 1000) return
    if (!Number.isFinite(msg.lat) || Math.abs(msg.lat) > 90 ||
        !Number.isFinite(msg.lng) || Math.abs(msg.lng) > 180) return
    lastUpdate = Date.now()
    fleets.private.update(driver, {lat: msg.lat, lng: msg.lng}, lastUpdate)
    broadcast('private')
  })
})
const heartbeat = setInterval(() => {
  for (const client of sockets.clients) {
    if (client.alive === false) client.terminate()
    else {
      client.alive = false
      client.ping()
    }
  }
}, 30000)
sockets.on('connection', client => client.on('pong', () => { client.alive = true }))
sockets.on('close', () => clearInterval(heartbeat))

function simulate() {
  const tick = Date.now() / 1000
  ids.forEach((id, index) => {
    const phase = tick / 14 + index * 2
    fleets.demo.update(id, {
      lat: depot.lat + Math.sin(phase) * .009,
      lng: depot.lng + Math.cos(phase * .9 + index) * .006
    })
  })
  broadcast('demo')
}
simulate()
setInterval(simulate, 1200)
const port = Number(process.env.PORT || 3000)
server.listen(port, process.env.HOST || '127.0.0.1', () => console.log('Fleet Track listening on port ' + port))

