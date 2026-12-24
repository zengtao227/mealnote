# Handoff — mealnote

## Completed
- 2026-09-16：用瘦身判据对**真实代码**做了第一次审查（此前只用 `scratch_probe.ts` 探针验证机制）。

## Current State
- 2026-12-23：owner 豁免 S3.5-E 五人试用并解除运行代码冻结，直接做 S4。规划 `docs/proposals/S4-auth-and-database.md`、验收标准 `.agent/evals/s4-auth-and-database.md`、Codex 审查完成（修改后开工），逐项处理见 `docs/reviews/S4-plan-codex-review.md`；owner 同日把数据库改为自有 VPS + SQLite。**规划已修订，S4-A 已合并（PR #31）**。
- 2026-12-23：在 `699813a` 生产构建上用浏览器复现 4 个问题（漏记不提醒、识别不到返回 500、重复保存、克数清空变 1），均列入 S4-A。
- 2026-12-23：PR #30 升级依赖，`npm audit` 清零，owner 同意在冻结期内做；业务代码未改。更新锁文件用 `npx npm@11`：npm 10.9.3 解析 vitest 4.1.12 会报 `edgesOut` 内部错误，`npm ci` 不受影响。
- 2026-12-23：owner 决定删除 lean-review 试点（脚本、测试、hook 配置、验收文档），与另一试点仓同步删除；历史见 git。
- 源码 60 个跟踪文件，src 合计 8696 行。

## Next Steps
0. **S4**：S4-A 到 S4-E 已合并并上线（部署方法见 `deploy/README.md`；网址和服务器信息只记在 owner 的基础设施登记里，不写进公开仓库）。2026-12-23 owner 改为公开注册：邮箱登录码 + Google 登录已实现并部署；邮箱登录已开通并由 owner 用 Gmail 实测通过。Google 登录也已开通并由 owner 实测通过。未测：QQ 邮箱收信、手机上的 Google 登录、两个真实邮箱在线上互相隔离。上线后审查已完成，必修项已处理并上线（`6d09fee`；`docs/reviews/S4-D-codex-review.md` 末尾，2026-12-24）。下一步是 S5 前的 `source_evidence`。下面第 3、4 条已在 S4-A 完成；第 5 条（待补全草稿）不在 S4 内，排在食物库扩充之后。
1. **本轮没找到可删的死路径**——这是合法结论，不是没查。粗筛出的 4 个「零引用」候选逐个核过：
   - `src/app/api/analyze/route.ts`、`src/app/api/nutrition/calculate/route.ts`、`src/app/manifest.ts` = **Next.js 文件路由/约定文件，属判据4 的「动态入口」**，没有 import 不等于没人调用。
   - `src/lib/evaluation/meal-corpus.ts`（821 行）= 被 `npm run measure:catalog-baseline` 和 `docs/proposals/S3.5-food-resolution-usability.md` + `fixtures/meal-corpus/README.md` 契约引用 → **保留**。
   教训已验证：第一版扫描脚本引号写错，把 13 个模块全报成零引用；**「搜不到调用」在这里 100% 是假阳性**。
2. **两个大文件，待核实不要贸然拆**（判据6）：`src/components/meal-workbench.tsx` 1049 行、`src/lib/ai/heuristic-provider.ts` 976 行。**仅凭行数不构成拆分理由**（同 STP ChamberLayout 的教训）。要拆先给出具体维护成本：改一处要动几块、测试是否难写、有没有反复出 bug 的区域。
3. ~~删除 3 个无效边界 helper~~：S4-A 已完成，语料基线只有 engine digest 变化。
4. ~~识别不到时返回笼统 500~~：S4-A 已完成，改为 422 + `no-food-recognized`，界面进入可手动添加的空确认页。
5. **Unknown food 无法保存（用户反馈）**：冻结期定 **C = 保持现状并记录**。解冻后**优先评估 B = 待补全草稿**（只存输入与核对状态，不带营养数值、不进当日汇总，补成可信食物后走原计算与确认再正式保存），而不是 A「直接允许未识别食物保存」（会改保存门槛、存储 schema 版本、汇总口径、calculate 接口与 F06 评分）。这是下一轮产品设计输入，不是已批准实现。

## Key Decisions
- 判据检查的是「当前复杂度有没有充分理由存在」，不是「让代码变少」。本轮 mealnote 的删除轴结论是 **保留**，有依据。
