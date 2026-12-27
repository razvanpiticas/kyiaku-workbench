"""
Makes the recordings that a first cut is tried on, out of the texts in `first-cut-scripts/`. Nobody's own recording is used.

    python packages/video-engine/measure/first-cut-recording.py <voices> <folder> [--minutes 30] [--only nine-parts ...]

voices     the unpacked voices, as made_voice.py names them
folder     where the files go: outside the repository, or under `artifacts/`
--minutes  makes `half-an-hour` too, this long. The breaths between its sentences fill the time
--only     only these texts

Of each text: `<name>.mp4` with what the screen showed, `<name>-camera.mp4`, which began 1.8 seconds earlier, `<name>.txt` with the
script, and `<name>.json` with what is true: `recordings` (a second one is `<name>-2.mp4`), `order`, the parts in the order in which
they should play, and `script`. All times are milliseconds of the recording, all places shares of its picture.

Needs onnxruntime, numpy, and an ffmpeg with libass and Arial or a letter like it.
"""
import argparse
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

import made_voice
from drawn_pictures import HEIGHT, WIDTH, draw_lips, draw_page, draw_pointer, draw_room, film, places_of
from first_cut_text import MARK, UMS, paragraphs, read_text
from made_voice import VOICE_RATE, Voice

SCRIPTS = Path(__file__).parent / "first-cut-scripts"
LONG = "half-an-hour"
BREATH_MS = 350
# A longer one would be a pause that somebody has to shorten.
BREATHS_MS = (150, 600)
# Shorter than what counts as a pause.
BEFORE_MS, AFTER_MS = 600, 500
CAMERA_EARLIER_MS, CAMERA_LONGER_MS = 1800, 1000
# Another screen is there a moment before it is spoken of.
SHOWN_BEFORE_MS = 150


@dataclass
class Spoken:
    """Words said in one breath, by one take. Marks and ums name them by their place in it."""
    take: int
    sentence: int
    said: str = ""
    marks: list = field(default_factory=list)
    ums: list = field(default_factory=list)
    pause_ms: int | None = None
    is_meant: bool = False
    sound: np.ndarray = None
    edges: list = None


def spoken_of(recording):
    """All that is said in a recording, parted where nobody speaks for a while."""
    everything, sentence_number = [], 0
    for take_number, take in enumerate(recording.takes):
        for sentence in take.sentences:
            now, at = Spoken(take_number, sentence_number), 0
            for mark in MARK.finditer(sentence):
                now.said += sentence[at:mark.start()]
                at = mark.end()
                kind, value, said = mark.groups()
                first = len(re.findall(r"[\w']+", now.said))
                if kind in UMS:
                    now.said += kind
                    now.ums.append(first)
                elif kind in ("pause", "meant"):
                    now.pause_ms, now.is_meant = round(float(value) * 1000), kind == "meant"
                    everything.append(now)
                    now = Spoken(take_number, sentence_number)
                else:
                    now.said += said or value
                    now.marks.append((kind, value, first, len(re.findall(r"[\w']+", now.said)) - 1))
            now.said += sentence[at:]
            if re.search(r"\w", now.said):
                everything.append(now)
            sentence_number += 1
    return everything


def speak(voice, speaker, speed, everything):
    for spoken in everything:
        said, edges = voice.say(spoken.said.strip(), speaker, speed)
        first, last = (int(edge * VOICE_RATE / 1000) for edge in (edges[0][1], edges[-1][2]))
        spoken.sound = said[first:last]
        spoken.edges = [(word, start - edges[0][1], end - edges[0][1]) for word, start, end in edges]


def breath_for(everything, length_ms):
    """How long the breaths have to be for a recording of this length."""
    breaths = sum(spoken.pause_ms is None for spoken in everything[:-1])
    spoken_ms = sum(len(spoken.sound) * 1000 / VOICE_RATE for spoken in everything) + sum(spoken.pause_ms or 0 for spoken in everything[:-1])
    breath = (length_ms - BEFORE_MS - AFTER_MS - spoken_ms) / breaths
    if not BREATHS_MS[0] <= breath <= BREATHS_MS[1]:
        raise ValueError(f"The text takes {spoken_ms / 60_000:.1f} minutes without its {breaths} breaths, which would be {breath:.0f} ms long: change the text, how fast it is said, or the minutes")
    return breath


def lay_out(everything, breath_ms):
    """Puts everything one after the other: the sound, and the moment at which each piece begins."""
    begins, at = [], BEFORE_MS
    for spoken in everything:
        begins.append(at)
        at += len(spoken.sound) * 1000 / VOICE_RATE + (breath_ms if spoken.pause_ms is None else spoken.pause_ms)
    length_ms = round(begins[-1] + len(everything[-1].sound) * 1000 / VOICE_RATE + AFTER_MS)
    sound = np.zeros(length_ms * VOICE_RATE // 1000, np.float32)
    for begun, spoken in zip(begins, everything):
        first = round(begun * VOICE_RATE / 1000)
        sound[first:first + len(spoken.sound)] = spoken.sound
    return sound, begins, length_ms


def true_of(recording, everything, begins):
    """What is said, and when: the words, each take, and what of it matters to somebody who cuts."""
    words, takes, ums, pauses, shown, buttons = [], [], [], [], [], []
    screens = iter([*recording.screens, None])
    screen, following = next(screens), next(screens)
    showing, pointed = [(0, screen)], []
    for number, (spoken, begun) in enumerate(zip(everything, begins)):
        placed = [{"text": word, "startMs": round(begun + start), "endMs": round(begun + end), "sentence": spoken.sentence} for word, start, end in spoken.edges]
        take = recording.takes[spoken.take]
        while following and following.take is take and spoken.sentence >= sentence_of(recording, following):
            screen, following = following, next(screens)
            showing.append((placed[0]["startMs"] - SHOWN_BEFORE_MS, screen))
        if not takes or takes[-1]["take"] != spoken.take:
            takes.append({"take": spoken.take, "part": take.part, "standing": take.standing, "startMs": placed[0]["startMs"], "text": ""})
        takes[-1]["endMs"] = placed[-1]["endMs"]
        takes[-1]["text"] = " ".join([takes[-1]["text"], *(word["text"] for word in placed)]).strip()
        ums += [placed[at] for at in spoken.ums]
        for kind, value, first, last in spoken.marks:
            stretch = {"startMs": placed[first]["startMs"], "endMs": placed[last]["endMs"]}
            if kind != "button":
                shown.append({"kind": kind, "text": value, **stretch})
                continue
            boxes, _ = places_of(screen)
            if value not in boxes:
                raise ValueError(f"The screen {screen.heading} has no button {value}")
            left, top, width, height = boxes[value]
            pointed.append((stretch["startMs"], boxes[value]))
            buttons.append({"text": value, **stretch, "box": {"x": left / WIDTH, "y": top / HEIGHT, "width": width / WIDTH, "height": height / HEIGHT}})
        if spoken.pause_ms is not None and number + 1 < len(everything):
            pauses.append({"startMs": placed[-1]["endMs"], "endMs": placed[-1]["endMs"] + spoken.pause_ms, "isMeant": spoken.is_meant})
        words += placed
    return {"words": words, "takes": takes, "ums": ums, "pauses": pauses, "shown": shown, "buttons": buttons}, showing, pointed


def sentence_of(recording, screen):
    """The number of the sentence, in the whole recording, that a screen comes with."""
    before = recording.takes[:recording.takes.index(screen.take)]
    return sum(len(take.sentences) for take in before) + screen.sentence


def script_parts(text):
    parts = paragraphs(text.script) if text.script else []
    told = {take.part for recording in text.recordings for take in recording.takes if take.part is not None}
    known = told | {*text.never, *text.silent}
    if parts and text.fits and known != set(range(1, len(parts) + 1)):
        raise ValueError(f"{text.name}: the script has {len(parts)} parts, and the text speaks of {sorted(known)}")
    return [{
        "number": number, "words": words, "hasSource": "Source:" in words,
        "standing": "NothingToSay" if number in text.silent else "Said" if number in told else "NeverSaid",
    } for number, words in enumerate(parts, 1)]


def make(voice, text, folder, minutes):
    speaker, recordings = getattr(made_voice, text.voice.upper()), []
    for number, recording in enumerate(text.recordings, 1):
        name = text.name if number == 1 else f"{text.name}-{number}"
        everything = spoken_of(recording)
        speak(voice, speaker, text.speed, everything)
        sound, begins, length_ms = lay_out(everything, breath_for(everything, minutes * 60_000) if minutes else BREATH_MS)
        true, showing, pointed = true_of(recording, everything, begins)
        film(folder / f"{name}.mp4", [(start, draw_page(screen)) for start, screen in showing], draw_pointer(pointed, length_ms), sound, VOICE_RATE, length_ms)
        camera = f"{name}-camera.mp4" if text.has_camera else None
        if camera:
            lips = [{edge: word[edge] + CAMERA_EARLIER_MS for edge in ("startMs", "endMs")} for word in true["words"]]
            camera_ms = CAMERA_EARLIER_MS + length_ms + CAMERA_LONGER_MS
            film(folder / camera, [(0, draw_room())], draw_lips(lips, camera_ms), sound, VOICE_RATE, camera_ms, sound_later_ms=CAMERA_EARLIER_MS, is_far=True)
        recordings.append({"file": f"{name}.mp4", "camera": camera, "cameraEarlierMs": CAMERA_EARLIER_MS if camera else None, "lengthMs": length_ms, **true})
    stays = [take["part"] for recording in recordings for take in recording["takes"] if take["part"] is not None and take["standing"] in ("stays", "either")]
    known = {
        "name": text.name, "recordings": recordings, "order": text.order or list(dict.fromkeys(stays)), "isUnchanged": text.is_unchanged,
        "script": {"file": f"{text.name}.txt", "fits": text.fits, "parts": script_parts(text)} if text.script else None,
    }
    if text.script:
        (folder / f"{text.name}.txt").write_text(text.script + "\n", "utf8")
    (folder / f"{text.name}.json").write_text(json.dumps(known, ensure_ascii=False, indent=1), "utf8")
    print(f"{text.name}: {', '.join(f'{one['lengthMs'] / 1000:.1f} s, {len(one['words'])} words, {len(one['pauses'])} pauses, {len(one['ums'])} ums' for one in recordings)}", flush=True)


if __name__ == "__main__":
    asked = argparse.ArgumentParser()
    asked.add_argument("voices", type=Path)
    asked.add_argument("folder", type=Path)
    asked.add_argument("--minutes", type=float)
    asked.add_argument("--only", nargs="+")
    given = asked.parse_args()
    names = given.only or [path.stem for path in sorted(SCRIPTS.glob("*.txt")) if path.stem != LONG or given.minutes]
    if LONG in names and not given.minutes:
        asked.error(f"{LONG} needs --minutes")
    given.folder.mkdir(parents=True, exist_ok=True)
    voice = Voice(given.voices)
    for name in names:
        make(voice, read_text(SCRIPTS / f"{name}.txt"), given.folder, given.minutes if name == LONG else None)
