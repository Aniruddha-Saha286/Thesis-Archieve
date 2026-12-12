const { randomUUID } = require('node:crypto');
const cloudinary = require('cloudinary').v2;

const prefix = 'thesis_vault/student_ids/';
const formats = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

function uploadOptions(mime) {
  const format = formats[mime];
  if (!format) throw new Error('Invalid student document format');
  return {
    public_id: prefix + randomUUID() + (format === 'pdf' ? '.pdf' : '-' + format),
    resource_type: format === 'pdf' ? 'raw' : 'image',
    type: 'authenticated',
    overwrite: false,
  };
}

// Normalize legacy delivery URLs only for this account and the dedicated ID folder.
function documentId(reference, cloudName = process.env.CLOUDINARY_CLOUD_NAME) {
  let id = reference;
  if (typeof id !== 'string') return null;
  if (id.startsWith('https://') || id.startsWith('http://')) {
    let url;
    try { url = new URL(id); } catch { return null; }
    if (url.hostname !== 'res.cloudinary.com' || url.username || url.password || url.port) return null;
    const [, account, resource, delivery, ...parts] = url.pathname.split('/');
    if (account !== cloudName || !['image', 'raw'].includes(resource) || !['authenticated', 'upload'].includes(delivery)) return null;
    if (/^v\d+$/.test(parts[0])) parts.shift();
    id = parts.join('/');
    if (resource === 'image') id = id.replace(/\.(jpe?g|png|webp)$/i, '');
  }
  return /^thesis_vault\/student_ids\/[a-zA-Z0-9_.-]+$/.test(id) && !/\/\.{1,2}$/.test(id) ? id : null;
}

async function viewDocument(reference, cloud = cloudinary) {
  const id = documentId(reference);
  if (!id) return null;
  const match = id.slice(prefix.length).match(/^[0-9a-f-]{36}(?:-(jpg|png|webp)|\.(pdf))$/);
  let format = match && (match[1] || match[2]);
  if (!format) {
    // Earlier records contain only an asset ID, sometimes without a file extension.
    for (const resource_type of ['image', 'raw']) {
      try {
        const asset = await cloud.api.resource(id, { type: 'authenticated', resource_type });
        format = resource_type === 'raw' ? 'pdf' : asset.format;
        break;
      } catch (err) { if (err.http_code !== 404) throw err; }
    }
  }
  if (!Object.values(formats).includes(format)) return null;
  const expiresInSeconds = 600;
  const documentUrl = cloud.utils.private_download_url(id, format, {
    resource_type: format === 'pdf' ? 'raw' : 'image',
    type: 'authenticated', expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
  });
  return { documentUrl, expiresInSeconds, format };
}

async function removeDocument(reference, cloud = cloudinary) {
  const id = documentId(reference);
  if (!id) throw new Error('Unrecognized student document reference');
  for (const type of ['authenticated', 'upload']) {
    for (const resource_type of (id.endsWith('.pdf') ? ['raw', 'image'] : ['image', 'raw'])) {
      const { result } = await cloud.uploader.destroy(id, { resource_type, type, invalidate: true });
      if (result === 'ok') return;
      if (result !== 'not found') throw new Error('Student document removal failed');
    }
  }
}

module.exports = { prefix, uploadOptions, documentId, viewDocument, removeDocument };
