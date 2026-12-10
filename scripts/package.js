// Builds the release zips: dist/poe2-forum-classic-layout-<version>-chrome.zip and -firefox.zip.
// Both hold the same four files; the Firefox one gets the add-on ID Firefox requires in its manifest,
// so Chrome never sees a key it doesn't know.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const FILES = ['manifest.json', 'content.js', 'page-guard.js', 'styles.css'];
const FIREFOX = {
  gecko: {
    id: 'poe2-forum-classic-layout@alzucard',
    strict_min_version: '128.0', // content scripts in the page's own world ("world": "MAIN")
    data_collection_permissions: { required: ['none'] },
  },
};

// A plain zip of top-level files (deflate, no folders).
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const packed = zlib.deflateRawSync(data);
    const fileName = Buffer.from(name);
    const fields = (sig) => {
      const b = Buffer.alloc(sig === 0x04034b50 ? 30 : 46);
      b.writeUInt32LE(sig, 0);
      let o = 4;
      if (sig === 0x02014b50) { b.writeUInt16LE(20, o); o += 2; } // made by
      b.writeUInt16LE(20, o); // needed to extract
      b.writeUInt16LE(8, o + 4); // deflate
      b.writeUInt16LE(0x21, o + 8); // 1980-01-01, so the same files give the same zip
      b.writeUInt32LE(zlib.crc32(data), o + 10);
      b.writeUInt32LE(packed.length, o + 14);
      b.writeUInt32LE(data.length, o + 18);
      b.writeUInt16LE(fileName.length, o + 22);
      if (sig === 0x02014b50) b.writeUInt32LE(offset, 42);
      return b;
    };
    const local = Buffer.concat([fields(0x04034b50), fileName, packed]);
    centrals.push(Buffer.concat([fields(0x02014b50), fileName]));
    locals.push(local);
    offset += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const files = FILES.map((f) => [f, fs.readFileSync(path.join(ROOT, f))]);
const withManifest = (m) => files.map(([f, data]) => [f, f === 'manifest.json' ? Buffer.from(JSON.stringify(m, null, 2) + '\n') : data]);

fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
for (const [browser, m] of [['chrome', manifest], ['firefox', { ...manifest, browser_specific_settings: FIREFOX }]]) {
  const out = path.join(ROOT, 'dist', `poe2-forum-classic-layout-${manifest.version}-${browser}.zip`);
  fs.writeFileSync(out, zip(withManifest(m)));
  console.log(path.relative(ROOT, out));
}
