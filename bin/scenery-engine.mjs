#!/usr/bin/env node
/**
 * Eyecare Green 4K UHD Scenery Engine (Memory-Optimized v2.2)
 * - Strict 4K UHD standard (3840 x 2160 native pixels; images < 3840x2160 are strictly rejected)
 * - Only 3 unique active wallpaper files (eliminates redundant disk + Chromium 4K decoded texture cache)
 * - Streaming BMP read/write + 3-row rolling-window in-place 3x3 sharpener + single reusable output buffer
 * - Atomic O_EXCL lock file (stale auto-recovery) prevents concurrent multi-session 4K render storms
 * - Orphan thumbnail & cache pruning keeps long-term disk footprint bounded
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = process.env.EYECARE_PLUGIN_ROOT
  ? path.resolve(process.env.EYECARE_PLUGIN_ROOT)
  : path.resolve(__dirname, "..");
export const ASSETS_DIR = path.join(PLUGIN_ROOT, "assets");
export const BUILTIN_GALLERY_DIR = path.join(ASSETS_DIR, "gallery");

export const TARGET_4K_WIDTH = 3840;
export const TARGET_4K_HEIGHT = 2160;
export const MIN_4K_WIDTH = 3840;
export const MIN_4K_HEIGHT = 2160;
export const MAX_WALLPAPER_BYTES = 3940000; // ~3.76 MiB margin under Antigravity's 4 MiB hard cap

export function getDataDir() {
  const explicitDir = process.env.EYECARE_PLUGIN_DATA?.trim();
  const envDir = process.env.PLUGIN_DATA?.trim();
  const isForeignPluginData =
    envDir && /(?:^|[\\/])plugin[-_]data[\\/]/i.test(envDir) && !envDir.includes("eyecare-green");
  const dir = explicitDir || (envDir && !isForeignPluginData ? envDir : "")
    || path.join(os.homedir(), ".gemini", "config", "plugin-data", "eyecare-green");
  fs.mkdirSync(path.join(dir, "online-cache"), { recursive: true });
  fs.mkdirSync(path.join(dir, "thumbs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "rendered"), { recursive: true });
  return dir;
}

// 3 unique active 4K files shared across Light/Dark/Panorama presets (zero duplicate textures in Chromium!)
export const ACTIVE_TARGETS = {
  light: path.join(ASSETS_DIR, "active-light.jpg"),
  dark: path.join(ASSETS_DIR, "active-dark.jpg"),
  panoDark: path.join(ASSETS_DIR, "active-pano-dark.jpg"),
};

export const FILTER_PRESETS = {
  gentle: {
    label: "4K 超清原景",
    desc: "3840×2160 点对点原片色彩与微锐化，呈现最通透的原生 4K 自然风光",
    lightRange: [0.01, 0.98],
    darkRange: [0.02, 0.62],
    panoDarkRange: [0.02, 0.44],
    sharpenStrength: 0.22,
    vibranceLight: 1.12,
    vibranceDark: 1.15,
  },
  balanced: {
    label: "4K 清透护眼",
    desc: "3840×2160 真 4K 零白雾深邃黑位 + 微细节锐化，配合悬浮豆沙玉笺舒适阅读",
    lightRange: [0.02, 0.96],
    darkRange: [0.02, 0.54],
    panoDarkRange: [0.02, 0.36],
    sharpenStrength: 0.18,
    vibranceLight: 1.08,
    vibranceDark: 1.12,
  },
  deep: {
    label: "4K 柔和静谧",
    desc: "3840×2160 真 4K 分辨率下温和压低高光峰值，适合夜间或长时间编码",
    lightRange: [0.04, 0.90],
    darkRange: [0.02, 0.42],
    panoDarkRange: [0.02, 0.28],
    sharpenStrength: 0.10,
    vibranceLight: 1.02,
    vibranceDark: 1.04,
  },
};

export const ROTATION_POLICIES = {
  session: { label: "每次新对话随机换景", cooldownMs: 90 * 1000 },
  "30min": { label: "每 30 分钟随机换景", cooldownMs: 30 * 60 * 1000 },
  "1hour": { label: "每小时自动轮换", cooldownMs: 60 * 60 * 1000 },
  daily: { label: "每天更换一次风景", cooldownMs: 18 * 60 * 60 * 1000 },
  locked: { label: "锁定当前风景", cooldownMs: Infinity },
};

export const DEFAULT_CUSTOM_DIRS = [
  path.join(os.homedir(), "Pictures", "4kwallpapers"),
];

const CURATED_PICSUM_4K_NATURE = [
  { id: "1018", title: "苍翠高地山谷", location: "苏格兰高地 · 连绵翠绿山脉与云影 (4K 原片)" },
  { id: "1015", title: "峡谷翡翠碧水", location: "北欧峡湾 · 峭壁绿林与清澈河谷 (4K 原片)" },
  { id: "1039", title: "幽林翠瀑", location: "温带雨林 · 苍翠山林与飞瀑流泉 (4K 原片)" },
  { id: "1043", title: "群山松林", location: "高山针叶林 · 层峦翠谷与晴朗远山 (4K 原片)" },
  { id: "1044", title: "静湖深林", location: "森林静湖 · 碧波倒影与苍翠林海 (4K 原片)" },
  { id: "1036", title: "高山清溪", location: "阿尔卑斯山谷 · 森林溪涧与远峰 (4K 原片)" },
  { id: "1050", title: "翠岸海岬", location: "绿茵海岸 · 翠绿草坡与蔚蓝海湾 (4K 原片)" },
  { id: "190", title: "林海山脊", location: "温带森林 · 郁郁葱葱的静谧山岭 (4K 原片)" },
];

const BING_MARKETS = ["zh-CN", "en-NZ", "ja-JP", "en-CA", "de-DE", "en-US", "en-AU"];
const NATURE_POSITIVE_RE = /(山|林|湖|海|溪|谷|草|竹|茶|岛|森|公园|峡|峰|河|泉|瀑|树|叶|滩|湾|湿地|草原|梯田|自然|风光|秋|春|夏|forest|mountain|lake|valley|meadow|river|park|island|fjord|coast|tree|waterfall|alpine|hill|nature|woods|creek|stream|bay|lagoon|grove|moss|fern|tea|bamboo)/i;
const NATURE_NEGATIVE_RE = /(portrait|selfie|statue|museum|interior|stadium|skyscraper|subway|traffic|人像|室内|博物馆|地铁|摩天楼|雕像)/i;

const LOCK_STALE_MS = 30 * 1000;

function withLock(lockName, fn) {
  const dataDir = getDataDir();
  const lockPath = path.join(dataDir, `.${lockName}.lock`);
  let fd = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, String(process.pid));
      break;
    } catch (err) {
      if (err && err.code === "EEXIST") {
        try {
          const age = Date.now() - fs.statSync(lockPath).mtimeMs;
          if (age > LOCK_STALE_MS) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {}
        return { locked: true, skipped: true };
      }
      throw err;
    }
  }
  try {
    return fn();
  } finally {
    try { if (fd !== null) fs.closeSync(fd); } catch {}
    try { if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath); } catch {}
  }
}

export function detectImageFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

export function getImageDimensions(imgPath) {
  const out = execFileSync("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", imgPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const wMatch = out.match(/pixelWidth:\s*(\d+)/);
  const hMatch = out.match(/pixelHeight:\s*(\d+)/);
  if (!wMatch || !hMatch) throw new Error(`Unable to read image dimensions for ${imgPath}`);
  return { width: Number(wMatch[1]), height: Number(hMatch[1]) };
}

let _dimCacheMem = null;

function getDimCachePath() {
  return path.join(getDataDir(), "dim-cache.json");
}

function loadDimCache() {
  if (_dimCacheMem) return _dimCacheMem;
  try {
    const p = getDimCachePath();
    if (fs.existsSync(p)) {
      _dimCacheMem = JSON.parse(fs.readFileSync(p, "utf8"));
      return _dimCacheMem;
    }
  } catch {}
  _dimCacheMem = {};
  return _dimCacheMem;
}

function saveDimCache(cache) {
  try {
    const p = getDimCachePath();
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), "utf8");
    fs.renameSync(tmp, p);
  } catch {}
}

export function isTrue4KImage(imgPath) {
  try {
    const st = fs.statSync(imgPath);
    const cache = loadDimCache();
    const hit = cache[imgPath];
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return hit.width >= MIN_4K_WIDTH && hit.height >= MIN_4K_HEIGHT;
    }
    const { width, height } = getImageDimensions(imgPath);
    cache[imgPath] = { mtimeMs: st.mtimeMs, size: st.size, width, height };
    saveDimCache(cache);
    return width >= MIN_4K_WIDTH && height >= MIN_4K_HEIGHT;
  } catch {
    return false;
  }
}

export function loadState() {
  const dataDir = getDataDir();
  const statePath = path.join(dataDir, "state.json");
  const defaults = {
    currentId: null,
    filterPreset: "balanced",
    rotationPolicy: "1hour",
    preferOnline: false,
    customDirs: DEFAULT_CUSTOM_DIRS,
    minResolution: "3840x2160",
    shuffleBag: [],
    history: [],
    onlineItems: [],
    lastRotatedAt: 0,
    lastOnlineFetchAt: 0,
    lastOnlineStatus: "已启用严格 4K (3840×2160) 门禁，默认轮询本地 4kwallpapers 目录",
  };
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
      return {
        ...defaults,
        ...parsed,
        customDirs: Array.isArray(parsed.customDirs) && parsed.customDirs.length > 0
          ? parsed.customDirs
          : DEFAULT_CUSTOM_DIRS,
        minResolution: "3840x2160",
      };
    }
  } catch {}
  return defaults;
}

export function saveState(state) {
  const dataDir = getDataDir();
  const statePath = path.join(dataDir, "state.json");
  const tmpPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmpPath, statePath);
}

export function loadBuiltinGallery() {
  const manifestPath = path.join(BUILTIN_GALLERY_DIR, "manifest.json");
  if (!fs.existsSync(manifestPath)) return [];
  try {
    const items = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return items
      .map((item) => ({
        ...item,
        source: "builtin",
        sourceLabel: `内置原生 4K · ${item.resolution || "3840×2160"}`,
        absPath: path.join(BUILTIN_GALLERY_DIR, item.file),
      }))
      .filter((item) => fs.existsSync(item.absPath) && isTrue4KImage(item.absPath));
  } catch {
    return [];
  }
}

function prettifyWallpaperTitle(fileName) {
  return fileName
    .replace(/\.(jpe?g|png|webp|heic)$/i, "")
    .replace(/3840x2160/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export function loadCustomDirGallery(customDirs = DEFAULT_CUSTOM_DIRS) {
  const items = [];
  for (const dir of customDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir).sort(); } catch { continue; }
    for (const name of entries) {
      if (name.startsWith(".")) continue;
      if (!/\.(jpe?g|png|webp|heic)$/i.test(name)) continue;
      const absPath = path.join(dir, name);
      try {
        const st = fs.statSync(absPath);
        if (!st.isFile() || !isTrue4KImage(absPath)) continue;
      } catch { continue; }
      const slug = name.replace(/\.(jpe?g|png|webp|heic)$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "-").toLowerCase();
      items.push({
        id: `local-${slug}`,
        file: name,
        title: prettifyWallpaperTitle(name),
        location: `${dir} (原生 4K 本地壁纸库)`,
        resolution: "3840×2160",
        source: "local",
        sourceLabel: "本地 4K 壁纸库 · 4kwallpapers",
        absPath,
      });
    }
  }
  return items;
}

export function getAllCatalogItems(state = loadState()) {
  const dataDir = getDataDir();
  const customItems = loadCustomDirGallery(state.customDirs || DEFAULT_CUSTOM_DIRS);
  const builtins = loadBuiltinGallery();
  const onlineValid = [];
  for (const item of state.onlineItems || []) {
    const absPath = path.join(dataDir, "online-cache", item.file);
    if (fs.existsSync(absPath) && isTrue4KImage(absPath)) {
      onlineValid.push({
        ...item,
        source: "online",
        sourceLabel: item.provider === "bing" ? "在线 4K UHD · Bing" : "在线 4K 原片 · Picsum",
        absPath,
      });
    }
  }
  return [...customItems, ...onlineValid, ...builtins];
}

export function pruneOrphanThumbs(state = loadState()) {
  const dataDir = getDataDir();
  const thumbsDir = path.join(dataDir, "thumbs");
  if (!fs.existsSync(thumbsDir)) return 0;
  const validFiles = new Set(
    getAllCatalogItems(state).map((item) => `${item.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.jpg`)
  );
  let removed = 0;
  for (const name of fs.readdirSync(thumbsDir)) {
    if (!validFiles.has(name)) {
      try {
        fs.unlinkSync(path.join(thumbsDir, name));
        removed++;
      } catch {}
    }
  }
  return removed;
}

/**
 * Streaming BMP reader: avoids allocating a full 24.9 MiB BMP Buffer alongside the RGB Uint8Array.
 * Reads 64 rows at a time (~737 KiB chunk buffer).
 */
export function parseBmpFileToRgb(bmpPath) {
  const fd = fs.openSync(bmpPath, "r");
  try {
    const header = Buffer.allocUnsafe(54);
    fs.readSync(fd, header, 0, 54, 0);
    if (header[0] !== 0x42 || header[1] !== 0x4d) {
      throw new Error("Invalid BMP header");
    }
    const dataOffset = header.readUInt32LE(10);
    const width = header.readInt32LE(18);
    const rawHeight = header.readInt32LE(22);
    const topDown = rawHeight < 0;
    const height = Math.abs(rawHeight);
    const bpp = header.readUInt16LE(28);
    if (bpp !== 24 && bpp !== 32) {
      throw new Error(`Unsupported BMP bit depth: ${bpp}`);
    }
    const bytesPerPx = bpp / 8;
    const rowStride = Math.ceil((width * bytesPerPx) / 4) * 4;
    const rgb = new Uint8Array(width * height * 3);

    const chunkRows = 64;
    const chunkBuf = Buffer.allocUnsafe(rowStride * chunkRows);
    for (let storedY = 0; storedY < height; storedY += chunkRows) {
      const rowsToRead = Math.min(chunkRows, height - storedY);
      const readBytes = rowsToRead * rowStride;
      fs.readSync(fd, chunkBuf, 0, readBytes, dataOffset + storedY * rowStride);
      for (let r = 0; r < rowsToRead; r++) {
        const y = topDown ? storedY + r : height - 1 - (storedY + r);
        const rowBase = r * rowStride;
        let dst = y * width * 3;
        for (let x = 0; x < width; x++) {
          const src = rowBase + x * bytesPerPx;
          rgb[dst] = chunkBuf[src + 2];     // R
          rgb[dst + 1] = chunkBuf[src + 1]; // G
          rgb[dst + 2] = chunkBuf[src];     // B
          dst += 3;
        }
      }
    }
    return { width, height, rgb };
  } finally {
    fs.closeSync(fd);
  }
}

export function decodeTo16x9Rgb(imgPath, maxWidth = TARGET_4K_WIDTH) {
  const { width: srcW, height: srcH } = getImageDimensions(imgPath);
  const targetAspect = 16 / 9;
  const srcAspect = srcW / srcH;
  let cropW = srcW;
  let cropH = srcH;
  if (Math.abs(srcAspect - targetAspect) > 0.012) {
    if (srcAspect > targetAspect) {
      cropH = srcH;
      cropW = Math.max(16, Math.round(srcH * targetAspect));
    } else {
      cropW = srcW;
      cropH = Math.max(9, Math.round(srcW / targetAspect));
    }
  }
  const outW = Math.min(maxWidth, cropW);
  const outH = Math.max(9, Math.round((outW * 9) / 16));

  const tmpBmp = path.join(os.tmpdir(), `eyecare_4k_dec_${process.pid}_${Date.now()}.bmp`);
  try {
    const args = [];
    if (cropW !== srcW || cropH !== srcH) {
      args.push("-c", String(cropH), String(cropW));
    }
    if (outW !== cropW || outH !== cropH) {
      args.push("-z", String(outH), String(outW));
    }
    args.push("-s", "format", "bmp", imgPath, "--out", tmpBmp);
    execFileSync("/usr/bin/sips", args, { stdio: "ignore" });
    return parseBmpFileToRgb(tmpBmp);
  } finally {
    try { if (fs.existsSync(tmpBmp)) fs.unlinkSync(tmpBmp); } catch {}
  }
}

/**
 * Streaming BMP writer: writes 64 rows at a time (~737 KiB chunk buffer) instead of allocating a 24.9 MiB BMP Buffer.
 */
export function writeRgbAsBmpFile(bmpPath, width, height, rgb) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const imgSize = rowStride * height;
  const fd = fs.openSync(bmpPath, "w");
  try {
    const header = Buffer.alloc(54);
    header.write("BM", 0);
    header.writeUInt32LE(54 + imgSize, 2);
    header.writeUInt32LE(54, 10);
    header.writeUInt32LE(40, 14);
    header.writeInt32LE(width, 18);
    header.writeInt32LE(-height, 22);
    header.writeUInt16LE(1, 26);
    header.writeUInt16LE(24, 28);
    header.writeUInt32LE(imgSize, 34);
    fs.writeSync(fd, header);

    const chunkRows = 64;
    const chunkBuf = Buffer.alloc(rowStride * chunkRows);
    for (let y = 0; y < height; y += chunkRows) {
      const rowsToWrite = Math.min(chunkRows, height - y);
      for (let r = 0; r < rowsToWrite; r++) {
        const rowBase = r * rowStride;
        let src = (y + r) * width * 3;
        for (let x = 0; x < width; x++) {
          const dst = rowBase + x * 3;
          chunkBuf[dst] = rgb[src + 2];
          chunkBuf[dst + 1] = rgb[src + 1];
          chunkBuf[dst + 2] = rgb[src];
          src += 3;
        }
      }
      fs.writeSync(fd, chunkBuf, 0, rowsToWrite * rowStride);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function write4KJpegAtomic(width, height, rgb, targetPath, preferredQuality = 89) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const id = `${process.pid}_${Date.now()}`;
  const tmpBmp = path.join(os.tmpdir(), `eyecare_4k_enc_${id}.bmp`);
  const tmpJpg = `${targetPath}.${id}.tmp.jpg`;

  try {
    writeRgbAsBmpFile(tmpBmp, width, height, rgb);
    const qualities = [preferredQuality, 83, 78, 73, 68, 62].filter(
      (q, idx, arr) => q <= preferredQuality && arr.indexOf(q) === idx
    );
    let finalBytes = 0;
    for (const q of qualities) {
      execFileSync(
        "/usr/bin/sips",
        ["-s", "format", "jpeg", "-s", "formatOptions", String(q), tmpBmp, "--out", tmpJpg],
        { stdio: "ignore" }
      );
      finalBytes = fs.statSync(tmpJpg).size;
      if (finalBytes <= MAX_WALLPAPER_BYTES) break;
    }
    fs.renameSync(tmpJpg, targetPath);
    return finalBytes;
  } finally {
    try { if (fs.existsSync(tmpBmp)) fs.unlinkSync(tmpBmp); } catch {}
    try { if (fs.existsSync(tmpJpg)) fs.unlinkSync(tmpJpg); } catch {}
  }
}

/**
 * Exact 3x3 Laplacian micro-detail sharpener using a 3-row rolling buffer (~34.5 KiB instead of 24.9 MiB!)
 */
export function sharpen4KRgbInPlace(width, height, rgb, strength = 0.18, threshold = 4) {
  if (strength <= 0 || height < 3 || width < 3) return rgb;
  const stride = width * 3;
  let prevRow = new Uint8Array(stride);
  let currRow = new Uint8Array(stride);
  let nextRow = new Uint8Array(stride);

  prevRow.set(rgb.subarray(0, stride));
  currRow.set(rgb.subarray(stride, stride * 2));

  for (let y = 1; y < height - 1; y++) {
    nextRow.set(rgb.subarray((y + 1) * stride, (y + 2) * stride));
    const dstRow = y * stride;
    for (let x = 1; x < width - 1; x++) {
      const i = x * 3;
      for (let c = 0; c < 3; c++) {
        const center = currRow[i + c];
        const lap =
          center * 4 -
          currRow[i - 3 + c] -
          currRow[i + 3 + c] -
          prevRow[i + c] -
          nextRow[i + c];
        if (lap > threshold || lap < -threshold) {
          const v = (center + lap * strength + 0.5) | 0;
          rgb[dstRow + i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
    }
    const rot = prevRow;
    prevRow = currRow;
    currRow = nextRow;
    nextRow = rot;
  }
  return rgb;
}

export function downsampleRgb(src, dstW, dstH) {
  const { width: srcW, height: srcH, rgb: srcRgb } = src;
  const out = new Uint8Array(dstW * dstH * 3);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let dy = 0; dy < dstH; dy++) {
    const sy = Math.min(srcH - 1, Math.floor((dy + 0.5) * scaleY));
    for (let dx = 0; dx < dstW; dx++) {
      const sx = Math.min(srcW - 1, Math.floor((dx + 0.5) * scaleX));
      const srcIdx = (sy * srcW + sx) * 3;
      const dstIdx = (dy * dstW + dx) * 3;
      out[dstIdx] = srcRgb[srcIdx];
      out[dstIdx + 1] = srcRgb[srcIdx + 1];
      out[dstIdx + 2] = srcRgb[srcIdx + 2];
    }
  }
  return { width: dstW, height: dstH, rgb: out };
}

export function analyzeLuminance(rgb) {
  const hist = new Uint32Array(256);
  let count = 0;
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 12) {
    const y = (54 * rgb[i] + 183 * rgb[i + 1] + 19 * rgb[i + 2]) >> 8;
    hist[y]++;
    sum += y;
    count++;
  }
  const meanY = sum / (Math.max(1, count) * 255);
  const percentile = (q) => {
    const target = count * q;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i / 255;
    }
    return 1;
  };
  return {
    meanY,
    p02Y: percentile(0.02),
    p06Y: percentile(0.06),
    p96Y: percentile(0.96),
  };
}

export function gradeEyeCareInto(srcRgb, dstRgb, stats, options) {
  const { mode, yRange, baseTint, chroma = 1.08 } = options;
  const [yMin, yMax] = yRange || (
    mode === "light"
      ? [0.02, 0.96 - (baseTint || 0) * 0.1]
      : [0.02, Math.max(0.30, 0.55 - (baseTint || 0.3) * 0.2)]
  );

  const pLow = stats.p02Y ?? 0.02;
  const pHigh = Math.max(pLow + 0.25, stats.p96Y ?? 0.96);
  const invSpan = 1 / (pHigh - pLow);
  const ySpan = yMax - yMin;

  for (let i = 0; i < srcRgb.length; i += 3) {
    const r = srcRgb[i] * 0.0039215686;
    const g = srcRgb[i + 1] * 0.0039215686;
    const b = srcRgb[i + 2] * 0.0039215686;

    const yOrig = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let t = (yOrig - pLow) * invSpan;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const sCurve = t * t * (3 - 2 * t);
    t = t * 0.62 + sCurve * 0.38;

    const yTarget = yMin + t * ySpan;
    const scale = mode === "dark" ? (yTarget + 0.02) / (yOrig + 0.06) : 1.0;
    const cGain = chroma * Math.min(1.15, Math.max(0.55, scale));

    const fr = ((yTarget + (r - yOrig) * cGain) * 255 + 0.5) | 0;
    const fg = ((yTarget + (g - yOrig) * (cGain * 1.03)) * 255 + 0.5) | 0;
    const fb = ((yTarget + (b - yOrig) * (cGain * 0.95)) * 255 + 0.5) | 0;

    dstRgb[i] = fr < 0 ? 0 : fr > 255 ? 255 : fr;
    dstRgb[i + 1] = fg < 0 ? 0 : fg > 255 ? 255 : fg;
    dstRgb[i + 2] = fb < 0 ? 0 : fb > 255 ? 255 : fb;
  }
  return dstRgb;
}

function getRenderedCacheDir(item, filterPresetKey) {
  const st = fs.statSync(item.absPath);
  const safeId = item.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const key = `${safeId}__${filterPresetKey}__${Math.round(st.mtimeMs)}_${st.size}`;
  return path.join(getDataDir(), "rendered", key);
}

function copyAtomic(src, dest) {
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp.jpg`;
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dest);
}

function pruneRenderedCache(maxEntries = 16) {
  try {
    const base = path.join(getDataDir(), "rendered");
    if (!fs.existsSync(base)) return;
    const dirs = fs.readdirSync(base)
      .map((name) => {
        const p = path.join(base, name);
        try {
          const st = fs.statSync(p);
          return st.isDirectory() ? { p, mtimeMs: st.mtimeMs } : null;
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const old of dirs.slice(maxEntries)) {
      try { fs.rmSync(old.p, { recursive: true, force: true }); } catch {}
    }
  } catch {}
}

/**
 * Render all 3 unique native 3840x2160 4K active wallpapers reusing a SINGLE workRgb buffer.
 * Uses persistent rendered cache keyed by {id, filterPreset, mtimeMs, size} for <10ms instant switching!
 */
export function renderAndActivateScenery(item, filterPresetKey = "balanced") {
  if (!isTrue4KImage(item.absPath)) {
    throw new Error(`拒绝加载低于 4K (3840×2160) 的图片: ${item.absPath}`);
  }
  const preset = FILTER_PRESETS[filterPresetKey] || FILTER_PRESETS.balanced;
  const cacheDir = getRenderedCacheDir(item, filterPresetKey);
  const cLight = path.join(cacheDir, "light.jpg");
  const cDark = path.join(cacheDir, "dark.jpg");
  const cPanoDark = path.join(cacheDir, "pano-dark.jpg");

  if (fs.existsSync(cLight) && fs.existsSync(cDark) && fs.existsSync(cPanoDark)) {
    copyAtomic(cLight, ACTIVE_TARGETS.light);
    copyAtomic(cDark, ACTIVE_TARGETS.dark);
    copyAtomic(cPanoDark, ACTIVE_TARGETS.panoDark);
    const now = new Date();
    try { fs.utimesSync(cacheDir, now, now); } catch {}
    return {
      id: item.id,
      title: item.title,
      location: item.location,
      resolution: `${TARGET_4K_WIDTH}×${TARGET_4K_HEIGHT}`,
      lightSizeKiB: Number((fs.statSync(cLight).size / 1024).toFixed(1)),
      darkSizeKiB: Number((fs.statSync(cDark).size / 1024).toFixed(1)),
      panoDarkSizeKiB: Number((fs.statSync(cPanoDark).size / 1024).toFixed(1)),
      source: item.source,
      sourceLabel: item.sourceLabel,
      filterPreset: filterPresetKey,
      cacheHit: true,
    };
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const full4K = decodeTo16x9Rgb(item.absPath, TARGET_4K_WIDTH);
  sharpen4KRgbInPlace(full4K.width, full4K.height, full4K.rgb, preset.sharpenStrength, 4);
  const stats = analyzeLuminance(full4K.rgb);

  // Allocate ONCE and reuse across light, dark, and panoDark renders!
  const workRgb = new Uint8Array(full4K.rgb.length);

  gradeEyeCareInto(full4K.rgb, workRgb, stats, {
    mode: "light",
    yRange: preset.lightRange,
    chroma: preset.vibranceLight,
  });
  const lightBytes = write4KJpegAtomic(full4K.width, full4K.height, workRgb, cLight, 89);
  copyAtomic(cLight, ACTIVE_TARGETS.light);

  ensureThumbnailDataUri(item, { width: full4K.width, height: full4K.height, rgb: workRgb });

  gradeEyeCareInto(full4K.rgb, workRgb, stats, {
    mode: "dark",
    yRange: preset.darkRange,
    chroma: preset.vibranceDark,
  });
  const darkBytes = write4KJpegAtomic(full4K.width, full4K.height, workRgb, cDark, 88);
  copyAtomic(cDark, ACTIVE_TARGETS.dark);

  gradeEyeCareInto(full4K.rgb, workRgb, stats, {
    mode: "dark",
    yRange: preset.panoDarkRange,
    chroma: preset.vibranceDark,
  });
  const panoDarkBytes = write4KJpegAtomic(full4K.width, full4K.height, workRgb, cPanoDark, 88);
  copyAtomic(cPanoDark, ACTIVE_TARGETS.panoDark);

  pruneRenderedCache(16);

  return {
    id: item.id,
    title: item.title,
    location: item.location,
    resolution: `${full4K.width}×${full4K.height}`,
    lightSizeKiB: Number((lightBytes / 1024).toFixed(1)),
    darkSizeKiB: Number((darkBytes / 1024).toFixed(1)),
    panoDarkSizeKiB: Number((panoDarkBytes / 1024).toFixed(1)),
    source: item.source,
    sourceLabel: item.sourceLabel,
    filterPreset: filterPresetKey,
    cacheHit: false,
  };
}

export function ensureThumbnailDataUri(item, decoded = null) {
  const dataDir = getDataDir();
  const safeId = item.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const thumbPath = path.join(dataDir, "thumbs", `${safeId}.jpg`);
  if (!fs.existsSync(thumbPath)) {
    try {
      const full = decoded || decodeTo16x9Rgb(item.absPath, 640);
      const small = downsampleRgb(full, 320, 180);
      write4KJpegAtomic(320, 180, small.rgb, thumbPath, 78);
    } catch {
      return null;
    }
  }
  return `data:image/jpeg;base64,${fs.readFileSync(thumbPath).toString("base64")}`;
}

function httpGetBuffer(url, timeoutSec = 9) {
  try {
    const out = execFileSync(
      "/usr/bin/curl",
      ["-sSL", "--max-time", String(timeoutSec), "-A", "Mozilla/5.0 Antigravity-Eyecare-4K/2.2", url],
      { maxBuffer: 25 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }
    );
    return Buffer.from(out);
  } catch {
    return null;
  }
}

export function fetchOnlineScenery(state = loadState()) {
  const dataDir = getDataDir();
  const cacheDir = path.join(dataDir, "online-cache");
  const existingKeys = new Set((state.onlineItems || []).map((x) => x.dedupeKey));

  const shuffledMarkets = [...BING_MARKETS].sort(() => Math.random() - 0.5);
  for (const host of ["https://cn.bing.com", "https://www.bing.com"]) {
    const mkt = shuffledMarkets[0];
    const idx = Math.floor(Math.random() * 6);
    const apiUrl = `${host}/HPImageArchive.aspx?format=js&idx=${idx}&n=8&mkt=${mkt}`;
    const jsonBuf = httpGetBuffer(apiUrl, 3);
    if (!jsonBuf || jsonBuf.length < 32) continue;

    let parsed = null;
    try { parsed = JSON.parse(jsonBuf.toString("utf8")); } catch { continue; }
    if (!parsed || !Array.isArray(parsed.images)) continue;

    const candidates = parsed.images
      .map((img) => {
        const text = `${img.title || ""} ${img.copyright || ""} ${img.urlbase || ""}`;
        const isNeg = NATURE_NEGATIVE_RE.test(text);
        const isPos = NATURE_POSITIVE_RE.test(text);
        return { img, score: isNeg ? -1 : isPos ? 2 : 1 };
      })
      .filter((c) => c.score > 0 && c.img.urlbase && !existingKeys.has(`bing4k:${c.img.urlbase}`))
      .sort((a, b) => b.score - a.score || Math.random() - 0.5);

    for (const { img } of candidates.slice(0, 3)) {
      const uhdUrl = `${host}${img.urlbase}_UHD.jpg`;
      const imgBuf = httpGetBuffer(uhdUrl, 10);
      const fmt = detectImageFormat(imgBuf);
      if (!fmt || imgBuf.length < 250 * 1024) continue;

      const id = `online-bing4k-${Date.now().toString(36)}`;
      const file = `${id}.${fmt}`;
      const absPath = path.join(cacheDir, file);
      fs.writeFileSync(absPath, imgBuf);

      if (!isTrue4KImage(absPath)) {
        try { fs.unlinkSync(absPath); } catch {}
        continue;
      }
      const dims = getImageDimensions(absPath);
      const rawCopyright = (img.copyright || "").replace(/\s*\(©.*?\)\s*/g, "").trim();
      const newItem = {
        id,
        provider: "bing",
        dedupeKey: `bing4k:${img.urlbase}`,
        title: (img.title || "今日 4K 自然风光").trim(),
        location: `${rawCopyright || `Bing 全球风光 (${mkt})`} · ${dims.width}×${dims.height}`,
        resolution: `${dims.width}×${dims.height}`,
        file,
        fetchedAt: Date.now(),
      };
      recordOnlineItem(state, newItem, cacheDir);
      return { ok: true, provider: "bing-4k-uhd", item: { ...newItem, source: "online", sourceLabel: "在线 4K UHD · Bing", absPath } };
    }
  }

  const unseenPicsum = CURATED_PICSUM_4K_NATURE
    .filter((p) => !existingKeys.has(`picsum4k:${p.id}`))
    .sort(() => Math.random() - 0.5);
  const pool = unseenPicsum.length > 0 ? unseenPicsum : [...CURATED_PICSUM_4K_NATURE].sort(() => Math.random() - 0.5);

  for (const cand of pool.slice(0, 2)) {
    const url = `https://picsum.photos/id/${cand.id}/3840/2160.jpg`;
    const imgBuf = httpGetBuffer(url, 10);
    const fmt = detectImageFormat(imgBuf);
    if (!fmt || imgBuf.length < 200 * 1024) continue;

    const id = `online-picsum4k-${cand.id}`;
    const file = `${id}.${fmt}`;
    const absPath = path.join(cacheDir, file);
    fs.writeFileSync(absPath, imgBuf);

    if (!isTrue4KImage(absPath)) {
      try { fs.unlinkSync(absPath); } catch {}
      continue;
    }

    const newItem = {
      id,
      provider: "picsum",
      dedupeKey: `picsum4k:${cand.id}`,
      title: cand.title,
      location: cand.location,
      resolution: "3840×2160",
      file,
      fetchedAt: Date.now(),
    };
    recordOnlineItem(state, newItem, cacheDir);
    return { ok: true, provider: "picsum-4k", item: { ...newItem, source: "online", sourceLabel: "在线 4K 原片 · Picsum", absPath } };
  }

  state.lastOnlineFetchAt = Date.now();
  state.lastOnlineStatus = "当前网络离线或受代理限制，已使用本地原生 4K 风景库轮换";
  saveState(state);
  return { ok: false, reason: state.lastOnlineStatus };
}

function recordOnlineItem(state, newItem, cacheDir) {
  const list = [newItem, ...(state.onlineItems || []).filter((x) => x.dedupeKey !== newItem.dedupeKey)];
  const kept = list.slice(0, 12);
  const keptFiles = new Set(kept.map((x) => x.file));
  for (const old of list.slice(12)) {
    if (!keptFiles.has(old.file)) {
      try { fs.unlinkSync(path.join(cacheDir, old.file)); } catch {}
    }
  }
  state.onlineItems = kept;
  state.lastOnlineFetchAt = Date.now();
  state.lastOnlineStatus = `已获取 4K 原片「${newItem.title}」(${newItem.resolution})`;
  saveState(state);
  pruneOrphanThumbs(state);
}

export function pickNextSceneryItem(state = loadState()) {
  const catalog = getAllCatalogItems(state);
  if (catalog.length === 0) throw new Error("未找到符合 3840×2160 4K 标准的风景图");
  if (catalog.length === 1) return catalog[0];

  const byId = new Map(catalog.map((x) => [x.id, x]));
  let bag = (state.shuffleBag || []).filter((id) => byId.has(id) && id !== state.currentId);
  if (bag.length === 0) {
    bag = catalog.map((x) => x.id).filter((id) => id !== state.currentId);
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
  }
  const nextId = bag.shift();
  state.shuffleBag = bag;
  return byId.get(nextId) || catalog[0];
}

export function rotateToNext({ fetchOnlineFirst = false } = {}) {
  return withLock("render", () => {
    const state = loadState();
    let chosen = null;
    let onlineResult = null;
    if (fetchOnlineFirst) {
      onlineResult = fetchOnlineScenery(state);
      if (onlineResult.ok) chosen = onlineResult.item;
    }
    if (!chosen) chosen = pickNextSceneryItem(state);

    const rendered = renderAndActivateScenery(chosen, state.filterPreset);
    state.currentId = chosen.id;
    state.lastRotatedAt = Date.now();
    state.history = [chosen.id, ...(state.history || []).filter((id) => id !== chosen.id)].slice(0, 24);
    saveState(state);
    return { rotated: true, active: rendered, onlineResult, state: getPublicStatus(state) };
  });
}

export function applySceneryById(targetId) {
  return withLock("render", () => {
    const state = loadState();
    const catalog = getAllCatalogItems(state);
    const chosen = catalog.find((x) => x.id === targetId);
    if (!chosen) throw new Error(`未找到 ID 为 ${targetId} 的 4K 风景`);
    const rendered = renderAndActivateScenery(chosen, state.filterPreset);
    state.currentId = chosen.id;
    state.lastRotatedAt = Date.now();
    state.shuffleBag = (state.shuffleBag || []).filter((id) => id !== chosen.id);
    state.history = [chosen.id, ...(state.history || []).filter((id) => id !== chosen.id)].slice(0, 24);
    saveState(state);
    return { rotated: true, active: rendered, state: getPublicStatus(state) };
  });
}

export function updateConfig({ filterPreset, rotationPolicy, preferOnline } = {}) {
  return withLock("render", () => {
    const state = loadState();
    let reRender = false;
    if (filterPreset && FILTER_PRESETS[filterPreset] && filterPreset !== state.filterPreset) {
      state.filterPreset = filterPreset;
      reRender = true;
    }
    if (rotationPolicy && ROTATION_POLICIES[rotationPolicy]) state.rotationPolicy = rotationPolicy;
    if (typeof preferOnline === "boolean") state.preferOnline = preferOnline;
    saveState(state);

    let active = null;
    if (reRender) {
      const catalog = getAllCatalogItems(state);
      const cur = catalog.find((x) => x.id === state.currentId) || catalog[0];
      if (cur) {
        active = renderAndActivateScenery(cur, state.filterPreset);
        state.currentId = cur.id;
        saveState(state);
      }
    }
    return { updated: true, reRendered: reRender, active, state: getPublicStatus(state) };
  });
}

export function getPublicStatus(state = loadState()) {
  const catalog = getAllCatalogItems(state);
  const current = catalog.find((x) => x.id === state.currentId) || catalog[0] || null;
  return {
    minResolutionStandard: "3840×2160 (4K UHD)",
    currentId: current ? current.id : null,
    currentTitle: current ? current.title : "未初始化",
    currentLocation: current ? current.location : "",
    currentSource: current ? current.sourceLabel : "",
    filterPreset: state.filterPreset,
    filterLabel: (FILTER_PRESETS[state.filterPreset] || FILTER_PRESETS.balanced).label,
    rotationPolicy: state.rotationPolicy,
    rotationLabel: (ROTATION_POLICIES[state.rotationPolicy] || ROTATION_POLICIES.session).label,
    preferOnline: state.preferOnline !== false,
    totalCount: catalog.length,
    onlineCachedCount: catalog.filter((x) => x.source === "online").length,
    builtinCount: catalog.filter((x) => x.source === "builtin").length,
    lastRotatedAt: state.lastRotatedAt,
    lastOnlineFetchAt: state.lastOnlineFetchAt,
    lastOnlineStatus: state.lastOnlineStatus,
  };
}

export function getGalleryPayload() {
  const state = loadState();
  const catalog = getAllCatalogItems(state);
  return {
    status: getPublicStatus(state),
    items: catalog.map((item) => ({
      id: item.id,
      title: item.title,
      location: item.location,
      source: item.source,
      sourceLabel: item.sourceLabel,
      active: item.id === state.currentId,
      thumbDataUri: ensureThumbnailDataUri(item),
    })),
  };
}

export function maybeRotateOnSession() {
  const state = loadState();
  const policy = ROTATION_POLICIES[state.rotationPolicy] || ROTATION_POLICIES.session;
  const now = Date.now();
  const activeReady = Object.values(ACTIVE_TARGETS).every((p) => fs.existsSync(p));
  let rotatedResult = null;
  if (!activeReady || (policy.cooldownMs < Infinity && now - (state.lastRotatedAt || 0) >= policy.cooldownMs)) {
    rotatedResult = rotateToNext({ fetchOnlineFirst: false });
  }
  const refreshedState = loadState();
  if (refreshedState.preferOnline !== false && now - (refreshedState.lastOnlineFetchAt || 0) >= 2 * 60 * 60 * 1000) {
    try {
      const child = spawn(process.execPath, [__filename, "prefetch-online-quiet"], { detached: true, stdio: "ignore" });
      child.unref();
    } catch {}
  }
  return rotatedResult || { rotated: false, state: getPublicStatus(refreshedState) };
}

function runSelfTest() {
  assert.strictEqual(MIN_4K_WIDTH, 3840);
  assert.strictEqual(MIN_4K_HEIGHT, 2160);
  assert.strictEqual(Object.keys(ACTIVE_TARGETS).length, 3, "Only 3 unique active wallpaper files expected");
  assert.strictEqual(detectImageFormat(Buffer.from("blocked by policy")), null);

  // Verify rolling-window in-place sharpener matches exact Laplacian spike boost
  const w = 16, h = 9;
  const raw = new Uint8Array(w * h * 3).fill(180);
  raw[(4 * w + 8) * 3 + 1] = 240;
  sharpen4KRgbInPlace(w, h, raw, 0.2, 3);
  assert.ok(raw[(4 * w + 8) * 3 + 1] > 240, "Rolling 3-row sharpener must boost edge detail");

  // Verify streaming BMP write -> streaming BMP read roundtrip identity
  const tmpBmp = path.join(os.tmpdir(), `eyecare_selftest_${process.pid}.bmp`);
  try {
    writeRgbAsBmpFile(tmpBmp, w, h, raw);
    const parsed = parseBmpFileToRgb(tmpBmp);
    assert.strictEqual(parsed.width, w);
    assert.strictEqual(parsed.height, h);
    assert.strictEqual(parsed.rgb[(4 * w + 8) * 3 + 1], raw[(4 * w + 8) * 3 + 1]);
  } finally {
    try { if (fs.existsSync(tmpBmp)) fs.unlinkSync(tmpBmp); } catch {}
  }

  console.log("4K engine v2.2 self-test passed");
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cmd = process.argv[2] || "status";
  try {
    if (cmd === "self-test") runSelfTest();
    else if (cmd === "status") console.log(JSON.stringify(getPublicStatus(), null, 2));
    else if (cmd === "list") console.log(JSON.stringify(getGalleryPayload(), null, 2));
    else if (cmd === "prune") console.log(JSON.stringify({ removedThumbs: pruneOrphanThumbs() }, null, 2));
    else if (cmd === "next") console.log(JSON.stringify(rotateToNext({ fetchOnlineFirst: process.argv.includes("--online-first") }), null, 2));
    else if (cmd === "apply") console.log(JSON.stringify(applySceneryById(process.argv[3]), null, 2));
    else if (cmd === "fetch-online") {
      if (process.argv.includes("--apply")) console.log(JSON.stringify(rotateToNext({ fetchOnlineFirst: true }), null, 2));
      else console.log(JSON.stringify(fetchOnlineScenery(loadState()), null, 2));
    } else if (cmd === "prefetch-online-quiet") fetchOnlineScenery(loadState());
    else if (cmd === "maybe-rotate") console.log(JSON.stringify(maybeRotateOnSession(), null, 2));
    else if (cmd === "config") {
      const getFlag = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
      const onlineFlag = getFlag("--online");
      console.log(JSON.stringify(updateConfig({
        filterPreset: getFlag("--filter"),
        rotationPolicy: getFlag("--policy"),
        preferOnline: onlineFlag === "true" ? true : onlineFlag === "false" ? false : undefined,
      }), null, 2));
    } else throw new Error(`Unknown command: ${cmd}`);
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
}
