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
   不要配置 `OPENAI_API_KEY`：真实模型还没有成本保护。
3. `install -d -o mealnote -g mealnote -m 700 /var/lib/mealnote`，按下一节放好第一个版本，再把 `deploy/mealnote-admin` 装到 `/usr/local/sbin/`。
4. **先建库再启动**：`sudo /usr/local/sbin/mealnote-admin list-users`。两个进程同时首次建库，可能有一个启动失败。
5. 安装 `mealnote.service`，`systemctl enable --now mealnote`。
6. 把 `Caddyfile.snippet` 的域名换成真实域名后加入 Caddy。`X-Real-IP` 那一行不能省：登录限流靠它区分来源。

## 更新与回滚

1. 从 `main` 的 CI 下载 `mealnote-linux-arm64`，解压到 `/opt/mealnote/releases/<提交号>`，root 拥有。
2. 改过表结构时，先手动备份一次：`systemctl start mealnote-backup`。
3. `ln -sfn releases/<提交号> /opt/mealnote/current && systemctl restart mealnote`。
4. 回滚就是把 `current` 指回旧目录再重启。数据库不回退；旧程序遇到更新的表结构会拒绝启动。

## 账号

```sh
sudo /usr/local/sbin/mealnote-admin create-user --name <昵称>
sudo /usr/local/sbin/mealnote-admin issue-code --user <用户 ID>       # 10 分钟有效，只能用一次
sudo /usr/local/sbin/mealnote-admin list-users
sudo /usr/local/sbin/mealnote-admin list-sessions --user <用户 ID>
sudo /usr/local/sbin/mealnote-admin revoke-session --session <会话 ID>
```

## 备份与恢复

- `/etc/mealnote/backup.env` 写 `BACKUP_SSH_HOST` 和 `BACKUP_DIR`；用 drop-in 设 `User=` 为能连备份机的账号。
- 安装 `mealnote-backup.{service,timer}`，`systemctl enable --now mealnote-backup.timer`。每晚一份，保留 90 天。
- 恢复：停服务；把现有数据库连同 `-wal`、`-shm` 文件移走；`gunzip -c <备份> > /var/lib/mealnote/mealnote.db`，归 `mealnote`、权限 0600；`sudo /usr/local/sbin/mealnote-admin list-users` 核对后再启动。
