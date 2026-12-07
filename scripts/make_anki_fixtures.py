"""Build the .apkg files the Anki import tests read, with Anki's own library.

    python -m venv ankienv && ankienv/Scripts/python -m pip install anki
    ankienv/Scripts/python -I scripts/make_anki_fixtures.py src/lib/anki/fixtures

Writes new.apkg (Anki 2.1.50+ format: zstd collection.anki21b, protobuf media list) and
legacy.apkg ("Support older Anki versions": collection.anki21, JSON media list).
"""

import os
import shutil
import struct
import sys
import tempfile
import zlib

from anki.collection import Collection, ExportAnkiPackageOptions, DeckIdLimit


def png(path, rgb):
    """A 160x120 PNG, checkered in the colour and paper, stdlib only."""
    w, h = 160, 120
    paper = (240, 234, 220)
    raw = b''.join(b'\x00' + b''.join(bytes(rgb if (x // 20 + y // 20) % 2 else paper) for x in range(w)) for y in range(h))

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xFFFFFFFF)

    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
    data += chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(data)


def build(work):
    col = Collection(os.path.join(work, 'collection.anki2'))
    for name, rgb in [('cat.png', (200, 120, 60)), ('map of japan.png', (60, 120, 200)), ('_template-bg.png', (1, 2, 3))]:
        png(os.path.join(work, name), rgb)
        col.media.add_file(os.path.join(work, name))
    with open(os.path.join(work, 'hello.mp3'), 'wb') as f:
        f.write(b'ID3fake')
    col.media.add_file(os.path.join(work, 'hello.mp3'))

    root = col.decks.id('Biology')
    cells = col.decks.id('Biology::Cells')
    organelles = col.decks.id('Biology::Cells::Organelles')
    words = col.decks.id('Biology::Words')

    def add(model_name, deck, **fields):
        model = col.models.by_name(model_name)
        note = col.new_note(model)
        for key, value in fields.items():
            note[key.replace('_', ' ')] = value
        col.add_note(note, deck)
        return note

    add('Basic', root, Front='What is a <b>cell</b>?', Back='The smallest unit of life.<br>Found in <i>every</i> organism.')
    add('Basic', root, Front='Photo: <img src="cat.png">', Back='A cat&nbsp;&amp; friends [sound:hello.mp3]')
    add('Basic', cells, Front='Price of a microscope', Back='About $300, or \\(x^2\\) dollars')
    add('Basic (and reversed card)', cells, Front='mitochondria', Back='the power plant of the cell')
    add('Basic (optional reversed card)', words, Front='ribosome', Back='makes proteins', Add_Reverse='y')
    add('Basic (optional reversed card)', words, Front='nucleus', Back='holds the DNA')
    add('Basic (type in the answer)', words, Front='Capital of Japan?', Back='Tokyo')
    add('Cloze', organelles, Text='{{c1::Paris}} is the capital of {{c2::France::country}}.', Back_Extra='<img src="map of japan.png"> a map')
    add('Cloze', organelles, Text='<div>The {{c1::nucleus}}</div><div>holds DNA</div>', Back_Extra='')

    # A custom note type with three fields, a conditional, a hint, furigana and a script.
    mm = col.models
    vocab = mm.new('Vocab (custom)')
    for name in ['Word', 'Reading', 'Meaning', 'Notes']:
        mm.add_field(vocab, mm.new_field(name))
    t = mm.new_template('Recognise')
    t['qfmt'] = '<div class="big">{{Word}}</div><script>console.log(1)</script>'
    t['afmt'] = '{{FrontSide}}<hr id=answer>{{furigana:Reading}}<br>{{Meaning}}{{#Notes}}<br>{{hint:Notes}}{{/Notes}}'
    mm.add_template(vocab, t)
    vocab['css'] = '.big { font-size: 40px; background: url("_template-bg.png") }'
    mm.add(vocab)
    add('Vocab (custom)', words, Word='猫', Reading='猫[ねこ]', Meaning='cat', Notes='Says <u>meow</u>')
    add('Vocab (custom)', words, Word='犬', Reading='犬[いぬ]', Meaning='dog', Notes='')

    # A long field, so the database needs overflow pages.
    long_text = ' '.join(f'word{i}' for i in range(1500))
    add('Basic', organelles, Front='A long card', Back=long_text)

    # Many notes sharing one image, so the notes table spans many pages.
    for i in range(300):
        add('Basic', organelles, Front=f'Question {i}', Back=f'Answer {i} <img src="cat.png">')

    # Anki's own image occlusion: comes over as a plain card with its image.
    col.add_image_occlusion_notetype()
    io = col.models.by_name('Image Occlusion')
    col.decks.select(cells)
    col.add_image_occlusion_note(
        io['id'], os.path.join(work, 'cat.png'),
        '{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.4:oi=1}}', 'Label the cat', 'Extra notes', [])
    return col, root


def export(col, root, out, legacy):
    options = ExportAnkiPackageOptions(with_scheduling=False, with_deck_configs=False, with_media=True, legacy=legacy)
    col.export_anki_package(out_path=out, options=options, limit=DeckIdLimit(root))


def main():
    out_dir = sys.argv[1]
    os.makedirs(out_dir, exist_ok=True)
    work = tempfile.mkdtemp()
    try:
        col, root = build(work)
        export(col, root, os.path.abspath(os.path.join(out_dir, 'new.apkg')), legacy=False)
        export(col, root, os.path.abspath(os.path.join(out_dir, 'legacy.apkg')), legacy=True)
        col.close()
    finally:
        shutil.rmtree(work, ignore_errors=True)
    for name in ['new.apkg', 'legacy.apkg']:
        print(name, os.path.getsize(os.path.join(out_dir, name)))


if __name__ == '__main__':
    main()
