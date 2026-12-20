# Agy sessions · DSH 多轮会话插件

Independent community plugin for DeepSeek Harness. Ask a local Antigravity CLI to start a named conversation and follow up without resending its history. Not affiliated with DeepSeek or Google.

## 安装 / Install

1. 安装并登录 Antigravity CLI。确认本机 agy models 正常。使用可信项目与本地 DSH；本版只在完全权限模式运行。
2. 解压到长期保留的可信目录，在 DSH → 插件 → 添加插件中选择含 package.json 的目录。不要删除已链接的目录。无需编译、填写密钥或写死路径。
3. 让 DSH 调用 agy_session 的 doctor 和 models，再让它新建一个命名会话并追问。卸载请先从插件管理移除。

Install and sign into agy locally. Extract into a trusted permanent folder. Use Plugins → Add plugin to select the package folder. Use only in a trusted local full-access session. No build, npm install or CLI path setting is needed. Windows discovery checks LocalAppData/agy/bin, then ~/.local/bin, ~/.agy/bin and absolute PATH directories outside the project. Other systems skip LocalAppData. Target: DSH 0.3.0-rc.2, agy 1.6.1. Windows tested; other platforms unverified.

## 示例 / Examples

对 DSH 说：“用 agy_session 建一个名叫 design 的会话，让它只讨论两种缓存方案，不要改文件。”下一轮：“继续 design，让它只比较刚才两种方案的失效策略。”

Tool arguments, one per call:
```json
{"action":"start","name":"design","prompt":"Compare two cache designs without tools."}
```
```json
{"action":"send","name":"design","prompt":"Compare their invalidation policies."}
```

- doctor: CLI version. models: account model IDs. start: optionally add model and effort. send reuses both; actual provider routing is not independently attested.
- list: local aliases. forget + name: discard the mapping, not the CLI conversation. No global --continue. No history import, cross-device sync or automatic OAR replacement.
- 映射按当前 DSH 会话、Agent 和目录隔离，仅内存保存。重载插件或重启后名称失效。每个作用域最多 32 个名称，全局 256；同一作用域请串行。
- Aliases expire on reload/restart. Use forget to free a slot. Timeout: 5–480 s, default 90. Prompt and visible answer: up to 16,000 UTF-16 units each. CLI and host limits may be lower.

## Security / 权限

这是规划模式工具，不是隔离沙箱。只在可信项目使用。调用会消耗外部额度；CLI 可能读取项目上下文并发给服务商。不要发送机密。会话由 agy 管理，DSH 可能记录工具调用。插件不自动批准权限，也不修改路由。

The plugin runs a local process with your account privileges. Plan mode is not a sandbox. Prompts appear in process arguments; DSH and agy may retain data. Treat replies as untrusted. A timeout is not a rollback. No CLI binary, account, credentials or global route configuration included. Use node --test for offline checks. MIT.
