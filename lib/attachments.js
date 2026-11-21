const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const DIRECTORY = '.meeting-room/attachments';
const MAX_BYTES = 10 * 1024 * 1024;
const PNG_HEADER = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG_HEADER = Buffer.from('ffd8ff', 'hex');

function saveAttachments(project, images = []) {
  if (!Array.isArray(images) || images.length > 4) throw new Error('Attach up to four images.');
  if (!images.length) return [];
  if (!project) throw new Error('Start a meeting before attaching images.');

  let total = 0;
  const files = images.map((image) => {
    const url = image?.dataUrl;
    const match = typeof url === 'string' && /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
    if (!match) throw new Error('Attachments must be PNG or JPEG images.');
    const [, type, base64] = match;
    const bytes = Buffer.from(base64, 'base64');
    const header = type === 'png' ? PNG_HEADER : JPEG_HEADER;
    if (bytes.toString('base64') !== base64 || !bytes.subarray(0, header.length).equals(header)) {
      throw new Error('An attachment is not a valid PNG or JPEG.');
    }
    total += bytes.length;
    if (total > MAX_BYTES) throw new Error('Attachments must total 10 MB or less.');
    return { relative: `${DIRECTORY}/${randomUUID()}.${type === 'jpeg' ? 'jpg' : type}`, bytes };
  });

  let folder = project;
  for (const segment of DIRECTORY.split('/')) {
    folder = path.join(folder, segment);
    try { fs.mkdirSync(folder); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    if (!fs.lstatSync(folder).isDirectory()) throw new Error('The attachment folder must be a local directory.');
  }

  const saved = [];
  try {
    for (const { relative, bytes } of files) {
      const fd = fs.openSync(path.join(project, relative), 'wx');
      saved.push(relative);
      try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
    }
  } catch (err) {
    for (const relative of saved) fs.rmSync(path.join(project, relative), { force: true });
    throw err;
  }
  return saved;
}

module.exports = { DIRECTORY, saveAttachments };
