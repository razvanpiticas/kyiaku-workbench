"""
Speech with known edges: sentences in the voices of Kokoro-82M, whose model tells how long it speaks each sound. The scripts beside
this one make their sounds with it.

The voices are the unpacked `kokoro-multi-lang-v1_0.tar.bz2` of github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models. Needs
onnxruntime and numpy.
"""
import re

import numpy as np
import onnxruntime

VOICE_RATE = 24_000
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

OWN_SOUNDS = {
    "the": "ðə", "a": "ɐ", "um": "ˈʌːm", "uh": "ˈʌː",
    "novak": "nˈOvæk", "theo": "θˈiO", "brandt": "bɹˈænt", "advert": "ˈædvɜɹt", "euro": "jˈʊɹO",
}
# The list of words holds hardly any with an ending. What an ending sounds like goes by the sound before it.
HISSING, VOICELESS = "szʃʒʧʤ", "ptkfθ"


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

    def sounds_of(self, word):
        if word in self.spoken:
            return self.spoken[word]
        for ending, stems in (("'s", ("",)), ("ies", ("y",)), ("s", ("",)), ("ied", ("y",)), ("ed", ("", "e"))):
            for stem in stems:
                begins = self.spoken.get(word.removesuffix(ending) + stem) if word.endswith(ending) else None
                if begins and ending.endswith("d"):
                    return begins + ("ᵻd" if begins[-1] in "td" else "t" if begins[-1] in VOICELESS + "sʃʧ" else "d")
                if begins:
                    return begins + ("ᵻz" if begins[-1] in HISSING else "s" if begins[-1] in VOICELESS else "z")
        raise ValueError(f"Nobody knows how to say {word}: add its sounds to OWN_SOUNDS")

    def say(self, text, voice, speed):
        """The sound of a sentence, and its words with their edges in ms."""
        tokens, owners, words = [0], [None], []
        for piece in re.findall(r"[\w']+|[.,?!]| ", text):
            if piece in " .,?!":
                tokens.append(self.sounds[piece])
                owners.append(None)
                continue
            for sound in self.sounds_of(piece.lower()):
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
