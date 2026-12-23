# S4 规划：真实账号与云端数据库

**状态：** 待 Codex 独立审查；审查意见处理完之前不写功能代码
**日期：** 2026-12-23
**代码基线：** `fab46ed`（依赖升级 PR #30 合并后）
**验收标准：** [`.agent/evals/s4-auth-and-database.md`](../../.agent/evals/s4-auth-and-database.md)
**审查说明：** [`docs/reviews/S4-plan-codex-review.md`](../reviews/S4-plan-codex-review.md)

## 1. 目标

用户用邮箱登录，记一餐，换一台设备还能看到，也能删掉；任何人都看不到、改不了、删不掉别人的记录。

### 门禁变化

- S3.5-E 五人试用：**WAIVED（owner，2026-12-23）**。这是豁免，不是通过。“10 秒记一餐”和真人完成率仍然**未验证**。
- 运行代码冻结随之解除。
- 继续有效：Auth + 限流 + 成本保护完成前，不得把真实 `OPENAI_API_KEY` 部署到公开环境；S5 之前必须完成 `source_evidence`；M5 发布门不变。

### 这一阶段解决不了什么

食物库仍只有 8 种，90 餐模拟语料中 38 餐（42%）识别不出来。账号和云端做完，产品仍然只能记少数几种菜。S4 之后**紧接着**应做食物库扩充（见第 8 节），否则用户登录后很快会撞墙。

## 2. 已核实的现状

| 事实 | 依据 |
| --- | --- |
| 应用层没有任何 Supabase 代码，只有两个迁移文件 | `supabase/migrations/`；`src/` 无引用 |
| 0001/0002 没有任何表级 `GRANT` | 迁移全文 |
| 数据库测试自己给 `authenticated` 授了全表读写，因此缺授权测不出来 | `tests/db/owner_integrity.sql`、`tests/db/concurrency_seed.sql` 开头 |
| CI 没有运行 `scripts/test-db-owner-integrity.sh` | `.github/workflows/ci.yml` |
| 计算结果里没有 engine 版本和食物库版本 | `src/lib/nutrition/engine.ts` |
| 保存后“返回确认 → 重算 → 再保存”会记两餐（116 → 232 kcal），且没有删除入口 | 2026-12-23 在 `699813a` 生产构建上用浏览器复现 |

外部平台事实（2026-12-23 查官方文档）：

1. 新 Supabase 项目的 `public` 新表默认**不再**自动开放给 Data API，必须显式 `GRANT`，否则报 `42501`。[changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)、[Securing your API](https://supabase.com/docs/guides/api/securing-your-api)
2. 函数默认对所有角色可执行，要单独收回。（同上）
3. `anon` / `service_role` 旧 key 将于 2027 年初弃用，新项目用 publishable / secret key。[API keys](https://supabase.com/docs/guides/api/api-keys)
4. Next.js 16 用 `proxy.ts` 刷新会话，文件须与 `app` 同级（本项目是 `src/proxy.ts`）；服务端必须用 `getClaims()`，不能信 `getSession()`；刷新时要带上防缓存响应头。[Next.js SSR](https://supabase.com/docs/guides/auth/server-side/creating-a-client)
5. 自带邮件服务每小时 2 封，且只发给项目团队成员；正式使用要配自定义 SMTP。[SMTP](https://supabase.com/docs/guides/auth/auth-smtp)
6. 服务端代用户调用 Auth 时，按 IP 的限流会算到服务器头上；转发真实 IP 需要 secret key。[IP forwarding](https://supabase.com/docs/guides/auth/rate-limits/ip-forwarding)
7. 免费项目低活跃 7 天会被暂停；免费额度两个项目；官方备份说明只列出 Pro 及以上套餐的每日备份。[Pausing](https://supabase.com/docs/guides/platform/free-project-pausing)、[Billing](https://supabase.com/docs/guides/platform/billing-on-supabase)、[Backups](https://supabase.com/docs/guides/platform/backups)
8. Vercel Functions 默认请求体上限 4.5 MB。5 MB 照片转 base64 约 6.7 MB，会被拒绝。[Limits](https://vercel.com/docs/functions/limitations)

## 3. 设计

### 3.1 总体

```text
浏览器 ──同源 HTTPS + 会话 cookie──► Next.js 服务端 ──publishable key + 用户会话──► Supabase Auth / PostgreSQL（RLS）
```

- 浏览器不直接连 Supabase，业务规则只有一份，在服务端。
- 应用**不持有 secret key**。所有读写都以登录用户身份进行，由 RLS 兜底。
- 新依赖只有 `@supabase/supabase-js` 和 `@supabase/ssr`。

### 3.2 两种运行模式

用一个显式变量 `MEALNOTE_MODE`：

- `demo`（默认）：维持现在的本地昵称 + `localStorage`，不需要任何凭据。
- `cloud`：必须同时有 `SUPABASE_URL` 和 `SUPABASE_PUBLISHABLE_KEY`；缺任何一个就启动失败，**不得**静默退回 demo。

这两个变量只给服务端用，不加 `NEXT_PUBLIC_`。`.env.example` 删掉旧的 anon / service_role 条目。

### 3.3 登录

- 邮箱 6 位验证码。不用魔法链接，因为链接可能在 PWA 之外的浏览器里打开，登录状态回不到 PWA。
- 首期**仅限邀请**：Supabase 关闭公开注册，代码里 `shouldCreateUser: false`，账号由 owner 在后台添加。
- 发码接口对“已邀请 / 未邀请”的邮箱返回同一句话，不泄露谁有账号。
- 服务端统一用 `requireUser()`：内部调用 `getClaims()`，取 `sub` 作为用户 ID。请求体里的 `user_id` / `owner_id` 一律由严格 schema 拒绝。
- 云端模式下，`/api/analyze` 和 `/api/nutrition/calculate` 也要登录。
- 会话失效时返回 401，界面回到登录，但当前这一餐的草稿不丢。
- 登出或封禁后，已签发的 access token 在到期前（默认 1 小时）仍可能有效。首期接受。

### 3.4 写请求防跨站

Route Handler 没有自带的 CSRF 防护。所有写接口共用一个检查：`Origin` 必须与本站一致，缺失或不一致返回 403；cookie 用 `SameSite=Lax` + `Secure`。因为浏览器端不使用 Supabase client，会话 cookie 设为 `HttpOnly`（实现时用真实响应头验证）。

### 3.5 数据库迁移 `0003`

```sql
-- 权限：先清空，再给最小集合；anon 什么都没有
revoke all on public.foods, public.recipes, public.user_portion_profiles,
  public.meals, public.meal_items, public.ai_analysis_runs
  from anon, authenticated;
grant select, insert, delete on public.meals to authenticated;
grant select, insert on public.meal_items to authenticated;

-- 一次写入一整餐；以调用者身份运行，受 RLS 约束
create function public.save_meal(
  p_id uuid, p_eaten_at timestamptz, p_input_source public.input_source,
  p_raw_input text, p_totals jsonb, p_items jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$ ... $$;
revoke all on function public.save_meal(...) from public, anon;
grant execute on function public.save_meal(...) to authenticated;
```

- **不给 `UPDATE`**：历史快照不能被原地改写，由数据库保证，不靠约定。
- 明细随餐食级联删除，所以 `meal_items` 不需要 `DELETE` 权限。
- 本期不用的四张表不授权；用到时再在各自的迁移里开放。
- 0001/0002 不改，只新增。

### 3.6 保存：同一餐只记一次

- 每次**新的识别**生成一个餐食 UUID 和进餐时间；“返回确认”修改时沿用。
- `save_meal` 在同一事务里：删除本人同 ID 的旧记录 → 插入餐食 → 插入明细。因此重试不会重复；改完再保存就是替换，按钮文案显示“更新这一餐”。
- 重新识别会得到新 ID。宁可多一条可删的记录，也不让用户误把下一餐覆盖到上一餐。
- ID 若属于别人：RLS 让删除影响 0 行，插入触发主键冲突，返回通用 409，不透露原因。
- 两个完全同时的相同请求，后到者可能得到 409；界面提示刷新查看。不为此加锁。

### 3.7 营养值只信服务端

- `POST /api/meals` 只收确认后的食物、克数、用油等，不收任何 kcal 或营养值；服务端用现有 `calculateNutrition()` 重算后保存。
- 新增 `NUTRITION_ENGINE_VERSION`（手工递增）和食物库摘要，随每条明细写进 `nutrition_snapshot`。
- 食物库仍留在代码里，`food_id` / `recipe_id` 留空，来源写进快照。不在数据库里再存一份，避免两个真相。
- **已接受风险：** 用户能拿自己的会话绕过接口，直接向数据库写入自己的假数据。只影响本人；消除它需要在应用里放 secret key，代价更大。

### 3.8 接口与存储边界

| 接口 | 作用 |
| --- | --- |
| `POST /api/auth/otp`、`/verify`、`/logout` | 发码、验码、登出 |
| `POST /api/meals` | 重算并保存（或替换）一餐 |
| `GET /api/meals?from&to` | 读一段时间内自己的餐食 |
| `DELETE /api/meals/[id]` | 删一餐；不存在或不是自己的都返回 404 |

- 页面只依赖一个 `MealStore`（`list / save / remove`），两个实现：本地、云端。
- “今天”由浏览器按用户时区算出起止时刻传给服务端，服务端不用自己的日期。
- 历史界面：按天查看、展开明细、删除（页面内二次确认）。
- 本地旧记录**不自动导入**：昵称不是身份，自动导入可能把同一台设备上别人的记录归到当前账号。
- 云端模式下只识别文字，不上传照片。照片压缩和上传放到 S5。

## 4. 分片

每片一个分支和 PR，前一片合并后再做下一片。

### S4-A 先修 4 个已知问题

错误数据进了云端历史就很难清，所以排第一。

1. **漏记提醒**：按标点切分后，没有命中任何食物的片段列为“没识别到：一个馒头”；确认页始终显示原话供对照。没有标点的连写（“米饭配馒头”）仍可能漏，靠原话对照兜底。
2. **完全识别不到**：返回 422 和明确错误码，界面进入空的确认页，可从食物库手动添加。**不放宽可信度规则**，库里没有的食物仍不能保存。
3. **重复保存**：本地模式也按餐食 ID 替换；历史列表和删除在本地模式同样可用。
4. **克数输入**：编辑时允许清空，失焦或计算时才校验 1–5000。

同时删掉 handoff 里登记的 3 个无调用边界函数。`heuristic-provider.ts` 有改动，须重建语料基线：只允许 engine digest 变化，各项指标不变。

### S4-B 数据库权限与 CI

迁移 0003；CI 增加带 PostgreSQL 服务的 job，大版本与实际 Supabase 项目一致，运行现有 owner-integrity 测试和新测试。新测试在**独立数据库**里跑，自己不授权；`auth_stub.sql` 补 `anon` 角色和“默认全开放”的旧式权限，用最坏情况证明 0003 确实收紧。

### S4-C 登录

`src/proxy.ts`、`requireUser()`、Origin 检查、登录界面、两种运行模式。

### S4-D 保存、历史、删除

`MealStore` 两个实现、餐食接口、版本字段。

### S4-E 部署与双账号验收

部署后用两个真实测试账号互读、互改、互删，全部必须失败；手机宽度走完整流程；第二台设备能看到记录。

## 5. 回滚

- S4-A、C、D：回退对应 PR；把部署设回上一版本。demo 模式始终可用。
- S4-B：上线前没有真实数据，可重建项目。上线后不回退 0003，用新迁移向前修。
- 上线后每次迁移前，先用 `supabase db dump` 留一份备份（免费套餐不能指望自动备份）。

## 6. 不做

菜谱、个人餐具、常吃食物、照片/音频存储、`ai_analysis_runs`、真实 OpenAI、“待补全草稿”、离线同步、第三方登录、本地记录导入。

## 7. 开放公开注册之前必须补的门

- 自助删除账号、导出数据；隐私说明。
- 接口按用户限流；登录限流改为按真实 IP（需要 secret key，只用于 Auth 调用）。
- 自定义 SMTP；备份方案；评估是否离开免费套餐。

## 8. S4 之后的顺序建议

1. **食物库扩充**：现有 8 种里只有糯米饭有正式出处，其余 7 种先补来源，再按 discovery 语料的缺口增加。
2. “待补全草稿”：库里没有的食物先存原话，不计入热量。
3. S5 真实 AI：它能提高识别率，但**不能**替代食物库；库里没有的菜，AI 认出来也算不了营养。

## 9. 需要 owner 决定或准备

| 项 | 推荐 | 什么时候要 |
| --- | --- | --- |
| 登录方式 | 邮箱验证码 | S4-C 前 |
| 开放范围 | 仅限邀请 | S4-C 前 |
| Supabase 项目 | 新建一个免费项目，地区选法兰克福 `eu-central-1`，与 Vercel `fra1` 同城 | S4-C 联调前 |
| 部署平台 | Vercel，函数区域 `fra1`；商用前再核对套餐条款 | S4-E 前 |
| 发信服务 | 只有 owner 自测时可用自带邮件；邀请他人前配自定义 SMTP 和发信域名 | 邀请第一个外部用户前 |

S4-A 和 S4-B 不依赖以上任何一项。
