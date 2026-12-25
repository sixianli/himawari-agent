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

export const COMPUTER_CHECK_SCRIPTS_SCRIPT = `
import ast, base64, json, os, subprocess, sys, tempfile

SUFFIXES = {".py": "python", ".sh": "shell", ".bash": "shell", ".js": "node", ".mjs": "node", ".cjs": "node"}

def language(path, data):
    known = SUFFIXES.get(os.path.splitext(path)[1].lower())
    if known or not data.startswith(b"#!"):
        return known
    line = data.split(b"\\n", 1)[0].decode("utf-8", "replace")
    if "python" in line:
        return "python"
    if "node" in line:
        return "node"
    return "shell" if line.rstrip().endswith("sh") else None

def problem(path, data):
    kind = language(path, data)
    if kind == "python":
        try:
            ast.parse(data, path)
        except (SyntaxError, ValueError) as error:
            return "%s: %s" % (getattr(error, "lineno", "?"), getattr(error, "msg", error))
        return None
    if kind is None:
        return None
    suffix = os.path.splitext(path)[1] or (".js" if kind == "node" else ".sh")
    with tempfile.TemporaryDirectory() as directory:
        copy = os.path.join(directory, "script" + suffix)
        with open(copy, "wb") as handle:
            handle.write(data)
        command = ["node", "--check", copy] if kind == "node" else ["bash", "-n", copy]
        checked = subprocess.run(command, capture_output=True, text=True, errors="replace", timeout=20)
        if checked.returncode == 0:
            return None
        said = [line for line in checked.stderr.replace(copy, path).splitlines() if line.strip()]
        return " ".join(said[:4]) or "exit %d" % checked.returncode

found = []
for entry in json.load(sys.stdin)["files"]:
    said = problem(entry["path"], base64.b64decode(entry["base64"], validate=True))
    if said:
        found.append({"path": entry["path"], "problem": said[:400]})
print(json.dumps(found))
`;
