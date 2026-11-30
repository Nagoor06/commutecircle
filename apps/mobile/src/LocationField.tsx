import { useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Pressable, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { Field, Button, s } from './ui';
import { deviceAreaName } from '../../../services/api/app/studio/app/data/reverse-geocoder';
import { km, placeSearchUrl, suggestions, Suggestion } from './places';
import type { Place, Point } from './types';

export function LocationField({
  label,
  place,
  onChange,
  onFocus,
  bias,
}: {
  label: string;
  place: Place;
  onChange: (p: Place) => void;
  onFocus?: () => void;
  bias?: Point;
}) {
  const [editing, setEditing] = useState(false);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [hint, setHint] = useState('');
  const lat = bias?.lat,
    lon = bias?.lon;
  useEffect(() => {
    const q = place.name.trim();
    if (!editing || q.length < 2) {
      setItems([]);
      setHint('');
      return;
    }
    const abort = new AbortController();
    setItems([]);
    setHint('Looking for places…');
    const timer = setTimeout(async () => {
      const near = lat == null || lon == null ? undefined : { lat, lon };
      try {
        const matches = await suggestions(q, near, abort.signal);
        if (!abort.signal.aborted) {
          setItems(matches);
          setHint(matches.length ? '' : 'No suggestions. You can search by stop name.');
        }
      } catch {
        if (!abort.signal.aborted) setHint('Place lookup unavailable. You can still enter a stop name.');
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [place.name, editing, lat, lon]);
  return (
    <View style={{ gap: 6 }}>
      <Field
        label={label}
        value={place.name}
        onFocus={onFocus}
        maxLength={80}
        placeholder="Search for a city or public place"
        onChangeText={(name) => {
          setEditing(true);
          onChange({ name });
        }}
      />
      {editing && hint ? <Text style={s.muted}>{hint}</Text> : null}
      {items.map((item) => (
        <Pressable
          accessibilityRole="button"
          key={item.name + item.lat + item.lon}
          onPress={() => {
            setEditing(false);
            onChange({ name: item.name, lat: item.lat, lon: item.lon });
          }}
          style={s.card}
        >
          <Text style={s.body}>{item.name}</Text>
          <Text style={s.muted}>
            {[item.area, bias && km(item, bias).toFixed(1) + ' km away'].filter(Boolean).join(' · ')}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
async function pickupAreaName(near: Point, signal: AbortSignal): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [address] = await Promise.race([
      Location.reverseGeocodeAsync({ latitude: near.lat, longitude: near.lon }),
      new Promise<Location.LocationGeocodedAddress[]>((done) => {
        timer = setTimeout(() => done([]), 2500);
      }),
    ]);
    const names = [address?.district?.trim(), (address?.city || address?.subregion)?.trim()].filter(Boolean);
    if (names.length) return [...new Set(names)].join(', ').slice(0, 80);
  } catch {
    // Some Android devices have no system geocoder. Use the same area lookup as the website.
  } finally {
    clearTimeout(timer);
  }
  if (signal.aborted) return '';
  return deviceAreaName(near, { geocoder: placeSearchUrl, signal });
}

export function usePickup(auto: boolean) {
  const [point, setPoint] = useState<Place>({ name: '' });
  const [area, setArea] = useState<Point>();
  const [hint, setHint] = useState('');
  const generation = useRef(0);
  const lookup = useRef<AbortController | null>(null);
  const chosen = useRef(false);
  const beginEdit = () => {
    generation.current++;
    lookup.current?.abort();
    chosen.current = true;
    setHint('');
  };
  const manual = (p: Place) => {
    beginEdit();
    setPoint(p);
  };
  async function locate(ask: boolean) {
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    const version = ++generation.current;
    const current = () => version === generation.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const permission = PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION;
      let granted = await PermissionsAndroid.check(permission);
      if (!current() || (!granted && !ask)) return;
      if (!granted)
        granted = (await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED;
      if (!current()) return;
      if (!granted) {
        setHint('Location is off. Enter a pickup, or allow location in Android settings.');
        return;
      }
      setHint('Finding your pickup…');
      const cached = await Location.getLastKnownPositionAsync({ maxAge: 60000, requiredAccuracy: 2000 });
      const fix =
        cached ??
        (await Promise.race([
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('Location timed out.')), 9000);
          }),
        ]));
      if (!current()) return;
      const near = {
        lat: Number(fix.coords.latitude.toFixed(2)),
        lon: Number(fix.coords.longitude.toFixed(2)),
      };
      if (!Number.isFinite(near.lat) || !Number.isFinite(near.lon) || Math.abs(near.lat) > 85 || Math.abs(near.lon) > 180)
        throw Error('Outside map coverage.');
      setArea(near);
      setHint('Finding your pickup area name…');
      const areaName = await pickupAreaName(near, controller.signal);
      if (!current()) return;
      chosen.current = true;
      setPoint({ name: areaName || near.lat.toFixed(2) + ', ' + near.lon.toFixed(2), ...near });
      setHint(areaName ? 'Approximate pickup area. Choose a public meeting point before travelling.'
        : 'Place name unavailable. Showing approximate coordinates.');
    } catch {
      if (current()) setHint('Could not get a location. Enter your pickup or try again.');
    } finally {
      clearTimeout(timer);
    }
  }
  useEffect(() => {
    if (auto && !chosen.current) void locate(false);
    return () => {
      generation.current++;
      lookup.current?.abort();
    };
  }, [auto]);
  return {
    point,
    beginEdit,
    manual,
    area,
    control: (
      <>
        <Button secondary title="Use current location" onPress={() => void locate(true)} />
        {hint ? <Text style={s.muted}>{hint}</Text> : null}
      </>
    ),
  };
}
