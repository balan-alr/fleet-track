import {depot, radius, ids, colors} from './fleet.js'

const el = id => document.getElementById(id)
const buttons = [...document.querySelectorAll('[data-mode]')]
const markerById = new Map()
let googleMap, mapApi, Marker, routeLine
let mode = 'demo', socket, credentials, retry, watcher
let state = {vehicles: [], alerts: []}
let selected = 'T1', token = '', routeRevision = 0

function stopGps() {
  if (watcher !== undefined) navigator.geolocation.clearWatch(watcher)
  watcher = undefined
  el('share').textContent = 'Share GPS'
}

function resetSession() {
  clearTimeout(retry)
  if (socket) {
    socket.onclose = null
    socket.close()
    socket = undefined
  }
  stopGps()
  credentials = undefined
  routeRevision++
  routeLine?.setMap(null)
  state = {vehicles: [], alerts: []}
  token = ''
  render()
}

function changeMode(next) {
  resetSession()
  mode = next
  el('token').value = ''
  el('login').hidden = mode === 'demo'
  el('vehicle-label').hidden = mode !== 'driver'
  el('share').hidden = true
  el('dashboard').hidden = mode === 'driver'
  el('eta').textContent = 'Select a vehicle to load its route.'
  buttons.forEach(button => button.setAttribute('aria-pressed', button.dataset.mode === mode))
  el('status').textContent = mode === 'demo' ? 'Connecting…' : 'Enter an access token'
  if (mode === 'demo') connect({role: 'demo'})
}

function connect(session) {
  credentials = session
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const client = new WebSocket(scheme + '//' + location.host + '/live')
  socket = client
  client.onopen = () => client.send(JSON.stringify(session))
  client.onmessage = event => {
    if (socket !== client) return
    const packet = JSON.parse(event.data)
    if (packet.type === 'ready') {
      el('status').textContent = mode === 'demo' ? 'Live · simulated vehicles' : 'Connected'
      el('share').hidden = mode !== 'driver'
    }
    if (packet.type === 'snapshot') {
      const firstVehicle = !state.vehicles.some(v => v.id === selected)
      state = packet
      render()
      if (firstVehicle && state.vehicles.some(v => v.id === selected)) loadRoute()
    }
  }
  client.onclose = event => {
    if (socket !== client) return
    el('status').textContent = event.code === 1008 ? 'Access denied' : 'Reconnecting…'
    el('share').hidden = true
    stopGps()
    if (event.code !== 1008) retry = setTimeout(() => connect(credentials), 2000)
  }
}

buttons.forEach(button => button.onclick = () => changeMode(button.dataset.mode))
el('login').onsubmit = event => {
  event.preventDefault()
  const value = el('token').value
  resetSession()
  token = value
  el('token').value = ''
  el('share').hidden = true
  el('status').textContent = 'Connecting…'
  connect({role: mode, token, id: el('driver-id').value})
}
el('share').onclick = () => {
  if (watcher !== undefined) {
    stopGps()
    el('status').textContent = 'GPS sharing paused'
    return
  }
  if (!navigator.geolocation) {
    el('status').textContent = 'GPS requires HTTPS or localhost'
    return
  }
  el('share').textContent = 'Stop GPS'
  watcher = navigator.geolocation.watchPosition(({coords}) => {
    if (socket?.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({type: 'position', lat: coords.latitude, lng: coords.longitude}))
    el('status').textContent = 'Sending GPS for ' + credentials.id
  }, error => {
    stopGps()
    el('status').textContent = error.message
  }, {enableHighAccuracy: true, maximumAge: 3000})
}

function render() {
  const now = Date.now()
  const list = el('vehicles')
  if (!list.children.length) {
    ids.forEach((id, index) => {
      const button = document.createElement('button')
      button.className = 'vehicle'
      button.dataset.id = id
      const title = document.createElement('span')
      const dot = document.createElement('span')
      dot.className = 'dot'
      dot.style.background = colors[index]
      title.append(dot, 'Truck ' + id)
      button.append(title, document.createElement('small'))
      button.onclick = () => {
        selected = id
        render()
        loadRoute()
      }
      list.append(button)
    })
  }
  for (const button of list.children) {
    const id = button.dataset.id
    const v = state.vehicles.find(vehicle => vehicle.id === id)
    button.setAttribute('aria-pressed', String(selected === id))
    button.lastElementChild.textContent = !v ? 'Awaiting GPS' : now - v.at > 30000 ? 'GPS stale' : v.inside ? 'At depot' : 'Outside depot'
    const existing = markerById.get(id)
    if (existing) {
      existing.map = v && now - v.at <= 30000 ? googleMap : null
      if (v) existing.position = {lat: v.lat, lng: v.lng}
    } else if (googleMap && v && now - v.at <= 30000) {
      const pin = document.createElement('span')
      pin.className = 'pin'
      pin.textContent = id
      pin.style.setProperty('--pin', colors[ids.indexOf(id)])
      markerById.set(id, new Marker({map: googleMap, position: {lat: v.lat, lng: v.lng}, title: id, content: pin}))
    }
  }
  const alerts = el('alerts')
  alerts.replaceChildren()
  if (!state.alerts.length) {
    const item = document.createElement('li')
    item.textContent = 'No crossings yet'
    alerts.append(item)
  }
  state.alerts.forEach(a => {
    const item = document.createElement('li')
    const time = document.createElement('time')
    time.dateTime = new Date(a.at).toISOString()
    time.textContent = new Date(a.at).toLocaleTimeString()
    item.append(a.id + (a.entered ? ' entered the depot' : ' exited the depot'), time)
    alerts.append(item)
  })
}

function decodePolyline(encoded) {
  let index = 0, lat = 0, lng = 0
  const path = []
  function delta() {
    let result = 0, shift = 0, byte
    do {
      byte = encoded.charCodeAt(index++) - 63
      result |= (byte & 31) << shift
      shift += 5
    } while (byte >= 32 && index < encoded.length)
    return result & 1 ? ~(result >> 1) : result >> 1
  }
  while (index < encoded.length) {
    lat += delta()
    lng += delta()
    path.push({lat: lat / 1e5, lng: lng / 1e5})
  }
  return path
}

async function loadRoute() {
  const revision = ++routeRevision
  routeLine?.setMap(null)
  const v = state.vehicles.find(vehicle => vehicle.id === selected)
  if (!v || Date.now() - v.at > 30000) {
    el('eta').textContent = 'ETA awaits a recent GPS fix'
    return
  }
  if (v.inside) {
    el('eta').textContent = v.id + ' · inside depot geofence'
    return
  }
  el('eta').textContent = 'Loading Google route…'
  try {
    const params = new URLSearchParams({id: selected, feed: mode === 'demo' ? 'demo' : 'private'})
    const response = await fetch('/route?' + params, {headers: token ? {Authorization: 'Bearer ' + token} : {}})
    const route = await response.json()
    if (revision !== routeRevision) return
    if (!response.ok || !route) throw Error('Route unavailable')
    const min = Math.ceil(Number.parseFloat(route.duration) / 60)
    const km = (route.distanceMeters / 1000).toFixed(1)
    el('eta').textContent = v.id + ' · ' + min + ' min with traffic · ' + km + ' km'
    if (googleMap && route.polyline?.encodedPolyline) {
      routeLine = new mapApi.Polyline({map: googleMap, path: decodePolyline(route.polyline.encodedPolyline),
        strokeColor: '#305fdf', strokeOpacity: 0.9, strokeWeight: 5})
    }
  } catch {
    if (revision === routeRevision) el('eta').textContent = 'Google route and ETA unavailable'
  }
}

async function initMap() {
  try {
    const {key, mapId} = await (await fetch('/config')).json()
    if (!key) {
      el('map-note').textContent = 'Set MAPS_BROWSER_KEY in .env to display Google Maps.'
      return
    }
    await new Promise((resolve, reject) => {
      window.startFleetMap = resolve
      window.gm_authFailure = () => {
        el('map-note').hidden = false
        el('map-note').textContent = 'Google Maps rejected the key. Check billing and key restrictions.'
      }
      const script = document.createElement('script')
      script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
        key, callback: 'startFleetMap', loading: 'async', v: 'weekly'
      })
      script.async = true
      script.onerror = reject
      document.head.append(script)
    })
    const [maps, markers] = await Promise.all([google.maps.importLibrary('maps'), google.maps.importLibrary('marker')])
    mapApi = maps
    Marker = markers.AdvancedMarkerElement
    googleMap = new maps.Map(el('map'), {center: depot, zoom: 14, mapId, streetViewControl: false, mapTypeControl: false})
    new maps.Circle({map: googleMap, center: depot, radius, strokeColor: '#0d5548',
      strokeWeight: 2, fillColor: '#1a956c', fillOpacity: .16})
    el('recenter').onclick = () => { googleMap.setCenter(depot); googleMap.setZoom(14) }
    el('map-note').hidden = true
    render()
    if (mode !== 'driver') loadRoute()
  } catch {
    el('map-note').textContent = 'Google Maps could not load.'
  }
}

setInterval(() => { if (mode !== 'driver') render() }, 5000)
setInterval(() => { if (mode !== 'driver') loadRoute() }, 60000)
changeMode('demo')
initMap()

