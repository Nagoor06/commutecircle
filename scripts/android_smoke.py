"""Exercise the signed release APK on a disposable Android emulator."""
import json
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

PACKAGE = "io.github.nagoor06.commutecircle.preview"
VERSION = json.loads(Path("apps/mobile/package.json").read_text())["version"]
ARTIFACT = Path(f"apps/mobile/artifacts/CommuteCircle-{VERSION}-preview.apk")
EVIDENCE = Path("apps/mobile/artifacts/startup")


def adb(*args, check=True):
    return subprocess.run(["adb", *args], capture_output=True, text=True,
                          timeout=60, check=check).stdout.strip()


def snapshot(name):
    logs = adb("logcat", "-d", "-s", "AndroidRuntime:E", "ReactNativeJS:E")
    (EVIDENCE / f"{name}-logcat.txt").write_text(logs)
    if f"Process: {PACKAGE}," in logs or "JavascriptException" in logs:
        raise AssertionError(f"Native application crashed.\n{logs[-3500:]}")
    adb("shell", "uiautomator", "dump", "/sdcard/cc-startup.xml", check=False)
    xml = adb("shell", "cat", "/sdcard/cc-startup.xml", check=False)
    (EVIDENCE / f"{name}.xml").write_text(xml)
    try:
        return [n for n in ET.fromstring(xml).iter("node") if n.get("package") == PACKAGE]
    except ET.ParseError:
        return []


def wait_until(name, check):
    deadline = time.monotonic() + 75
    while time.monotonic() < deadline:
        nodes = snapshot(name)
        if check(nodes):
            capture(name)
            return nodes
        time.sleep(1)
    raise AssertionError(f"{name} did not appear in the installed native app")


def capture(name):
    with (EVIDENCE / f"{name}.png").open("wb") as image:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=image, check=True, timeout=30)


def label(node):
    return (node.get("content-desc") or node.get("text") or "").strip()


def named(nodes, name):
    return next((n for n in nodes if label(n) == name), None)


def input_field(nodes, name):
    return next((n for n in nodes if n.get("class") == "android.widget.EditText"
                 and n.get("content-desc") == name), None)


def visible_in_page(nodes, node):
    profile, tab = named(nodes, "Open profile"), named(nodes, "Book")
    if node is None or profile is None or tab is None:
        return False
    _, top, _, bottom = map(int, re.findall(r"-?\d+", node.get("bounds")))
    header_bottom = int(re.findall(r"-?\d+", profile.get("bounds"))[3])
    tabs_top = int(re.findall(r"-?\d+", tab.get("bounds"))[1])
    return header_bottom <= top and top + 88 <= bottom <= tabs_top


def scroll_planner(down):
    start, end = ("1180", "490") if down else ("490", "1180")
    adb("shell", "input", "swipe", "20", start, "20", end, "300")


def tap(node):
    if node is None:
        raise AssertionError("Expected a visible tap target")
    x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds")))
    adb("shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))


def map_surface(nodes):
    return next((n for n in nodes if "Map created with MapLibre" in label(n) and n.get("clickable") == "true"), None)


def tap_stable(name):
    last = None

    def settled(nodes):
        nonlocal last
        node = named(nodes, name)
        if not visible_in_page(nodes, node):
            scroll_planner(down=True)
            last = None
            return False
        bounds = node.get("bounds") if node is not None and node.get("clickable") == "true" else None
        ready = bool(bounds and bounds == last)
        last = bounds
        return ready

    nodes = wait_until("ready-to-expand", settled)
    tap(named(nodes, name))


def enter_stop(label_text, coords):
    for _ in range(4):
        nodes = snapshot("locating-field")
        field = input_field(nodes, label_text)
        # Android may include clipped edit fields in the tree with inverted or zero-height bounds.
        if field is not None:
            _, y1, _, y2 = map(int, re.findall(r"\d+", field.get("bounds")))
        if field is not None and y2 - y1 >= 30:
            tap(field)
            adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A")
            adb("shell", "input", "text", coords)
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            return
        adb("shell", "input", "swipe", "365", "1190", "365", "560", "350")
    raise AssertionError(f"{label_text} field is unreachable")


def booking(nodes):
    return any("Book a ride" in label(n) for n in nodes) and any(
        n.get("class") == "android.widget.EditText" for n in nodes)


def launch():
    result = adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN",
                 "-c", "android.intent.category.LAUNCHER", "-n", f"{PACKAGE}/.MainActivity")
    if "Error" in result:
        raise AssertionError(result)


def main():
    if adb("shell", "getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("Run this test on a disposable emulator")
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    adb("install", "-r", str(ARTIFACT))
    adb("logcat", "-c")
    try:
        adb("shell", "wm", "size", "720x1520")
        adb("shell", "wm", "density", "320")
        adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
        adb("shell", "svc", "wifi", "disable")
        assert adb("shell", "settings", "get", "global", "airplane_mode_on") == "1"
        adb("shell", "am", "force-stop", PACKAGE)
        launch()
        nodes = wait_until("offline-cold-launch", lambda ns: booking(ns)
                           and all(visible_in_page(ns, input_field(ns, name)) for name in ("Pickup", "Drop-off"))
                           and visible_in_page(ns, named(ns, "Find rides")))
        tab_names = ("Trips", "Offer", "Book", "Circles", "Inbox")
        tabs = [named(nodes, tab) for tab in tab_names]
        assert all(tab is not None for tab in tabs)
        bounds = [list(map(int, re.findall(r"\d+", tab.get("bounds")))) for tab in tabs]
        assert len({(top, bottom) for _, top, _, bottom in bounds}) == 1
        assert all(right - left >= 88 for left, _, right, _ in bounds)
        assert all(left_tab[2] <= right_tab[0] for left_tab, right_tab in zip(bounds, bounds[1:]))
        book_left, _, book_right, _ = bounds[2]
        assert abs((book_left + book_right) - (bounds[0][0] + bounds[-1][2])) <= 2
        tap_stable("Expand route map")
        nodes = wait_until("offline-world-map", lambda ns: named(ns, "Close map") is not None
                           and map_surface(ns) is not None
                           and any("offline overview" in label(n) for n in ns))
        tap(map_surface(nodes))
        nodes = wait_until("offline-pin", lambda ns: any("Selected pin" in label(n) for n in ns))
        tap(named(nodes, "Set pickup"))
        scroll_planner(down=False)
        nodes = wait_until("pickup-from-map", lambda ns: any(n.get("class") == "android.widget.EditText"
                           and re.match(r"-?\d+\.\d+, -?\d+\.\d+", n.get("text") or "") for n in ns))
        pickup = input_field(nodes, "Pickup").get("text")
        tap(named(nodes, "Open profile"))
        nodes = wait_until("booking-profile", lambda ns: any("commuter profile" in label(n) for n in ns))
        tap(named(nodes, "Back"))
        nodes = wait_until("booking-pickup-retained", lambda ns: any(n.get("class") == "android.widget.EditText"
                           and re.match(r"-?\d+\.\d+, -?\d+\.\d+", n.get("text") or "") for n in ns))
        tap(named(nodes, "Offer"))
        nodes = wait_until("direct-offer", lambda ns: any("approved vehicle" in label(n) for n in ns))
        tap(named(nodes, "Open profile"))
        wait_until("offer-profile", lambda ns: any("commuter profile" in label(n) for n in ns))
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        nodes = wait_until("back-to-offer", lambda ns: any("approved vehicle" in label(n) for n in ns))
        tap(named(nodes, "Circles"))
        nodes = wait_until("direct-circles", lambda ns: any("join with an invitation" in label(n) for n in ns))
        tap(named(nodes, "Trips"))
        nodes = wait_until("direct-trips", lambda ns: named(ns, "Recurring rides") is not None)
        tap(named(nodes, "Recurring rides"))
        wait_until("recurring-sign-in", lambda ns: any("weekly ride schedules" in label(n) for n in ns))
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        nodes = wait_until("back-to-trips", lambda ns: any("rides and reservations" in label(n) for n in ns))
        tap(named(nodes, "Inbox"))
        wait_until("offline-inbox", lambda ns: any("private booking conversations" in label(n) for n in ns))
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_until("back-to-booking", lambda ns: booking(ns) and input_field(ns, "Pickup") is not None
                   and input_field(ns, "Pickup").get("text") == pickup)
        adb("shell", "input", "keyevent", "KEYCODE_HOME")
        launch()
        wait_until("reopened", booking)
        # Real public coordinates in Bengaluru, entered offline. The route service receives only these fixtures.
        enter_stop("Pickup", "12.9756,77.6068")
        enter_stop("Drop-off", "12.9840,77.6083")
        scroll_planner(down=True)
        scroll_planner(down=True)
        wait_until("offline-city-route", lambda ns: any("Dashed line connects stops" in label(n) for n in ns))
        adb("shell", "cmd", "connectivity", "airplane-mode", "disable")
        adb("shell", "svc", "wifi", "enable")
        nodes = wait_until("reconnected-city-map", lambda ns: named(ns, "Street map") is not None)
        if not any("Driving route" in label(n) for n in nodes):
            nodes = wait_until("city-road-result", lambda ns: any("Driving route" in label(n)
                               or "Retry driving route" in label(n) for n in ns))
        driving = any("Driving route" in label(n) for n in nodes)
        adb("shell", "am", "force-stop", PACKAGE)
        launch()
        wait_until("online-cold-launch", booking)
        print(json.dumps({"offline_launch": "passed", "map_pin": "passed", "five_tabs": "passed",
                          "profile_return": "passed", "recurring_return": "passed", "pickup_retained": True,
                          "native_inbox": "passed", "back": "passed", "reopen": "passed",
                          "online_launch": "passed", "online_street_tiles": "rendered",
                          "map_reconnected_without_tap": True, "driving_route": driving}))
    finally:
        capture("final")
        adb("shell", "wm", "size", "reset", check=False)
        adb("shell", "wm", "density", "reset", check=False)
        adb("shell", "cmd", "connectivity", "airplane-mode", "disable", check=False)
        adb("shell", "svc", "wifi", "enable", check=False)


if __name__ == "__main__":
    main()
