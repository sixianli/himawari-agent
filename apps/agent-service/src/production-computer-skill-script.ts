export const COMPUTER_SKILLS_DIRECTORY = "/tmp/himawari-skills";

export const COMPUTER_PLACE_SKILL_SCRIPT = `
import base64, json, os, shutil, sys, tempfile

target = sys.argv[1]
root = os.path.dirname(target)
os.makedirs(root, exist_ok=True)

def unlock(directory):
    for current, _, _ in os.walk(directory):
        os.chmod(current, 0o755)

staging = tempfile.mkdtemp(prefix=".placing-", dir=root)
for entry in json.load(sys.stdin)["files"]:
    parts = entry["path"].split("/")
    if any(part in ("", ".", "..") for part in parts):
        sys.exit("SKILL_PATH_INVALID")
    destination = os.path.join(staging, *parts)
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    data = base64.b64decode(entry["base64"], validate=True)
    with open(destination, "wb") as handle:
        handle.write(data)
    os.chmod(destination, 0o555 if data.startswith(b"#!") else 0o444)
if os.path.isdir(target) and not os.path.islink(target):
    unlock(target)
    shutil.rmtree(target)
elif os.path.lexists(target):
    os.remove(target)
os.rename(staging, target)
for current, _, _ in os.walk(target, topdown=False):
    os.chmod(current, 0o555)
`;
