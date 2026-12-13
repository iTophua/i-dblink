# 更新日志

本文件记录 **iDBLink** 的公开版本变更内容，发布流水线会自动提取对应版本章节作为 GitHub Release 更新说明。

## [v0.1.2] - 2026-12-13

大幅扩充数据库支持至 **30 种**（全面接入原生 NoSQL 家族、分布式与分析型数据库），内置 MCP 工具扩展至 **49 个**，并全面升级备份恢复引擎与工作台交互体验。

### 新增数据库与原生 NoSQL 工作台
- **支持数据库 12 → 30 种**（全部纯 Go 零 CGO 驱动，支持 SSH 隧道与 SSL/TLS）：
  - **NoSQL 数据库（8 种）**：新增 **Redis**、**Valkey**、**Memcached**、**MongoDB**、**CouchDB**、**Elasticsearch（兼容 OpenSearch）**、**Meilisearch**、**InfluxDB v2**。
  - **分布式、分析与国产 SQL（新增 10 种）**：**TiDB**、**CockroachDB**、**OceanBase**、**openGauss**、**GaussDB**、**Apache Doris**、**StarRocks**、**Amazon Redshift**、**Greenplum**、**TimescaleDB**，并修复 **MariaDB 11** 表状态与进程列表元数据兼容。
- **7 套原生 NoSQL 工作台与控制台**：
  - Redis / Valkey（按逻辑库隔离连接池、分层命名空间树、6 种数据结构实时编辑、TTL 管理与 CLI）、Memcached（键扫描/编辑/运行统计/CLI）、MongoDB（文档卡片/表格、Filter/Sort/聚合管道、索引与 Shell）、CouchDB（文档编辑、Mango `_find` 查询与 REST 控制台）、Elasticsearch（索引/Mapping/Query DSL/REST 控制台）、Meilisearch（即时全文检索、过滤排序、Settings 编辑与 REST 控制台）、InfluxDB v2（Bucket/Measurement 浏览、Flux 查询与 Line Protocol 写入）。
  - 统一支持左右分栏拖拽调宽持久化、长键名与 JSON 自动换行及格式化、下拉防截断。
- **MCP Server 扩展至 49 个工具**：新增 `redis_read`/`redis_execute`、`memcached_read`/`memcached_execute`、`mongodb_find`/`mongodb_execute`、`couchdb_read`/`couchdb_execute`、`es_search`/`es_request`、`meilisearch_search`/`meilisearch_request`、`influx_query`/`influx_write`，所有只读工具均配备独立只读安全门禁。

### 功能升级与体验优化
- **数据库备份与恢复全面重构**：
  - 新增零依赖内置纯 Go 备份恢复引擎，开箱支持全部 SQL 家族（流式 SQL + `.sql.gz` 压缩、单物理连接粘滞会话恢复、方言级切分支持 MySQL `DELIMITER` 与 PG `$$`）、SQLite `VACUUM INTO` 在线热备恢复、MongoDB 无损 Extended JSON 归档与索引恢复；
  - 系统 CLI（`mysqldump`/`mysql`/`pg_dump`/`pg_restore`/`psql`）自动扫描 Homebrew 与系统常见路径并支持 `PGDMP` 二进制归档；接入 Wails 原生保存/打开文件对话框，支持表/集合多选、实时进度条与中途取消。
- **连接树、右键菜单与全局入口联动**：
  - 修复点击库/索引/Bucket 不切换目标库与高亮的问题；NoSQL 叶子节点双击直接打开独立浏览标签页；补齐 SQL/Mongo 删库、表/集合重命名、ES/Meili 建删索引、CouchDB 建删库及目录节点右键菜单；补齐全部 30 种库 Pro 徽标。
  - 新建连接弹窗新增数据库类型实时搜索（支持名称、标识、常用别名与分类过滤）；SQL 专属工具过滤 NoSQL 连接；顶栏按钮与 `⌘K` 命令面板全面适配 NoSQL。
- **状态栏一键更新**：右下角常驻当前版本号并在左侧显示「更新 / 重启更新」按钮，点击直接触发下载并更新（后台已暂存则直接零等待重启应用），下载过程中实时展示百分比进度。

## [v0.1.1] - 2026-12-12

优化在线更新体验、关于页信息展示与 macOS 安装分发。

### 改进与新增
- **关于页升级**：顶部品牌图标替换为 iDBLink 应用图标，版本号旁新增「已是最新版本 / 需要更新 / 下次启动更新」实时状态标识，首次进入关于页自动刷新检查。
- **更顺手的自动更新策略**：
  - 支持开启「自动后台下载更新」，发现新版本时后台静默下载并校验 SHA256，下次启动自动完成替换更新；状态栏与关于页也支持随时点击「立即重启更新」。
  - 用户主动点击「下载并更新」时，下载与校验完成后直接自动执行更新重启，无需再次点击确认。
- **版本更新记录优化**：默认展示最新版本或当前版本至最新版本的更新内容并自动展开新版本，更早版本支持通过「查看更多历史版本」按需展开/加载或跳转 GitHub 查看。
- **macOS Homebrew Tap 分发**：新增官方 Tap（`brew install --cask --no-quarantine itophua/tap/idblink`），安装自动清除隔离属性，免手动放行。

## [v0.1.0] - 2026-12-12

首个公开跨平台版本（macOS Apple Silicon · Windows · Linux）。

### 核心功能
- **12 种数据库支持**：MySQL、PostgreSQL、SQLite、MariaDB、SQL Server、Oracle、达梦（DM）、人大金仓（KingbaseES）、瀚高（HighGo）、VastBase、ClickHouse、TDengine，支持 SSH 隧道、SSL/TLS、分组管理及 Navicat `.ncx` 导入。
- **离线 SQL 工作台与高性能数据网格**：内置本地 Monaco 编辑器（多标签、智能补全、SQL 格式化、方言切分与转换）、参数化查询、执行计划、会话级手动事务管理、查询结果独立弹出窗口，以及原地编辑与批量 SQL 复制。
- **内置 AI 助手与原生 MCP Server**：支持 DeepSeek、通义千问、智谱 GLM、Kimi、OpenAI 及兼容接口，结合库表上下文生成/解释/优化 SQL；内置 35 个标准 MCP 工具，可直接接入 Claude Desktop / Cursor / Claude Code 等客户端。
- **可视化工程工具箱**：ER 图自动排版与外键高亮、可视化表设计器、整库/单表流式转储 SQL 文件、跨库数据迁移、表结构对比与同步、表数据对比与同步、多格式导入导出、测试数据生成与 Markdown 文档生成。
- **在线更新与桌面原生体验**：支持 GitHub Releases 在线检测更新、SHA256 校验与一键升级，系统托盘快捷连接、`.sql` 文件双击打开、双语菜单与自定义快捷键录制/按键搜索。
