# 部署（管理员用）

一台 Linux arm64 服务器：Node 24、systemd、Caddy。程序只监听本机端口，外部访问都经过 Caddy。
域名、服务器和备份机的真实名字只写在服务器上，不写进这个仓库。

## 首次安装

1. 建服务账号：`useradd --system --no-create-home --shell /sbin/nologin mealnote`，并建目录 `/opt/mealnote/releases`、`/etc/mealnote`。
2. `/etc/mealnote/app.env`（root 拥有，组 `mealnote`，权限 0640）：
   ```sh
   PORT=8793
   MEALNOTE_MODE=cloud
   MEALNOTE_DB_PATH=/var/lib/mealnote/mealnote.db
   MEALNOTE_ORIGIN=https://mealnote.example.com
   ```
   不要配置 `OPENAI_API_KEY`：真实模型还没有成本保护，而且任何人都能注册。

   邮箱和 Google 登录的密钥另放 `/etc/mealnote/secrets.env`（root 拥有，权限 0600），见“登录方式”。
3. `install -d -o mealnote -g mealnote -m 700 /var/lib/mealnote`，按下一节放好第一个版本，再把 `deploy/mealnote-admin` 装到 `/usr/local/sbin/`。
4. **先建库再启动**：`sudo /usr/local/sbin/mealnote-admin list-users`。两个进程同时首次建库，可能有一个启动失败。
5. 安装 `mealnote.service`，`systemctl enable --now mealnote`。
6. 把 `Caddyfile.snippet` 的域名换成真实域名后加入 Caddy。`X-Real-IP` 那一行不能省：登录限流靠它区分来源。

## 更新与回滚

1. 从 `main` 的 CI 下载 `mealnote-linux-arm64`，解压到 `/opt/mealnote/releases/<提交号>`，root 拥有。
2. 改过表结构时，先手动备份一次：`systemctl start mealnote-backup`。
3. `ln -sfn releases/<提交号> /opt/mealnote/current && systemctl restart mealnote`。
4. 回滚就是把 `current` 指回旧目录再重启。数据库不回退；旧程序遇到更新的表结构会拒绝启动；这时要连同升级前的备份一起恢复，升级后的新记录会丢。

## 登录方式

把 `deploy/mealnote-login-keys` 装到 `/usr/local/sbin/`，用它写密钥：输入时不显示，写完自动重启，启动失败会还原。

```sh
sudo mealnote-login-keys mail     # 依次输入 Resend 密钥、发件地址
sudo mealnote-login-keys google   # 依次输入 Client ID、Client secret
```

写入的文件是 `/etc/mealnote/secrets.env`，每组两项都填才启用：

```sh
MEALNOTE_RESEND_API_KEY=...            # 只给发信权限、只限本站发信域名
MEALNOTE_MAIL_FROM=login@mail.example.com   # 只写地址，不写名字
MEALNOTE_GOOGLE_CLIENT_ID=...
MEALNOTE_GOOGLE_CLIENT_SECRET=...
MEALNOTE_CONTACT=...                   # 显示在隐私说明页
```

- 邮件：全站每天最多 50 封，每个邮箱 5 封，每个来源 10 封。
- Google：应用类型选 External 并发布；回调地址是 `https://<域名>/api/auth/google/callback`，必须一字不差。

## 账号

用户自己用邮箱或 Google 登录时会自动建账号。下面的命令用于排查和应急。

```sh
sudo /usr/local/sbin/mealnote-admin create-user --name <昵称>
sudo /usr/local/sbin/mealnote-admin issue-code --user <用户 ID>       # 10 分钟有效，只能用一次
sudo /usr/local/sbin/mealnote-admin list-users
sudo /usr/local/sbin/mealnote-admin list-sessions --user <用户 ID>
sudo /usr/local/sbin/mealnote-admin revoke-session --session <会话 ID>
sudo /usr/local/sbin/mealnote-admin delete-user --user <用户 ID>       # 连同餐食一起删除，不能撤销
```

## 备份与恢复

- `/etc/mealnote/backup.env` 写 `BACKUP_SSH_HOST` 和 `BACKUP_DIR`；用 drop-in 设 `User=` 为能连备份机的账号。这个账号只需要一条免密权限：
  `<账号> ALL=(root) NOPASSWD: /usr/local/sbin/mealnote-admin backup`
- 安装 `mealnote-backup.{service,timer}`，`systemctl enable --now mealnote-backup.timer`。每晚一份，保留 90 天；新备份成功后才清理旧的，所以备份停了旧的也会留着。
- 恢复：
  1. 停服务，把现有数据库连同 `-wal`、`-shm` 文件移走。
  2. `gunzip -t <备份>` 没有报错，再 `gunzip -c <备份> > /var/lib/mealnote/mealnote.db`，归 `mealnote`、权限 0600。
  3. `sudo /usr/local/sbin/mealnote-admin finish-restore`：检查数据库，列出每个账号的餐数，并作废全部旧会话和登录码（否则备份之后退出或吊销的会话会重新有效）。空文件会报错。不要用 `list-users` 代替，它遇到空文件会新建一个空库。
  4. 核对账号和餐数，再启动服务。备份之后删除过的账号会回来，要重新删除。
