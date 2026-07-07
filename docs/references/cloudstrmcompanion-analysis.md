# CloudStrmCompanion 插件流程分析

> 源码路径: `/vol1/1000/MP-data/MP参考插件/cloudstrmcompanion/`
> 版本: 1.3.4 | 作者: thsrite | 单文件: `__init__.py` (1342行)
> 依赖: `watchdog~=6.0.0`

---

## 一、插件定位

MoviePilot 插件，解决**云盘媒体 → strm 生成**的问题。

当媒体文件存储在云盘（115 网盘，通过 alist / CloudDrive2 挂载）时，Emby/Jellyfin 无法直接播放。本插件的方案：监控本地镜像目录，自动为每个媒体文件生成 `.strm` 文件（内容是指向云端的 URL），媒体服务器读取 strm 实现流式播放。

**一句话：监控本地目录 → 生成 strm → 通知 Emby 增量刷新。**

---

## 二、配置项总览

### 核心开关

| 配置键 | 类型 | 说明 |
|---|---|---|
| `enabled` | bool | 总开关 |
| `onlyonce` | bool | 立即执行一次全量扫描 |
| `monitor` | bool | 启用 watchdog 实时监控 |
| `cover` | bool | 覆盖已存在的 strm 文件 |
| `copy_files` | bool | 复制附属文件（nfo、jpg 等）到 strm 目录 |
| `copy_subtitles` | bool | 复制字幕文件（srt/ass/ssa/sub） |
| `refresh_emby` | bool | strm 生成后触发 Emby 增量刷新 |
| `notify` | bool | 发送处理通知 |
| `uriencode` | bool | URL 编码云端路径 |

### 目录映射（核心配置）

`monitor_confs`，每行一条规则，`#` 分隔：

```
本地挂载路径#strm输出路径#云端路径#格式字符串
```

可选修饰符：
- 追加 `$monitor_mode` — 强制监控模式
- 追加 `@category_name` — 分类标签（用于远程命令）

**格式字符串占位符：**
- `{local_file}` — 替换为本地文件完整路径
- `{cloud_file}` — 替换为云端文件路径

**示例：**
```
/mnt/media#/mnt/library#/cloud/media#{local_file}
/mnt/media#/mnt/library#/cloud/media#http://192.168.1.100:5244/d/115{cloud_file}
```

### 其他配置

| 配置键 | 说明 |
|---|---|
| `interval` | 通知聚合间隔秒数（默认 10） |
| `url` | Webhook POST 地址 |
| `mediaservers` | 要刷新的 Emby 服务器名列表 |
| `emby_path` | 路径映射：`MoviePilot路径:Emby路径`（逗号分隔多组） |
| `rmt_mediaext` | 媒体文件扩展名列表（逗号分隔） |
| `other_mediaext` | 非媒体文件扩展名列表（用于 copy_files） |
| `path_replacements` | strm 内容的自定义查找替换规则（每行一条） |

---

## 三、核心流程

### 3.1 初始化流程 (`init_plugin`)

```
init_plugin(config)
  │
  ├─ 解析所有配置项
  │
  ├─ 逐行解析 monitor_confs
  │   └─ 建立字典：_strm_dir_conf / _cloud_dir_conf / _format_conf / _category_conf
  │      （均以 local_dir 为 key）
  │
  ├─ 校验：strm 输出目录不能是监控目录的子目录
  │
  ├─ [monitor=true] → 为每个监控目录启动 PollingObserver（watchdog）
  │   └─ 绑定 FileMonitorHandler → on_created / on_moved
  │
  ├─ [onlyonce=true] → 3秒后调度一次 scan()，然后重置标志
  │
  ├─ [notify=true] → 每15秒调度 send_msg()
  │
  └─ 启动 BackgroundScheduler
```

### 3.2 实时监控（watchdog）

```python
FileMonitorHandler (watchdog.FileSystemEventHandler)
  ├─ on_created(event) → event_handler(event, "创建", mon_path, event.src_path)
  └─ on_moved(event)  → event_handler(event, "移动", mon_path, event.dest_path)
```

`event_handler` 过滤掉目录和 `.fuse_hidden` 文件后，调用 `__handle_file()`。

### 3.3 全量扫描 (`scan`)

```
scan()
  └─ os.walk(每个监控目录)
      └─ 跳过：extrafanart、/@Recycle、/#recycle、/.、@eaDir
          └─ 对每个文件调用 __handle_file()
```

### 3.4 单文件处理 (`__handle_file`) — 核心方法

**全局线程锁保护**，流程如下：

```
__handle_file(event_path, mon_path)
  │
  ├─ 路径映射
  │   ├─ target_file = event_path 的 mon_path 前缀 → strm_dir
  │   └─ cloud_file  = event_path 的 mon_path 前缀 → cloud_dir
  │
  ├─ 判断文件扩展名
  │   │
  │   ├─ [是媒体文件] (匹配 rmt_mediaext)
  │   │   │
  │   │   ├─ __format_content() → 生成 strm 内容
  │   │   │   └─ 将 {local_file} 或 {cloud_file} 替换进格式字符串
  │   │   │
  │   │   ├─ __create_strm_file() → 写入 .strm 文件
  │   │   │   ├─ 创建目标目录（如不存在）
  │   │   │   ├─ 改扩展名为 .strm
  │   │   │   ├─ [已存在 && !cover] → 跳过
  │   │   │   ├─ 应用 path_replacements 替换规则
  │   │   │   ├─ 写入文件
  │   │   │   ├─ [url 有值] → POST {"path": content, "type": "add"} 到 webhook
  │   │   │   ├─ [notify] → 累积媒体元数据到 self._medias
  │   │   │   └─ [refresh_emby] → __refresh_emby_file()
  │   │   │
  │   │   ├─ 处理同名附属文件（nfo、jpg 等）
  │   │   │   └─ [copy_files && 匹配 other_mediaext] → 复制
  │   │   │
  │   │   └─ 处理缩略图
  │   │       └─ 检查 {stem}-thumb.jpg → 复制
  │   │
  │   └─ [非媒体文件]
  │       └─ __handle_other_files()
  │           ├─ [copy_files && 匹配 other_mediaext] → 复制
  │           └─ [copy_subtitles && 是字幕文件] → 复制
```

### 3.5 通知聚合 (`send_msg`)

```
send_msg()  [每15秒执行]
  └─ 遍历 self._medias 累积器
      └─ 距上次更新 > interval秒（或是电影）
          ├─ chain.recognize_media() → 获取海报/背景图（TMDB）
          ├─ 发送通知："XXX Strm已生成, 共N个文件"
          └─ 从累积器移除
```

**设计意图**：避免逐集通知轰炸，同一剧集的所有分集聚合成一条消息。

### 3.6 Emby 增量刷新 (`__refresh_emby_file`)

```
__refresh_emby_file(strm_file)
  │
  ├─ MediaServerHelper.get_services(name_filters, type_filter="emby")
  │   └─ 获取配置的 Emby 服务器实例
  │
  ├─ __get_path(strm_file)
  │   └─ 本地路径 → Emby 路径（通过 emby_path 映射规则）
  │
  └─ POST [HOST]/emby/Library/Media/Updated?api_key=[KEY]
      └─ Body: {"Updates": [{"Path": path, "UpdateType": "Created"}]}
         → Emby 立即导入该文件，无需全库扫描
```

### 3.7 远程命令

注册两个斜杠命令：

| 命令 | 说明 |
|---|---|
| `/cloud_strm_companion` | 触发全量同步 |
| `/strm <参数>` | 定向同步 |

`/strm` 支持多种模式：

```
/strm /path/to/file          → 处理指定路径
/strm category_name 5        → 处理该分类下最近修改的5个子目录
/strm category_name show_name → 处理该分类下匹配名称的目录
```

`__find_related_paths()` 实现模糊匹配：查找所有以给定名称开头的目录，按修改时间降序排列。

---

## 四、类与方法关系图

```
CloudStrmCompanion (_PluginBase)
│
├── init_plugin(config)              初始化配置 + 启动监控/调度
├── event_handler(event, ...)        watchdog 事件入口
├── scan()                           全量扫描
├── __handle_file(path, mon_path)    ★ 核心：单文件处理
│   ├── __format_content()           生成 strm 内容
│   ├── __create_strm_file()         写入 strm 文件
│   │   └── __refresh_emby_file()    通知 Emby
│   │       └── __get_path()         路径映射
│   └── __handle_other_files()       处理附属文件
│
├── strm_one(event)                  PluginAction 事件处理
├── remote_sync_one(event)           /strm 命令处理
│   ├── __find_related_paths()       模糊目录匹配
│   └── __handle_limit()             N个最近处理
│
├── send_msg()                       定时通知聚合
├── __update_config()                持久化配置
├── stop_service()                   停止监控和调度
├── get_form()                       返回 Vue.js 表单定义
└── get_command()                    注册远程命令

FileMonitorHandler (FileSystemEventHandler)
├── on_created → event_handler("创建")
└── on_moved   → event_handler("移动")
```

---

## 五、外部集成

### Emby（主要）

- 通过 REST API `Library/Media/Updated` 实现增量刷新
- 路径映射：MoviePilot 本地路径 → Emby 可见路径
- 仅支持 `type == "emby"` 的服务器

### Webhook

- 可选 POST 到任意 URL
- Payload: `{"path": strm_content, "type": "add"}`

### Jellyfin

- 无显式支持（UI 仅列出 emby 类型服务器）
- 理论上 Jellyfin API 兼容 Emby，可能可用但未验证

---

## 六、设计要点

1. **线程安全**：`__handle_file` 使用全局锁，防止并发写入冲突
2. **通知聚合**：15秒轮询 + interval 防抖，同剧集分集合批通知
3. **增量刷新**：不触发 Emby 全库扫描，仅通知新增文件路径
4. **路径三层映射**：本地挂载 → strm 输出 → 云端路径，通过格式字符串灵活组合
5. **附属文件处理**：同名匹配（含方括号通配）+ thumb 图片单独处理
6. **跳过规则**：extrafanart、回收站、隐藏文件、@eaDir
