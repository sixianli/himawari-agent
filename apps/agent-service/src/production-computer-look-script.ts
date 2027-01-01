export const COMPUTER_LOOK_SCRIPT = String.raw`import base64, io, json, os, sys

root, relative = sys.argv[1:3]
wanted = json.loads(sys.argv[3])
limits, part = wanted["limits"], wanted.get("part")
ENLARGED_SIDE, ENLARGE_AT_MOST = 1600, 4
FIRST_QUALITY, QUALITY_STEP, SHRINK = 92, 6, 0.8
COPIES, SHARE_OF_MEMORY = 2, 2
SENT_AS_THEY_ARE = {"JPEG", "PNG", "GIF", "WEBP"}
ORIENTATION = 274

def answer(**fields):
    json.dump(fields, sys.stdout, ensure_ascii=False)
    sys.exit(0)

def number(path):
    try:
        with open(path) as handle:
            return int(handle.read().strip())
    except (OSError, ValueError):
        return None

def free_memory():
    free = os.sysconf("SC_AVPHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
    limit, used = number("/sys/fs/cgroup/memory.max"), number("/sys/fs/cgroup/memory.current")
    return free if limit is None else min(free, max(0, limit - (used or 0)))

def fits_in_base64(data):
    return (len(data) + 2) // 3 * 4 <= limits["maxBytes"]

def on_white(picture):
    if picture.mode.startswith("I"):
        picture = picture.point(lambda value: value * (1 / 256)).convert("L")
    if picture.mode == "P" or "A" in picture.getbands() or "transparency" in picture.info:
        picture = picture.convert("RGBA")
        sheet = Image.new("RGB", picture.size, "white")
        sheet.paste(picture, mask=picture.getchannel("A"))
        return sheet
    return picture.convert("RGB")

def resized(picture, scale):
    size = (max(1, int(picture.width * scale)), max(1, int(picture.height * scale)))
    return picture if size == picture.size else picture.resize(size, Image.LANCZOS)

def packed(picture):
    while True:
        quality = FIRST_QUALITY
        while quality >= min(limits["jpegQuality"], FIRST_QUALITY):
            buffer = io.BytesIO()
            picture.save(buffer, "JPEG", quality=quality, subsampling=0)
            if fits_in_base64(buffer.getvalue()):
                return picture, buffer.getvalue()
            quality -= QUALITY_STEP
        picture = resized(picture, SHRINK)

def cut(picture):
    edges = [part[name] for name in ("left", "top", "right", "bottom")]
    left, top, right, bottom = (min(1, max(0, edge)) for edge in edges)
    box = (
        int(left * picture.width),
        int(top * picture.height),
        round(right * picture.width),
        round(bottom * picture.height),
    )
    if box[2] <= box[0] or box[3] <= box[1]:
        answer(problem="empty_area")
    picture = picture.crop(box)
    turn = part["turn"] % 360
    return picture.rotate(turn, Image.BICUBIC, expand=True, fillcolor="white") if turn else picture

path = os.path.realpath(os.path.join(root, relative))
if not path.startswith(os.path.realpath(root) + os.sep):
    answer(problem="outside")
if not os.path.isfile(path):
    answer(problem="missing")

from PIL import Image, ImageOps
Image.MAX_IMAGE_PIXELS = None
try:
    from pi_heif import register_heif_opener
    register_heif_opener()
except ImportError:
    pass

try:
    picture = Image.open(path)
except Exception:
    answer(problem="not_picture")
kind = picture.format
width, height = picture.size
most = (limits["maxWidth"], limits["maxHeight"])
if part is None:
    picture.draft("RGB", (max(most), max(most)))
if picture.width * picture.height * len(picture.getbands()) * COPIES > free_memory() // SHARE_OF_MEMORY:
    answer(problem="too_many_pixels", width=width, height=height)
try:
    marks = picture.getexif()
except Exception:
    answer(problem="broken")
if marks.get(ORIENTATION, 1) in (5, 6, 7, 8):
    width, height = height, width

plain = part is None and kind in SENT_AS_THEY_ARE and not marks
if plain and width <= most[0] and height <= most[1]:
    with open(path, "rb") as handle:
        original = handle.read(limits["maxBytes"] + 1)
    if fits_in_base64(original):
        try:
            picture.load()
        except Exception:
            answer(problem="broken")
        answer(mediaType=Image.MIME[kind], data=base64.b64encode(original).decode(), width=width, height=height, shownWidth=width, shownHeight=height)

try:
    picture = on_white(ImageOps.exif_transpose(picture))
except MemoryError:
    answer(problem="too_many_pixels", width=width, height=height)
except Exception:
    answer(problem="broken")
if part is not None:
    picture = cut(picture)
scale = min(most[0] / picture.width, most[1] / picture.height, 1)
if part is not None and max(picture.size) < ENLARGED_SIDE:
    scale = min(ENLARGE_AT_MOST, ENLARGED_SIDE / max(picture.size), most[0] / picture.width, most[1] / picture.height)
picture, data = packed(resized(picture, scale))
answer(mediaType="image/jpeg", data=base64.b64encode(data).decode(), width=width, height=height, shownWidth=picture.width, shownHeight=picture.height)
`;
