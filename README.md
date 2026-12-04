# Modern extras (optional plugin)
One plugin for the **Modern**, **Eclipz** and **Digitz** watchfaces. The watchfaces no longer call any weather or
astronomy web service themselves (only their settings pages still use web lookups, e.g. place search): everything they
need beyond the Pebble app's weather plugin comes from here.

Sources (all category `weather`):
- `atmosphere`: cloud cover (total, low/mid/high), cloud base, dew point, pressure + trend, WMO code, and hourly series
  of cloud cover and WMO code from yesterday 00:00 for 3 days (the sky drawing of Eclipz uses these). Open-Meteo.
- `air_quality`: US and European AQI. Open-Meteo.
- `space`: aurora Kp (NOAA SWPC) and the ISS orbit elements (CelesTrak GP record as JSON text). The watchfaces calculate
  passes and positions themselves.
- `aircraft`: airborne aircraft within about 150 km (callsign, latitude, longitude; JSON text, nearest first). OpenSky.

Needs the Location permission (the watchface has to hold it too). Install it from the Pebble app and keep it enabled;
without it the watchfaces show `ERR` for the values that only this plugin delivers.

Version 1.2.0: every failure is logged with its reason (visible in the plugin's log), errors carry a message, `space` asks NOAA and CelesTrak at the same time.
Version 1.1.0: cloud layers, hourly series from yesterday, `aircraft` source.

Build: `pebble build` (SDK 4.44+, pebble-tool 5.1+), sideload `build/*.pbw`.

Format notes (https://developer.repebble.com/guides/plugins/preview/):
- manifest sources use `items` (a list) and `properties` as a map `name -> [shapes]`; series are `series.numericValue`
- one `Pebble.registerSourceHandler(function (request, respond) {...})`, answering `respond.data({validUntilMs, instances})` or `respond.error(CODE)`
- property payloads are objects of shapes: `{ numericValue: { value, unit } }`, `{ longText: { text } }`
