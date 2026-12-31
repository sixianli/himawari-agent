export const COMPUTER_TRASH_SCRIPT = String.raw`import hashlib, json, os, shutil, sys

action, workspace, trash = sys.argv[1:4]
request = json.load(sys.stdin)
generated = set(request["generated"])

def digest(path):
    found = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            found.update(chunk)
    return found.hexdigest()

def inside(relative):
    target = os.path.normpath(os.path.join(workspace, relative))
    if target == workspace or not target.startswith(workspace + os.sep):
        raise SystemExit("path leaves the workspace")
    return target

def unchanged(path, wanted):
    if os.path.islink(path) or not os.path.isfile(path):
        return False
    if wanted["sizeBytes"] is not None and os.path.getsize(path) != wanted["sizeBytes"]:
        return False
    return wanted["sha256"] is None or digest(path) == wanted["sha256"]

def beside(path):
    folder, name = os.path.split(path)
    stem, extension = os.path.splitext(name)
    number = 2
    while os.path.lexists(os.path.join(folder, f"{stem} ({number}){extension}")):
        number += 1
    return os.path.join(folder, f"{stem} ({number}){extension}")

def is_folder(path):
    return os.path.isdir(path) and not os.path.islink(path)

def merge(source, target):
    if not os.path.lexists(target):
        os.makedirs(os.path.dirname(target), exist_ok=True)
        os.rename(source, target)
    elif is_folder(source) and is_folder(target) and os.path.basename(source) not in generated:
        for name in os.listdir(source):
            merge(os.path.join(source, name), os.path.join(target, name))
        os.rmdir(source)
    elif os.path.isfile(source) and os.path.isfile(target) and digest(source) == digest(target):
        os.unlink(source)
    else:
        os.rename(source, beside(target))

def only_generated(folder):
    for name in os.listdir(folder):
        entry = os.path.join(folder, name)
        if is_folder(entry) and (name in generated or only_generated(entry)):
            continue
        return False
    return True

def hold():
    folders = set()
    changed = []
    for wanted in request["files"]:
        source = inside(wanted["path"])
        folders.add(os.path.dirname(source))
        if not os.path.lexists(source):
            continue
        if not unchanged(source, wanted):
            changed.append(wanted["path"])
            continue
        merge(source, os.path.join(trash, os.path.relpath(source, workspace)))
    for folder in sorted(folders, key=len, reverse=True):
        while folder != workspace and os.path.isdir(folder) and only_generated(folder):
            merge(folder, os.path.join(trash, os.path.relpath(folder, workspace)))
            folder = os.path.dirname(folder)
    return changed

if action == "hold":
    changed = hold()
elif action == "put-back":
    changed = []
    if os.path.isdir(trash):
        for name in os.listdir(trash):
            merge(os.path.join(trash, name), os.path.join(workspace, name))
        shutil.rmtree(trash)
elif action == "purge":
    changed = []
    if os.path.isdir(trash):
        shutil.rmtree(trash)
else:
    raise SystemExit("unknown action")
print(json.dumps({"changed": changed}))
`;
