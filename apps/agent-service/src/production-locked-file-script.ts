export const LOCKED_FILE_SCRIPT = String.raw`import json, os, shutil, subprocess, sys, tempfile, zipfile

root, wanted, opened = sys.argv[1:4]
password = json.load(sys.stdin).get("password")
OLD_OFFICE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

def finish(state, **more):
    print(json.dumps({"state": state, **more}))
    sys.exit(0)

def pdf(path):
    from pypdf import PdfReader, PdfWriter
    reader = PdfReader(path)
    if not reader.is_encrypted or reader.decrypt(""):
        finish("open")
    if password is None:
        finish("locked")
    if not reader.decrypt(password):
        finish("wrong_password")
    PdfWriter(clone_from=reader).write(opened)

def office(path):
    import msoffcrypto
    from msoffcrypto.exceptions import DecryptionError, InvalidKeyError
    with open(path, "rb") as handle:
        document = msoffcrypto.OfficeFile(handle)
        if not document.is_encrypted():
            finish("open")
        if password is None:
            finish("locked")
        try:
            document.load_key(password=password)
            with open(opened, "wb") as output:
                document.decrypt(output)
        except (InvalidKeyError, DecryptionError):
            finish("wrong_password")

def seven(*arguments):
    return subprocess.run(["7z", *arguments], stdin=subprocess.DEVNULL, capture_output=True, timeout=540)

def archive(path):
    tested = seven("t", "-p" + (password or ""), "--", path)
    if tested.returncode != 0:
        said = (tested.stdout + tested.stderr).decode("utf-8", "replace").lower()
        if "wrong password" not in said and "encrypted" not in said:
            finish("unsupported")
        finish("locked" if password is None else "wrong_password")
    if password is None:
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

path = os.path.realpath(os.path.join(root, wanted))
if not path.startswith(os.path.realpath(root) + os.sep) or not os.path.isfile(path):
    finish("missing")
with open(path, "rb") as handle:
    head = handle.read(1024)
stem, extension = os.path.splitext(os.path.basename(path))
try:
    if b"%PDF-" in head:
        pdf(path)
    elif head.startswith(OLD_OFFICE):
        office(path)
    elif head.startswith((b"PK\x03\x04", b"7z\xbc\xaf\x27\x1c")):
        extension = ".zip"
        archive(path)
    else:
        finish("unsupported")
except Exception as error:
    sys.stderr.write(type(error).__name__)
    finish("failed")
finish("opened", name=stem + extension, bytes=os.path.getsize(opened))`;
