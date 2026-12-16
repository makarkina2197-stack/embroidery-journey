"""Apply production wiring after the existing game and artwork optimization."""

import hashlib
import json
import re
import sys
import tarfile
from pathlib import Path

site, bridge_archive, endpoint = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
if not re.fullmatch(r"https://script\.google\.com/macros/s/[\w-]+/exec", endpoint):
    raise ValueError("An Apps Script web app URL is required")


def replace(text, old, updated):
    if text.count(old) != 1:
        raise ValueError(f"Expected one match for {old[:70]}")
    return text.replace(old, updated, 1)


def stage(name, data):
    version = hashlib.sha256(data).hexdigest()[:16]
    path = site / f"{name}-{version}.js"
    path.write_bytes(data)
    return path.name


with tarfile.open(bridge_archive) as bundle:
    bridge = bundle.extractfile("package/dist/browser.min.js").read()
    license_text = bundle.extractfile("package/LICENSE").read()
(site / "vk-bridge-LICENSE.txt").write_bytes(license_text)
bridge = bridge.split(b"\n//# sourceMappingURL=", 1)[0]
bridge += b"""
if (window.vkBridge.isEmbedded()) {
  window.vkBridge.send('VKWebAppInit').catch(function () {
    console.warn('VK Bridge initialization failed.');
  });
}
"""
bridge_script = stage("vk-bridge", bridge)
connection = "const journeyConnection = Object.freeze(" + json.dumps(
    {"endpoint": endpoint, "mode": "live"}
) + ");\n"
connection_script = stage("connection", connection.encode())
launch_script = stage("launch", Path(__file__).with_name("launch.js").read_bytes())

index = site / "index.html"
html = index.read_text(encoding="utf-8")
old_bridge = re.search(
    r'<script src="https://unpkg\.com/@vkontakte/vk-bridge/dist/browser\.min\.js"[^>]*>\s*</script>',
    html,
)
if old_bridge:
    html = replace(html, old_bridge.group(), "")
html = replace(html, "</head>", f'<script src="{bridge_script}" defer></script></head>')
html = replace(
    html,
    '<script src="connection.js"></script>',
    f'<script src="{connection_script}"></script><script src="{launch_script}"></script>',
)
render_guard = "if (!journeyOpen) { showJourneyWaiting(); return; }"
html = replace(html, "function render(){", "function render(){" + render_guard)
html = replace(html, "render();startSync();</script>", "initializeJourney();</script>")
index.write_text(html, encoding="utf-8")
(site / "connection.js").write_text(connection, encoding="utf-8")
