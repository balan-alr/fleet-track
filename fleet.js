export const depot = {lat: 12.8406, lng: 80.1534}
export const radius = 500
export const ids = ['T1', 'T2', 'T3']
export const colors = ['#e86541', '#386af2', '#128765']

export function meters(a, b) {
  const radians = degrees => degrees * Math.PI / 180
  const h = Math.sin(radians(b.lat - a.lat) / 2) ** 2
    + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat))
    * Math.sin(radians(b.lng - a.lng) / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export function createFleet() {
  const vehicles = new Map()
  const alerts = []
  return {
    snapshot: () => ({vehicles: [...vehicles.values()], alerts}),
    update(id, point, now = Date.now()) {
      const before = vehicles.get(id)
      const distance = meters(point, depot)
      const inside = before?.inside ? distance < radius + 30 : distance <= radius
      if (before && before.inside !== inside) {
        alerts.unshift({id, at: now, entered: inside})
        alerts.splice(30)
      }
      vehicles.set(id, {id, ...point, at: now, inside})
    }
  }
}

