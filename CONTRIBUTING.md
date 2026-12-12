# 参与贡献 / Contributing to iDBLink

感谢你对 **iDBLink** 的关注与贡献！无论是反馈 Bug、提出功能建议、完善文档还是提交代码，都非常欢迎。

## 开发环境要求

- **Go**：`1.26+`（推荐 `1.27`）
- **Node.js**：`22+`
- **pnpm**：`11+`
- **Wails v3 CLI**：`v3.1.0`（`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0`）
- **Linux 开发额外依赖**：`libgtk-4-dev`、`libwebkitgtk-6.0-dev`、`libx11-dev`、`pkg-config`

## 本地开发流程

1. Fork 本仓库并克隆到本地，从 `main` 拉出特性分支（如 `feat/xxx` 或 `fix/xxx`）：

   ```bash
   git checkout -b fix/your-change
   ```

2. 安装前端依赖并生成 Wails TypeScript 绑定：

   ```bash
   cd frontend && pnpm install && cd ..
   ~/go/bin/wails3 generate bindings -ts -i
   ```

3. 启动开发模式：

   ```bash
   pnpm dev
   ```

## 提交前验证

提交 Pull Request 前，请确认本地通过以下检查：

```bash
# 前端：代码规范、类型检查、单元测试、生产构建
pnpm lint
cd frontend && pnpm exec tsc --noEmit && cd ..
pnpm test
cd frontend && PRODUCTION=true pnpm exec vite build && cd ..

# 后端：静态检查与全部单元测试（在项目根目录执行）
go vet ./...
go test ./... -count=1
```

## 编码与提交约定

- **双语对齐**：新增或修改界面文案时，请同时更新 `frontend/src/i18n/locales/zh-CN/common.json` 与 `en-US/common.json`，保持键名完全一致。
- **主题兼容**：UI 改动请使用现有 CSS 变量令牌，并在浅色与深色主题下检查对比度与布局。
- **敏感信息**：请勿在代码、测试样本或日志中提交真实数据库地址、账号密码或 API Key。
- **提交信息**：推荐使用 Conventional Commits 风格（如 `feat(editor): ...`、`fix(db): ...`、`docs: ...`）。
- **聚焦改动**：单个 PR 尽量聚焦一个明确目标，避免混入无关格式化或大规模重构。

## 问题反馈

- Bug 反馈与功能建议请通过 [GitHub Issues](https://github.com/iTophua/i-dblink/issues/new/choose) 使用对应模板提交。
- 安全漏洞请遵循 [SECURITY.md](SECURITY.md) 私密上报，勿公开披露。
