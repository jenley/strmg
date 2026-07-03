# 任务表单新手友好改造

## 目标

改造任务创建/编辑表单，添加路径浏览器、扫描预览、新手友好选项，降低使用门槛。

## 新增后端 API

### 目录浏览 `GET /api/browse`

查询参数: `path` (要浏览的目录路径)
返回: 该路径下的子目录列表

```json
{
  "path": "/media",
  "parent": "/",
  "directories": [
    { "name": "movies", "path": "/media/movies" },
    { "name": "tv", "path": "/media/tv" }
  ]
}
```

- 只返回目录，不返回文件
- 校验路径安全性（isSafePathPart）
- 需要认证

### 扫描预览 `POST /api/preview`

请求体: `{ "sourcePath", "extensions", "strmFormat", "customUrlPrefix" }`
返回: 扫描结果 + STRM 内容预览

```json
{
  "sourcePath": "/media/movies",
  "fileCount": 12,
  "subtitleCount": 3,
  "files": [
    { "name": "movie1.mkv", "strmContent": "/media/movies/movie1.mkv" }
  ],
  "subtitles": [
    { "name": "movie1.srt" }
  ]
}
```

- 最多返回 50 个文件
- `strmContent` 根据 `strmFormat` 参数生成
- 需要认证

## 前端改造

### 路径选择器

- 源目录/目标目录输入框右侧加下拉箭头
- 点击展开内嵌目录浏览器
- 显示子目录列表（📁 图标 + 名称）
- 点击目录进入，输入框同步更新
- "返回上级" 按钮
- 可直接手动输入路径

### 定时频率选择

下拉预设选项替代 Cron 输入:
- 仅手动执行 → cron = ""
- 每小时 → "0 * * * *"
- 每天凌晨 2 点 → "0 0 2 * * *"
- 每周一凌晨 2 点 → "0 0 2 * * 1"
- 每月 1 号凌晨 2 点 → "0 0 2 1 *"
- 自定义 Cron → 展开输入框

### 媒体文件类型

下拉预设选项:
- 常见视频 → "mp4,mkv,avi"
- 全部视频 → "mp4,mkv,avi,ts,rmvb,wmv,flv,mov"
- 视频+音频 → "mp4,mkv,flac,mp3,wav"
- 自定义 → 展开输入框

### STRM 格式说明

每个选项下方加一行说明文字:
- 相对路径 — movie.mkv（适合 STRM 和媒体在同一目录）
- 绝对路径 — /media/m.mkv（适合固定路径的本地播放）
- file:// — file:///m.mkv（标准 URI 格式）
- 自定义前缀 — 自动拼接路径

### 扫描预览面板

保存按钮上方，折叠区域:
1. "扫描源目录" 按钮
2. 统计摘要（文件数、字幕数）
3. 文件列表（最多 20 个），每个显示文件名 + STRM 内容预览
4. 超出 20 个显示"还有 N 个文件"

### 智能默认

- 任务名称留空时自动生成（如"movies 同步"，取源目录最后一段名称）
- 选好源目录后建议目标目录（如 /strm/{源目录名}）

## 文件变更

- `server/routes/browse.routes.js` — 新增目录浏览 API
- `server/routes/preview.routes.js` — 新增扫描预览 API
- `server/routes/index.js` — 挂载新路由
- `public/app.js` — 改造任务表单渲染
- `public/style.css` — 路径浏览器/预览面板样式
