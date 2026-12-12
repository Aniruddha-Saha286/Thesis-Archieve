const assert = require('node:assert/strict');
const { uploadOptions, documentId, viewDocument } = require('../services/studentDocumentStorage');
const { protectStudentDocuments } = require('../scripts/protectStudentDocuments');

async function runDocumentSecurityTests() {
  const id = 'thesis_vault/student_ids/fixture';
  assert.equal(documentId('https://res.cloudinary.com/test/image/upload/v2/' + id + '.png', 'test'), id);
  assert.equal(documentId('https://res.cloudinary.com/other/image/upload/' + id, 'test'), null);
  assert.equal(documentId('thesis_vault/theses/fixture'), null);
  for (const [mime, format] of [['application/pdf', 'pdf'], ['image/png', 'png']]) {
    const options = uploadOptions(mime);
    assert.equal(options.type, 'authenticated');
    const now = Math.floor(Date.now() / 1000);
    const doc = await viewDocument(options.public_id, { utils: {
      private_download_url(publicId, outputFormat, access) {
        assert.equal(publicId, options.public_id);
        assert.equal(outputFormat, format);
        assert.equal(access.type, 'authenticated');
        assert.equal(access.resource_type, options.resource_type);
        assert(Math.abs(access.expires_at - now - 600) <= 1);
        return 'signed-test-link';
      },
    } });
    assert.equal(doc.documentUrl, 'signed-test-link');
  }
  const calls = [];
  const client = {
    api: { resources: async ({ prefix, type, resource_type }) => {
      assert.equal(prefix, 'thesis_vault/student_ids/');
      assert.equal(type, 'upload');
      return { resources: [{ public_id: prefix + resource_type }] };
    } },
    uploader: { rename: async (from, to, opts) => {
      assert.equal(from, to);
      assert.equal(opts.to_type, 'authenticated');
      assert.equal(opts.invalidate, true);
      assert.equal(opts.overwrite, false);
      calls.push(opts.resource_type);
    } },
  };
  await protectStudentDocuments(client);
  assert.deepEqual(calls, []);
  await protectStudentDocuments(client, true);
  assert.deepEqual(calls, ['image', 'raw']);
}

module.exports = { runDocumentSecurityTests };
