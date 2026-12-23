# Task Eval: S4 真实账号与云端数据库

## Goal

- 用户用邮箱登录后可保存、跨设备查看和删除自己的餐食；任何账号都不能读、改、删别人的数据。
- 规划：`docs/proposals/S4-auth-and-database.md`

## Acceptance Criteria

### S4-A
- [ ] “半碗米饭，一个馒头”明确提示馒头没识别到，确认页显示原话。
- [ ] “一个馒头”不再返回 500，可进入手动添加；馒头仍不能以其他食物名义被静默保存。
- [ ] 保存 → 返回确认 → 修改 → 再保存，当天仍是一餐，数值为最新值。
- [ ] 克数清空后输入 200 得到 200。
- [ ] 可删除已保存的一餐，今日汇总同步变化。
- [ ] 语料基线只有 engine digest 变化；silent wrong 仍为 0。

### S4-B
- [ ] 测试自身不授权时，`authenticated` 能通过 `save_meal` 保存、读取、删除自己的餐食。
- [ ] `anon` 对六张表和 `save_meal` 全部被拒绝。
- [ ] `authenticated` 对 meals / meal_items 的 `UPDATE` 被拒绝，对其余四张表的访问被拒绝。
- [ ] 任一明细写入失败时整餐回滚；同一 ID 保存两次只有一餐；用别人的 ID 保存失败且不改动对方数据。
- [ ] 原有 owner-integrity、并发、失败迁移测试继续通过，并在 CI 中运行。

### S4-C
- [ ] 未登录、伪造 cookie、过期会话访问受保护接口均返回 401。
- [ ] 跨站 Origin 和缺失 Origin 的写请求返回 403。
- [ ] 请求体带 `user_id` / `owner_id` 被拒绝。
- [ ] 已邀请与未邀请邮箱的发码响应一致。
- [ ] `cloud` 模式缺配置时启动失败；`demo` 模式无凭据可用。
- [ ] 客户端 bundle 不含 Supabase key；带会话的响应不可被缓存。

### S4-D
- [ ] 请求体带 kcal 等营养值被拒绝；保存值等于服务端重算值。
- [ ] 快照含 engine 版本、食物库摘要和来源。
- [ ] 保存失败或会话过期时，当前这一餐仍在，可重试。
- [ ] 用户时区跨午夜时，“今天”归属正确。

### S4-E
- [ ] 两个真实账号互读、互改、互删全部失败。
- [ ] 第二台设备登录后能看到同一记录。
- [ ] 375 px 宽度走完整流程，无横向溢出、无控制台错误。

## Verification

- 每片：`npm ci`、`npm run lint`、`npm run typecheck`、`npm test`、`npm run build`、`npm audit --audit-level=low`、`git diff --check`
- S4-B 起：CI 的 PostgreSQL job
- S4-E：真实部署上的双账号浏览器验收

## Result

- Status: NOT STARTED（等待规划审查）
