export const LOCKED_FILE_SCRIPT = String.raw`import json, os, shutil, subprocess, sys, tempfile, zipfile

root, wanted, opened = sys.argv[1:4]
passwords = json.load(sys.stdin)["passwords"]
OLD_OFFICE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

def finish(state, **more):
    print(json.dumps({"state": state, **more}))
    sys.exit(0)

def pdf(path):
    from pypdf import PdfReader, PdfWriter
    reader = PdfReader(path)
    if not reader.is_encrypted or reader.decrypt(""):
        finish("open")
    if not passwords:
        finish("locked")
    for index, password in enumerate(passwords):
        if reader.decrypt(password):
            PdfWriter(clone_from=reader).write(opened)
            return index
    finish("wrong_password")

def office(path):
    import msoffcrypto
    from msoffcrypto.exceptions import DecryptionError, InvalidKeyError
    with open(path, "rb") as handle:
        document = msoffcrypto.OfficeFile(handle)
        if not document.is_encrypted():
            finish("open")
        if not passwords:
            finish("locked")
        for index, password in enumerate(passwords):
            try:
                document.load_key(password=password)
                with open(opened, "wb") as output:
                    document.decrypt(output)
                return index
            except (InvalidKeyError, DecryptionError):
                continue
        finish("wrong_password")

def seven(*arguments):
    return subprocess.run(["7z", *arguments], stdin=subprocess.DEVNULL, capture_output=True, timeout=540)

def archive(path):
    for index, password in enumerate(passwords or [""]):
        tested = seven("t", "-p" + password, "--", path)
        if tested.returncode == 0:
            break
        said = (tested.stdout + tested.stderr).decode("utf-8", "replace").lower()
        if "wrong password" not in said and "encrypted" not in said:
            finish("unsupported")
    else:
        finish("wrong_password" if passwords else "locked")
    if not passwords:
        finish("open")
    folder = tempfile.mkdtemp()
    try:
        if seven("x", "-y", "-p" + password, "-o" + folder, "--", path).returncode != 0:
            finish("failed")
        with zipfile.ZipFile(opened, "w", zipfile.ZIP_DEFLATED) as output:
            for directory, _, names in os.walk(folder):
                for name in sorted(names):
                    file = os.path.join(directory, name)
                    if not os.path.islink(file):
                        output.write(file, os.path.relpath(file, folder))
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    return index

path = os.path.realpath(os.path.join(root, wanted))
if not path.startswith(os.path.realpath(root) + os.sep) or not os.path.isfile(path):
    finish("missing")
with open(path, "rb") as handle:
    head = handle.read(1024)
stem, extension = os.path.splitext(os.path.basename(path))
try:
    if b"%PDF-" in head:
        used = pdf(path)
    elif head.startswith(OLD_OFFICE):
        used = office(path)
    elif head.startswith((b"PK\x03\x04", b"7z\xbc\xaf\x27\x1c")):
        extension = ".zip"
        used = archive(path)
    else:
        finish("unsupported")
except Exception as error:
    sys.stderr.write(type(error).__name__)
    finish("failed")
finish("opened", name=stem + extension, bytes=os.path.getsize(opened), used=used)`;
