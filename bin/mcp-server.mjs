#!/usr/bin/env node
/**
 * Eyecare Green MCP Server (Memory-Isolated v2.2)
 * Heavy 4K bitmap decoding/sharpening/encoding runs in short-lived child processes via execFile,
 * so the resident MCP daemon NEVER retains 4K ArrayBuffers (stays ~35 MiB forever instead of ~185 MiB).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_SCRIPT = path.join(__dirname, "scenery-engine.mjs");

const SERVER_INFO = {
  name: "eyecare-green_scenery",
  version: "2.2.0",
};

const FILTER_KEYS = ["gentle", "balanced", "deep"];
const POLICY_KEYS = ["session", "30min", "1hour", "daily", "locked"];

const TOOLS = [
  {
    name: "scenery_status",
    description:
      "查看当前豆沙绿护眼主题的激活 4K 风景信息、护眼滤镜强度、自动随机轮换策略，以及全部可选 4K 风景列表（含在线缓存风景与内置原生 4K 风景）。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "scenery_next",
    description:
      "立即随机切换到下一张不重复的原生 4K (3840×2160) 自然风景壁纸（零白雾微锐化处理，热刷新首页与对话页背景）。可设置 fetchOnlineFirst=true 优先从 Bing 官方 UHD 4K 或 Picsum 4K 自然精选联网拉取新风景。",
    inputSchema: {
      type: "object",
      properties: {
        fetchOnlineFirst: {
          type: "boolean",
          description: "是否优先从网上实时拉取一张全新的 4K 自然风景照片并应用（默认 true）。若离线则从本地 4K 风景库随机切换。",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "scenery_select",
    description:
      "切换到指定 ID 或名称关键词的 4K 风景壁纸（例如 '索诺玛'、'翠谷' 或在线 4K 风景 ID）。",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "风景 ID 或标题/地点关键词",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "scenery_configure",
    description:
      "调整 4K 豆沙绿护眼风景的滤镜强度或自动随机轮换频率。修改滤镜强度后会立即对当前风景重新渲染并实时热刷新主题壁纸。",
    inputSchema: {
      type: "object",
      properties: {
        filterPreset: {
          type: "string",
          enum: FILTER_KEYS,
          description: "护眼滤镜档位：gentle（4K 超清原景）、balanced（4K 清透护眼，默认）、deep（4K 柔和静谧）",
        },
        rotationPolicy: {
          type: "string",
          enum: POLICY_KEYS,
          description: "自动轮换策略：session（每次新对话自动换景）、30min（每30分钟）、1hour（每小时自动轮换）、daily（每天一次）、locked（锁定当前风景）",
        },
        preferOnline: {
          type: "boolean",
          description: "是否允许后台静默联网补充每日 4K 新自然风景（默认 true）",
        },
      },
      additionalProperties: false,
    },
  },
];

function getPluginRoot() {
  return process.env.EYECARE_PLUGIN_ROOT
    ? path.resolve(process.env.EYECARE_PLUGIN_ROOT)
    : path.resolve(__dirname, "..");
}

function getDataDir() {
  const explicitDir = process.env.EYECARE_PLUGIN_DATA?.trim();
  const envDir = process.env.PLUGIN_DATA?.trim();
  const isForeignPluginData =
    envDir && /(?:^|[\\/])plugin[-_]data[\\/]/i.test(envDir) && !envDir.includes("eyecare-green");
  return explicitDir || (envDir && !isForeignPluginData ? envDir : "")
    || path.join(os.homedir(), ".gemini", "config", "plugin-data", "eyecare-green");
}

function readJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {}
  return fallback;
}

function readLightCatalog() {
  const state = readJsonSafe(path.join(getDataDir(), "state.json"), { onlineItems: [] });
  const builtins = readJsonSafe(path.join(getPluginRoot(), "assets", "gallery", "manifest.json"), []);
  const customDirs = Array.isArray(state.customDirs) && state.customDirs.length > 0
    ? state.customDirs
    : [path.join(os.homedir(), "Pictures", "4kwallpapers")];
  const custom = [];
  for (const dir of customDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const name of fs.readdirSync(dir).sort()) {
        if (name.startsWith(".") || !/\.(jpe?g|png|webp|heic)$/i.test(name)) continue;
        const slug = name.replace(/\.(jpe?g|png|webp|heic)$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "-").toLowerCase();
        const id = `local-${slug}`;
        custom.push({
          id,
          title: name.replace(/\.(jpe?g|png|webp|heic)$/i, "").replace(/3840x2160/i, "").replace(/[-_]+/g, " ").trim(),
          location: `${dir} (原生 4K 本地壁纸库)`,
          source: "本地 4K 壁纸库 · 4kwallpapers",
          active: id === state.currentId,
        });
      }
    } catch {}
  }
  const online = (state.onlineItems || []).map((x) => ({
    id: x.id,
    title: x.title,
    location: x.location,
    source: x.provider === "bing" ? "在线 4K UHD · Bing" : "在线 4K 原片 · Picsum",
    active: x.id === state.currentId,
  }));
  const local = builtins.map((x) => ({
    id: x.id,
    title: x.title,
    location: x.location,
    source: `内置原生 4K · ${x.resolution || "3840×2160"}`,
    active: x.id === state.currentId,
  }));
  return { state, catalog: [...custom, ...online, ...local] };
}

function runEngineIsolated(args) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [ENGINE_SCRIPT, ...args],
      { env: process.env, timeout: 60000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message || "Engine execution failed").trim()));
          return;
        }
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch {
          resolve({ raw: stdout.trim() });
        }
      }
    );
  });
}

function sendJson(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + "\n");
  } catch {}
}

function formatTextResult(data) {
  return {
    content: [
      {
        type: "text",
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

export async function handleRequest(msg) {
  if (!msg || typeof msg !== "object") return null;
  const { id, method, params } = msg;
  const isNotification = !Object.prototype.hasOwnProperty.call(msg, "id");

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  try {
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };

    if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments || {};

      if (name === "scenery_status") {
        const res = await runEngineIsolated(["status"]);
        const { catalog } = readLightCatalog();
        return {
          jsonrpc: "2.0",
          id,
          result: formatTextResult({ status: res, availableScenery: catalog }),
        };
      }

      if (name === "scenery_next") {
        const cliArgs = args.fetchOnlineFirst === false ? ["next"] : ["next", "--online-first"];
        const res = await runEngineIsolated(cliArgs);
        return { jsonrpc: "2.0", id, result: formatTextResult(res) };
      }

      if (name === "scenery_select") {
        const q = String(args.query || "").trim().toLowerCase();
        if (!q) throw new Error("请提供风景 ID 或关键词");
        const { catalog } = readLightCatalog();
        const hit =
          catalog.find((x) => x.id.toLowerCase() === q) ||
          catalog.find((x) => `${x.title} ${x.location} ${x.id}`.toLowerCase().includes(q));
        if (!hit) {
          throw new Error(`未找到匹配「${args.query}」的 4K 风景，可先调用 scenery_status 查看列表`);
        }
        const res = await runEngineIsolated(["apply", hit.id]);
        return { jsonrpc: "2.0", id, result: formatTextResult(res) };
      }

      if (name === "scenery_configure") {
        const cliArgs = ["config"];
        if (args.filterPreset) cliArgs.push("--filter", String(args.filterPreset));
        if (args.rotationPolicy) cliArgs.push("--policy", String(args.rotationPolicy));
        if (typeof args.preferOnline === "boolean") cliArgs.push("--online", String(args.preferOnline));
        const res = await runEngineIsolated(cliArgs);
        return { jsonrpc: "2.0", id, result: formatTextResult(res) };
      }

      return {
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: `未知工具: ${name}` }] },
      };
    }

    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      result: { isError: true, content: [{ type: "text", text: err?.message || String(err) }] },
    };
  }
}

function startStdio() {
  process.stdout.on("error", () => {});
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        sendJson({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        continue;
      }
      handleRequest(parsed).then((resp) => {
        if (resp) sendJson(resp);
      });
    }
  });

  process.stdin.on("end", () => {
    const trailing = buffer.trim();
    if (trailing) {
      try {
        const parsed = JSON.parse(trailing);
        handleRequest(parsed).then((resp) => {
          if (resp) sendJson(resp);
          process.exit(0);
        });
        return;
      } catch {}
    }
    process.exit(0);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startStdio();
}
