# Fleet Track

Fleet Track is a Node.js dashboard for real-time delivery fleet tracking around a sample depot at VIT Chennai. It uses Google Maps to plot trucks and the depot geofence, Google Routes to calculate traffic-aware travel time to the depot, and WebSockets to stream GPS updates and geofence events.

## Run locally

1. Install Node.js 22 or newer.
2. Create a Google Cloud project with billing enabled. Enable **Maps JavaScript API** and **Routes API**.
3. Create two Google API keys. Restrict the browser key to Maps JavaScript API and the website referrers you will use, such as `http://localhost:3000/*` and `https://fleet.example.com/*`. Restrict the server key to Routes API and, when your host supplies stable outbound IPs, those IP addresses. Keep the server key private.
4. Copy .env.example to .env. Provide both keys. For production, create a JavaScript map ID and set MAP_ID to it. DEMO_MAP_ID is included for local testing.
5. Run `npm install`, then `npm start`. Open http://localhost:3000.

The public demo streams three synthetic trucks. The truck paths are simulated GPS positions and can cross off-road areas. The selected truck's highlighted route, distance, and traffic ETA come from Google when routing succeeds. Without keys, the fleet list and geofence activity still work and the map shows a configuration notice.

## Try private tracking

Set DISPATCH_TOKEN and at least one of DRIVER_T1_TOKEN, DRIVER_T2_TOKEN, and DRIVER_T3_TOKEN before restarting. Generate each value independently with:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Open the dispatcher view with the dispatcher token. In a second browser window or on a phone, open Driver, select the assigned truck ID, and connect with that truck's token. Choose **Share GPS** and grant location access. Open another driver session with a different truck ID to see both concurrently. GPS requires HTTPS on remote devices. Browsers may pause GPS collection when a device locks or the tab goes into the background.

The private feed uses the same sample depot. Change the coordinates and radius in fleet.js before using it for your fleet, and update the depot name in index.html. An exit is recorded 30 meters beyond the 500-meter entry boundary to reduce repeat alerts from GPS jitter. Initial GPS readings establish membership and later crossings create alerts. A GPS fix older than 30 seconds is marked stale. This project records the latest fixes and last 30 alerts in memory. They reset when the process restarts.

## Deploy publicly

Use a Node or Docker host that supports long-lived WebSockets. Deploy one instance since GPS and alerts live in memory, and configure the host's WebSocket proxy to forward upgrades to /live. Set:

- HOST to 0.0.0.0, with PORT supplied by your host (default 3000).
- PUBLIC_ORIGIN to the exact public HTTPS origin, without a trailing slash.
- MAPS_BROWSER_KEY, MAP_ID and ROUTES_SERVER_KEY as in local setup. Use the host's environment secret settings for server and access tokens.
- Private tokens only when using real GPS. Share each token with its intended user through a private channel.

Open the public HTTPS URL and verify the map and ETA in demo mode. Test the dispatcher and at least two driver sessions from separate browser windows. The public demo sees synthetic data only. Private clients present their tokens through an HTTPS request header or the initial encrypted WebSocket message. The app uses shared access tokens with no account management or retention controls. Rotate tokens in the host settings if access changes.

Google API calls may be billed. Configure API quotas and billing alerts in Google Cloud before making the site public. The server caches each truck's route for 60 seconds per feed and fetches it only when a viewer requests it. The public browser map creates a billable map load under Google's applicable pricing.

Google documentation:

- [Load the Maps JavaScript API](https://developers.google.com/maps/documentation/javascript/load-maps-js-api)
- [Routes API computeRoutes](https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes)

