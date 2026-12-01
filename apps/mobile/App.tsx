import { Activity, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  BackHandler,
  Image,
  Keyboard,
  Linking,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { createClient } from './src/api';
import { Mobile } from './src/context';
import { session } from './src/session';
import { Recurring, Repeat } from './src/screens/Recurring';
import { Route, Tab } from './src/types';
import { Button, color, Feedback, s } from './src/ui';
import { Unread } from './src/Unread';
import { Book } from './src/screens/Book';
import { Ride, Trips } from './src/screens/Ride';
import { Account, SignIn } from './src/screens/Account';
import { CircleDetail, Circles } from './src/screens/Circles';
import { Conversation, Inbox } from './src/screens/Inbox';
import { Offer } from './src/screens/Offer';
import { Safety } from './src/screens/Safety';

const tabs = ['Trips', 'Offer', 'Book', 'Circles', 'Inbox'] as const;
const tabIcons = {
  Book: require('./assets/tabs/compass.png'),
  Offer: require('./assets/tabs/car.png'),
  Trips: require('./assets/tabs/ticket.png'),
  Circles: require('./assets/tabs/users.png'),
  Inbox: require('./assets/tabs/message.png'),
};
const reasons = {
  Recurring: 'Sign in to manage weekly ride schedules.',
  Offer: 'Sign in to offer a ride with your approved vehicle.',
  Trips: 'Sign in to see your rides and reservations.',
  Circles: 'Sign in to create a circle or join with an invitation.',
  Inbox: 'Sign in to open private booking conversations.',
  Profile: 'Sign in to manage your commuter profile.',
};
const publicClient = createClient(session.token, session.reject);
function Screen({ route, signed }: { route: Route; signed: boolean }) {
  if ('screen' in route) {
    if (route.screen === 'ride') return <Ride {...route} />;
    if (route.screen === 'profile') return signed ? <Account /> : <SignIn title="Profile" reason={reasons.Profile} />;
    if (route.screen === 'recurring') return signed ? <Recurring /> : <SignIn title="Recurring rides" reason={reasons.Recurring} />;
    if (!signed) return <SignIn title="Sign in" reason="Sign in to return to this booking." />;
    if (route.screen === 'repeat') return <Repeat id={route.id} />;
    if (route.screen === 'chat') return <Conversation {...route} />;
    if (route.screen === 'circle') return <CircleDetail {...route} />;
    return <Safety {...route} />;
  }
  if (route.tab === 'Book') return <Book />;
  if (!signed)
    return <SignIn city={route.tab} title={route.tab === 'Trips' ? 'My trips' : route.tab} reason={reasons[route.tab]} />;
  switch (route.tab) {
    case 'Offer':
      return <Offer />;
    case 'Trips':
      return <Trips />;
    case 'Inbox':
      return <Inbox />;
    case 'Circles':
      return <Circles />;
  }
}

function RoutePage({ route, signed, visible }: { route: Route; signed: boolean; visible: boolean }) {
  const [visited, setVisited] = useState(visible);
  useEffect(() => { if (visible) setVisited(true); }, [visible]);
  if (!visible && !visited) return null;
  return (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={styles.page}>
        <Screen route={route} signed={signed} />
      </ScrollView>
    </Activity>
  );
}

function Shell() {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [stack, setStack] = useState<Route[]>([{ tab: 'Book' }]),
    [count, setCount] = useState(0),
    [error, setError] = useState('');
  const previous = useRef(state.signed);
  const route = stack[stack.length - 1];
  const open = useCallback(
    (next: Route, fromTab?: Tab) => {
      if (session.snapshot().accountGeneration !== state.accountGeneration) return;
      Keyboard.dismiss();
      setStack((current) => {
        if (current[current.length - 1] !== route) return current;
        if (fromTab) return [{ tab: fromTab }, next];
        if ('tab' in next) return [next];
        if (next.screen === 'profile' && 'screen' in route && route.screen === 'profile') return current;
        return [...current, next];
      });
    },
    [state.accountGeneration, route],
  );
  const back = useCallback(() => {
    if (stack.length > 1) {
      setStack((prev) => prev.slice(0, -1));
      return true;
    }
    if (!('tab' in stack[0]) || stack[0].tab !== 'Book') {
      setStack([{ tab: 'Book' }]);
      return true;
    }
    return false;
  }, [stack]);
  useEffect(() => {
    const h = BackHandler.addEventListener('hardwareBackPress', back);
    return () => h.remove();
  }, [back]);
  useEffect(() => {
    void session.load();
    const listen = Linking.addEventListener('url', (e) => {
      void session.accept(e.url);
    });
    void Linking.getInitialURL()
      .then((url) => {
        if (url) void session.accept(url);
      })
      .catch(() => {});
    return () => listen.remove();
  }, []);
  useEffect(() => {
    if (previous.current && !state.signed) {
      setStack([{ tab: 'Book' }]);
      setCount(0);
    }
    previous.current = state.signed;
  }, [state.signed]);
  const logout = () => {
    void session.signOut().then(
      () => setError(''),
      () => setError('Could not clear the saved sign-in on this device.'),
    );
  };
  const tab = 'tab' in stack[0] ? stack[0].tab : 'Book';
  const profileOpen = 'screen' in route && route.screen === 'profile';
  return (
    <Mobile.Provider
      value={{
        api: publicClient,
        signed: state.signed,
        ready: state.ready,
        signingIn: state.busy,
        login: () => void session.signIn(),
        logout,
        open,
      }}
    >
      <SafeAreaView style={styles.shell}>
        <StatusBar barStyle="light-content" />
        <View style={styles.header}>
          {stack.length > 1 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back"
              onPress={back}
              style={styles.back}
            >
              <Text style={styles.brand}>‹</Text>
            </Pressable>
          )}
          <Text style={[styles.brand, { flex: 1 }]} numberOfLines={1} adjustsFontSizeToFit>CommuteCircle</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Open profile"
            accessibilityState={{ disabled: profileOpen }} disabled={profileOpen}
            onPress={() => open({ screen: 'profile' })} style={styles.profileButton}>
            <Image accessible={false} source={require('./assets/tabs/user.png')} style={styles.profileIcon} />
            <Text style={styles.profileLabel}>Profile</Text>
          </Pressable>
        </View>
        {!!(state.message || error) && (
          <View style={s.card}>
            <Feedback message={error || state.message} />
            {error && <Button secondary title="Retry clearing sign-in" onPress={logout} />}
          </View>
        )}
        {state.signed && (
          <Unread
            key={state.accountGeneration}
            chat={'screen' in route && route.screen === 'chat' ? route.ticket : undefined}
            onCount={setCount}
          />
        )}
        {tabs.filter((name) => name === tab || name === 'Book' || name === 'Offer').map((name) => (
          <RoutePage key={state.accountGeneration + ':' + name} route={{ tab: name }} signed={state.signed}
            visible={'tab' in route && route.tab === name} />
        ))}
        {stack.slice(1).map((entry, index) => (
          <RoutePage key={state.accountGeneration + ':' + index + ':' + JSON.stringify(entry)}
            route={entry} signed={state.signed} visible={entry === route} />
        ))}
        <View accessibilityRole="tablist" style={styles.tabs}>
          {tabs.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="tab"
              accessibilityState={{ selected: name === tab }}
              accessibilityLabel={name === 'Inbox' && count ? 'Inbox, ' + count + ' unread' : name}
              onPress={() => open({ tab: name })}
              style={({ pressed }) => [
                styles.tab,
                name === tab && styles.selected,
                pressed && { opacity: 0.65 },
              ]}
            >
              <Image
                accessible={false}
                source={tabIcons[name]}
                style={{ width: 22, height: 22, tintColor: name === tab ? color.blue : color.muted }}
              />
              {name === 'Inbox' && count > 0 && (
                <Text accessible={false} style={styles.badge}>{count > 99 ? '99+' : count}</Text>
              )}
              <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.tabText, name === tab && { color: color.blue }]}>
                {name}
              </Text>
            </Pressable>
          ))}
        </View>
      </SafeAreaView>
    </Mobile.Provider>
  );
}
export default function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <Shell />
    </SafeAreaProvider>
  );
}
const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: color.navy },
  header: {
    backgroundColor: color.navy,
    minHeight: 52,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  brand: { color: '#FFF', fontWeight: '800', fontSize: 23, letterSpacing: -0.7 },
  profileButton: { minHeight: 44, minWidth: 66, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8 },
  profileLabel: { color: color.white, fontWeight: '700', fontSize: 15 },
  profileIcon: { width: 20, height: 20, tintColor: color.white },
  back: { minWidth: 44, minHeight: 44, justifyContent: 'center' },
  scroll: { backgroundColor: color.cloud, flex: 1 },
  page: {
    paddingHorizontal: 18,
    paddingVertical: 22,
    maxWidth: 740,
    width: '100%',
    alignSelf: 'center',
  },
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#FFF',
    borderTopWidth: 1,
    borderColor: color.line,
    justifyContent: 'center',
    padding: 3,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    minWidth: 44,
    paddingHorizontal: 3,
    borderRadius: 10,
  },
  badge: { position: 'absolute', top: 0, left: '50%', marginLeft: 3, minWidth: 16,
    borderRadius: 9, paddingHorizontal: 3, textAlign: 'center', color: color.white,
    backgroundColor: color.blue, fontSize: 10, fontWeight: '800' },
  selected: { backgroundColor: '#E6EDFF' },
  tabText: { fontWeight: '700', fontSize: 13, color: color.muted },
});
