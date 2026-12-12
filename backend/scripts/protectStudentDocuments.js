// From backend: node scripts/protectStudentDocuments.js [--apply]
// Dry run by default. Only the dedicated identity-document folder is in scope.
const cloud = require('cloudinary').v2;
const { prefix } = require('../services/studentDocumentStorage');

async function protectStudentDocuments(client, apply = false) {
  const assets = [];
  for (const resource_type of ['image', 'raw']) {
    let next_cursor;
    do {
      const page = await client.api.resources({ type: 'upload', resource_type, prefix, max_results: 500, next_cursor });
      for (const asset of page.resources) {
        if (!asset.public_id.startsWith(prefix)) throw new Error('Unexpected asset outside the document folder');
        assets.push({ id: asset.public_id, resource_type });
      }
      next_cursor = page.next_cursor;
    } while (next_cursor);
  }
  console.log(`Found ${assets.length} public student document assets.`);
  if (apply) {
    for (const { id, resource_type } of assets) {
      await client.uploader.rename(id, id, { type: 'upload', to_type: 'authenticated', resource_type, overwrite: false, invalidate: true });
    }
    console.log(`Protected ${assets.length} assets and requested invalidation of old delivery URLs.`);
  }
}

if (require.main === module) {
  require('dotenv').config({ path: require('path').join(__dirname, '../.env'), quiet: true });
  cloud.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
  protectStudentDocuments(cloud, process.argv.includes('--apply')).catch(() => {
    console.error('Storage inventory or migration failed. Check credentials and provider logs, then rerun the inventory.');
    process.exitCode = 1;
  });
}
module.exports = { protectStudentDocuments };
