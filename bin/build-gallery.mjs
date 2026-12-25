#!/usr/bin/env node
/**
 * Initializes the native 4K UHD (3840x2160) builtin gallery under assets/gallery/
 * - Purges ALL sub-4K (< 3840x2160) images
 * - Extracts native 3840x2160 4K photography from macOS built-in 4K/6K master HEIC landscapes
 * - Enforces <= 3.76 MiB file size and strict 3840x2160 pixel dimensions
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BUILTIN_GALLERY_DIR,
  isTrue4KImage,
  getImageDimensions,
  applySceneryById,
  loadState,
  saveState,
} from "./scenery-engine.mjs";

const __filename = fileURLToPath(import.meta.url);

function convertSystemHeicTo4KJpeg(heicPath, destJpg, crop16x9FromSquare = false) {
  const tmpCrop = path.join(os.tmpdir(), `heic_crop_${process.pid}_${Date.now()}.jpg`);
  const tmpJpg = path.join(os.tmpdir(), `heic_4k_${process.pid}_${Date.now()}.jpg`);
  try {
    if (crop16x9FromSquare) {
      // Step 1: decode 6016x6016 6K HEIC and center-crop 16:9 (height=3384, width=6016)
      execFileSync("/usr/bin/sips", ["-c", "3384", "6016", "-s", "format", "jpeg", "-s", "formatOptions", "94", heicPath, "--out", tmpCrop], { stdio: "ignore" });
      // Step 2: downsample 6016x3384 -> exact 3840x2160 4K UHD
      execFileSync("/usr/bin/sips", ["-z", "2160", "3840", "-s", "format", "jpeg", "-s", "formatOptions", "90", tmpCrop, "--out", tmpJpg], { stdio: "ignore" });
    } else {
      execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "92", heicPath, "--out", tmpJpg], { stdio: "ignore" });
    }
    if (!isTrue4KImage(tmpJpg)) {
      const dims = getImageDimensions(tmpJpg);
      throw new Error(`Converted image failed 4K gate (${dims.width}x${dims.height}): ${heicPath}`);
    }
    fs.copyFileSync(tmpJpg, destJpg);
  } finally {
    try { if (fs.existsSync(tmpCrop)) fs.unlinkSync(tmpCrop); } catch {}
    try { if (fs.existsSync(tmpJpg)) fs.unlinkSync(tmpJpg); } catch {}
  }
}

function main() {
  fs.mkdirSync(BUILTIN_GALLERY_DIR, { recursive: true });

  // Purge EVERY existing non-4K image in assets/gallery/
  for (const f of fs.readdirSync(BUILTIN_GALLERY_DIR)) {
    if (f === "manifest.json") continue;
    const p = path.join(BUILTIN_GALLERY_DIR, f);
    if (!f.includes("-4k.") || !isTrue4KImage(p)) {
      try { fs.unlinkSync(p); } catch {}
    }
  }

  const masters = [
    {
      heic: "/System/Library/Desktop Pictures/.wallpapers/Sonoma Horizon/Sonoma Horizon.heic",
      cropSquare: false,
      id: "builtin-sonoma-horizon-4k",
      file: "01-sonoma-horizon-4k.jpg",
      title: "索诺玛翠坡晴空",
      location: "加州索诺玛 · 连绵翠绿田野山坡航拍实景 (原生 3840×2160 4K)",
    },
    {
      heic: "/System/Library/Desktop Pictures/Sonoma.heic",
      cropSquare: true,
      id: "builtin-sonoma-valley-4k",
      file: "02-sonoma-valley-4k.jpg",
      title: "层峦翠谷",
      location: "索诺玛山谷 · 6K 原片裁切点对点层叠青山 (原生 3840×2160 4K)",
    },
  ];

  const items = [];
  for (const m of masters) {
    if (!fs.existsSync(m.heic)) continue;
    const dest = path.join(BUILTIN_GALLERY_DIR, m.file);
    convertSystemHeicTo4KJpeg(m.heic, dest, m.cropSquare);
    const dims = getImageDimensions(dest);
    items.push({
      id: m.id,
      file: m.file,
      title: m.title,
      location: m.location,
      resolution: `${dims.width}×${dims.height}`,
    });
  }

  if (items.length === 0) {
    throw new Error("未找到可用的原生 4K 系统风景母片");
  }

  fs.writeFileSync(path.join(BUILTIN_GALLERY_DIR, "manifest.json"), JSON.stringify(items, null, 2), "utf8");

  // Clean old non-4K online cache entries & thumbnails too
  const st = loadState();
  st.onlineItems = (st.onlineItems || []).filter((x) => {
    const p = path.join(os.homedir(), ".gemini", "config", "plugin-data", "eyecare-green", "online-cache", x.file);
    return fs.existsSync(p) && isTrue4KImage(p);
  });
  st.filterPreset = "balanced";
  st.shuffleBag = items.slice(1).map((x) => x.id);
  saveState(st);

  const applied = applySceneryById(items[0].id);
  console.log(JSON.stringify({ built4KCount: items.length, initialActive: applied.active }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
