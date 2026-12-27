"""
Reads a text of `first-cut-scripts/`: what is said in a made recording, take by take, and what is true of it.

A line holds one sentence or some that belong together, with a breath after each. These lines are none:

    @voice bf_emma 1.0           who speaks, and how fast
    @camera no                   there is no camera's file beside it
    @order 1 3 2                 the parts in the order that is right, where it isn't the one they are told in
    @silent 2 5                  parts of the script that hold nothing to say
    @unlike                      the script belongs to another video
    @unchanged                   there is nothing to cut and nothing to add
    @scatter 120 120             so many pauses and so many ums come at places that are always the same
    @recording                   what follows is said in another recording of the same video
    @screen Orders | [Send] [Delete] | 212 customers     what the screen shows from here on: a heading, buttons, numbers

    # part 3                     a take of part 3 that stays
    # part 3 goes                a whole one that goes, because another is better; `goes, as good` when both are
    # part 3 begun               one that was never finished
    # part 3 either              one of two that are as right: a single one stays
    # part 7 never               what the script has and nobody says
    # extra                      said to the listener, and in no part of the script
    == script                    all that follows is the script as it is pasted; `== no script` when there is none

Without either, the script is what the takes that stay say, a paragraph for each part. In a sentence:

    {um} {uh}                    a sound that goes
    {pause 1.8}                  nobody speaks for 1.8 seconds; {meant 1.8} is one that belongs there
    {name Mira Novak}            somebody's name, said for the first time
    {number 37 percent|thirty seven percent}      a number as it is written, and as it is said
    {point one picture|Two, one picture}          a point of a list, and as it is said
    {button Send|click this button}               a button on the screen, and the words that point at it
"""
import random
import re
from dataclasses import dataclass, field

# A pause belongs to the sentence before it.
SENTENCE_ENDS = re.compile(r"(?<=[.?!]) (?!\{(?:pause|meant) )")
SCATTERED_PAUSES_S = (0.9, 2.6)
UMS = ("um", "uh")
MARK = re.compile(r"\{(\w+)(?: ([^|}]*))?(?:\|([^}]*))?\}")
TAKE = re.compile(r"# part (\d+)(?: (goes, as good|goes|begun|either|never))?")


@dataclass
class Take:
    """What was said in one go. `part` is None for what is in no part of the script."""
    part: int | None
    standing: str
    sentences: list = field(default_factory=list)


@dataclass
class Screen:
    """What the screen shows from a sentence of a take on."""
    heading: str
    buttons: list
    numbers: list
    take: Take | None
    sentence: int


@dataclass
class Recording:
    takes: list = field(default_factory=list)
    screens: list = field(default_factory=list)


@dataclass
class Text:
    name: str
    voice: str = "af_heart"
    speed: float = 1.0
    has_camera: bool = True
    order: list = None
    silent: list = field(default_factory=list)
    fits: bool = True
    is_unchanged: bool = False
    scatter: tuple = None
    recordings: list = field(default_factory=lambda: [Recording()])
    never: list = field(default_factory=list)
    script: str = None


def read_text(path):
    text = Text(path.stem)
    lines = path.read_text("utf8").splitlines()
    for at, line in enumerate(lines):
        if line.startswith("== "):
            text.script = "\n".join(lines[at + 1:]).strip() if line == "== script" else None
            break
        if line.startswith("@"):
            read_setting(text, *line[1:].partition(" ")[::2])
        elif line.startswith("# "):
            text.recordings[-1].takes.append(read_take(line))
        elif line:
            text.recordings[-1].takes[-1].sentences.extend(SENTENCE_ENDS.split(line))
    else:
        text.script = script_of(text)
    for recording in text.recordings:
        for take in [take for take in recording.takes if take.standing == "never"]:
            text.never.append(take.part)
            recording.takes.remove(take)
    if text.scatter:
        scatter(text)
    return text


def read_setting(text, name, value):
    if name == "voice":
        text.voice, speed = value.split(" ")
        text.speed = float(speed)
    elif name == "camera":
        text.has_camera = value != "no"
    elif name == "order":
        text.order = [int(part) for part in value.split(" ")]
    elif name == "silent":
        text.silent = [int(part) for part in value.split(" ")]
    elif name == "unlike":
        text.fits = False
    elif name == "unchanged":
        text.is_unchanged = True
    elif name == "scatter":
        text.scatter = tuple(int(count) for count in value.split(" "))
    elif name == "recording":
        text.recordings.append(Recording())
    elif name == "screen":
        heading, *rest = [piece.strip() for piece in value.split("|")]
        buttons = [button for piece in rest for button in re.findall(r"\[([^\]]+)\]", piece)]
        recording = text.recordings[-1]
        take = recording.takes[-1] if recording.takes else None
        recording.screens.append(Screen(heading, buttons, [piece for piece in rest if "[" not in piece], take, len(take.sentences) if take else 0))
    else:
        raise ValueError(f"{text.name}: nobody knows @{name}")


def read_take(line):
    if line == "# extra":
        return Take(None, "extra")
    found = TAKE.fullmatch(line)
    if not found:
        raise ValueError(f"No take begins with: {line}")
    return Take(int(found[1]), found[2] or "stays")


def takes_of(text):
    return [take for recording in text.recordings for take in recording.takes]


def written(sentence):
    """A sentence as a founder writes it: without what goes, and with numbers as numbers."""
    def as_written(mark):
        kind, value, said = mark.groups()
        if kind in ("name", "number"):
            return value
        return said or value
    without = re.sub(r" ?\{(?:pause|meant) [^}]*\}", "", re.sub(r"\{(?:um|uh)\},? ?", "", sentence))
    plain = re.sub(r"\s+", " ", MARK.sub(as_written, without)).strip()
    return re.sub(r"(?:^|[.?!] )[a-z]", lambda begins: begins[0].upper(), plain)


def script_of(text):
    """The script of a text that has none of its own: what the takes that stay say, and what nobody said."""
    parts = {}
    for take in takes_of(text):
        if take.part is not None and (take.standing in ("stays", "never") or take.standing == "either" and take.part not in parts):
            parts.setdefault(take.part, []).extend(written(sentence) for sentence in take.sentences)
    return "\n\n".join(" ".join(parts[part]) for part in sorted(parts))


def paragraphs(script):
    return [part.strip() for part in re.split(r"\n\s*\n", script) if part.strip()]


def scatter(text):
    """Puts pauses behind sentences and ums before them, at the same places every time."""
    pauses, ums = text.scatter
    chance = random.Random(text.name)
    # The words that point at a button are left whole: they are what a zoom is aimed by.
    places = [(take, at) for take in takes_of(text) for at, sentence in enumerate(take.sentences) if "{" not in sentence]
    behind, before = chance.sample(places, pauses), chance.sample(places, ums)
    for take, at in before:
        sentence = take.sentences[at]
        first = sentence.split(" ")[0]
        after = sentence if first == "I" or first.startswith("I'") else sentence[0].lower() + sentence[1:]
        take.sentences[at] = f"{{{chance.choice(UMS)}}}, {after}"
    for take, at in behind:
        take.sentences[at] += f" {{pause {chance.uniform(*SCATTERED_PAUSES_S):.1f}}}"
