# ks-pub（快手音乐开放平台 · 词曲上传助手）

快手音乐开放平台（`musicbiz.kuaishou.com`）词曲上传页的 Chrome / Edge MV3 自动化插件。

- **形态**：Chromium MV3 插件，页内右侧可伸缩侧栏；Chrome / Edge 共用 `dist/` 产物（加载已解压的扩展程序）。
- **零后端、零端口、零远程依赖**：纯本地浏览器运行，队列与文件断点缓存在当前站点 IndexedDB，填写偏好保存在 `chrome.storage.local`。
- **单点选择器收敛**：页面路由、DOM 选择器与接口路径统一集中在 [`src/content/sitemap.ts`](src/content/sitemap.ts)。

## 安装与构建

前提：[Node.js](https://nodejs.org)（LTS）。

```bash
cd ks-pub
npm install
npm run build
```

打开浏览器的扩展管理页（Chrome：`chrome://extensions`，Edge：`edge://extensions`）→ 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `ks-pub/dist/`。

打开 `https://musicbiz.kuaishou.com/#/work/composition/upload` 后，页面右侧会出现 `‹ 快手发布助手` 竖页柄，点击工具栏图标也可展开/收起侧栏。

## 跨电脑安装指南（Windows / macOS · Chrome / Microsoft Edge）

目标电脑无需安装 Node.js 或任何运行环境（要求浏览器内核为 Chrome 111+ 或 Microsoft Edge 111+）：

1. 运行 `npm run pack` 生成离线便携包 `release/ks-pub-v<版本>.zip`，将其或 `dist/` 文件夹复制到新电脑；
2. 若使用 ZIP 包，请先完全解压到本地文件夹（Windows 右键「全部解压缩」，macOS 双击自动解压），得到包含 `manifest.json` 的目录；
3. 按浏览器打开扩展管理页：
   - **Google Chrome**（Windows / macOS）：地址栏输入 `chrome://extensions`
   - **Microsoft Edge**（Windows / macOS）：地址栏输入 `edge://extensions`
4. 打开右上角/左侧「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择解压后的 `ks-pub-v<版本>` 目录；
5. **macOS iCloud 提示**：若物料文件夹位于 iCloud 云盘，请先在访达中右键文件夹选择「立即下载」，确保音频/截图/歌词均为本地实体文件（非 `.icloud` 占位符）。

## 支持的物料目录与字段规则

按快手音乐物料习惯组织目录（支持外层多级包装目录及多首/变速版本）：

```text
【快手】物料/
├── 姜南溪-一抹春妆赴春光/
│   ├── 一抹春妆赴春光.wav      # 音频（mp3/wav，<=100MB）
│   ├── 一抹春妆赴春光.png      # 播放器截图（正方形 >=640×640，<=10MB）
│   ├── 一抹春妆赴春光.txt      # 歌词文本（txt/lrc/krc，<=500KB，含词/曲署名）
│   └── 封面.jpg                # 专辑封面图（插件自动忽略，不误作截图上传）
├── 姜南溪-一抹春妆赴春光（0.8x）/
└── 姜南溪-一抹春妆赴春光（1.2x）/
```

页面字段对应规则：

| 平台字段 | 插件行为 |
|---|---|
| 选择上传类型 | 默认选「词曲作品」（可在面板「填写偏好」修改） |
| 歌曲名称 | 取音频文件名（去扩展名，保留 `（0.8x）` 等版本后缀） |
| 歌手名 | 从文件夹名自动提取（支持 `歌手-歌名` 与 `歌名-歌手`） |
| 词作者 / 曲作者 | 从歌词文件头部提取完整署名（如 `搞什么音乐\山踏嵽`、`搞什么音乐\Leicha`） |
| 录音录像创作者 | **固定留空不填** |
| 播放器截图 | 上传正方形非封面图（忽略 `封面.*` / `cover.*`） |
| 音频 | 上传 `.mp3` / `.wav`，等待 4 步分片上传与平台音频检测完成 |
| 曲谱 | **跳过，不上传** |
| 歌词文件 | 上传 `.txt` / `.lrc` / `.krc` |
| 权利证明 | **跳过，不上传** |

## 验证命令

```bash
npm run check          # 版本一致性 + TypeScript 严格检查 + 单元测试 + esbuild 构建
```

浏览器端到端回归测试服务器：

```bash
node scripts/test-browser.mjs
```
