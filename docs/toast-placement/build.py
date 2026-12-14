# Inlines the two prototype screenshots into page.html, the file the artifact publishes.
import base64, pathlib
here = pathlib.Path(__file__).parent
html = (here / "page.src.html").read_text()
for key, name in (("__DOCK__", "dock.jpg"), ("__PILL__", "pill.jpg")):
    html = html.replace(key, "data:image/jpeg;base64," + base64.b64encode((here / name).read_bytes()).decode())
(here / "page.html").write_text(html)
print("wrote", here / "page.html", len(html))
