"""Copy Herdr mods into a test window's home with a reporting wrapper around each.

The smoke run needs to know which mod has the keyboard, and Herdr doesn't report that from
outside. Rather than add reporting to every mod, this copies each mod folder into the test
home and puts wrapper.js in front of its main.js. The mods in the repos are never changed.

  instrument(src, dest)   copy one mod folder; returns True when it was wrapped
"""
import re
import shutil
from pathlib import Path

HERE = Path(__file__).resolve().parent
STATES = ("InputState", "TextareaState", "EditorState")
# One import statement with a brace list, on one line or several.
IMPORT = re.compile(r'^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?[ \t]*$', re.M)
DEFAULT_CLASS = re.compile(r"^export default class\b", re.M)


def track_fields(source):
    """Route a module's text field factories through smoke-fields.js. Returns the new source."""
    found = []

    def swap(match):
        names, module = match.group(1), match.group(2)
        parts = [p.strip() for p in names.split(",") if p.strip()]
        out = []
        for part in parts:
            # `InputState` or `InputState as Field`
            imported, _, local = (s.strip() for s in part.partition(" as "))
            if imported in STATES:
                local = local or imported
                found.append((imported, local))
                out.append(f"{imported} as __smoke_{local}")
            else:
                out.append(part)
        return f'import {{ {", ".join(out)} }} from "{module}";'

    source = IMPORT.sub(swap, source)
    if not found:
        return source
    shim = ['import { tracked as __smokeTracked } from "./smoke-fields.js";']
    shim += [f'const {local} = __smokeTracked("{imported}", __smoke_{local});' for imported, local in found]
    # Imports are hoisted, so the shim can sit above them; the consts must come before first use.
    last = None
    for last in re.finditer(r'^import\b[^;]*?from\s*"[^"]+";?[ \t]*$|^import\s*"[^"]+";?[ \t]*$', source, re.M | re.S):
        pass
    cut = last.end() if last else 0
    return source[:cut] + "\n" + "\n".join(shim) + "\n" + source[cut:]


def instrument(src, dest):
    """Copy the mod at src to dest (replacing it) and wrap its view. False when it has no view to wrap."""
    src, dest = Path(src).resolve(), Path(dest)
    if dest.is_symlink() or dest.is_file():
        dest.unlink()
    elif dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(src, dest, symlinks=False, ignore=shutil.ignore_patterns("__pycache__", "node_modules", ".DS_Store", "test"))
    main = dest / "main.js"
    if not main.is_file() or not DEFAULT_CLASS.search(main.read_text()):
        return False
    original = main.read_text()
    (dest / "main.orig.js").write_text(track_fields(original))
    main.write_text((HERE / "wrapper.js").read_text().replace("__NAME__", dest.name))
    shutil.copyfile(HERE / "fields.js", dest / "smoke-fields.js")
    return True
