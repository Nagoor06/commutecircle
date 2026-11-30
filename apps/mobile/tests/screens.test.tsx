import React, { act } from 'react';
import { AppState, PermissionsAndroid } from 'react-native';
import * as Location from 'expo-location';
import { Book } from '../src/screens/Book';
import { create, ReactTestRenderer } from 'react-test-renderer';
import { Mobile, AppContext } from '../src/context';
import { Client, Options } from '../src/api';
import { Button, Feedback, Field } from '../src/ui';
import { Unread } from '../src/Unread';
import { Ride } from '../src/screens/Ride';
import { Conversation } from '../src/screens/Inbox';
import { Verification } from '../src/screens/Verification';

jest.mock('../src/RouteMap', () => ({ RouteMap: () => null }));
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  reverseGeocodeAsync: jest.fn(),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => require('node:crypto').randomUUID() }));
const future = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
const ctx = {
  signed: true,
  ready: true,
  signingIn: false,
  login: jest.fn(),
  logout: jest.fn(),
  open: jest.fn(),
};
let tree: ReactTestRenderer;
const button = (title: string) => tree.root.findAllByType(Button).find((b) => b.props.title === title)!;
async function mount(
  screen: React.ReactElement,
  api: (path: string, opts?: Options) => Promise<unknown>,
) {
  const value: AppContext = { ...ctx, api: api as Client };
  await act(async () => {
    tree = create(<Mobile.Provider value={value}>{screen}</Mobile.Provider>);
  });
}
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  jest.restoreAllMocks();
  jest.clearAllMocks();
});
test('approval needs consent, retries use one ID, and a new receipt replaces the booking controls', async () => {
  const journey = {
    id: 'journey',
    stops: [
      { name: 'Library', minutes: 0 },
      { name: 'Station', minutes: 15 },
    ],
    departure: future(2),
    booking_mode: 'approval',
    booking_eligible: true,
    cancelled: false,
    owner: false,
    driver_verified: true,
    tickets: [] as object[],
  };
  const writes: Record<string, unknown>[] = [];
  const api = async (path: string, opts?: Options) => {
    if (path.endsWith('/quote')) return { pickup_at: future(2), fare_paise: 4000, seats_available: 1 };
    if (path.endsWith('/requests')) {
      writes.push(opts!.body as Record<string, unknown>);
      if (writes.length === 1) throw Error('Connection lost');
      const ticket = {
        id: 'ticket',
        board: 0,
        alight: 1,
        state: 'requested',
        expires: future(1),
        fare_paise: 4000,
        charged_paise: 0,
        refund_paise: 0,
      };
      journey.tickets = [ticket];
      return ticket;
    }
    expect(path).toBe('/v1/journeys/journey');
    return { ...journey };
  };
  await mount(<Ride id="journey" board={0} alight={1} />, api);
  expect(button('Request driver approval').props.disabled).toBe(true);
  await act(async () => button('Accept pickup time and fare').props.onPress());
  await act(async () => button('Request driver approval').props.onPress());
  expect(tree.root.findAllByType(Feedback).some((n) => n.props.message === 'Connection lost')).toBe(
    true,
  );
  await act(async () => button('Request driver approval').props.onPress());
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]).toMatchObject({ board: 0, alight: 1, consent: true, consent_version: 'cc-v2-1' });
  expect(button('Request driver approval')).toBeUndefined();
  expect(button('Open booking chat')).toBeUndefined();
});
test('chat acknowledges only incoming messages and retains a failed draft for an idempotent retry', async () => {
  const sent: unknown[] = [],
    reads: unknown[] = [];
  const path = '/v1/journeys/j/tickets/t/messages';
  await mount(<Conversation journey="j" ticket="t" />, async (url, opts) => {
    if (url === path + '/read') {
      reads.push(opts?.body);
      return {};
    }
    expect(url).toBe(path);
    if (opts?.method === 'POST') {
      sent.push(opts.body);
      if (sent.length === 1) throw Error('Offline');
      return {};
    }
    return {
      closed: false,
      role: 'passenger',
      messages: [
        { id: 'other', sender: 'driver', text: 'Meet me outside', created_at: future(-1) },
        { id: 'mine', sender: 'passenger', text: 'On my way', created_at: future(0) },
      ],
    };
  });
  expect(reads).toEqual([{ message_id: 'other' }]);
  await act(async () => tree.root.findByType(Field).props.onChangeText('At the station'));
  await act(async () => button('Send message').props.onPress());
  expect(tree.root.findByType(Field).props.value).toBe('At the station');
  await act(async () => button('Send message').props.onPress());
  expect(sent[1]).toEqual(sent[0]);
  expect(tree.root.findByType(Field).props.value).toBe('');
});

test('a guest reservation needs permission and keeps the retry tied to the selected traveller', async () => {
  const writes: { checkout_id: string; guest: { name: string; permission: boolean } }[] = [];
  const journey = {
    id: 'j', owner: false, guest_booking_available: true, booking_eligible: true, booking_mode: 'instant',
    stops: [{name:'Museum',minutes:0},{name:'Station',minutes:10}], departure: future(1), tickets: [],
  };
  await mount(<Ride id="j" board={0} alight={1} />, async (url, opts) => {
    if (url.endsWith('/quote')) return { pickup_at: future(1), fare_paise: 1000, seats_available: 2 };
    if (url.endsWith('/holds')) {
      writes.push(opts!.body as typeof writes[number]);
      throw Error('Connection lost');
    }
    return journey;
  });
  const radio = (name: string) => tree.root.findAllByProps({accessibilityRole:'radio', accessibilityLabel:name})
    .find((control) => typeof control.props.onPress === 'function')!;
  const permission = () => tree.root.findAllByProps({accessibilityLabel:'Traveller gave permission'})
    .find((control) => typeof control.props.onValueChange === 'function')!;
  await act(async () => radio('Someone else').props.onPress());
  await act(async () => tree.root.findByType(Field).props.onChangeText('Ava'));
  expect(button('Hold a seat').props.disabled).toBe(true);
  await act(async () => permission().props.onValueChange(true));
  await act(async () => button('Hold a seat').props.onPress());
  await act(async () => button('Hold a seat').props.onPress());
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0].guest).toEqual({name:'Ava',permission:true});
  await act(async () => tree.root.findByType(Field).props.onChangeText('లక్ష్మి'));
  expect(button('Hold a seat').props.disabled).toBe(true);
  await act(async () => permission().props.onValueChange(true));
  await act(async () => button('Hold a seat').props.onPress());
  expect(writes[2].checkout_id).not.toEqual(writes[0].checkout_id);
  expect(writes[2].guest.name).toBe('లక్ష్మి');
});

test('polling chat lets a slow read receipt finish and retries after a failed receipt', async () => {
  let foreground: ((state: 'active') => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _event: string, handler: typeof foreground,
  ) => {
    foreground = handler;
    return { remove: jest.fn() };
  }) as typeof AppState.addEventListener);
  const signals: AbortSignal[] = [];
  let finish: ((result: unknown) => void) | undefined;
  await mount(<Conversation journey="j" ticket="t" />, async (url, opts) => {
    if (url.endsWith('/read')) {
      signals.push(opts!.signal!);
      if (signals.length === 1) throw Error('Temporarily unavailable');
      return new Promise((resolve) => { finish = resolve; });
    }
    return {role:'passenger',closed:false,messages:[{id:'m',sender:'driver',text:'Hello',created_at:future(-1)}]};
  });
  await act(async () => foreground!('active'));
  await act(async () => foreground!('active'));
  expect(signals).toHaveLength(2);
  expect(signals[1].aborted).toBe(false);
  await act(async () => finish!({read:true}));
  await act(async () => foreground!('active'));
  expect(signals).toHaveLength(2);
});
test('a new incoming message outside chat opens its own conversation from the alert', async () => {
  let foreground: ((state: 'active') => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _event: string,
    handler: typeof foreground,
  ) => {
    foreground = handler;
    return { remove: jest.fn() };
  }) as typeof AppState.addEventListener);
  const event = { message_id: 'm', ticket_id: 't', journey_id: 'j', created_at: future(0) };
  let items: (typeof event)[] = [];
  const count = jest.fn();
  await mount(<Unread onCount={count} />, async () => ({ unread: items.length, items }));
  expect(button('Open chat')).toBeUndefined();
  items = [event];
  await act(async () => foreground!('active'));
  expect(count).toHaveBeenLastCalledWith(1);
  await act(async () => button('Open chat').props.onPress());
  expect(ctx.open).toHaveBeenCalledWith({ screen: 'chat', journey: 'j', ticket: 't' });
  expect(button('Open chat')).toBeUndefined();
});
test('driver verification requires an evidence reference and sends a review request', async () => {
  const request = jest.fn(async () => ({ status: 'pending' })),
    refresh = jest.fn();
  await mount(
    <Verification
      eligibility={{ driver_status: 'unverified', vehicles: [], can_offer: false }}
      refresh={refresh}
    />,
    request,
  );
  expect(button('Submit driver application').props.disabled).toBe(true);
  await act(async () => tree.root.findByType(Field).props.onChangeText('review-sample'));
  await act(async () => button('Submit driver application').props.onPress());
  expect(request).toHaveBeenCalledWith('/v1/me/driver-verification', {
    method: 'POST',
    body: { evidence_reference: 'review-sample' },
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});

test('denied location keeps pickup editable and only asks for approximate access on request', async () => {
  const check = jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(false);
  const ask = jest
    .spyOn(PermissionsAndroid, 'request')
    .mockResolvedValue(PermissionsAndroid.RESULTS.DENIED);
  await mount(<Book />, async () => ({}));
  const pickup = () => tree.root.findAllByType(Field).find((field) => field.props.label === 'Pickup')!;
  expect(pickup().props.value).toBe('');
  expect(check).toHaveBeenCalledWith(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION);
  expect(ask).not.toHaveBeenCalled();
  await act(async () => button('Use current location').props.onPress());
  expect(ask).toHaveBeenCalledWith(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION);
  expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
  await act(async () => pickup().props.onChangeText('Station'));
  expect(pickup().props.value).toBe('Station');
});
test('automatic pickup shows the neighbourhood and city using only rounded coordinates', async () => {
  jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(true);
  jest.mocked(Location.getLastKnownPositionAsync).mockResolvedValueOnce({
    coords: { latitude: 12.97841, longitude: 77.64013 },
  } as Location.LocationObject);
  jest.mocked(Location.reverseGeocodeAsync).mockResolvedValueOnce([
    { district: 'Indiranagar', city: 'Bengaluru', streetNumber: '15' } as Location.LocationGeocodedAddress,
  ]);
  await mount(<Book />, async () => ({}));
  expect(Location.reverseGeocodeAsync).toHaveBeenCalledWith({ latitude: 12.98, longitude: 77.64 });
  expect(tree.root.findAllByType(Field).find((f) => f.props.label === 'Pickup')!.props.value)
    .toBe('Indiranagar, Bengaluru');
});

test('missing system and online place names leave a usable approximate pickup', async () => {
  jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(true);
  jest.mocked(Location.getLastKnownPositionAsync).mockResolvedValueOnce({
    coords: { latitude: -33.8694, longitude: 151.2099 },
  } as Location.LocationObject);
  jest.mocked(Location.reverseGeocodeAsync).mockRejectedValueOnce(Error('No system geocoder'));
  const request = jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(Error('Offline'));
  await mount(<Book />, async () => ({}));
  const url = new URL(String(request.mock.calls[0][0]));
  expect(url.pathname).toContain('/reverse');
  expect([url.searchParams.get('lat'), url.searchParams.get('lon')]).toEqual(['-33.87', '151.21']);
  expect(tree.root.findAllByType(Field).find((f) => f.props.label === 'Pickup')!.props.value)
    .toBe('-33.87, 151.21');
});

test('focusing pickup before the first keystroke preserves the rider’s choice if geocoding finishes', async () => {
  jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(true);
  jest.mocked(Location.getLastKnownPositionAsync).mockResolvedValueOnce({
    coords: { latitude: 12.97, longitude: 77.59 },
  } as Location.LocationObject);
  let resolveName!: (value: Location.LocationGeocodedAddress[]) => void;
  jest.mocked(Location.reverseGeocodeAsync).mockImplementationOnce(() => new Promise((done) => { resolveName = done; }));
  await mount(<Book />, async () => ({}));
  const pickup = () => tree.root.findAllByType(Field).find((f) => f.props.label === 'Pickup')!;
  await act(async () => pickup().props.onFocus());
  await act(async () => resolveName([{ city: 'Bengaluru' } as Location.LocationGeocodedAddress]));
  expect(pickup().props.value).toBe('');
  await act(async () => pickup().props.onChangeText('Library gate'));
  expect(pickup().props.value).toBe('Library gate');
});

test('a late location fix cannot replace the pickup a rider typed', async () => {
  jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(true);
  let resolve!: (p: Location.LocationObject) => void;
  jest.mocked(Location.getLastKnownPositionAsync).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await mount(<Book />, async () => ({}));
  const pickup = () => tree.root.findAllByType(Field).find((field) => field.props.label === 'Pickup')!;
  await act(async () => pickup().props.onChangeText('My bus station'));
  await act(async () =>
    resolve({ coords: { latitude: 12.9716, longitude: 77.5946 } } as Location.LocationObject),
  );
  expect(pickup().props.value).toBe('My bus station');
});

test('repeat a private route with a fitting vehicle and retry a lost template save with the same ID', async () => {
  const { Repeat } = require('../src/screens/Recurring');
  const writes: Record<string, unknown>[] = [];
  const journey = { id: 'own', owner: true, departure: future(3), capacity: 3, vehicle_id: 'small',
    circle_id: 'circle', price_paise: 4500, stops: [{ name: 'East', minutes: 0, metres: 0 }, { name: 'West', minutes: 12, metres: 3500 }] };
  await mount(<Repeat id="own" />, async (path, options) => {
    if (path === '/v1/journeys/own') return journey;
    if (path === '/v1/me/driver-eligibility') return { driver_status: 'approved', vehicles: [
      { id: 'small', status: 'approved', seat_capacity: 2 }, { id: 'fit', status: 'approved', seat_capacity: 3 },
    ] };
    expect(path).toBe('/v1/recurring-rides');
    writes.push(options?.body as Record<string, unknown>);
    if (writes.length === 1) throw Error('Connection interrupted');
    return { id: 'saved' };
  });
  await act(async () => button('Save weekly schedule').props.onPress());
  await act(async () => button('Save weekly schedule').props.onPress());
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]).toMatchObject({ circle_id: 'circle', vehicle_id: 'fit', timezone: 'Asia/Kolkata', weekdays: [0, 1, 2, 3, 4] });
  expect(ctx.open).toHaveBeenCalledWith({ screen: 'recurring' }, 'Trips');
});

test('weekly planning uses the materialize endpoint and shows when all upcoming rides already exist', async () => {
  const { Recurring } = require('../src/screens/Recurring');
  const visited: string[] = [];
  await mount(<Recurring />, async (path, options) => {
    if (path === '/v1/recurring-rides') return [{ id: 't', active: true, stops: [{ name: 'A' }, { name: 'B' }],
      weekdays: [0, 2], starts_on: future(1).slice(0, 10), ends_on: future(30).slice(0, 10), local_time: '09:30' }];
    visited.push(path);
    expect(options?.method).toBe('POST');
    return { count: 0 };
  });
  await act(async () => button('Create next 14 days').props.onPress());
  expect(visited).toEqual(['/v1/recurring-rides/t/materialize']);
  expect(JSON.stringify(tree.toJSON())).toContain('No new departures');
});
