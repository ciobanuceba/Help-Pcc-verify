const express = require('express');
const path = require('path');

const app = express();
app.use(express.json({ limit: '22mb' }));
app.use(express.static(__dirname));

const OWNER = 'ciobanuceba';
const REPO = 'Help-Pcc-verify';
const BRANCH = 'main';
const FILES = {
  police: 'uploads/police-clearance.pdf',
  apostille: 'uploads/apostille.pdf'
};

function authorized(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  let decoded = '';
  try { decoded = Buffer.from(header.slice(6), 'base64').toString('utf8'); } catch {}
  const split = decoded.indexOf(':');
  if (split < 0) return false;
  const id = decoded.slice(0, split);
  const password = decoded.slice(split + 1);
  return id === process.env.ADMIN_ID && password === process.env.ADMIN_PASSWORD;
}
function adminOnly(req, res, next) {
  if (!process.env.ADMIN_ID || !process.env.ADMIN_PASSWORD || !authorized(req)) {
    res.set('WWW-Authenticate', 'Basic realm="StageDoc Admin"');
    return res.status(401).json({ error: 'Admin login required' });
  }
  next();
}
function githubHeaders() {
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not configured');
  return {
    Authorization: 'Bearer ' + process.env.GITHUB_TOKEN,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}
async function getGithubFile(filePath) {
  const url = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}?ref=${BRANCH}`;
  const response = await fetch(url, { headers: githubHeaders() });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub read failed: ' + response.status);
  return response.json();
}
app.get('/api/pdf/:record', async (req, res) => {
  const filePath = FILES[req.params.record];
  if (!filePath) return res.status(404).send('Unknown drama-prop record');
  try {
    const file = await getGithubFile(filePath);
    if (!file || !file.content) return res.status(404).send('No PDF uploaded yet for this drama prop.');
    const buffer = Buffer.from(file.content.replace(/\n/g, ''), 'base64');
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', 'inline; filename="' + path.basename(filePath) + '"');
    res.set('Cache-Control', 'no-store');
    res.send(buffer);
  } catch (error) {
    res.status(502).send('Unable to load the PDF from GitHub.');
  }
});
app.post('/api/upload/:record', adminOnly, async (req, res) => {
  const filePath = FILES[req.params.record];
  if (!filePath) return res.status(404).json({ error: 'Unknown upload category' });
  const encoded = req.body && req.body.fileBase64;
  if (typeof encoded !== 'string' || !encoded.startsWith('JVBERi0')) {
    return res.status(400).json({ error: 'Please select a valid PDF file.' });
  }
  if (encoded.length > 21 * 1024 * 1024) {
    return res.status(413).json({ error: 'PDF is too large. Maximum upload size is about 15 MB.' });
  }
  try {
    const existing = await getGithubFile(filePath);
    const payload = {
      message: 'Upload ' + req.params.record + ' drama prop PDF',
      content: encoded,
      branch: BRANCH
    };
    if (existing && existing.sha) payload.sha = existing.sha;
    const response = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`, {
      method: 'PUT',
      headers: { ...githubHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'GitHub upload failed');
    res.json({ ok: true, message: 'PDF uploaded and saved to GitHub.' });
  } catch (error) {
    res.status(502).json({ error: 'Upload failed. Check the GitHub token permissions and try again.' });
  }
});
app.get('/healthz', (_req, res) => res.json({ ok: true }));
const port = process.env.PORT || 10000;
app.listen(port, '0.0.0.0', () => console.log('StageDoc app listening on ' + port));
