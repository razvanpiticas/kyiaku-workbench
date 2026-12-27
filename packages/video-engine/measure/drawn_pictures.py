"""
Draws the two pictures of a made recording and puts its sound beside them, with ffmpeg alone: a page with named buttons and numbers
at known places and a pointer that goes to them, and somebody who moves their lips while they speak. Each drawing is a file of
subtitles, which can hold shapes.
"""
import random
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np

WIDTH, HEIGHT, PICTURES_A_SECOND = 1920, 1080, 30
# Where a button or a number may stand: the middles of nine places, and how far off them.
PLACES = [(x, y) for y in (360, 600, 840) for x in (380, 960, 1540)]
OFF_PLACE = (60, 30)
BUTTON_HEIGHT, BUTTON_SIDES, LETTER_WIDTH = 88, 80, 20
POINTER_RESTS_AT = (960, 720)
POINTER = "m 0 0 l 0 34 8 27 14 40 20 37 14 25 24 25"
# The pointer is there a moment before the words that need it.
POINTER_MS = {"leaves": 900, "arrives": 200}
# Where the face is, how far off its middle the eyes, and its colour, which shut eyes have too.
FACE, EYES, SKIN = (WIDTH // 2, 430), (-75, 75), "e8b793"
BLINK_MS = {"every": 4300, "for": 150}
LIPS_MS = 120
# When a drawing is there that doesn't move.
STILL = (0, 1000)
# Subtitles are drawn darker over a picture whose colours ffmpeg has to guess.
IN_ITS_COLOURS = "format=yuv444p,setparams=range=tv:colorspace=bt709"
# As a program on a computer writes them: with a whole picture every two seconds.
AS_FILMED = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv"
ENCODED = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-g", str(2 * PICTURES_A_SECOND), "-c:a", "aac", "-b:a", "128k", "-ar", "48000"]
ROOM = "anoisesrc=color=brown:amplitude=0.003:sample_rate=48000:seed=20"
# The camera's microphone stands at the other end of the room.
FAR_MICROPHONE = "lowpass=f=4000,aecho=1:0.5:23|41|67:0.4|0.3|0.2"

HEAD = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {WIDTH}
PlayResY: {HEIGHT}
WrapStyle: 2
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Plain,Arial,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def clock(ms):
    hundredths = max(0, round(ms / 10))
    return f"{hundredths // 360_000}:{hundredths // 6000 % 60:02}:{hundredths // 100 % 60:02}.{hundredths % 100:02}"


def colour(red_green_blue):
    return f"\\1c&H{red_green_blue[4:]}{red_green_blue[2:4]}{red_green_blue[:2]}&"


class Drawing:
    """Shapes and words that are there from one moment to another, later layers over earlier ones."""

    def __init__(self):
        self.lines = []

    def add(self, layer, start, end, tags, body):
        if end > start:
            self.lines.append(f"Dialogue: {layer},{clock(start)},{clock(end)},Plain,,0,0,0,,{{{tags}}}{body}")

    def shape(self, layer, start, end, fill, path, at=(0, 0), more=""):
        place = "" if "\\move" in more else f"\\pos({at[0]},{at[1]})"
        self.add(layer, start, end, f"{place}{colour(fill)}{more}\\p1", path)

    def box(self, layer, start, end, fill, left, top, width, height):
        self.shape(layer, start, end, fill, f"m 0 0 l {width} 0 {width} {height} 0 {height}", (left, top))

    def round(self, layer, start, end, fill, middle, wide, high):
        # Four curves that come near enough to an ellipse.
        x, y = round(wide * 0.55), round(high * 0.55)
        path = f"m {-wide} 0 b {-wide} {-y} {-x} {-high} 0 {-high} b {x} {-high} {wide} {-y} {wide} 0 b {wide} {y} {x} {high} 0 {high} b {-x} {high} {-wide} {y} {-wide} 0"
        self.shape(layer, start, end, fill, path, middle)

    def words(self, layer, start, end, fill, size, middle, text):
        self.add(layer, start, end, f"\\an5\\pos({middle[0]},{middle[1]}){colour(fill)}\\fs{size}\\b1", text)

    def write(self, path):
        path.write_text(HEAD + "\n".join(self.lines) + "\n", "utf8")


def places_of(screen):
    """Where everything on a screen stands, the same every time: each button's box, and the middle of each number."""
    chance = random.Random(screen.heading)
    middles = [(x + chance.randint(-OFF_PLACE[0], OFF_PLACE[0]), y + chance.randint(-OFF_PLACE[1], OFF_PLACE[1])) for x, y in chance.sample(PLACES, len(screen.buttons) + len(screen.numbers))]
    boxes = {}
    for label, (x, y) in zip(screen.buttons, middles):
        width = BUTTON_SIDES + LETTER_WIDTH * len(label)
        boxes[label] = (x - width // 2, y - BUTTON_HEIGHT // 2, width, BUTTON_HEIGHT)
    return boxes, dict(zip(screen.numbers, middles[len(screen.buttons):]))


def draw_page(screen):
    page = Drawing()
    page.box(0, *STILL, "f4f1ea", 0, 0, WIDTH, HEIGHT)
    page.box(1, *STILL, "26352f", 0, 0, WIDTH, 150)
    page.words(2, *STILL, "ffffff", 52, (WIDTH // 2, 76), screen.heading)
    boxes, numbers = places_of(screen)
    for label, (left, top, width, height) in boxes.items():
        page.box(1, *STILL, "1f6f54", left, top, width, height)
        page.words(2, *STILL, "ffffff", 36, (left + width // 2, top + height // 2), label)
    for number, middle in numbers.items():
        page.words(2, *STILL, "26352f", 72, middle, number)
    return page


def draw_pointer(pointed, length_ms):
    """An arrow that is on each box from the moment at which it is spoken of, and stays there until the next one."""
    pointer, place, since = Drawing(), POINTER_RESTS_AT, 0
    bordered = "\\bord3\\3c&HFFFFFF&"
    for start, (left, top, width, height) in pointed:
        # Beside the words of the button, so they can be read.
        there = (left + width - 34, top + height - 26)
        leaves, arrives = max(since, start - POINTER_MS["leaves"]), max(since + 10, start - POINTER_MS["arrives"])
        pointer.shape(0, since, leaves, "111111", POINTER, place, bordered)
        pointer.shape(0, leaves, arrives, "111111", POINTER, more=f"{bordered}\\move({place[0]},{place[1]},{there[0]},{there[1]})")
        place, since = there, arrives
    pointer.shape(0, since, length_ms, "111111", POINTER, place, bordered)
    return pointer


def draw_room():
    """Somebody in front of a wall, still without a mouth."""
    room, (x, y) = Drawing(), FACE
    room.box(0, *STILL, "cfd8d2", 0, 0, WIDTH, HEIGHT)
    room.box(1, *STILL, "b98d5e", 1450, 300, 330, 24)
    room.box(1, *STILL, "7a4b3a", 1500, 170, 60, 130)
    room.box(1, *STILL, "3f6d7a", 1580, 190, 50, 110)
    room.round(2, *STILL, "2f4f6f", (x, 1090), 480, 380)
    room.box(3, *STILL, "d9a583", x - 70, y + 170, 140, 150)
    room.round(4, *STILL, "3a2a22", (x, y - 50), 225, 240)
    room.round(5, *STILL, SKIN, (x, y), 190, 235)
    for side in EYES:
        room.round(6, *STILL, "ffffff", (x + side, y - 40), 34, 22)
        room.round(7, *STILL, "33241c", (x + side, y - 40), 14, 16)
    return room


def draw_lips(words, length_ms):
    """The mouth, which moves with each word, and the eyes when they are shut."""
    lips, (x, y), chance, silent_since = Drawing(), FACE, random.Random(1), 0
    for at in range(BLINK_MS["every"], int(length_ms), BLINK_MS["every"]):
        for side in EYES:
            lips.round(1, at, at + BLINK_MS["for"], SKIN, (x + side, y - 40), 38, 26)
    for word in [*words, {"startMs": length_ms, "endMs": length_ms}]:
        lips.box(0, silent_since, word["startMs"], "8c3f3a", x - 50, y + 110, 100, 10)
        for start in range(word["startMs"], word["endMs"], LIPS_MS):
            lips.round(0, start, min(start + LIPS_MS, word["endMs"]), "8c3f3a", (x, y + 115), chance.randint(34, 52), chance.randint(12, 34))
        silent_since = word["endMs"]
    return lips


def film(path, stills, moving, sound, rate, length_ms, sound_later_ms=0, is_far=False):
    """
    Writes a finished video.

    stills  each drawing that stands still, with the moment from which on it is seen. What moves lies over them
    sound   numbers from -1 to 1
    """
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        work = Path(folder)
        order = ""
        for number, (start, still) in enumerate(stills):
            still.write(work / "still.ass")
            # A name in a filter can't hold a drive's colon, so ffmpeg works in the folder itself.
            ffmpeg(work, "-f", "lavfi", "-i", f"color=s={WIDTH}x{HEIGHT},{IN_ITS_COLOURS},ass=filename=still.ass", "-frames:v", "1", f"{number}.png")
            end = stills[number + 1][0] if number + 1 < len(stills) else length_ms
            order += f"file {number}.png\nduration {(end - start) / 1000}\n"
        # The last picture's length counts only when another one follows.
        (work / "stills.txt").write_text(f"{order}file {len(stills) - 1}.png\n", "utf8")
        moving.write(work / "moving.ass")
        with wave.open(str(work / "voice.wav"), "wb") as file:
            file.setparams((1, 2, rate, 0, "NONE", ""))
            file.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
        heard = f"[1:a]adelay={sound_later_ms}:all=1,aresample=48000{',' + FAR_MICROPHONE if is_far else ''},apad[voice];[voice][2:a]amix=normalize=0:duration=shortest[heard]"
        ffmpeg(
            work, "-f", "concat", "-i", "stills.txt", "-i", "voice.wav", "-f", "lavfi", "-i", ROOM,
            "-filter_complex", f"[0:v]fps={PICTURES_A_SECOND},{AS_FILMED},ass=filename=moving.ass[seen];{heard}",
            "-map", "[seen]", "-map", "[heard]", "-t", str(length_ms / 1000), *ENCODED, "-movflags", "+faststart", "finished.mp4",
        )
        (work / "finished.mp4").replace(path)


def ffmpeg(folder, *args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], cwd=folder, check=True)
