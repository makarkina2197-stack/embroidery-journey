"""Optimize a staged copy of the v40 preview without modifying its source archive."""
import io
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageOps


site = Path(sys.argv[1])
index = site / "index.html"
html = index.read_text(encoding="utf-8")


def replace(old, new):
    global html
    if html.count(old) != 1:
        raise ValueError(f"Expected a single match for {old[:80]!r}")
    html = html.replace(old, new, 1)


before = after = changed = 0
refresh_names = {}
for path in sorted((site / "assets").glob("*.webp")):
    original = path.stat().st_size
    before += original
    after += original
    if original < 65_000:
        continue
    with Image.open(path) as source:
        if source.is_animated:
            continue
        image = ImageOps.exif_transpose(source)
        # Preserve small UI art and give full-screen maps and page frames extra detail.
        has_alpha = "A" in image.getbands()
        limit = 1080 if has_alpha or path.stem == "3019d90075360f5dcd0a93cc" else 940
        image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
        quality = 79 if not has_alpha else 83
        output = io.BytesIO()
        image.save(output, "WEBP", quality=quality, method=5, exact=True, alpha_quality=100)
        data = output.getvalue()
    if len(data) >= original * 0.9:
        continue
    compressed = path.with_stem(path.stem + "-p1")
    compressed.write_bytes(data)
    refresh_names[f"assets/{path.name}"] = f"assets/{compressed.name}"
    path.unlink()
    changed += 1
    after += len(data) - original

if not changed:
    raise ValueError("No large illustrations were optimized")
pattern = re.compile("|".join(map(re.escape, refresh_names)))
html = pattern.sub(lambda match: refresh_names[match[0]], html)

scene_files = re.search(r"const SCENES=\[([^\]]+)\]", html)[1]
scene_sizes = []
for name in re.findall(r'"([^"]+)"', scene_files):
    with Image.open(site / name) as scene_image:
        scene_sizes.append(f'width="{scene_image.width}" height="{scene_image.height}"')

replace("function render(){", f"const sceneImageSizes = {json.dumps(scene_sizes)};\n" + """const warmedImages = new Set();
let warmupGeneration = 0;
function warmImages(...urls) {
 const generation = ++warmupGeneration;
 const connection = navigator.connection;
 if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType || '')) return;
 const warm = () => {
  if (generation !== warmupGeneration) return;
  for (const url of urls) {
   if (!url || warmedImages.has(url)) continue;
   warmedImages.add(url);
   const image = new Image();
   image.fetchPriority = 'low';
   image.onerror = () => warmedImages.delete(url);
   image.src = url;
  }
 };
 if (window.requestIdleCallback) requestIdleCallback(warm, {timeout: 950});
 else setTimeout(warm, 120);
}
function render(){""")
replace("if(!s.traveler){document.getElementById('view')", "if(!s.traveler){warmImages(SCENES[0]);document.getElementById('view')")
replace('<button class="primary" onclick="enroll()">Записаться в книгу</button>',
        '<button class="primary" ${registrationState?\'\':\'disabled\'} onclick="enroll()">Записаться в книгу</button>')
replace(" const captions=['Открыть дверь'", " warmImages(SCENES[scene + 1] || MAP);\n const captions=['Открыть дверь'")
replace('class="story-art" src="${SCENES[scene]}"', 'class="story-art" decoding="async" fetchpriority="high" ${sceneImageSizes[scene]} src="${SCENES[scene]}"')
replace('<div class="map"><img src="${MAP}"', '<div class="map"><img decoding="async" fetchpriority="high" src="${MAP}"')
replace('class="story-art teaser" src="${TEASER}"', 'class="story-art teaser" decoding="async" width="1280" height="720" src="${TEASER}"')
replace(" legacyRender();document.getElementById", """ if(tab==='diary'){
  document.getElementById('navigation').hidden=false;
  document.getElementById('status').hidden=false;
  ['map','tasks','diary'].forEach(t=>document.getElementById(t+'Tab').classList.toggle('active',t===tab));
 }else{
  legacyRender();
 }
 if(tab==='map') warmImages(TEASER);
 else if(tab==='tasks'&&count()<24) warmImages(ART[count()],NEW_PAGES[4]);
 else warmImages();
 document.getElementById""")
replace('class="tp-art" src="${img}"', 'class="tp-art" decoding="async" fetchpriority="high" data-src="${img}"')
start = html.index("let leaf=view.querySelector('.template-page'),box=leaf.querySelector('.tp-text');")
end = html.index("if(extra){if(pieces.length>1)", start)
replace(html[start:end], """let leaf=view.querySelector('.template-page'),box=leaf.querySelector('.tp-text');
leaf.style.backgroundImage='none';
pieces=[];const words=story.split(/(\\s+)/).filter(Boolean);
function markup(t){return t.split('\\n').map(x=>'<p>'+x+'</p>').join('')}
function fits(h){box.innerHTML=h;return box.scrollHeight<=box.clientHeight+1}
if(!img)leaf.classList.add('cont');
for(let start=0;start<words.length;){
 const chunk=end=>{
  const text=words.slice(start,end).join('');
  return markup(start?text.trimStart():text);
 };
 let low=start+1,high=words.length;
 while(low<high){
  const mid=Math.ceil((low+high)/2);
  if(fits(chunk(mid)))low=mid;
  else high=mid-1;
 }
 pieces.push(chunk(low));
 start=low;
 if(start<words.length)leaf.classList.add('cont');
}
if(!pieces.length)pieces.push('');""")
replace("leaf.querySelectorAll('.tp-photo,.tp-location').forEach(e=>e.hidden=part>0||!img);", """leaf.querySelectorAll('.tp-photo,.tp-location').forEach(e=>e.hidden=part>0||!img);
if(part===0&&img){const photo=leaf.querySelector('.tp-art');photo.src=photo.dataset.src;}""")
replace("let extra=art?", "const previewPending=finishingLocation===page&&!s.items[page]?.code;let extra=previewPending?'':art?")
replace("hideArrows(leaf,part>0||!img?6:(wide?3:4));",
        "if(previewPending)leaf.querySelectorAll('.tp-prev,.tp-next').forEach(button=>button.disabled=true);hideArrows(leaf,part>0||!img?6:(wide?3:4));")
index.write_text(html, encoding="utf-8")
sync_source = Path(__file__).with_name("sync.preview.js")
if not sync_source.exists():
    sync_source = Path(__file__).parent / "web" / "sync.js"
(site / "sync.js").write_bytes(sync_source.read_bytes())
print(f"Optimized {changed} WebP files: {before:,} -> {after:,} bytes")
