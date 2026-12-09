"""Windows integration test. Run python native/tests/test_converter.py from any directory."""
import base64
import json
import os
from pathlib import Path
import random
import re
import struct
import subprocess
import tempfile
import zlib


CHUNK = 192 * 1024
NATIVE = Path(__file__).resolve().parents[1]


def request(host, **fields):
    frame = json.dumps(fields).encode()
    host.stdin.write(struct.pack('<I', len(frame)) + frame)
    host.stdin.flush()
    size, = struct.unpack('<I', host.stdout.read(4))
    assert 0 < size <= 1024 * 1024
    return json.loads(host.stdout.read(size))


def launch(exe):
    return subprocess.Popen([exe], stdin=subprocess.PIPE, stdout=subprocess.PIPE)


def finish(host):
    host.stdin.close()
    assert host.wait(timeout=10) == 0
    host.stdout.close()


def fixture(directory, office):
    # Noise keeps the real output PDF above the native-message chunk boundary.
    randomizer = random.Random(42)
    width = 680
    raw = b''.join(b'\x00' + bytes(randomizer.getrandbits(8) for _ in range(width * 3)) for _ in range(width))

    def png_chunk(name, content):
        return struct.pack('>I', len(content)) + name + content + struct.pack('>I', zlib.crc32(name + content))

    image = b'\x89PNG\r\n\x1a\n' + png_chunk(b'IHDR', struct.pack('>IIBBBBB', width, width, 8, 2, 0, 0, 0))
    image += png_chunk(b'IDAT', zlib.compress(raw)) + png_chunk(b'IEND', b'')
    fodp = directory / 'slides.fodp'
    fodp.write_text('''<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
 xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
 xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"
 office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.presentation">
 <office:body><office:presentation><draw:page draw:name="Visible"><draw:frame svg:width="15cm" svg:height="15cm"><draw:image>
 <office:binary-data>''' + base64.b64encode(image).decode() + '''</office:binary-data></draw:image></draw:frame></draw:page>
 <draw:page draw:name="Hidden" presentation:visibility="hidden"><draw:frame svg:width="10cm" svg:height="3cm"><draw:text-box><text:p>Hidden slide</text:p></draw:text-box></draw:frame></draw:page>
 </office:presentation></office:body></office:document>''', encoding='utf-8')
    for fmt in ('pptx:Impress MS PowerPoint 2007 XML', 'ppt:MS PowerPoint 97'):
        subprocess.run([office, '-env:UserInstallation=' + (directory / 'profile').as_uri(), '--headless', '--infilter=OpenDocument Presentation Flat XML',
                        '--convert-to', fmt, '--outdir', directory, fodp], check=True, timeout=90)


def round_trip(exe, path):
    data = path.read_bytes()
    with launch(exe) as host:
        assert request(host, op='start', format=path.suffix[1:], size=len(data)) == {'ok': True}
        for offset in range(0, len(data), CHUNK):
            block = base64.b64encode(data[offset:offset + CHUNK]).decode()
            assert request(host, op='write', data=block) == {'ok': True}
        reply = request(host, op='convert')
        assert reply['ok'], reply
        output = bytearray()
        while len(output) < reply['size']:
            chunk = request(host, op='read')
            block = base64.b64decode(chunk['data'], validate=True)
            assert 0 < len(block) <= CHUNK
            output.extend(block)
        assert len(output) == reply['size'] and output.startswith(b'%PDF-') and b'%%EOF' in output[-100:]
        # LibreOffice writes plain page dictionaries in the resulting PDF.
        assert len(re.findall(rb'/Type\s*/Page\b', output)) == 2, 'Missing hidden slide'
        finish(host)
        print(f'{path.suffix}: {len(data)} input bytes, {len(output)} PDF bytes, two slides')
        return len(output)


def main():
    root = Path(os.environ['SystemRoot']) / 'Microsoft.NET'
    compiler = next(p for p in (root / 'Framework64/v4.0.30319/csc.exe', root / 'Framework/v4.0.30319/csc.exe') if p.exists())
    office = next(Path(os.environ[key]) / 'LibreOffice/program/soffice.com' for key in ('ProgramFiles', 'ProgramFiles(x86)')
                  if key in os.environ and (Path(os.environ[key]) / 'LibreOffice/program/soffice.com').exists())
    def handle_invalid(exe, messages):
        with launch(exe) as host:
            for fields in messages[:-1]:
                assert request(host, **fields)['ok']
            assert request(host, **messages[-1])['ok'] is False
            finish(host)

    with tempfile.TemporaryDirectory() as scratch:
        directory = Path(scratch)
        exe = directory / 'Converter.exe'
        subprocess.run([compiler, '/nologo', '/reference:System.Web.Extensions.dll', '/out:' + str(exe), NATIVE / 'Converter.cs'], check=True)
        for invalid in (dict(op='read'), dict(op='start', size=1, format='../ppt'), dict(op='start', size=-1, format='ppt'),
                        dict(op='start', size=128 * 1024 * 1024 + 1, format='pptx')):
            handle_invalid(exe, [invalid])
        start = dict(op='start', size=1, format='ppt')
        for invalid in (dict(op='convert'), dict(op='write', data='?'), dict(op='write', data='YWI='), start):
            handle_invalid(exe, [start, invalid])
        fixture(directory, office)
        sizes = [round_trip(exe, directory / ('slides.' + fmt)) for fmt in ('pptx', 'ppt')]
        assert max(sizes) > CHUNK, 'Fixture must exercise multi-chunk PDF reads'
        print('Native host protocol tests passed.')


if __name__ == '__main__':
    main()
