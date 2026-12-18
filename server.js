const express = require('express');
const path = require('path');
const app = express();

app.use(express.json({ limit: '22mb' }));

const OWNER = 'ciobanuceba';
const REPO = 'Help-Pcc-verify';
const BRANCH = 'main';
const PDF_PATHS = {
  police: 'uploads/police-clearance.pdf',
  apostille: 'uploads/apostille.pdf'
};

// Serve the admin page at the friendly /admin URL.
app.get('/admin', requireAdmin, (_req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});
app.use(express.static(__dirname));

function getBasicCredentials(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon < 0) return null;
    return [decoded.slice(0, colon), decoded.slice(colon + 1)];
  } catch { return null; }
}
function requireAdmin(req, res, next) {
  const pair = getBasicCredentials(req);
  if (!pair || pair[0] !== process.env.ADMIN_ID || pair[1] !== process.env.ADMIN_PASSWORD) {
    res.set('WWW-Authenticate', 'Basic realm="StageDoc Admin"');
    return res.status(401).send('Admin login required');
  }
  next();
}
function githubHeaders() {
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN missing');
  return {
    Authorization: 'Bearer ' + process.env.GITHUB_TOKEN,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}
async function readGithubPdf(filePath) {
  // The GitHub Contents API may omit inline content for files larger than 1 MB.
  // Fetch the committed PDF bytes directly from the repository's raw file endpoint.
  const url = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${filePath}`;
  const response = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub raw file request returned ' + response.status);
  const arrayBuffer = await response.arrayBuffer();
  const pdf = Buffer.from(arrayBuffer);
  if (pdf.length < 5 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('Repository file is not a valid PDF');
  }
  return pdf;
}
app.get('/api/pdf/:record', async (req, res) => {
  const filePath = PDF_PATHS[req.params.record];
  if (!filePath) return res.status(404).send('Unknown drama-prop PDF.');
  try {
    const pdf = await readGithubPdf(filePath);
    if (!pdf) return res.status(404).send('No PDF uploaded yet for this drama prop.');
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="' + path.basename(filePath) + '"',
      'Cache-Control': 'no-store'
    });
    res.send(pdf);
  } catch (error) {
    console.error(error.message);
    res.status(502).send('PDF is temporarily unavailable. Please try again later.');
  }
});
const IMAGE_EXTENSIONS = ['png', 'jpg', 'webp'];
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
function imagePath(record, ext) { return `uploads/${record}-image.${ext}`; }
async function getGithubFileInfo(filePath) {
  const url = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}?ref=${BRANCH}`;
  const response = await fetch(url, { headers: githubHeaders() });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub file lookup failed: ' + response.status);
  return response.json();
}
async function removeGithubFile(filePath, sha, message) {
  const url = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`;
  const response = await fetch(url, {
    method: 'DELETE',
    headers: { ...githubHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, sha, branch: BRANCH })
  });
  if (!response.ok) throw new Error('GitHub delete failed: ' + response.status);
}
app.get('/api/image/:record', async (req, res) => {
  const record = req.params.record;
  if (!PDF_PATHS[record]) return res.status(404).send('Unknown drama-prop image.');
  try {
    for (const ext of IMAGE_EXTENSIONS) {
      const info = await getGithubFileInfo(imagePath(record, ext));
      if (!info) continue;
      const raw = await fetch(`https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${imagePath(record, ext)}`);
      if (!raw.ok) throw new Error('Image download failed: ' + raw.status);
      res.set({ 'Content-Type': IMAGE_TYPES[ext], 'Cache-Control': 'no-store' });
      return res.send(Buffer.from(await raw.arrayBuffer()));
    }
    return res.status(404).send('No image uploaded for this drama prop yet.');
  } catch (error) {
    console.error(error.message);
    res.status(502).send('Image is temporarily unavailable.');
  }
});
app.post('/api/upload-image/:record', requireAdmin, async (req, res) => {
  const record = req.params.record;
  if (!PDF_PATHS[record]) return res.status(404).json({ error: 'Unknown upload type.' });
  const { fileBase64, mimeType } = req.body || {};
  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : null;
  if (!ext || typeof fileBase64 !== 'string' || !fileBase64.length) {
    return res.status(400).json({ error: 'Choose a JPG, PNG, or WEBP image.' });
  }
  if (fileBase64.length > 14 * 1024 * 1024) return res.status(413).json({ error: 'Image must be 10 MB or smaller.' });
  try {
    const headers = githubHeaders();
    for (const oldExt of IMAGE_EXTENSIONS) {
      const oldPath = imagePath(record, oldExt);
      const old = await getGithubFileInfo(oldPath);
      if (old) await removeGithubFile(oldPath, old.sha, 'Replace ' + record + ' drama prop image');
    }
    const target = imagePath(record, ext);
    const existing = await getGithubFileInfo(target);
    const payload = { message: 'Upload ' + record + ' drama prop image', content: fileBase64, branch: BRANCH };
    if (existing) payload.sha = existing.sha;
    const saved = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${target}`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await saved.json();
    if (!saved.ok) throw new Error(result.message || 'Image upload failed');
    res.json({ ok: true, message: 'Image saved.' });
  } catch (error) {
    console.error(error.message);
    res.status(502).json({ error: 'Image upload failed. Check GitHub token permissions.' });
  }
});
app.delete('/api/image/:record', requireAdmin, async (req, res) => {
  const record = req.params.record;
  if (!PDF_PATHS[record]) return res.status(404).json({ error: 'Unknown upload type.' });
  try {
    let deleted = false;
    for (const ext of IMAGE_EXTENSIONS) {
      const filePath = imagePath(record, ext);
      const file = await getGithubFileInfo(filePath);
      if (file) {
        await removeGithubFile(filePath, file.sha, 'Delete ' + record + ' drama prop image');
        deleted = true;
      }
    }
    res.json({ ok: true, message: deleted ? 'Image deleted.' : 'No image stored.' });
  } catch (error) {
    console.error(error.message);
    res.status(502).json({ error: 'Could not delete image.' });
  }
});
app.get('/api/status/:record', requireAdmin, async (req, res) => {
  const filePath = PDF_PATHS[req.params.record];
  if (!filePath) return res.status(404).json({ error: 'Unknown PDF type.' });
  try {
    const url = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}?ref=${BRANCH}`;
    const response = await fetch(url, { headers: githubHeaders() });
    if (response.status === 404) return res.json({ exists: false });
    if (!response.ok) throw new Error('GitHub status request returned ' + response.status);
    const data = await response.json();
    res.json({ exists: true, name: data.name, size: data.size });
  } catch (error) {
    console.error(error.message);
    res.status(502).json({ error: 'Could not check PDF status.' });
  }
});
app.delete('/api/pdf/:record', requireAdmin, async (req, res) => {
  const filePath = PDF_PATHS[req.params.record];
  if (!filePath) return res.status(404).json({ error: 'Unknown PDF type.' });
  try {
    const headers = githubHeaders();
    const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`;
    const current = await fetch(apiUrl + '?ref=' + BRANCH, { headers });
    if (current.status === 404) return res.json({ ok: true, message: 'No PDF is currently stored.' });
    if (!current.ok) throw new Error('Could not find current PDF');
    const file = await current.json();
    const removed = await fetch(apiUrl, {
      method: 'DELETE',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Delete ' + req.params.record + ' drama prop PDF',
        sha: file.sha,
        branch: BRANCH
      })
    });
    const result = await removed.json();
    if (!removed.ok) throw new Error(result.message || 'GitHub delete failed');
    res.json({ ok: true, message: 'PDF deleted from the current repository branch.' });
  } catch (error) {
    console.error(error.message);
    res.status(502).json({ error: 'GitHub could not delete the PDF. Check token permissions.' });
  }
});
app.post('/api/upload/:record', requireAdmin, async (req, res) => {
  const filePath = PDF_PATHS[req.params.record];
  if (!filePath) return res.status(404).json({ error: 'Unknown upload type.' });
  const encoded = req.body && req.body.fileBase64;
  if (typeof encoded !== 'string' || !encoded.startsWith('JVBERi0')) {
    return res.status(400).json({ error: 'Please choose a valid PDF file.' });
  }
  if (encoded.length > 21 * 1024 * 1024) {
    return res.status(413).json({ error: 'PDF must be 15 MB or smaller.' });
  }
  try {
    const headers = githubHeaders();
    const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`;
    const current = await fetch(apiUrl + '?ref=' + BRANCH, { headers });
    let sha;
    if (current.ok) sha = (await current.json()).sha;
    else if (current.status !== 404) throw new Error('Could not check existing PDF');
    const payload = {
      message: 'Upload ' + req.params.record + ' drama prop PDF',
      content: encoded,
      branch: BRANCH
    };
    if (sha) payload.sha = sha;
    const saved = await fetch(apiUrl, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await saved.json();
    if (!saved.ok) throw new Error(result.message || 'GitHub upload failed');
    res.json({ ok: true, message: 'PDF saved to GitHub.' });
  } catch (error) {
    console.error(error.message);
    res.status(502).json({ error: 'GitHub upload failed. Check the repository token permissions.' });
  }
});
app.get('/healthz', (_req, res) => res.json({ ok: true }));
const port = process.env.PORT || 10000;
app.listen(port, '0.0.0.0', () => console.log('StageDoc service running on ' + port));
