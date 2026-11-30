#!/usr/bin/env python3
# SPDX-License-Identifier: FSL-1.1-ALv2
"""Three-way merge of the native string sources in a conflicted git merge or rebase.

Run from the repo root while git reports a conflict on any of the files below:

    python3 scripts/native-merge-strings.py && bun run native:i18n:check

It merges each conflicted file from git's stages (1 base, 2 ours, 3 theirs) and writes the
result: dictionaries key by key (a key added on either side is kept, one deleted on one side
and unchanged on the other is dropped), the sorted key lists as sets. Two different values for
the same key stop it with the key's path; fix that one by hand. Then `git add` the files.

The catalogs themselves are generated at build time and never conflict. keys.json usually
merges by itself (merge=union in .gitattributes); this handles it too when it does not.
"""
import json
import re
import subprocess
import sys

FILES = [
    "apps/native/strings/keys.json",
    "packages/shared/src/i18n/locales/en/native.json",
    "packages/shared/src/i18n/locales/fr/native.json",
    "scripts/i18n-fr/native.json",
]


def stage(n, f):
    r = subprocess.run(["git", "show", f":{n}:{f}"], capture_output=True, text=True)
    return json.loads(r.stdout) if r.returncode == 0 else None


def merge(b, o, t, path=""):
    if isinstance(o, dict) and isinstance(t, dict):
        b = b if isinstance(b, dict) else {}
        out = {}
        for k in list(o.keys()) + [k for k in t.keys() if k not in o]:
            if k in o and k in t:
                out[k] = merge(b.get(k), o[k], t[k], f"{path}.{k}")
            elif k in o:
                if k in b and b[k] == o[k]:
                    continue  # deleted on theirs
                out[k] = o[k]
            else:
                if k in b and b[k] == t[k]:
                    continue  # deleted on ours
                out[k] = t[k]
        return out
    if isinstance(o, list) and isinstance(t, list):
        bs, os_, ts = set(b or []), set(o), set(t)
        return sorted((os_ | ts) - (bs - os_) - (bs - ts))
    if o == t:
        return o
    if b == o:
        return t
    if b == t:
        return o
    sys.exit(f"value conflict at {path}: ours={o!r} theirs={t!r}")


merged = 0
for f in FILES:
    o, t = stage(2, f), stage(3, f)
    if o is None or t is None:
        continue  # not conflicted
    out = json.dumps(merge(stage(1, f), o, t), indent=2, ensure_ascii=False)
    # keys.json keeps androidOnly on one line, as committed.
    out = re.sub(
        r'"androidOnly": \[\s*([^\]]*?)\s*\]',
        lambda m: '"androidOnly": [' + ", ".join(x.strip() for x in m.group(1).split(",")) + "]",
        out,
        flags=re.S,
    )
    with open(f, "w", encoding="utf-8") as fh:
        fh.write(out + "\n")
    print(f"merged {f}")
    merged += 1
print(f"{merged} file(s) merged" if merged else "no conflicted native string source")
