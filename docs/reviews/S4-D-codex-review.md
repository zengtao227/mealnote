# 审查说明：S4-D 保存与历史、S4-E 部署、公开登录，及 S4-C 的审查后修复

上线后的独立审查。owner 2026-12-23 决定先合并上线，最后统一审查，有问题再修。

## 范围

- **S4-C 审查后修复**（已合并，未复审）：`git diff c06821c..79c5edf`。对应 `docs/reviews/S4-BC-codex-review.md` 末尾处理表的 R3、R8、R9。
- **S4-D**：`git diff 5cdd4e6..b3f02b4`。主要文件：
  - 服务端：`src/app/api/meals/`、`src/lib/server/{meal-request,meal-repository,nutrition-version,request-access}.ts`、`src/app/api/nutrition/calculate/route.ts`
  - 页面：`src/lib/storage/{meal-store,local-day}.ts`、`src/components/{meal-workbench,meal-history}.tsx`
- **S4-E**：`git diff 98caf35..de02411`。主要文件：`deploy/`、`scripts/backup.ts`、`.github/workflows/ci.yml`、`next.config.ts`、`src/lib/server/auth.ts` 的 `LoginFailureLimit`、`src/app/api/auth/login/route.ts`。
- **公开登录**：`git diff 35e6365..main -- src scripts deploy`。邮箱登录码、Google 登录、数据库第 3 步升级、隐私说明页。主要文件：`src/lib/server/{auth,google-login,login-mail,config}.ts`、`src/app/api/auth/{email,google}/`、`src/components/account-sign-in.tsx`。
- 规划：`docs/proposals/S4-auth-and-database.md` 3.3、3.6–3.8 和 S4-E；验收：`.agent/evals/s4-auth-and-database.md`。

## 只读约束

不改文件，不提交，不推送，不部署，不连接任何服务器，也不对线上网址发请求。可以在本机临时目录跑测试。

## 已定事项，不重审

- 自有 VPS + SQLite；公开注册，邮箱登录码加 Google，不设密码；全站每天最多 50 封邮件；S4-B/C 审查中结论为“同意”的项。
- 首次保存响应丢失、别处又删掉后，再点保存会重新记下（规划 3.6 已接受）。
- 删除不核对 `revision`；本地演示的记录不自动导入账号。

## 审查项

- **R1 修复复核**：换号核对、数据库路径、升级竞争、照片选择框，是否真的修好？有没有引入新问题？
- **R2 归属**：四个餐食接口的 `ownerId` 是否只来自会话？有没有绕过登录、来源或账号核对的路径？`GET` 不查 `Origin` 是否安全？
- **R3 营养值可信**：客户端能否让服务端存下不是自己算出来的营养值？版本核对能否被绕过或误伤？
- **R4 重试与冲突**：首次保存、更新、删除的响应丢失后重试，会不会重复、覆盖或误报？“内容相同就算成功”会不会掩盖真正的冲突？已知一个场景：更新已写入但响应丢失，用户又改了内容再保存，页面会说“已在别处修改”，再点保存就另记一餐，同一餐算了两次。不丢数据，也符合规划 3.6 的字面规则；请判断是否值得改，最小改法是什么。
- **R5 页面状态**：保存、删除、列表响应迟到时，有没有写到别的草稿或别的账号？会话失效、换号、登出后，有没有旧数据残留？
- **R6 日期**：跨午夜、夏令时、两台设备时区不同时，“今天”和历史归属是否正确？
- **R7 错误处理**：数据库错误会不会泄露？读取失败时页面会不会把“没读到”显示成“没有记录”？
- **R8 本地演示**：改用统一存储边界后，旧记录和原有行为有没有受影响？
- **R9 登录限流**：来源地址取自反向代理写入的 `X-Real-IP`。能否伪造或绕过？共用出口、IPv6 换地址时会怎样？单来源 10 次、全站 300 次（都是 10 分钟）是否合适？
- **R10 部署与权限**：systemd 单元、管理命令、配置文件权限有没有多给权限或泄露信息？部署包里有没有不该带的东西？
  已知一个现象：访问没用到的 `/_next/image` 时，程序想在只读的发布目录里建 `.next/cache`，日志出现 `unhandledRejection`，服务不中断（本机已复现）。页面唯一的图片用了 `unoptimized`，候选改法是在 `next.config.ts` 设 `images.unoptimized: true`，让这个接口直接返回 404；请判断是否合适。
- **R11 备份与恢复**：备份是否一致？中途失败会不会留下看似正常的坏备份，或误删旧备份？恢复步骤照做能不能成功？
- **R12 邮箱登录**：能否登录到别人的账号？能否绕过发信上限、拿本站乱发邮件，或看出某邮箱有没有账号？邮箱归一化会不会把两个人并成一个？
- **R13 Google 登录**：`state`、`nonce`、令牌核对和账号合并有没有漏洞？不验签名（令牌由服务端直接从 Google 取得）是否成立？跳转地址能否被操纵？
  已知一个现象：线上第一次用较早打开的 Google 页面登录失败，重新发起后成功，服务端没有换取令牌的报错。推测是 `state` cookie 过期（10 分钟）或被新的一次登录覆盖，属于按设计拒绝；请核对。
- **R14 升级与隐私**：数据库升级会不会丢数据？隐私说明与实际行为是否一致？日志里会不会出现邮箱、登录码或密钥？
- **R15 测试与过度设计**：哪些测试会假通过？哪些内容可以删掉而不影响目标？

## 输出格式

每项给出：结论（同意 / 需修改 / 观察）、依据（文件与行号）、具体失败场景、最小修改建议。没有触发路径的理论缺口标“观察”，不列为必修。最后给总结论：可以继续运行 / 尽快修改 / 建议先下线。
