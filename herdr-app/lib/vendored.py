"""Find and compare local copies of the Herdr mods' shared source files."""
import re

PREFIX = b"// vendored from "
SOURCES = {"dotfiles": "herdr-app/lib", "kit": "herdr-mods/_lib"}
MODS = {"dotfiles": "herdr-app/mods", "kit": "herdr-mods"}


def copies(repos):
    """Yield (copy path, expected bytes, error) for each copy in the checkouts."""
    canonical = {
        f"{role}:{path.relative_to(root).as_posix()}".encode(): path
        for role, root in repos.items()
        for path in (root / SOURCES[role]).glob("*.js")
    }
    names = {path.name for path in canonical.values()}
    for role, root in repos.items():
        for path in sorted((root / MODS[role]).rglob("*.js")):
            if role == "kit" and path.is_relative_to(root / SOURCES[role]):
                continue
            with path.open("rb") as file:
                first = file.readline()
            if not first.startswith(PREFIX):
                if path.name in names:
                    yield path, None, "missing vendored source header"
                continue
            key = first[len(PREFIX):].rstrip(b"\r\n")
            source = canonical.get(key)
            if source is None:
                # A reference to a known role can remain when that checkout is absent.
                match = re.fullmatch(rb"(dotfiles|kit):([\w/-]+\.js)", key)
                if match and match[1].decode() not in repos and key.split(b":", 1)[1].startswith(
                        SOURCES[match[1].decode()].encode() + b"/"):
                    continue
                yield path, None, f"vendored source missing: {key.decode(errors='replace')}"
                continue
            yield path, PREFIX + key + b"\n" + source.read_bytes(), None
