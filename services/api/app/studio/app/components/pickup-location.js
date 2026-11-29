import {icon} from '../ui.js';
import {deviceAreaName} from '../data/reverse-geocoder.js';
import {finitePlace} from '../data/places.js';
import {nearbyPublicStops} from '../data/public-stops.js';
import {rememberSearchArea} from '../data/search-area.js';

export const pickupLocationControl = () =>
  '<div class="pickup-location"><button type="button" class="text-btn" data-locate-pickup>'+icon('target',16)+
  ' Use current location</button><button type="button" class="text-btn" data-nearby-pickup hidden></button><small data-location-status role="status"></small></div>';

// Rider search uses a neighbourhood-sized point. Discard the precise device fix here.
let lastLookup;
function currentArea(retry) {
  if (lastLookup && (lastLookup.pending ||
      (!retry && Date.now() - lastLookup.time < 60000))) {
    return lastLookup.promise;
  }
  const lookup = {pending:true, time:Date.now()};
  lastLookup = lookup;
  lookup.promise = new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(Error('Location is unavailable on this device. Enter a pickup.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(({coords}) => {
      if (!finitePlace({lat:coords.latitude, lon:coords.longitude})) {
        reject(Error('This location is outside map coverage. Enter a pickup.'));
        return;
      }
      const lat = Number(coords.latitude.toFixed(2)), lon = Number(coords.longitude.toFixed(2));
      rememberSearchArea({lat,lon});
      resolve({lat, lon});
    }, error => {
      const message = error.code === 1 ? 'Location access is off. Allow location or enter a pickup.' :
        error.code === 3 ? 'Location timed out. Try again or enter a pickup.' :
        'Couldn’t find your location. Try again or enter a pickup.';
      reject(Error(message));
    }, {enableHighAccuracy:false, maximumAge:60000, timeout:9000});
  }).finally(() => { lookup.pending = false; });
  return lookup.promise;
}

export function bindPickupLocation(root, {signal, auto, geocoder, apply}) {
  const button = root.querySelector('[data-locate-pickup]');
  const nearby = root.querySelector('[data-nearby-pickup]');
  const status = root.querySelector('[data-location-status]');
  let version = 0, lookup;
  function cancel() {
    version++;
    lookup?.abort();
    nearby.hidden = true;
    button.disabled = false;
    status.textContent = '';
  }
  signal.addEventListener('abort', cancel, {once:true});
  async function locate(retry) {
    lookup?.abort();
    const controller = new AbortController();
    lookup = controller;
    const request = ++version;
    const current = () => !signal.aborted && request === version;
    nearby.hidden = true;
    button.disabled = true;
    status.textContent = 'Finding your pickup location…';
    try {
      const point = await currentArea(retry);
      if (!current()) return;
      status.textContent = 'Finding your pickup area name…';
      const [name, stops] = await Promise.all([
        deviceAreaName(point, {geocoder, signal:controller.signal}),
        nearbyPublicStops(point, controller.signal, {limit:1}).catch(() => [])
      ]);
      if (!current()) return;
      const nearest = stops[0];
      const label = name || (nearest ? 'Near ' + nearest.name.slice(0,75) :
        point.lat.toFixed(2) + ', ' + point.lon.toFixed(2));
      const area = nearest ? 'Approximate pickup area near ' + nearest.name :
        name ? 'Approximate pickup area' : 'Place name unavailable · approximate pickup coordinates';
      status.textContent = '';
      if (apply({...point, name:label, source:'device', area}) === false || !nearest) return;
      nearby.textContent = 'Use ' + nearest.name;
      nearby.hidden = false;
      nearby.onclick = () => { if (current()) apply(nearest); };
    } catch (error) {
      if (current()) status.textContent = error.message;
    } finally {
      if (current()) button.disabled = false;
    }
  }
  button.onclick = () => locate(true);
  if (auto) locate(false);
  return {cancel};
}
