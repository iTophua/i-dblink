package ai

import (
	"fmt"
	"regexp"
	"strings"
)

// TaskID 任务标识
type TaskID string

const (
	TaskSQLConvert  TaskID = "sql-convert"  // SQL 方言转换
	TaskSQLExplain  TaskID = "sql-explain"  // SQL 解释 + 优化建议
	TaskSQLGenerate TaskID = "sql-generate" // 自然语言 → SQL
	TaskChat        TaskID = "chat"         // 通用 AI 聊天（前端透传 messages）
	TaskSQLOptimize TaskID = "sql-optimize" // SQL 性能优化（执行计划 + 表结构上下文）
	TaskSQLDiagnose TaskID = "sql-diagnose" // SQL 报错诊断修复（数据库报错 + 表结构上下文）
)

// TaskRequest AI 任务请求
type TaskRequest struct {
	TaskID        TaskID            `json:"taskId"`
	RequestID     string            `json:"requestId,omitempty"` // 流式调用时前端生成，用于事件路由
	SourceDialect string            `json:"sourceDialect,omitempty"`
	TargetDialect string            `json:"targetDialect,omitempty"`
	SQL           string            `json:"sql,omitempty"`
	NaturalInput  string            `json:"naturalInput,omitempty"` // NL→SQL 的自然语言输入
	DatabaseType  string            `json:"databaseType,omitempty"`
	TableInfo     string            `json:"tableInfo,omitempty"` // 表结构信息（DDL 或描述）
	Context       map[string]string `json:"context,omitempty"`
}

// TaskResponse AI 任务响应
type TaskResponse struct {
	TaskID   TaskID `json:"taskId"`
	Result   string `json:"result"`
	Provider string `json:"provider"`
}

// Task AI 任务定义
type Task struct {
	ID          TaskID
	Name        string
	Description string
	BuildPrompt func(req *TaskRequest) []ChatMessage
}

// codeFence 是 Markdown SQL 代码块的定界符，用变量避免 raw string 中出现反引号。
const codeFence = "```sql"

// 全局任务注册表
var taskRegistry = map[TaskID]*Task{
	TaskSQLConvert:  taskSQLConvert,
	TaskSQLExplain:  taskSQLExplain,
	TaskSQLGenerate: taskSQLGenerate,
	TaskChat:        taskChat,
	TaskSQLOptimize: taskSQLOptimize,
	TaskSQLDiagnose: taskSQLDiagnose,
}

// taskChat 通用聊天任务占位定义。
// 实际消息由前端透传（app_ai.go 的 buildAIMessages 特判 chat task），
// BuildPrompt 不会被调用，这里仅满足 Task 结构体要求。
var taskChat = &Task{
	ID:          TaskChat,
	Name:        "通用聊天",
	Description: "多轮对话，前端透传 messages",
	BuildPrompt: func(req *TaskRequest) []ChatMessage { return nil },
}

// GetTask 获取任务定义
func GetTask(id TaskID) (*Task, error) {
	t, ok := taskRegistry[id]
	if !ok {
		return nil, fmt.Errorf("unknown task: %s", id)
	}
	return t, nil
}

// ==================== SQL 方言转换 ====================

var taskSQLConvert = &Task{
	ID:          TaskSQLConvert,
	Name:        "SQL 方言转换",
	Description: "将 SQL 从源数据库方言转换为目标数据库方言",
	BuildPrompt: func(req *TaskRequest) []ChatMessage {
		system := "你是一个 SQL 方言转换专家。将用户提供的 SQL 从源数据库方言转换为目标数据库方言。\n\n" +
			"严格要求：\n" +
			"- 保持业务逻辑完全等价（结果集、副作用一致）\n" +
			"- 使用目标方言的标准语法、标识符引号、内置函数\n" +
			"- 分页语法（LIMIT/OFFSET、ROWNUM、FETCH NEXT 等）使用目标方言写法\n" +
			"- 类型转换、字符串拼接、日期函数使用目标方言等价写法\n" +
			"- 只输出转换后的 SQL，放在单个 " + codeFence + " 代码块中\n" +
			"- 不添加任何解释说明"

		user := fmt.Sprintf("请将以下 SQL 从 %s 转换为 %s 方言：\n\n%s\n%s\n%s",
			req.SourceDialect, req.TargetDialect, codeFence, req.SQL, "```")

		return []ChatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		}
	},
}

// ==================== SQL 解释 / 优化 ====================

var taskSQLExplain = &Task{
	ID:          TaskSQLExplain,
	Name:        "SQL 解释与优化",
	Description: "解释 SQL 逻辑并给出优化建议",
	BuildPrompt: func(req *TaskRequest) []ChatMessage {
		dbType := req.DatabaseType
		if dbType == "" {
			dbType = "未知"
		}

		system := "你是一个数据库性能优化专家。分析用户提供的 SQL 并给出专业建议。\n\n" +
			"输出格式（Markdown）：\n" +
			"## 逻辑说明\n" +
			"用简洁的语言说明这段 SQL 做了什么。\n\n" +
			"## 潜在问题\n" +
			"指出性能问题、全表扫描风险、索引未命中等。\n\n" +
			"## 优化建议\n" +
			"给出具体的优化方案（改写 SQL、添加索引、调整结构等），并提供优化后的 SQL 代码块。\n\n" +
			"保持专业、简洁、有可操作性。"

		user := fmt.Sprintf("数据库类型：%s\n\n请分析以下 SQL：\n\n%s\n%s\n%s",
			dbType, codeFence, req.SQL, "```")

		return []ChatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		}
	},
}

// ==================== SQL 性能优化（带执行计划/表结构上下文） ====================

// taskSQLOptimize 与 taskSQLExplain 的区别：输入携带真实执行计划
// （Context["explain_plan"]）与涉及表的 DDL（TableInfo），面向慢 SQL 治理，
// 建议落在"索引怎么加、SQL 怎么改"的可执行层面。
var taskSQLOptimize = &Task{
	ID:          TaskSQLOptimize,
	Name:        "SQL 性能优化",
	Description: "基于执行计划与表结构给出慢 SQL 优化建议",
	BuildPrompt: func(req *TaskRequest) []ChatMessage {
		dbType := req.DatabaseType
		if dbType == "" {
			dbType = "未知"
		}

		system := "你是一个数据库性能优化专家，专注于慢 SQL 治理。基于用户提供的 SQL、" +
			"真实执行计划和表结构（DDL，含索引定义）给出专业优化建议。\n\n" +
			"分析要求：\n" +
			"- 优先依据执行计划定位瓶颈（全表扫描、索引未命中、行数估算偏差、filesort/temporary 等）\n" +
			"- 结合表结构与现有索引判断索引缺口；建议的索引必须是该数据库方言的正确语法\n" +
			"- SQL 改写保持结果集语义完全一致\n" +
			"- 提示信息（context 中可能附带 warnings）如实转述，不要虚构\n\n" +
			"输出格式（Markdown）：\n" +
			"## 执行计划分析\n" +
			"逐条解读执行计划的关键步骤与瓶颈。\n\n" +
			"## 问题诊断\n" +
			"列出性能问题清单（每条一句话 + 严重程度）。\n\n" +
			"## 优化建议\n" +
			"按优先级给出可执行方案：索引 DDL、SQL 改写、参数/结构调优。\n\n" +
			"## 优化后的 SQL\n" +
			"给出改写后的完整 SQL（单个 " + codeFence + " 代码块）；若 SQL 无需改写，给出原 SQL 并说明。\n\n" +
			"保持专业、简洁、可操作；不确定的地方明确说不确定。"

		var b strings.Builder
		fmt.Fprintf(&b, "数据库类型：%s\n\n待优化 SQL：\n%s\n%s\n%s", dbType, codeFence, req.SQL, "```")
		if plan := req.Context["explain_plan"]; plan != "" {
			fmt.Fprintf(&b, "\n\n执行计划（真实 EXPLAIN 输出）：\n```\n%s\n```", plan)
		} else {
			b.WriteString("\n\n（执行计划不可用：可能是该库不支持 EXPLAIN 或执行失败，仅基于 SQL 与表结构分析）")
		}
		if req.TableInfo != "" {
			fmt.Fprintf(&b, "\n\n涉及表结构（含现有索引）：\n%s", req.TableInfo)
		}

		return []ChatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: b.String()},
		}
	},
}

// ==================== SQL 报错诊断修复 ====================

// taskSQLDiagnose 面向「这条 SQL 在库里报错了」：以数据库返回的报错为准，结合涉及表的结构
// 定位原因，给出修正后的完整语句。修正 SQL 是原语句的整体替换，前端做差异预览、由用户决定是否写回。
var taskSQLDiagnose = &Task{
	ID:          TaskSQLDiagnose,
	Name:        "SQL 报错诊断修复",
	Description: "根据数据库报错与表结构定位原因并给出修正后的 SQL",
	BuildPrompt: func(req *TaskRequest) []ChatMessage {
		dbType := req.DatabaseType
		if dbType == "" {
			dbType = "未知"
		}

		system := "你是一个数据库排错专家。用户的一条 SQL 在数据库上执行失败，请根据数据库返回的报错和表结构" +
			"定位原因，并给出修正后的 SQL。\n\n" +
			"要求：\n" +
			"- 以报错文本为准定位原因（表名 / 列名写错、语法、类型不匹配、权限、约束冲突、方言差异等），" +
			"并用表结构核实字段、类型是否真的存在 / 匹配\n" +
			"- 表结构里没有的信息如实说明是推测，不要编造列名、表名；给了名字相近的候选表时优先考虑是不是写错了表名\n" +
			"- 修正只针对报错本身：不改变语句的业务语义，不重排格式，不改写无关部分\n" +
			"- 报错不是改 SQL 能解决的（缺权限、要先建表 / 建索引、数据本身违反约束、连接问题等）就说明需要做什么，" +
			"这种情况不要给修正 SQL\n\n" +
			"输出格式（Markdown）：\n" +
			"## 原因\n" +
			"一两句话说清楚为什么报错。\n\n" +
			"## 修正后的 SQL\n" +
			"给出修正后的完整 SQL（单个 " + codeFence + " 代码块，是原语句的整体替换，不要只给片段）。\n\n" +
			"保持简洁、可直接操作；不确定的地方明确说不确定。"

		var b strings.Builder
		fmt.Fprintf(&b, "数据库类型：%s\n\n执行失败的 SQL：\n%s\n%s\n%s", dbType, codeFence, req.SQL, "```")
		if errMsg := req.Context["error_message"]; errMsg != "" {
			fmt.Fprintf(&b, "\n\n数据库返回的报错：\n```\n%s\n```", errMsg)
		}
		if req.TableInfo != "" {
			fmt.Fprintf(&b, "\n\n涉及表结构：\n%s", req.TableInfo)
		}
		if notes := req.Context["context_notes"]; notes != "" {
			fmt.Fprintf(&b, "\n\n补充信息：\n%s", notes)
		}

		return []ChatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: b.String()},
		}
	},
}

// ==================== 自然语言 → SQL ====================

var taskSQLGenerate = &Task{
	ID:          TaskSQLGenerate,
	Name:        "自然语言生成 SQL",
	Description: "根据自然语言描述生成 SQL",
	BuildPrompt: func(req *TaskRequest) []ChatMessage {
		dbType := req.DatabaseType
		if dbType == "" {
			dbType = "MySQL"
		}

		system := fmt.Sprintf("你是一个 %s SQL 专家。根据用户的自然语言描述生成对应的 SQL。\n\n", dbType) +
			"严格要求：\n" +
			fmt.Sprintf("- 生成的 SQL 必须符合 %s 方言语法\n", dbType) +
			"- 只输出一条 SQL，放在单个 " + codeFence + " 代码块中\n" +
			"- 如果用户提供了表结构信息，必须基于该表结构生成\n" +
			"- 不添加任何解释说明"

		var user string
		if req.TableInfo != "" {
			user = fmt.Sprintf("表结构信息：\n%s\n\n需求：%s", req.TableInfo, req.NaturalInput)
		} else {
			user = req.NaturalInput
		}

		return []ChatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		}
	},
}

// ==================== 结果提取工具 ====================

var sqlCodeBlockRe = regexp.MustCompile("(?s)```(?:sql)?\\s*\n(.*?)\n```")

// ExtractSQL 从 LLM 输出中提取第一个 SQL 代码块的内容。
// 如果没有代码块，返回去除首尾空白的原文。
func ExtractSQL(text string) string {
	m := sqlCodeBlockRe.FindStringSubmatch(text)
	if len(m) >= 2 {
		return strings.TrimSpace(m[1])
	}
	return strings.TrimSpace(text)
}
