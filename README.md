# antigravity-eyecare-green

专为 **Google Antigravity** 打造的 **豆沙绿护眼 · 原生 4K (`3840×2160`) 随机风景主题插件**。

在保证正文、代码块与全部 18 个语法高亮 token 严格达到 **WCAG AA (`>= 4.5:1`)** 对比度的前提下，提供深浅双模式护眼配色、真 4K 壁纸自动轮换、本地 4K 壁纸目录动态扫描、在线 4K 自然风光兜底抓取以及内存隔离的 MCP 工具控制。

## 核心特性

- **三套成对深浅双模式主题预设**（共 6 个主题 JSON，均通过对比度校验）：
  - `豆沙绿护眼`（默认推荐）：底层展示零白雾、3×3 微锐化真 4K 原片；中央阅读列铺设干净边线的悬浮豆沙绿（`78%`）或深森墨玉（`72%`）阅读玉笺。
  - `豆沙绿·全景画卷`：浅色采用更通透的阅读玉笺，深色采用无边框全屏 4K 夜景原片。
  - `豆沙绿·竹影宣纸`：纯矢量无限分辨率东方雾山竹影与宣纸短纤维纹样（零空闲 GPU 无限动画）。
- **严格真 4K (`>= 3840×2160`) 门禁与自适应体积守卫**：
  - 自动校验物理像素宽高，低于 `3840×2160` 的图片拒绝入库。
  - 在保持 4K 829 万像素不缩水的前提下，自动调节 JPEG 质量确保 `<= 3.76 MiB`（低于 Antigravity 单张壁纸 `4 MiB` 上限）。
- **本地 4K 目录动态扫描 + 在线 4K 自然风光双引擎**：
  - 默认自动扫描 `~/Pictures/4kwallpapers`（自动跳过 `.crdownload` 等未完成下载临时文件），不额外复制原图。
  - 在线优先调用 Bing 官方 `_UHD.jpg` 4K 接口与 Picsum 全画幅 `/3840/2160.jpg` 自然风光精选源，通过图像文件头魔数校验拦截非图片响应。
- **低内存与高响应设计**：
  - MCP 服务（`eyecare-green_scenery`）通过一次性子进程运行 4K 图像处理，常驻 RSS 稳定在约 `35–37 MiB`。
  - 4K 引擎采用 64 行分块流式 BMP 读写、3 行滚动窗口原地 3×3 微锐化与单一输出缓冲复用，大幅降低峰值内存。
  - `assets/active-*.jpg` 精简为 3 个唯一文件（`active-light.jpg`、`active-dark.jpg`、`active-pano-dark.jpg`），避免重复解码 4K 纹理缓存。
  - `SessionStart` 钩子内置冷却期前置跳过与 `O_EXCL` 文件排他锁，默认 `1hour`（每小时自动轮换）且不阻塞新会话启动。

## 环境要求

- **操作系统**：macOS（图像编解码与尺寸检测调用系统原生 `/usr/bin/sips`）
- **运行时**：Node.js 18+（推荐 Node 20/22/23，无任何第三方 npm 依赖）
- **客户端**：Google Antigravity

## 安装方式

1. 将本仓库克隆到 Antigravity 全局插件目录：

   ```bash
   git clone git@github.com:deng-ming-hao/antigravity-eyecare-green.git \
     ~/.gemini/config/plugins/eyecare-green
   ```

2. （可选）初始化本地 4K 风景库（从 macOS 系统自带 4K/6K 风景母片生成初始 4K 壁纸）：

   ```bash
   node ~/.gemini/config/plugins/eyecare-green/bin/build-gallery.mjs
   ```

3. 或者直接将任意 `3840×2160` 以上的 `.jpg` / `.png` / `.webp` / `.heic` 壁纸放入 `~/Pictures/4kwallpapers`，运行一次换景命令即可生效：

   ```bash
   node ~/.gemini/config/plugins/eyecare-green/bin/scenery-engine.mjs next
   ```

4. 在 Antigravity 的 **Customizations / Themes** 中找到 **豆沙绿护眼 · 4K 随机风景**，点击主题卡片上的 **Apply** 即可启用。

## 使用说明

### 1. 对话内自然语言 / Skill 调用

启用插件后，可直接使用 `/eyecare-scenery` 或自然语言：

- `/eyecare-scenery 切换下一张`
- `帮我切换一张在线 4K 自然风景`
- `把 4K 风景滤镜调成超清原景模式`
- `将自动轮换频率改成每小时一次` / `锁定当前这张风景`

### 2. CLI 命令参考

```bash
ENGINE=~/.gemini/config/plugins/eyecare-green/bin/scenery-engine.mjs

# 查看当前激活壁纸、分辨率、库存数量与策略
node "$ENGINE" status

# 切换到下一张不重复 4K 壁纸（加 --online-first 优先联网拉取新 4K 原片）
node "$ENGINE" next
node "$ENGINE" next --online-first

# 调整护眼滤镜档位（gentle | balanced | deep）与轮换策略（session | 30min | 1hour | daily | locked）
node "$ENGINE" config --filter balanced --policy 1hour

# 清理已淘汰的孤儿缩略图
node "$ENGINE" prune

# 运行引擎自检断言
node "$ENGINE" self-test
```

### 3. 数据目录说明

- MCP 服务运行时优先使用宿主传入的 `PLUGIN_DATA`（若指向其他插件的 `plugin_data` / `plugin-data` 目录则自动忽略并回退）。
- CLI 默认使用 `~/.gemini/config/plugin-data/eyecare-green`，也可通过环境变量 `EYECARE_PLUGIN_DATA` 显式指定。

## 目录结构

```text
antigravity-eyecare-green/
├── plugin.json                         # 插件清单
├── hooks.json                          # SessionStart 零阻塞轮换钩子
├── mcp_config.json                     # MCP 服务声明（eyecare-green_scenery）
├── bin/
│   ├── scenery-engine.mjs              # 4K 图像门禁、流式微锐化、调色、轮换与锁引擎
│   ├── mcp-server.mjs                  # 内存隔离的 stdio MCP 服务端
│   ├── session-start.mjs               # 冷却期前置跳过启动钩子
│   └── build-gallery.mjs               # 从 macOS 4K/6K 母片初始化内置图库
├── themes/                             # 3 对共 6 个浅/深双模式主题预设 JSON
├── assets/                             # 矢量图标、竹影宣纸壁纸与阅读玉笺 SVG
├── skills/eyecare-scenery/SKILL.md     # /eyecare-scenery 技能定义
├── LICENSE                             # MIT-NO CLAUDE LICENSE
└── .gitignore
```

## 隐私与安全

- 本仓库不包含任何运行期生成的图片缓存、用户本地壁纸、个人配置或凭据。
- 本插件不修改 Antigravity 宿主 `config.json`。
- 在线图片拉取失败或离线时自动回退到本地 4K 壁纸库，不影响正常使用。

## 开源协议

本项目采用 [MIT-NO CLAUDE LICENSE](./LICENSE)。
