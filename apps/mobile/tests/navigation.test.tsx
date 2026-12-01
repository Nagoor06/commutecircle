import { act } from 'react';
import { Linking, PermissionsAndroid } from 'react-native';
import { create, ReactTestRenderer } from 'react-test-renderer';
import App from '../App';
import type { Options } from '../src/api';
import { session } from '../src/session';
import { Button, Feedback, Field } from '../src/ui';

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: require('react-native').View,
  SafeAreaView: require('react-native').View,
}));
jest.mock('../src/RouteMap', () => ({ RouteMap: () => null }));
jest.mock('../src/places', () => ({ ...jest.requireActual('../src/places'), suggestions: async () => [] }));
jest.mock('expo-crypto', () => ({ randomUUID: () => require('node:crypto').randomUUID() }));
jest.mock('../src/session', () => ({
  session: { snapshot: jest.fn(), subscribe: () => () => {}, load: jest.fn() },
}));
jest.mock('../src/api', () => ({
  ...jest.requireActual('../src/api'),
  createClient: () => (path: string, options?: Options) => mockRequest(path, options),
}));

const mockRequest = jest.fn<Promise<unknown>, [string, Options?]>();
const account = { signed: true, ready: true, busy: false, message: '', accountGeneration: 1 };
let tree: ReactTestRenderer;
const byLabel = (label: string) => tree.root.findAllByType(Field).find((input) => input.props.label === label)!;
const switchTab = (tab: string) => act(async () => {
  tree.root.findAllByProps({ accessibilityRole: 'tab', accessibilityLabel: tab })
    .find((control) => typeof control.props.onPress === 'function')!.props.onPress();
});
const edit = (label: string, value: string) => act(async () => byLabel(label).props.onChangeText(value));

beforeEach(async () => {
  jest.mocked(session.snapshot).mockReturnValue(account);
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(false);
  mockRequest.mockImplementation(async (path) => {
    if (path === '/v1/me/driver-eligibility') return {
      can_offer: true, vehicles: [{ id: 'v', status: 'approved', seat_capacity: 3, make: 'Test', model: 'Car' }],
    };
    if (path.startsWith('/v1/me/conversations')) return { unread: 0, items: [] };
    if (path === '/v1/journeys' || path === '/v1/journeys/j') return {
      id: 'j', stops: [{ name: 'Library', minutes: 0 }, { name: 'Park', minutes: 10 }], tickets: [],
      departure: new Date(Date.now() + 86400000).toISOString(), owner: true,
    };
    if (path.endsWith('/quote')) return { seats_available: 3, fare_paise: 100, pickup_at: new Date().toISOString() };
    return [];
  });
  await act(async () => { tree = create(<App />); });
});
afterEach(async () => {
  await act(async () => tree.unmount());
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('booking and offer drafts survive bottom-tab changes, and an account change clears both', async () => {
  await edit('Pickup', 'Museum entrance');
  await edit('Drop-off', 'Railway station');
  await switchTab('Offer');
  await edit('Boarding stop', 'Public library');
  await edit('Sandbox fare per seat (₹)', '40');
  await switchTab('Inbox');
  await switchTab('Book');
  expect(byLabel('Pickup').props.value).toBe('Museum entrance');
  expect(byLabel('Drop-off').props.value).toBe('Railway station');
  await switchTab('Offer');
  expect(byLabel('Boarding stop').props.value).toBe('Public library');
  expect(byLabel('Sandbox fare per seat (₹)').props.value).toBe('40');

  jest.mocked(session.snapshot).mockReturnValue({ ...account, accountGeneration: 2 });
  await act(async () => tree.update(<App />));
  expect(byLabel('Boarding stop').props.value).toBe('');
  await switchTab('Book');
  expect(byLabel('Pickup').props.value).toBe('');
});

test('a publish failure while away can be retried, and a published offer leaves a fresh form', async () => {
  await switchTab('Offer');
  await edit('Boarding stop', 'Library');
  await edit('Last stop', 'Park');
  await edit('Road distance (km)', '5');
  await edit('Travel time (minutes)', '10');
  await edit('Sandbox fare per seat (₹)', '40');
  const publish = () => tree.root.findAllByType(Button).find((b) => b.props.title === 'Publish ride')!;
  let fail!: (error: Error) => void;
  mockRequest.mockImplementationOnce(() => new Promise((_,reject) => { fail = reject; }));
  await act(async () => publish().props.onPress());
  await switchTab('Inbox');
  await act(async () => fail(Error('Connection lost')));
  await switchTab('Offer');
  expect(tree.root.findAllByType(Feedback).some((node) => node.props.message === 'Connection lost')).toBe(true);
  expect(publish().props.disabled).toBe(false);
  await act(async () => publish().props.onPress());
  const writes = mockRequest.mock.calls.filter(([path]) => path === '/v1/journeys');
  expect(writes).toHaveLength(2);
  expect(writes[1][1]?.body).toEqual(writes[0][1]?.body);
  expect(mockRequest).toHaveBeenCalledWith('/v1/journeys/j', expect.anything());
  await switchTab('Offer');
  expect(byLabel('Boarding stop').props.value).toBe('');
  expect(byLabel('Sandbox fare per seat (₹)').props.value).toBe('');
});
