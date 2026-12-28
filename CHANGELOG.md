# 更新日志

本文件记录 **iDBLink** 的公开版本变更内容，发布流水线会自动提取对应版本章节作为 GitHub Release 更新说明。

## [v0.1.4] - 2026-12-28

修复 SSH 隧道、TDengine 连接与在线更新上的几处问题：隧道打不开目标时报错只剩 `connection reset by peer`、关掉 SSH 保存后仍连着旧隧道、TDengine 的「测试连接」永远显示成功、关掉 SSH 开关会清空已填写的 SSH 配置，以及在线更新下载时关闭弹窗会取消下载、进度丢失、状态栏一直停在「下载中 0%」。

### 修复
- **SSH 隧道报出真实原因**：建隧道时先确认 SSH 服务器能连上目标端口，连不上就在连接时报出 sshd 给出的原因（如 `Connection refused`、禁止端口转发）；查询过程中再连不上时，TDengine / ClickHouse / Elasticsearch 等 HTTP 驱动会收到带原因的错误，不再只显示 `connection reset by peer`。日志中心会记下目标不可达与目标收到请求却不回应的警告。
- **TDengine 的「测试连接」和「连接」真的校验账号密码**：连接时向服务器发一条 `SHOW DATABASES`，认证失败当场报「认证失败」（桌面端弹出密码输入框），不再出现「测试连接通过、连上后报 Authentication failure」。
- **编辑或删除连接后按新配置重连**：修改主机 / 端口 / 库 / SSL / SSH 或密码后保存，会断开按旧配置建立的连接和 SSH 隧道，下次使用时按新配置重连（此前关掉 SSH 隧道保存后，展开连接仍走旧隧道）。只改名字、颜色等不影响连接的字段时连接保持不动。
- **关闭 SSH 开关保留已填写的配置**：关掉开关不再清空 SSH 主机、端口、用户和密码，以后打开开关即可直接使用。老数据升级后，已填写 SSH 的连接保持开启。
- **在线更新下载进度跨弹窗保留，状态栏不再卡在 0%**：下载与安装状态统一由状态栏的更新助手维护，更新弹窗和设置「关于」页只读同一份进度；关闭弹窗、切换设置页签或关闭设置不会取消下载，重新打开立即恢复实时进度，只有点「取消下载」才会取消。取消或失败后状态栏徽章恢复为可更新状态，不再停在「下载中 0%」；服务端未返回文件总大小时按安装包大小计算百分比。

## [v0.1.3] - 2026-12-13

聚焦「深度 + 日常体验」：NoSQL 工作台补齐导入导出、Reindex、BigKey 分析与实时监控；SQL 侧新增可视化执行计划和结果快速图表；AI 助手可以一键诊断报错的 SQL，并适配全部 NoSQL 工作台；另有环境标签、只读保护、工作现场恢复、单元格检视器和全新的日志中心。本版新增的后端接口已在 Redis、MongoDB、Elasticsearch、ClickHouse、PostgreSQL、MySQL 六种数据库的真实容器上通过集成测试。

### NoSQL 导入导出与实时监控
- **MongoDB 集合导入导出**：流式导出为 JSON Lines / JSON / CSV（筛选、投影、排序、条数上限）；导入支持 insert 与 upsert（按业务键），可选「先导入临时集合、全部成功后整体替换」，中途出错时原集合原封不动。
- **Elasticsearch 导出与 Reindex**：Scroll 流式导出 JSON Lines（query 过滤、只要 `_source`、条数上限）；Reindex 以异步任务提交并实时显示进度，可随时取消，关闭弹窗后任务在服务端继续执行。
- **Redis / Valkey 键导出、导入与 BigKey 分析**：导出为 JSON 或可直接回放的命令脚本（含 TTL）；导入支持覆盖 / 跳过、三种 TTL 策略和导入前清空；只读的 BigKey 分析给出 Top N 大键与按类型汇总，可直接跳到对应的键查看。
- **实时监控概览**：Redis / Valkey、MongoDB、ClickHouse、PostgreSQL 系、MySQL 系统一为重点指标、趋势折线、标准 / 扩展指标表与每秒速率；不支持的库自动退回原有状态页。切到后台标签页或窗口隐藏时自动停采。
- **活动会话与慢日志**：查看 Redis / Valkey、MongoDB、ClickHouse 的活动会话与正在执行的命令，可终止指定的会话或操作（只读连接上不可用）；新增 Redis / Valkey 慢日志查看。

### SQL 分析与可视化
- **可视化执行计划**：MySQL / MariaDB、PostgreSQL 系、SQLite 的执行计划归一成统一的计划树，自动标出全表扫描、未用索引、额外排序、临时表、落盘等瓶颈；每个节点带自身代价占比、预估行数与实测耗时，可随时切回表格。老版本或不支持 JSON 格式时自动退回传统 EXPLAIN。
- **查询结果快速图表**：结果网格一键切换柱状图 / 折线图 / 饼图，维度列、指标列与聚合方式（求和 / 计数 / 平均 / 最小 / 最大）可配，支持分组与堆叠、悬停提示与主题配色，并可导出 PNG。

### AI 助手
- **SQL 报错一键诊断修复**：把数据库报错、出错的语句和涉及表的结构交给 AI（表名写错时附上名字相近的候选表）；修正后的语句与原语句做行内差异预览，由你选择「替换出错的那一句」或「追加到编辑器」，不会静默改写 SQL。
- **适配 7 个 NoSQL 工作台**：在 Redis、MongoDB、Elasticsearch、Meilisearch、InfluxDB、Memcached、CouchDB 下按该库的语法作答（不再给 SQL），回复里的命令可一键写回命令控制台。

### 日常生产力
- **环境标签与只读保护**：连接可标记为生产 / 预发 / 测试 / 开发并开启只读，连接树、SQL 标签页标题和状态栏显示环境徽标与只读锁，右键菜单可直接开关（立即生效，无需重连）。只读保护在后端集中拦截、默认拒绝，界面与 MCP 同时生效，被拦下的操作会写入审计日志。
- **粘贴连接串一键填充**：新建连接时粘贴连接串，自动填好数据库类型、主机、端口、账号密码、库名和 SSL 开关；支持 URL 写法、`jdbc:` 前缀、SQL Server / Oracle 的 JDBC 写法和 SQLite 文件路径。
- **工作现场恢复**：重启后恢复上次打开的 SQL 标签页（含未保存的草稿）、激活页与分屏、视图定义和选中的连接。
- **单元格检视器**：结果网格和表数据页新增跟随活动单元格的侧栏，自动识别 JSON、时间戳、Base64、图片与 URL 转义，文本 / JSON 树 / 时间 / Base64 / 图片 / 十六进制视图随时切换，可直接改值写回单元格。
- **全新的日志中心**：操作审计记录连接、查询、脚本、DDL、备份恢复和 NoSQL 执行，带库名、摘要、耗时与影响行数；诊断日志级别可在设置里即时切换到 Debug，应用内即可查看、筛选、导出和清理日志文件。

### 修复
- 编辑或复制连接后，连接的标记颜色被清空。
- 执行计划视图在部分数据库下不显示计划、列着色丢失。

### 工程
- 新增六库真实容器集成测试，并复跑了既有的 MySQL / PostgreSQL 真实库回归套件。
- CI 接入发版门禁；工作流运行记录自动清理，每个工作流保留最近 3 次。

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
