// Modern extras: optional plugin supplying data the stock weather plugin does not. One plugin for the Modern, Eclipz
// and Digitz watchfaces: the watchfaces no longer call any weather or astronomy web service themselves.
// Items: atmosphere (cloud, pressure, dew point, hourly cloud series), air_quality, space (aurora Kp, ISS orbit),
// aircraft (nearby flights).
// Format follows https://developer.repebble.com/guides/plugins/preview/ : ONE source handler that is called with
// { category, item, properties }, and answers with respond.data({ validUntilMs, instances }) or respond.error(code).
// Every property is an object of payload shapes: { numericValue: { value, unit } }, { longText: { text } } ...
// A series property is { series: { start (epoch s), stepSec, numericValue: { values, unit } } }.
// Answers with an error code and (where the Pebble app passes it on) a message, and always logs the reason.
function fail(respond, code, message) {
  console.log('modern-extras: ' + code + ' - ' + message);
  try { respond.error(code, message); } catch (e) { respond.error(code); }
}
// The plugin runtime has fetch (not XMLHttpRequest, which is a PKJS/WebView API). Timers are not documented for
// plugins, so the timeout is only used when setTimeout exists.
function get(url, cb) {
  var done = false, timer = null;
  function finish(err, val) {
    if (done) return;
    done = true;
    if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
    cb(err, val);
  }
  try {
    if (typeof setTimeout === 'function') timer = setTimeout(function () { finish(new Error('timed out after 12 s')); }, 12000);
    fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) { finish(null, j); }, function (e) {
      finish(new Error((e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : 'network error')));
    });
  } catch (e) {
    finish(new Error('fetch failed: ' + (e && e.message || e)));
  }
}
function here(cb) {
  navigator.geolocation.getCurrentPosition(function (p) { cb(null, p.coords.latitude, p.coords.longitude); },
    function (e) { cb(e || new Error('location')); }, { timeout: 20000, maximumAge: 600000 });
}
function num(v, unit) {
  var n = { value: v };
  if (unit) n.unit = unit;
  return { numericValue: n };
}
function series(startSec, values, unit) {
  var n = { values: values };
  if (unit) n.unit = unit;
  return { series: { start: startSec, stepSec: 3600, numericValue: n } };
}

function atmosphere(respond) {
  here(function (err, lat, lon) {
    if (err) return fail(respond, 'PERMISSION_DENIED', 'no location: ' + (err && err.message || err));
    // past_days=1 so the hourly series reaches back to yesterday 00:00 (watchfaces draw a whole local day of sky)
    get('https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
      '&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,pressure_msl,weather_code,dew_point_2m' +
      '&hourly=cloud_cover,pressure_msl,weather_code,temperature_2m,dew_point_2m' +
      '&past_days=1&forecast_days=3&timezone=auto&timeformat=unixtime',
      function (e, j) {
        if (e || !j || !j.current || !j.hourly || !j.hourly.time) return fail(respond, 'PLUGIN_UNAVAILABLE', 'Open-Meteo forecast: ' + (e ? e.message : 'unexpected reply'));
        var times = j.hourly.time, nowSec = Date.now() / 1000, nowI = 0, i;
        for (i = 0; i < times.length; i++) if (times[i] <= nowSec) nowI = i;
        var p = j.hourly.pressure_msl || [];
        var back = Math.max(0, nowI - 3);
        var trend = (p.length > nowI && p[nowI] != null && p[back] != null) ? p[nowI] - p[back] : 0;
        var t = j.hourly.temperature_2m && j.hourly.temperature_2m[nowI], d = j.current.dew_point_2m;
        // cloud base estimate (m): ~125 m per degree of temperature/dew-point spread
        var alt = (t != null && d != null) ? Math.max(0, Math.round((t - d) * 125)) : null;
        var props = {
          cloud_cover: num(j.current.cloud_cover, '%'), pressure: num(j.current.pressure_msl, 'hPa'),
          pressure_trend: num(Math.round(trend * 10) / 10, 'hPa/3h'), wmo_code: num(j.current.weather_code),
          hourly_cloud_cover: series(times[0], j.hourly.cloud_cover, '%'),
          hourly_wmo_code: series(times[0], j.hourly.weather_code)
        };
        if (j.current.cloud_cover_low != null) props.cloud_low = num(j.current.cloud_cover_low, '%');
        if (j.current.cloud_cover_mid != null) props.cloud_mid = num(j.current.cloud_cover_mid, '%');
        if (j.current.cloud_cover_high != null) props.cloud_high = num(j.current.cloud_cover_high, '%');
        if (d != null) props.dew_point = num(d, 'C');
        if (alt != null) props.cloud_altitude = num(alt, 'm');
        respond.data({ validUntilMs: Date.now() + 15 * 60000, instances: [{ instanceId: 'here', properties: props }] });
      });
  });
}

function airQuality(respond) {
  here(function (err, lat, lon) {
    if (err) return fail(respond, 'PERMISSION_DENIED', 'no location: ' + (err && err.message || err));
    get('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + lat + '&longitude=' + lon + '&current=us_aqi,european_aqi',
      function (e, j) {
        if (e || !j || !j.current) return fail(respond, 'PLUGIN_UNAVAILABLE', 'Open-Meteo air quality: ' + (e ? e.message : 'unexpected reply'));
        var props = {};
        if (typeof j.current.us_aqi === 'number') props.aqi_us = num(j.current.us_aqi);
        if (typeof j.current.european_aqi === 'number') props.aqi_eu = num(j.current.european_aqi);
        if (!Object.keys(props).length) return fail(respond, 'PLUGIN_UNAVAILABLE', 'Open-Meteo air quality had no AQI values');
        respond.data({ validUntilMs: Date.now() + 30 * 60000, instances: [{ instanceId: 'here', properties: props }] });
      });
  });
}

function space(respond) {
  var kp = null, iss = null, pending = 2, t0 = Date.now(), failures = [];
  function done() {
    if (--pending) return;
    var props = {};
    if (kp != null && !isNaN(kp)) props.aurora_kp = num(kp);
    if (iss) props.iss_elements = { longText: { text: JSON.stringify(iss) } };
    console.log('modern-extras: space ' + (Date.now() - t0) + ' ms, kp ' + (props.aurora_kp ? 'ok' : 'missing') + ', iss ' + (props.iss_elements ? 'ok' : 'missing') + (failures.length ? ' (' + failures.join('; ') + ')' : ''));
    if (!Object.keys(props).length) return fail(respond, 'PLUGIN_UNAVAILABLE', 'NOAA and CelesTrak both failed: ' + failures.join('; '));
    respond.data({ validUntilMs: Date.now() + 60 * 60000, instances: [{ instanceId: 'here', properties: props }] });
  }
  // the two services are asked at the same time, so a slow one does not eat the other's time
  get('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', function (e, k) {
    if (e) failures.push('NOAA ' + e.message); else if (k && k.length > 1) {
      // NOAA serves either [[header...], [time, kp, ...]] rows or a list of objects { time_tag, Kp / kp_index }
      var last = k[k.length - 1];
      kp = parseFloat(Array.isArray(last) ? last[1] : (last.Kp !== undefined ? last.Kp : (last.kp_index !== undefined ? last.kp_index : last.kp)));
    }
    done();
  });
  get('https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=json', function (e, j) {
    if (e) failures.push('CelesTrak ' + e.message); else if (j && j[0]) iss = j[0]; else failures.push('CelesTrak returned no ISS record');
    done();
  });
}

// Aircraft near the user from OpenSky (anonymous). A source request carries no parameters, so the plugin answers with
// everything within about 150 km and the watchface narrows it to its own search radius. Compact rows:
// [callsign, latitude, longitude] for airborne aircraft only, nearest first.
function aircraft(respond) {
  here(function (err, lat, lon) {
    if (err) return fail(respond, 'PERMISSION_DENIED', 'no location: ' + (err && err.message || err));
    var R = 150, dLat = R / 111, dLon = R / (111 * Math.max(0.1, Math.cos(lat * Math.PI / 180)));
    get('https://opensky-network.org/api/states/all?lamin=' + (lat - dLat) + '&lomin=' + (lon - dLon) +
      '&lamax=' + (lat + dLat) + '&lomax=' + (lon + dLon), function (e, j) {
        if (e || !j) return fail(respond, 'PLUGIN_UNAVAILABLE', 'OpenSky: ' + (e ? e.message : 'no data'));
        var rows = [], st = Array.isArray(j.states) ? j.states : [];
        for (var i = 0; i < st.length; i++) {
          var s = st[i];
          if (!s || s[8] || typeof s[5] !== 'number' || typeof s[6] !== 'number') continue;
          var dy = (s[6] - lat) * 111, dx = (s[5] - lon) * 111 * Math.cos(lat * Math.PI / 180);
          rows.push([dx * dx + dy * dy, (typeof s[1] === 'string' ? s[1].trim() : ''), s[6], s[5]]);
        }
        rows.sort(function (a, b) { return a[0] - b[0]; });
        rows = rows.slice(0, 40).map(function (r) { return [r[1], r[2], r[3]]; });
        respond.data({ validUntilMs: Date.now() + 60000, instances: [{ instanceId: 'here', properties: { aircraft: { longText: { text: JSON.stringify(rows) } }, count: num(rows.length) } }] });
      });
  });
}

Pebble.registerSourceHandler(function (request, respond) {
  try { console.log('modern-extras: request ' + JSON.stringify(request)); } catch (e) { }
  if (!request || request.category !== 'weather') return fail(respond, 'INVALID_REQUEST', 'unsupported category ' + (request && request.category));
  try {
    if (request.item === 'atmosphere') return atmosphere(respond);
    if (request.item === 'air_quality') return airQuality(respond);
    if (request.item === 'space') return space(respond);
    if (request.item === 'aircraft') return aircraft(respond);
  } catch (e) { return fail(respond, 'UNKNOWN', 'plugin crashed: ' + (e && e.message || e)); }
  fail(respond, 'INVALID_REQUEST', 'unknown item ' + request.item);
});
