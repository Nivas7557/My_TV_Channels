import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';

app.use(cors());
app.use(express.json());

const OUTPUT_FILE = path.join(__dirname, 'Custom_Playlist.m3u');
const INPUT_TXT_FILE = path.join(__dirname, 'Channels.txt');

// Unified multi-source pool for IPTV streams
const UPSTREAM_SOURCES = [
  { url: 'https://iptv-org.github.io/iptv/languages/tel.m3u', defaultLang: 'telugu', label: 'Telugu Feed' },
  { url: 'https://iptv-org.github.io/iptv/countries/in.m3u', defaultCountry: 'in', label: 'India Feed' },
  { url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', defaultCat: 'sports', label: 'Sports Feed' },
  { url: 'https://iptv-org.github.io/iptv/index.m3u', label: 'Global Feed' }
];

// Helper: Normalize string into searchable tokens (separating numbers and letters)
export function normalizeTokens(str) {
  if (!str) return [];
  const s = str.toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/hd|sd|fhd|uhd|4k|1080p|720p|576p|360p/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/([0-9]+)/g, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.split(' ').filter(Boolean);
}

// Helper: Detect resolution quality and tier score
export function detectQuality(str) {
  const s = (str || '').toLowerCase();
  if (s.includes('1080') || s.includes('fhd') || s.includes('uhd') || s.includes('4k')) {
    return { tier: '1080p', label: '1080p FHD', score: 100 };
  }
  if (s.includes('720') || s.includes('hd')) {
    return { tier: '720p', label: '720p HD', score: 80 };
  }
  if (s.includes('576') || s.includes('sd') || s.includes('480')) {
    return { tier: '576p', label: '576p SD', score: 60 };
  }
  if (s.includes('360') || s.includes('240')) {
    return { tier: '360p', label: '360p SD', score: 40 };
  }
  return { tier: 'auto', label: 'Auto / Default', score: 50 };
}

// In-memory cache for generated channels with variants
let cachedChannels = [];

// Get active input file (Channels.txt or Channels.csv)
export function getAvailableInputFile() {
  const candidates = ['Channels.txt', 'Channels.csv', 'channels.txt', 'channels.csv'];
  for (const c of candidates) {
    const fullPath = path.join(__dirname, c);
    if (fs.existsSync(fullPath)) return fullPath;
  }
  return path.join(__dirname, 'Channels.txt');
}

// Parse target rules and upstream sources from Channels.txt or Channels.csv
export function parseTargetRulesAndSources(filePath) {
  if (!fs.existsSync(filePath)) {
    console.warn(`Warning: ${filePath} not found!`);
    return { sources: UPSTREAM_SOURCES, rules: [] };
  }
  const content = fs.readFileSync(filePath, 'utf-8');
  const rules = [];
  const customSources = [];

  let currentGroup = 'General';
  let isSourceSection = false;
  let groupLang = null;
  let groupCountry = null;

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    if (line.startsWith('[') && line.includes(']')) {
      const closeIdx = line.indexOf(']');
      const headerName = line.substring(1, closeIdx).trim();
      if (['SOURCES', 'SOURCE', 'LINKS', 'PLAYLISTS'].includes(headerName.toUpperCase())) {
        isSourceSection = true;
      } else {
        isSourceSection = false;
        currentGroup = headerName;
        const options = line.substring(closeIdx + 1).toLowerCase();
        groupLang = (options.match(/lang=([a-z,]+)/) || [])[1] || null;
        groupCountry = (options.match(/region=([a-z,]+)|country=([a-z,]+)/) || [])[1] || null;
      }
      continue;
    }

    let channelRaw = line;
    if (line.includes(',') && !line.startsWith('http://') && !line.startsWith('https://')) {
      const parts = line.split(',').map(p => p.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      if (parts.length > 0) {
        const firstCol = parts[0].toUpperCase();
        if (['GROUP', 'CATEGORY', 'SECTION'].includes(firstCol) && parts.length > 1 && ['CHANNEL', 'CHANNEL NAME', 'NAME'].includes(parts[1].toUpperCase())) {
          continue;
        }
        if (['SOURCE', 'SOURCES', 'LINK', 'URL'].includes(firstCol)) {
          if (parts.length > 1 && (parts[1].startsWith('http://') || parts[1].startsWith('https://'))) {
            customSources.push({ url: parts[1], label: `Source ${customSources.length + 1}` });
          }
          continue;
        }
        if (parts.length >= 2) {
          currentGroup = parts[0];
          channelRaw = parts[1];
        } else {
          channelRaw = parts[0];
        }
      }
    }

    if (isSourceSection || channelRaw.startsWith('http://') || channelRaw.startsWith('https://')) {
      if (channelRaw.startsWith('http://') || channelRaw.startsWith('https://')) {
        if (!customSources.some(s => s.url === channelRaw)) {
          const isTel = channelRaw.includes('tel.m3u');
          const isIn = channelRaw.includes('in.m3u');
          const isSports = channelRaw.includes('sports.m3u');
          customSources.push({
            url: channelRaw,
            defaultLang: isTel ? 'telugu' : undefined,
            defaultCountry: isIn ? 'in' : undefined,
            defaultCat: isSports ? 'sports' : undefined,
            label: isTel ? 'Telugu Feed' : (isIn ? 'India Feed' : (isSports ? 'Sports Feed' : `Source ${customSources.length + 1}`))
          });
        }
      }
    } else {
      const lowerRaw = channelRaw.toLowerCase();
      const isTelugu = lowerRaw.includes('telugu') || (groupLang && groupLang.includes('tel')) || currentGroup.toLowerCase().includes('telugu');
      const isIndia = lowerRaw.includes('india') || (groupCountry && groupCountry.includes('in'));

      const tokens = normalizeTokens(channelRaw);
      if (tokens.length === 0) continue;

      rules.push({
        rawName: channelRaw,
        displayName: channelRaw.replace(/\(.*?\)/g, '').trim(),
        group: currentGroup,
        tokens,
        isTelugu,
        isIndia
      });
    }
  }

  const finalSources = customSources.length > 0 ? customSources : UPSTREAM_SOURCES;
  return { sources: finalSources, rules };
}

// Fetch from all sources, filter, deduplicate, and group stream variants
export async function buildSmartPlaylist() {
  const inputFile = getAvailableInputFile();
  console.log(`[Smart Engine] Reading rules and sources from ${inputFile}...`);
  const { sources, rules: targetRules } = parseTargetRulesAndSources(inputFile);
  console.log(`[Smart Engine] Loaded ${sources.length} sources and ${targetRules.length} target channel rules across categories.`);

  // Stream pool gathering
  const streamPool = [];
  const seenUrls = new Set();

  for (const src of sources) {
    try {
      console.log(`[Smart Engine] Fetching ${src.label}: ${src.url}`);
      const response = await fetch(src.url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) {
        console.warn(`[Smart Engine] Source ${src.url} returned ${response.status}`);
        continue;
      }

      const text = await response.text();
      const lines = text.split(/\r?\n/);

      let currentExtinf = null;
      let count = 0;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#EXTM3U')) continue;

        if (line.startsWith('#EXTINF:')) {
          currentExtinf = line;
        } else if (!line.startsWith('#') && currentExtinf) {
          const url = line;
          if (!seenUrls.has(url)) {
            seenUrls.add(url);
            const lastCommaIdx = currentExtinf.lastIndexOf(',');
            const title = lastCommaIdx !== -1 ? currentExtinf.substring(lastCommaIdx + 1).trim() : '';
            const tvgId = (currentExtinf.match(/tvg-id="([^"]+)"/) || [])[1] || '';
            const tvgName = (currentExtinf.match(/tvg-name="([^"]+)"/) || [])[1] || '';
            const tvgLogo = (currentExtinf.match(/tvg-logo="([^"]+)"/) || [])[1] || '';
            const tvgLang = (currentExtinf.match(/tvg-language="([^"]+)"/) || [])[1] || src.defaultLang || '';
            const tvgCountry = (currentExtinf.match(/tvg-country="([^"]+)"/) || [])[1] || src.defaultCountry || '';

            const fullMetadata = `${title} ${tvgName} ${tvgId} ${tvgLang} ${tvgCountry} ${src.defaultLang || ''} ${src.defaultCountry || ''}`.toLowerCase();
            const tokens = normalizeTokens(title + ' ' + tvgName);

            streamPool.push({
              url,
              title,
              tvgId,
              tvgName,
              tvgLogo,
              fullMetadata,
              tokens,
              quality: detectQuality(title)
            });
            count++;
          }
          currentExtinf = null;
        }
      }
      console.log(`[Smart Engine] Ingested ${count} streams from ${src.label}`);
    } catch (err) {
      console.warn(`[Smart Engine] Failed to fetch source ${src.url}: ${err.message}`);
    }
  }

  console.log(`[Smart Engine] Total unified pool size: ${streamPool.length} streams.`);

  // Channel grouping with deduplication & quality variants
  const channelMap = new Map();
  let channelSequence = 1;

  for (const rule of targetRules) {
    for (const stream of streamPool) {
      // Rule 1: Must contain all core tokens of the channel name
      const matchesAllTokens = rule.tokens.every(token => 
        stream.tokens.includes(token) || stream.fullMetadata.includes(token)
      );
      if (!matchesAllTokens) continue;

      // Rule 2: Language check
      if (rule.isTelugu) {
        const hasTelugu = stream.fullMetadata.includes('telugu') || 
                          stream.fullMetadata.includes('tel') || 
                          stream.tvgId.toLowerCase().includes('telugu');
        if (!hasTelugu) continue;
      }

      // Rule 3: Region check
      if (rule.isIndia && !rule.isTelugu) {
        const hasIndia = stream.fullMetadata.includes('india') || 
                         stream.fullMetadata.includes('.in@') || 
                         stream.tvgId.toLowerCase().includes('.in');
        if (!hasIndia) continue;
      }

      // Canonical Channel Key (Deduplication Identity)
      const canonKey = `${rule.group}_${rule.tokens.join('_')}`.toLowerCase();

      if (!channelMap.has(canonKey)) {
        channelMap.set(canonKey, {
          id: `chan_${channelSequence++}_${canonKey.replace(/[^a-z0-9_]/g, '')}`,
          name: rule.displayName,
          group: rule.group,
          logo: stream.tvgLogo || '',
          url: stream.url,
          quality: stream.quality.label,
          type: stream.url.includes('.mp4') ? 'movie' : 'live',
          variants: []
        });
      }

      const chan = channelMap.get(canonKey);
      if (!chan.logo && stream.tvgLogo) {
        chan.logo = stream.tvgLogo;
      }

      // Add variant: Deduplicate by both URL and distinct resolution tier (one best stream per tier)
      const existingTier = chan.variants.find(v => v.tier === stream.quality.tier);
      const urlAlreadyAdded = chan.variants.some(v => v.url === stream.url);

      if (!urlAlreadyAdded) {
        if (!existingTier) {
          chan.variants.push({
            tier: stream.quality.tier,
            label: stream.quality.label,
            url: stream.url,
            score: stream.quality.score
          });
        } else if (stream.quality.score > existingTier.score) {
          existingTier.url = stream.url;
          existingTier.label = stream.quality.label;
          existingTier.score = stream.quality.score;
        }
      }
    }
  }

  // Sort variants (highest quality first) and set primary URL
  const finalChannels = Array.from(channelMap.values());
  for (const chan of finalChannels) {
    chan.variants.sort((a, b) => b.score - a.score);
    if (chan.variants.length > 0) {
      chan.url = chan.variants[0].url;
      chan.quality = chan.variants[0].label;
    }
  }

  // Build clean Custom_Playlist.m3u output
  const m3uLines = ['#EXTM3U'];
  finalChannels.forEach((c, idx) => {
    const chNo = (idx + 1) * 10;
    const variantTags = c.variants.map(v => `${v.label}`).join(' | ');
    m3uLines.push(`#EXTINF:-1 group-title="${c.group}" tvg-chno="${chNo}" tvg-logo="${c.logo || ''}" tvg-name="${c.name}" quality-variants="${variantTags}",${c.name} (${c.quality})`);
    m3uLines.push(c.url);
  });

  fs.writeFileSync(OUTPUT_FILE, m3uLines.join('\n'), 'utf-8');
  cachedChannels = finalChannels;

  console.log(`[Smart Engine] Successfully built playlist: ${finalChannels.length} unique channels!`);
  return finalChannels;
}

// Initialize on boot
try {
  buildSmartPlaylist().catch(e => console.error('[Smart Engine] Initial build warning:', e.message));
} catch (e) {
  console.warn('[Smart Engine] Init failed, will retry on demand:', e);
}

// API Routes
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', channelsCount: cachedChannels.length, time: new Date().toISOString() });
});

// JSON channels endpoint with full variant lists
app.get('/api/channels', async (req, res) => {
  if (cachedChannels.length === 0) {
    try {
      await buildSmartPlaylist();
    } catch (e) {
      console.error('Error on on-demand build:', e);
    }
  }
  res.json({
    success: true,
    total: cachedChannels.length,
    channels: cachedChannels
  });
});

// Serve playlist file directly with correct MIME type
app.get('/Custom_Playlist.m3u', async (req, res) => {
  if (!fs.existsSync(OUTPUT_FILE) || cachedChannels.length === 0) {
    try {
      await buildSmartPlaylist();
    } catch (e) {
      console.error('Error generating M3U:', e);
    }
  }

  if (fs.existsSync(OUTPUT_FILE)) {
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.sendFile(OUTPUT_FILE);
  } else {
    res.status(404).send('#EXTM3U\n');
  }
});

// Serve Channels.txt or Channels.csv directly
app.get('/Channels.txt', (req, res) => {
  const activeFile = path.join(__dirname, 'Channels.txt');
  if (fs.existsSync(activeFile)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.sendFile(activeFile);
  } else {
    res.status(404).send('');
  }
});

app.get('/Channels.csv', (req, res) => {
  const csvFile = path.join(__dirname, 'Channels.csv');
  if (fs.existsSync(csvFile)) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.sendFile(csvFile);
  } else {
    res.status(404).send('');
  }
});

// Playlist refresh endpoint (re-scans all sources & Channels.txt on demand)
app.post('/api/refresh-playlist', async (req, res) => {
  try {
    const channels = await buildSmartPlaylist();
    res.json({
      success: true,
      matchedCount: channels.length,
      channelsCount: channels.length,
      channels
    });
  } catch (err) {
    console.error('Error refreshing playlist:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// CORS stream proxy to circumvent browser CORS / Mixed Content restrictions
app.get('/api/proxy', async (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl || typeof targetUrl !== 'string') {
    return res.status(400).send('Missing url query parameter');
  }

  try {
    const upstreamRes = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    });

    res.status(upstreamRes.status);
    const contentType = upstreamRes.headers.get('content-type');
    if (contentType) res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');

    const buffer = await upstreamRes.arrayBuffer();
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(502).send(`Proxy Error: ${err.message}`);
  }
});

// Static frontend serving
const staticPlayerDir = path.join(__dirname, 'Shree_IPTV_Player');
app.use(express.static(staticPlayerDir));
app.use(express.static(__dirname));

// Fallback to index.html
app.get('*', (req, res) => {
  const indexPath = path.join(staticPlayerDir, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.sendFile(path.join(__dirname, 'index.html'));
  }
});

app.listen(PORT, HOST, () => {
  console.log(`My TV Channels & IPTV Player server listening at http://${HOST}:${PORT}`);
});
