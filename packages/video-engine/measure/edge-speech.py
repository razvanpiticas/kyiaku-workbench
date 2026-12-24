"""
Makes the speech that `measure/edges.ts` cuts: sound whose words' edges are known, as `<name>.mkv` with `<name>.json`.

Made speech comes from the voices of Kokoro-82M, whose model tells how long it speaks each sound. People come from
the AMI meeting corpus (CC BY 4.0), whose words carry the times of a forced alignment.

    python packages/video-engine/measure/edge-speech.py <voices> <folder> [annotations]

voices       the unpacked `kokoro-multi-lang-v1_0.tar.bz2` of github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models
folder       where the sounds go: outside the repository, or under `artifacts/`
annotations  `ami_public_manual_1.6.2.zip` from groups.inf.ed.ac.uk/ami; without it no people are fetched

Needs onnxruntime, numpy and ffmpeg.
"""
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
import onnxruntime

VOICE_RATE = 24_000
PEOPLE_RATE = 16_000
FRAME_MS = 25
STEP_MS = 5
# The model tells the lengths in frames, and its sound runs this much ahead of them. Measured at 48 beginnings after a silence.
AHEAD_MS = 40
# Quieter than this for so long is a gap between two words when it lies near their edge: its two ends are the edges, exactly.
SILENT = 0.004
GAP_MS = 40
NEAR_MS = 60
VOICE_COUNT = 54
AF_HEART, AF_BELLA, AM_ADAM, AM_MICHAEL, BF_EMMA = 3, 2, 11, 16, 21

OWN_SOUNDS = {"the": "ðə", "a": "ɐ", "um": "ˈʌːm", "uh": "ˈʌː"}

TEXTS = {
    "a": [
        "Um, I want to show you how the numbers move.", "Last week we sold ten more than the week before.",
        "That is good, but it costs us too much.", "So, uh, look at the red line on the left.",
        "It goes up when the price goes down.", "Most people stop at this point and give up.",
        "They think the market is broken.", "Nothing is broken, um, it only takes more time.",
        "Take the cup and put it back on the desk.", "Then ask what your friend would pay for it.",
        "If she says nothing, uh, the price is wrong.", "Keep a list of every answer you get.",
        "After a month you know what works.", "I did this for six years and it still helps.",
        "Um, one last thing before we go on.", "Please write down the name of your first customer.",
    ],
    "b": [
        "Welcome back, today we talk about risk.", "A trade can go wrong in many ways.",
        "Um, the first one is that you wait too long.", "You see the drop, and you hope it turns.",
        "Hope is not a plan.", "Set your limit before you begin.",
        "When the price touches it, uh, you leave.", "No question, no second look.",
        "The next problem is size.", "People put half of their money into one idea.",
        "That feels great until it does not.", "Split it, um, into five or six small parts.",
        "Each part can fail and you still sleep well.", "Check the chart at night, not every minute.",
        "Uh, that is all you need for this week.", "Try it and tell me how it went.",
    ],
}


def spoken_kinds():
    """Name, voice, speed, silence between sentences in ms, whether commas stay, loudness, and how loud a fan beside it is."""
    yield "clear", AF_HEART, 0.9, 350, True, 1.0, 0.0002
    yield "fast", AM_MICHAEL, 1.35, 150, True, 1.0, 0.0002
    yield "tight", AF_BELLA, 1.25, 60, False, 1.0, 0.0002
    yield "fan", BF_EMMA, 1.0, 300, True, 1.0, 0.006
    yield "low", AM_ADAM, 1.1, 250, True, 0.12, 0.0008


# Meeting, headset, speaker and the second at which 100 seconds begin.
PEOPLE = [
    ("ES2006c", 3, "D", 640), ("ES2009a", 0, "A", 75), ("ES2012d", 0, "A", 325), ("ES2016c", 0, "A", 100), ("ES2003b", 0, "A", 560),
    ("IS1008c", 2, "C", 125), ("IS1009c", 2, "C", 1000), ("TS3007a", 0, "A", 165), ("TS3010b", 3, "D", 1000), ("TS3005b", 2, "C", 180),
]
PEOPLE_S = 100
WAV_HEADER = 44
TRIES = 30


class Voice:
    def __init__(self, folder):
        self.session = onnxruntime.InferenceSession(str(folder / "model.onnx"), providers=["CPUExecutionProvider"])
        self.sounds = {}
        for line in (folder / "tokens.txt").read_text("utf8").splitlines():
            sound, number = line.rsplit(" ", 1)
            self.sounds[sound] = int(number)
        self.styles = np.fromfile(folder / "voices.bin", dtype=np.float32).reshape(VOICE_COUNT, -1, 1, 256)
        self.spoken = {}
        for line in (folder / "lexicon-us-en.txt").read_text("utf8").splitlines():
            word, *sounds = line.split(" ")
            self.spoken.setdefault(word, "".join(sounds))
        self.spoken.update(OWN_SOUNDS)

    def say(self, text, voice, speed):
        """The sound of a sentence, and its words with their edges in ms."""
        tokens, owners, words = [0], [None], []
        for piece in re.findall(r"[\w']+|[.,]| ", text):
            if piece in " .,":
                tokens.append(self.sounds[piece])
                owners.append(None)
                continue
            for sound in self.spoken[piece.lower()]:
                tokens.append(self.sounds[sound])
                owners.append(len(words))
            words.append(piece)
        tokens.append(0)
        owners.append(None)
        sound, frames = self.session.run(None, {"tokens": np.array([tokens]), "style": self.styles[voice][len(tokens)], "speed": np.array([speed], np.float32)})
        starts, ends, at = {}, {}, 0
        for owner, length in zip(owners, frames):
            if owner is not None:
                starts.setdefault(owner, at * FRAME_MS - AHEAD_MS)
                ends[owner] = (at + length) * FRAME_MS - AHEAD_MS
            at += length
        return sound, at_gaps(sound, [[word, float(starts[at]), float(ends[at])] for at, word in enumerate(words)])


def at_gaps(sound, words):
    """Puts the edges beside a silence exactly where the sound ends and begins."""
    step = VOICE_RATE * STEP_MS // 1000
    is_silent = [bool(np.abs(sound[at:at + step]).max() < SILENT) for at in range(0, len(sound), step)]
    gaps, begun = [], None
    for at, silent in enumerate([*is_silent, False]):
        if silent and begun is None:
            begun = at
        if not silent and begun is not None:
            if (at - begun) * STEP_MS >= GAP_MS:
                gaps.append((begun * STEP_MS, at * STEP_MS))
            begun = None
    whole = len(sound) * 1000 / VOICE_RATE
    edges = [(words[at - 1][2] if at > 0 else 0, words[at][1] if at < len(words) else whole) for at in range(len(words) + 1)]
    longest = {}
    for gap in gaps:
        # The last sound of a word holds the silence after it, so a gap may lie before the edge it belongs to.
        apart = [max(0, ended - gap[1], gap[0] - begins) for ended, begins in edges]
        shared = [min(gap[1], begins) - max(gap[0], ended) for ended, begins in edges]
        nearest = min(range(len(edges)), key=lambda at: (apart[at], -shared[at]))
        if apart[nearest] <= NEAR_MS and (nearest not in longest or gap[1] - gap[0] > longest[nearest][1] - longest[nearest][0]):
            longest[nearest] = gap
    for at, (ends, begins) in longest.items():
        if at > 0:
            words[at - 1][2] = ends
        if at < len(words):
            words[at][1] = begins
    if any(end <= start for _, start, end in words):
        raise ValueError(f"The edges of {words} contradict each other")
    return words


def speak(voice, folder):
    chance = np.random.default_rng(20)
    for kind, speaker, speed, breath_ms, has_commas, loudness, fan in spoken_kinds():
        for text, sentences in TEXTS.items():
            breath = np.zeros(VOICE_RATE * breath_ms // 1000, np.float32)
            pieces, words, length = [breath], [], len(breath)
            for number, sentence in enumerate(sentences):
                said, edges = voice.say(sentence if has_commas else sentence.replace(",", ""), speaker, speed)
                first, last = int(edges[0][1] * VOICE_RATE / 1000), int(edges[-1][2] * VOICE_RATE / 1000)
                shift = (length - first) * 1000 / VOICE_RATE
                words += [{"text": word, "startMs": round(start + shift), "endMs": round(end + shift), "sentence": number} for word, start, end in edges]
                pieces += [said[first:last], breath]
                length += last - first + len(breath)
            sound = np.concatenate(pieces) * loudness
            # A fan is deep: each value keeps most of the one before it.
            noise = chance.normal(size=len(sound))
            for at in range(1, len(noise)):
                noise[at] += 0.9 * noise[at - 1]
            save(folder / f"{kind}-{text}", sound + noise / noise.std() * fan, VOICE_RATE, words)


def save(name, sound, rate, words):
    """Writes a file that the engine opens as it opens a recording."""
    samples = (np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "-", "-c:a", "pcm_s16le", f"{name}.mkv"], input=samples, check=True)
    Path(f"{name}.json").write_text(json.dumps(words), "utf8")


def fetch_people(folder, annotations):
    with zipfile.ZipFile(annotations) as archive:
        for meeting, headset, speaker, from_s in PEOPLE:
            name = folder / f"ami-{meeting}"
            if Path(f"{name}.mkv").exists():
                continue
            words, number = [], 0
            for attributes, text in re.findall(r"<w ([^>]*)>([^<]*)</w>", archive.read(f"words/{meeting}.{speaker}.words.xml").decode("latin1")):
                if 'punc="true"' in attributes:
                    number += text in ".?!"
                    continue
                times = [re.search(rf'{edge}time="([\d.]+)"', attributes) for edge in ("start", "end")]
                if None in times:
                    continue
                start, end = ((float(time[1]) - from_s) * 1000 for time in times)
                if start >= 0 and end <= PEOPLE_S * 1000:
                    words.append({"text": text.replace("&#39;", "'"), "startMs": round(start), "endMs": round(end), "sentence": number})
            sound = fetch(f"https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus/{meeting}/audio/{meeting}.Headset-{headset}.wav", from_s)
            save(name, np.frombuffer(sound, "<i2") / 32768, PEOPLE_RATE, words)


def fetch(url, from_s):
    first = WAV_HEADER + from_s * PEOPLE_RATE * 2
    request = urllib.request.Request(url, headers={"Range": f"bytes={first}-{first + PEOPLE_S * PEOPLE_RATE * 2 - 1}"})
    for tried in range(TRIES):
        try:
            with urllib.request.urlopen(request) as answer:
                return answer.read()
        except urllib.error.HTTPError as error:
            # The server is often busy for some minutes.
            if error.code != 503 or tried == TRIES - 1:
                raise
            time.sleep(15)


if __name__ == "__main__":
    voices, folder = Path(sys.argv[1]), Path(sys.argv[2])
    folder.mkdir(parents=True, exist_ok=True)
    speak(Voice(voices), folder)
    if len(sys.argv) > 3:
        fetch_people(folder, sys.argv[3])
