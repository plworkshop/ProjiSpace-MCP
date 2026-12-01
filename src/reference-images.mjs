import { WorkspaceError } from './workspace.mjs';
import plugin from '../package.json' with { type: 'json' };

const commonsHost = 'commons.wikimedia.org';
const maxImageSize = 5 * 1024 * 1024;
const imageTypes = new Map([
  ['image/jpeg', { extension: 'jpg', valid: bytes => bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) }],
  ['image/png', { extension: 'png', valid: bytes => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) }],
  ['image/webp', { extension: 'webp', valid: bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' }],
  ['image/gif', { extension: 'gif', valid: bytes => ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)) }],
]);

function mediaUrl(value, host, prefix) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  return url?.origin === `https://${host}` && !url.username && !url.password && url.pathname.startsWith(prefix) ? url.href : null;
}

async function request(url, accept, signal) {
  const timeout = AbortSignal.timeout(8000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await fetch(url, { redirect: 'error', signal: requestSignal, headers: {
      accept, 'user-agent': `ProjiSpaceMCP/${plugin.version} (+https://plworkshop.xyz)`,
    } });
  } catch (error) {
    signal?.throwIfAborted();
    throw new WorkspaceError('Could not reach Wikimedia Commons. Try again in a moment.', { cause: error });
  }
  if (!response.ok) {
    await response.body?.cancel();
    const message = [429, 503].includes(response.status) ? 'Wikimedia Commons is temporarily limiting requests. Try again later.'
      : `Wikimedia Commons returned HTTP ${response.status}.`;
    throw new WorkspaceError(message);
  }
  return response;
}

function imageResult(page) {
  const file = page.imageinfo?.[0];
  if (file?.mediatype !== 'BITMAP' || !Number.isInteger(page.pageid)) return null;
  const thumb = imageTypes.has(file.thumbmime ?? file.mime) && mediaUrl(file.thumburl, 'upload.wikimedia.org', '/wikipedia/commons/');
  const original = imageTypes.has(file.mime) && file.size <= maxImageSize && mediaUrl(file.url, 'upload.wikimedia.org', '/wikipedia/commons/');
  const imageUrl = thumb || original;
  const sourceUrl = mediaUrl(file.descriptionurl, commonsHost, '/wiki/File:');
  if (!imageUrl || !sourceUrl) return null;
  return {
    pageId: page.pageid,
    title: page.title.replace(/^File:/, ''),
    imageUrl,
    sourceUrl,
    license: file.extmetadata?.LicenseShortName?.value ?? null,
  };
}

async function findImages(params, signal) {
  const url = new URL(`https://${commonsHost}/w/api.php`);
  url.search = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2',
    prop: 'imageinfo', iiprop: 'url|mime|thumbmime|size|mediatype|extmetadata', iiurlwidth: '1280',
    iiextmetadatafilter: 'LicenseShortName', ...params });
  const response = await request(url, 'application/json', signal);
  let result;
  try {
    result = await response.json();
  } catch (error) {
    signal?.throwIfAborted();
    throw new WorkspaceError('Wikimedia Commons did not return a complete search response.', { cause: error });
  }
  if (result.error) throw new WorkspaceError('Wikimedia Commons could not process the image lookup. Try a shorter search.');
  return (result.query?.pages ?? []).sort((a, b) => a.index - b.index).map(imageResult).filter(Boolean);
}

export async function searchReferenceImages({ query, limit }, { signal }) {
  const items = await findImages({ generator: 'search', gsrnamespace: '6', gsrlimit: String(limit),
    gsrsearch: `${query} filetype:bitmap` }, signal);
  return { provider: 'Wikimedia Commons', items };
}

async function downloadImage(image, signal) {
  const response = await request(image.imageUrl, 'image/jpeg,image/png,image/webp,image/gif', signal);
  const mime = response.headers.get('content-type')?.split(';')[0].trim();
  const format = imageTypes.get(mime);
  if (!format || !response.body || Number(response.headers.get('content-length')) > maxImageSize) {
    await response.body?.cancel();
    throw new WorkspaceError('The Wikimedia file must be JPG, PNG, WebP or GIF and at most 5 MB.');
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxImageSize) throw new WorkspaceError('The Wikimedia image exceeds the 5 MB limit.');
      chunks.push(chunk);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError('The Wikimedia image download was interrupted.', { cause: error });
  }
  const bytes = Buffer.concat(chunks, size);
  if (!format.valid(bytes)) throw new WorkspaceError('The file content does not match its image format.');
  return { ...image, bytes, mime, extension: format.extension };
}

export async function saveReferenceImages(workspace, { projectId, pageIds }, { signal }, verifyLocation) {
  const project = workspace.requireProject(projectId);
  const images = await findImages({ pageids: [...new Set(pageIds)].join('|'), redirects: '1' }, signal);
  const byId = new Map(images.map(image => [image.pageId, image]));
  const items = [];
  const failed = [];
  for (const pageId of new Set(pageIds)) {
    signal?.throwIfAborted();
    const image = byId.get(pageId);
    if (!image) {
      failed.push({ pageId, error: 'No supported Wikimedia image is available for this result.' });
      continue;
    }
    try {
      const downloaded = await downloadImage(image, signal);
      signal?.throwIfAborted();
      verifyLocation?.();
      items.push(workspace.saveReferenceImage(projectId, downloaded));
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof WorkspaceError)) throw error;
      failed.push({ pageId, error: error.message });
    }
  }
  return { projectId, projectName: project.name, items, failed };
}
