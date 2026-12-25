---
name: eyecare-scenery
description: >-
  随机切换、联网拉取、挑选或微调「豆沙绿护眼」主题的原生 4K (3840×2160) 自然风景背景与护眼滤镜强度。当用户提到换一张风景、随机 4K 风景壁纸、联网刷新今日风景、锁定当前风景、调整背景风景浓淡时调用。
---

# 豆沙绿护眼 · 原生 4K 自然风景控制指南

`eyecare-green` 插件严格强制 **真 4K UHD (`>= 3840×2160`) 分辨率门禁**，任何低于 `3840×2160` 的图片均自动拒绝入库，输出采用自适应码率控制（`<= 3.76 MiB`）以满足 Antigravity 单张壁纸 `<= 4 MiB` 的上限。

## 优先调用方式

1. **MCP 服务 `eyecare-green_scenery` 工具**：
   - `scenery_next`：随机切换到下一张不重复的真 4K 自然风景（默认 `fetchOnlineFirst: true` 优先从 Bing 官方 `_UHD.jpg` 4K 接口或 Picsum 全画幅单反 `/3840/2160.jpg` 接口拉取新 4K 原片并校验像素宽高）。
   - `scenery_select`：按关键词切换指定的 4K 风景（如 `"索诺玛"`、`"翠谷"` 或在线 4K 风景名称）。
   - `scenery_configure`：调整 4K 滤镜档位（`gentle` 4K 超清原景、`balanced` 4K 清透护眼、`deep` 4K 柔和静谧）或自动轮换频率（`session`、`30min`、`daily`、`locked`）。
   - `scenery_status`：查看当前 4K 风景分辨率、文件大小与全部 4K 库存列表。

2. **CLI 直接调用兜底**：
   ```bash
   node ~/.gemini/config/plugins/eyecare-green/bin/scenery-engine.mjs status
   node ~/.gemini/config/plugins/eyecare-green/bin/scenery-engine.mjs next --online-first
   node ~/.gemini/config/plugins/eyecare-green/bin/scenery-engine.mjs apply <id>
   node ~/.gemini/config/plugins/eyecare-green/bin/scenery-engine.mjs config --filter <gentle|balanced|deep> --policy <session|30min|daily|locked>
   ```
