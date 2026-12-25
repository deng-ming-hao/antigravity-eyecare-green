#!/usr/bin/env node
/**
 * SessionStart hook for eyecare-green (Fast-Path v2.2):
 * Checks rotation cooldown, online prefetch cooldown, and active file presence FIRST.
 * When within cooldown, returns `{}` with ZERO child process spawning.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pluginRoot = process.env.EYECARE_PLUGIN_ROOT
  ? path.resolve(process.env.EYECARE_PLUGIN_ROOT)
  : path.resolve(__dirname, "..");
const explicitDataDir = process.env.EYECARE_PLUGIN_DATA?.trim();
const envDataDir = process.env.PLUGIN_DATA?.trim();
const isForeignPluginData =
  envDataDir && /(?:^|[\\/])plugin[-_]data[\\/]/i.test(envDataDir) && !envDataDir.includes("eyecare-green");
const dataDir = explicitDataDir || (envDataDir && !isForeignPluginData ? envDataDir : "")
  || path.join(os.homedir(), ".gemini", "config", "plugin-data", "eyecare-green");

const COOLDOWNS = {
  session: 90 * 1000,
  "30min": 30 * 60 * 1000,
  "1hour": 60 * 60 * 1000,
  daily: 18 * 60 * 60 * 1000,
  locked: Infinity,
};

function needsWork() {
  const assetsDir = path.join(pluginRoot, "assets");
  const activeReady =
    fs.existsSync(path.join(assetsDir, "active-light.jpg")) &&
    fs.existsSync(path.join(assetsDir, "active-dark.jpg")) &&
    fs.existsSync(path.join(assetsDir, "active-pano-dark.jpg"));
  if (!activeReady) return true;

  try {
    const statePath = path.join(dataDir, "state.json");
    if (!fs.existsSync(statePath)) return true;
    const st = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const now = Date.now();
    const cooldown = COOLDOWNS[st.rotationPolicy] ?? COOLDOWNS.session;
    if (cooldown < Infinity && now - (st.lastRotatedAt || 0) >= cooldown) return true;
    if (st.preferOnline !== false && now - (st.lastOnlineFetchAt || 0) >= 2 * 60 * 60 * 1000) return true;
    return false;
  } catch {
    return true;
  }
}

if (needsWork()) {
  try {
    const engineScript = path.join(__dirname, "scenery-engine.mjs");
    const child = spawn(process.execPath, [engineScript, "maybe-rotate"], {
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.unref();
  } catch {}
}

process.stdout.write("{}\n");
