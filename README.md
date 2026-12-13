<p align="center">
  <img src="build/appicon.png" alt="iDBLink" width="88" />
</p>

<h1 align="center">iDBLink</h1>

<p align="center">
  现代、轻量的跨平台桌面数据库客户端，支持 30 种关系型与 NoSQL 数据库，内置 AI 助手与原生 MCP Server
</p>

<p align="center">
  <a href="https://github.com/iTophua/i-dblink/releases"><img src="https://img.shields.io/github/v/release/iTophua/i-dblink?include_prereleases&style=flat-square" alt="Release" /></a>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-555?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/MCP-49%20Tools-6366F1?style=flat-square" alt="MCP Ready" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#下载安装">下载安装</a> ·
  <a href="#核心功能">核心功能</a> ·
  <a href="#mcp-server">MCP 接入</a> ·
  <a href="#从源码构建">从源码构建</a>
</p>

<p align="center">
  <img src="assets/workbench-light.png" alt="iDBLink SQL 工作台与数据网格" width="100%" />
</p>

---

**iDBLink** 是一款基于 Wails（Go + 系统原生 WebView）与 React 构建的轻量桌面数据库管理工具，无 Electron 内存开销。它将多数据库管理、SQL 工作台、高性能数据浏览、ER 图与结构/数据对比、NoSQL 导入导出与实时监控、内置 AI 助手以及开箱即用的 MCP Server 整合进同一款应用中。

## 支持的数据库（30 种）

| 分类 | 数据库 |
|------|--------|
| **常用开源** | MySQL · PostgreSQL · SQLite · MariaDB |
| **NoSQL 数据库** | Redis · Valkey · Memcached · MongoDB · CouchDB · Elasticsearch（兼容 OpenSearch）· Meilisearch · InfluxDB v2 |
| **分布式与云原生** | TiDB · CockroachDB · OceanBase |
| **分析与时序** | ClickHouse（兼容 AIoTHouse）· TDengine · TimescaleDB · Apache Doris · StarRocks · Amazon Redshift · Greenplum |
| **商业数据库** | SQL Server · Oracle |
| **国产数据库** | 达梦（DM）· 人大金仓（KingbaseES）· 瀚高（HighGo）· VastBase · openGauss · GaussDB |

## 核心功能

### 高效的 SQL 工作台与数据浏览
- **离线 SQL 编辑器**：多标签页、语法高亮、智能补全、SQL 格式化、多语句按方言切分、方言检测与转换。
- **灵活的查询与事务**：支持参数化查询、多结果集切换、会话级手动事务管理、查询结果弹出独立窗口，以及 SQL 片段与执行历史。
- **可视化执行计划**：MySQL / PostgreSQL / SQLite 的 `EXPLAIN` 归一成统一的计划树，自动标注全表扫描、未用索引、额外排序、临时表等瓶颈，节点带自身代价占比、预估行数与实测耗时，可随时切回表格；其他库显示原始 `EXPLAIN` 输出。
- **高性能数据网格**：流畅浏览大数据量，支持单元格/选区原地编辑、明确区分 `NULL` 与空串，右键菜单一键复制为 `INSERT` / `UPDATE` / `DELETE`。
- **单元格检视器与快速图表**：检视器跟随活动单元格，自动识别 JSON、时间戳、Base64、图片与 URL 转义，在文本 / JSON 树 / 时间 / Base64 / 图片 / 十六进制视图间切换，可直接改值写回单元格；查询结果一键切换柱状图 / 折线图 / 饼图（分组、堆叠与多种聚合可配），支持导出 PNG。

### 原生 NoSQL 工作台
- **Redis / Valkey**：按逻辑库隔离的独立连接池、按 `:` 分层命名空间树与平铺视图、游标 `SCAN` 与类型过滤、String / Hash / List / Set / ZSet / Stream 实时浏览与细粒度编辑、TTL 管理与内置 CLI 控制台。
- **Memcached**：纯 Go 文本协议驱动（`lru_crawler metadump` 自动降级 `cachedump`）、键名搜索过滤、Raw/JSON 查看编辑、Flags/TTL 管理、运行统计表与内置 CLI 控制台。
- **MongoDB**：支持直连及 `mongodb+srv://` URI、库/集合浏览与右键管理、无损 Extended JSON 文档卡片与表格双视图、Filter / Sort / 聚合管道、索引查看及支持 `mongosh` 与原生 JSON 命令的控制台。
- **CouchDB**：库管理与系统库保护、`_all_docs` 前缀过滤与分页浏览、带 `_rev` 校验的 JSON 文档编辑、Mango `_find` 查询与 REST 控制台。
- **Elasticsearch**：索引健康度/文档数/体积浏览、Query DSL 文档检索与增删改、嵌套 Mapping 扁平化解析、Kibana 风格 REST 控制台（支持 Basic Auth 与 ApiKey）。
- **Meilisearch**：索引管理与主键配置、即时全文检索（`q` / `filter` / `sort`）、表格/JSON 双视图文档维护、索引 Settings 编辑器与 REST 控制台。
- **InfluxDB v2**：Token 鉴权与 Org 自动探测、Bucket / Measurement 浏览、Flux 查询表格与 CSV 双视图、Line Protocol 时序写入。

### NoSQL 导入导出与实时监控
- **MongoDB 集合导入导出**：流式导出为 JSON Lines / JSON / CSV（筛选、投影、排序、条数上限）；导入支持 insert 与 upsert（按业务键），可选「先导入临时集合、全部成功后整体替换」，中途出错时原集合原封不动。
- **Elasticsearch 导出与 Reindex**：Scroll 流式导出 JSON Lines（query 过滤、仅 `_source`、条数上限）；Reindex 以异步任务提交并实时显示进度，可随时取消，关闭弹窗后任务在服务端继续执行。
- **Redis / Valkey 键迁移与 BigKey 分析**：键导出为 JSON 或可直接回放的命令脚本（含 TTL），导入支持覆盖 / 跳过、TTL 策略与导入前清空；只读的 BigKey 分析给出 Top N 大键与按类型汇总，可直接跳转到对应的键，并提供慢日志查看。
- **实时监控**：Redis / Valkey、MongoDB、ClickHouse、PostgreSQL 系、MySQL 系统一为重点指标、趋势折线、标准 / 扩展指标与每秒速率；其中 Redis / Valkey、MongoDB、ClickHouse 可查看活动会话与正在执行的命令，并终止指定的会话或操作（只读连接上不可用）。

### 内置 AI 助手与多主题外观
- **多模型接入**：预置 DeepSeek、通义千问、智谱 GLM、Kimi、OpenAI，并支持任意 OpenAI 兼容接口（含本地模型）。
- **结合表结构对话**：流式多轮对话与历史自动保存，支持勾选库与表作为上下文，覆盖自然语言生成 SQL、方言互转、SQL 解释与性能优化，结果可一键插入或替换至编辑器。
- **SQL 报错一键诊断**：把数据库报错、出错的语句和涉及表的结构交给 AI（表名写错时附上名字相近的候选表），修正后的语句与原语句做行内差异预览，由你选择替换出错的那一句或追加到编辑器，不会静默改写 SQL。
- **适配 NoSQL 工作台**：在 Redis、MongoDB、Elasticsearch、Meilisearch、InfluxDB、Memcached、CouchDB 下按该库的语法作答，回复里的命令可一键写回命令控制台。
- **精致主题与双语**：提供 3 套主题预设 × 浅色 / 深色 / 跟随系统，完整支持简体中文与 English。

<p align="center">
  <img src="assets/ai-assistant-dark.png" alt="iDBLink 深色主题与内置 AI 助手" width="100%" />
</p>

### 可视化 ER 图与工程工具箱
- **ER 图可视化**：自动排版、外键关联与自引用连线、点击高亮表关系、导出 PNG，并支持将选中表一键发送给 AI 助手分析。
- **完整对象管理**：表、视图、存储过程、函数、触发器、序列浏览与 DDL 查看；内置可视化表设计器。
- **对比、迁移与导入导出**：
  - **结构对比与同步**（MySQL / PostgreSQL）与 **表数据对比**（按主键比对并生成同步 SQL，支持跨库）。
  - **数据导出**（SQL / CSV / Excel / JSON / TXT / XML / Markdown）与 **数据导入**（CSV / Excel / JSON / XML / SQL）。
  - **更多实用工具**：跨库数据迁移、测试数据生成、Markdown 数据库文档生成、数据库备份与恢复、连接进程监控、用户权限管理。

<p align="center">
  <img src="assets/er-diagram.png" alt="iDBLink ER 图可视化与表关系高亮" width="100%" />
</p>

### 安全与桌面原生体验
- **连接与安全**：支持分组与颜色标记、环境标签（生产 / 预发 / 测试 / 开发）、**只读保护**（在后端集中拦截，界面与 MCP 同时生效）、粘贴连接串一键填充连接表单、SSH 隧道（密码/私钥）、SSL/TLS、本地 AES-256-GCM 加密存储；支持直接导入 **Navicat `.ncx`** 连接配置。
- **原生体验**：系统托盘快捷连接、关窗常驻后台、单实例运行、`.sql` 文件双击或拖入直接打开、重启后恢复上次的标签页（含 SQL 草稿）与分屏布局，以及 `⌘K` / `Ctrl+K` 命令面板与全局搜索。
- **日志中心**：操作审计覆盖连接、查询、脚本、DDL、备份恢复与 NoSQL 执行，带库名、摘要、耗时与影响行数；诊断日志级别可即时切换到 Debug，应用内即可查看、筛选、导出与清理。

## MCP Server

iDBLink 内置标准 **Model Context Protocol（MCP）Server**，无需部署额外服务，直接让 Claude Desktop、Cursor、Windsurf、Claude Code 等 AI 客户端复用你在 iDBLink 中已加密保存的连接。

在应用 **「设置 → MCP」** 中可一键复制适配当前系统路径的配置，或手动添加至客户端配置文件：

```json
{
  "mcpServers": {
    "idblink": {
      "command": "/Applications/iDBLink.app/Contents/MacOS/iDBLink",
      "args": ["--mcp", "--stdio"]
    }
  }
}
```

> Windows / Linux 请将 `command` 替换为实际的 `iDBLink` 可执行文件路径。

- **只读安全门禁**：只读查询与执行计划工具按数据库方言词法校验，拦截多语句注入及写操作形态，NoSQL 命令与 REST 请求同样有只读判定；标记为只读的连接，界面与 MCP 的写操作都会在后端被拦截。所有写类工具均标注风险提示。
- **开箱即用**：支持通过连接名或主机片段直接定位目标库；应用升级替换后，后台 MCP 进程会自动重启以加载新版本。

<details>
<summary>查看内置的 49 个 MCP 工具</summary>

| 类别 | 工具 |
|------|------|
| **连接管理** | `list_connections` · `create_connection` · `update_connection` · `delete_connection` · `test_connection` |
| **元数据探索** | `list_databases` · `list_schemas` · `list_tables` · `describe_table` · `get_table_info` · `get_table_ddl` · `get_database_ddl` · `search_columns` |
| **数据库对象** | `list_views` · `list_procedures` · `get_procedure_body` · `list_functions` · `get_function_body` · `list_triggers` · `list_sequences` |
| **查询与执行** | `execute_query`（只读）· `explain_query` · `execute_update` · `execute_ddl` · `execute_procedure` · `execute_script` |
| **NoSQL 工具** | `redis_read`（只读）· `redis_execute` · `memcached_read`（只读）· `memcached_execute` · `mongodb_find`（只读）· `mongodb_execute` · `couchdb_read`（只读）· `couchdb_execute` · `es_search`（只读）· `es_request` · `meilisearch_search`（只读）· `meilisearch_request` · `influx_query`（只读）· `influx_write` |
| **事务控制** | `begin_transaction` · `commit_transaction` · `rollback_transaction` · `get_transaction_status` |
| **运维与权限** | `list_processes` · `kill_process` · `list_users` · `list_privileges` · `get_server_info` |

</details>

## 下载安装

### macOS（Apple Silicon / M 系列芯片）

**方式一：通过 Homebrew 安装（推荐，免手动放行）**

```bash
brew install --cask --no-quarantine itophua/tap/idblink
```

> Homebrew 7+ 首次使用第三方 Tap 如提示未信任，按提示先执行 `brew trust itophua/tap` 再安装即可。

**方式二：手动下载安装包**

前往 [GitHub Releases](https://github.com/iTophua/i-dblink/releases) 下载 `iDBLink-macos-arm64.dmg` 拖入应用程序目录（`iDBLink-macos-arm64.zip` 供应用内自动更新）。

> 由于预构建包暂未进行 Apple 签名公证，手动下载首次打开如提示「无法验证开发者」或「已损坏」，任选以下一种方式放行即可（后续通过应用内在线更新不会再弹）：
> - **系统设置**：点击弹窗「完成」→ 打开 **系统设置 → 隐私与安全性** → 拉到底部点击 **「仍要打开」**；
> - **终端命令**：执行 `xattr -cr /Applications/iDBLink.app` 后重新打开。

### Windows / Linux

前往 [GitHub Releases](https://github.com/iTophua/i-dblink/releases) 下载对应平台的安装包：

- **Windows（amd64）**：下载 `iDBLink-amd64-installer.exe` 安装包，或直接运行 `iDBLink.exe`。
- **Linux（amd64）**：提供 `idblink-x86_64.AppImage`、`iDBLink-linux-amd64.deb`（Ubuntu 24.04+ / Debian 13+）、`iDBLink-linux-amd64.rpm`（Fedora 40+）与 `iDBLink-linux-amd64.tar.gz`；`.deb`/`.rpm`/`.tar.gz` 需系统具备 **GTK4 + WebKitGTK 6.0** 运行库。
- **平台说明**：当前主要在 **macOS** 上持续开发与实机验证，Windows 与 Linux 包由 GitHub Actions 自动构建发布。

## 从源码构建

前置环境：Go `1.26+`、Node.js `22+`、pnpm `11+`、[Wails v3 CLI](https://github.com/wailsapp/wails)（`v3.1.0`）。

```bash
# 安装 Wails v3 CLI（确保 ~/go/bin 在 PATH 中）
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0

# 克隆并安装前端依赖
git clone https://github.com/iTophua/i-dblink.git
cd i-dblink
cd frontend && pnpm install && cd ..

# 开发模式运行
pnpm dev

# 构建生产包（macOS 产物在 build/bin/iDBLink.app）
wails3 task package
```

<details>
<summary>开发与测试命令</summary>

```bash
# 前端测试 / 类型检查 / 代码规范
pnpm test
cd frontend && pnpm exec tsc --noEmit
pnpm lint

# Go 后端测试（项目根目录执行）
go test ./...

# 打包 macOS DMG（需提前安装 create-dmg）
pnpm package

# 可选：启动 Docker 中的 MySQL / PostgreSQL 运行真库集成测试
docker compose -f docker-compose.test.yml up -d
IDBLINK_TX_SMOKE_MYSQL=1 IDBLINK_TX_SMOKE_PG=1 \
  go test ./backend/db ./backend/api ./backend/mcpserver -run 'Real|SessionScoped' -count=1 -v
docker compose -f docker-compose.test.yml down -v

# 可选：Redis / MongoDB / Elasticsearch / ClickHouse 的真实库集成测试（容器启动命令见 AGENTS.md）
IDBLINK_REAL_REDIS_PORT=16379 IDBLINK_REAL_MONGO_PORT=17017 \
  go test ./backend -run TestRealDB_ -count=1 -v   # 按需设置 IDBLINK_REAL_<DB>_PORT，未设置的库自动跳过
```

</details>

## 参与贡献

欢迎提交 [Issue](https://github.com/iTophua/i-dblink/issues) 反馈问题或建议，也欢迎直接提交 Pull Request。提交前请确保本地 `pnpm test`、`go test ./...` 与类型检查通过。

## 开源协议

基于 [MIT License](LICENSE) 开源。
