# pi-system 维护手册（MAINTENANCE）

> 面向后续任何 AI 助手 / 维护者。本手册记录当前生产环境的日常运维口径；
> 发布与数据库迁移的完整命令以 `docs/RELEASE-RUNBOOK.md` 为准，
> 接手背景、当前版本状态与历史坑见 `AI-HANDOFF.md`，硬性红线见 `AGENTS.md`。
>
> 状态快照：2026-12-31。

## 1. 系统概览

- 应用：Next.js 15（App Router）+ React 19 + Supabase（自托管 PostgreSQL / Auth / Storage / RLS / RPC）
- 运行方式：绿联 DXP4800 Plus NAS 上 Docker 运行；应用容器 `pi-app`，镜像 `pi-system:latest`
- 生产访问：`https://pi.gainwinskincare.com`（Cloudflare Tunnel；不要修改隧道配置）
- 内网 NAS：`192.168.0.5`；SSH 用户 `Jessie`
- Supabase 容器：`supabase-db` 等，应用与 Supabase 共用 Docker 网络 `supabase_default`
- 当前已部署提交（最近一次只读核对记录）：`45c94c4`（2026-12-30 部署）；当前部署目录：`/home/Jessie/deploy-45c94c4`
- 仓库最新业务提交：`5723644`（2026-12-30 18:30）；当前分支 HEAD 为其后的文档提交 `ea803cc`
  （2026-12-30 20:11）。`99f647c`、`4c1ad62`、`5723644` 与迁移
  `0218_customer_acquisition_shop.sql` 是否已部署/应用尚未核实（2026-12-30、2026-12-31 复核时
  NAS SSH 超时）
- 当前回滚镜像：`pi-system:rollback-before-0217-45c94c4`（对应旧目录 `/home/Jessie/deploy-d6f1413`，旧镜像 `sha256:4381eb6869171c206b81b179e83d7dfe58890cdd909fd86fdcd0a36c4e448ae0`）

业务模块包括：账号/权限/审批、产品库与品类、PI 开具/历史/PDF、客户 CRM（私海/公海、
共同跟进、合并）、报价计算、重量计算、财务利润分析/成本结算/提成/日记账/报销/概览、
物流，以及外部客户门户 `/portal`（PI、重量计算、报价、产品库、品类、公司设置）。

## 2. 两个终端与访问边界

- **本机**：改代码、git、本地测试构建、`ssh` 连接 NAS。
- **NAS**：`ssh Jessie@192.168.0.5`，只在需要操作 Docker / 部署 / 数据库时进入。
- **禁止读取或输出密钥**：`app.env`（每个发布目录下，权限 600）、`.env.production`、
  `.env.local`、`docker inspect` 的 `Config.Env` 都不得 `cat` / `grep` / 打印。
- 生产与 NAS 上的每一步操作都必须先取得用户明确确认；一次授权只对当次有效。

## 3. NAS 上的当前路径

| 用途 | 路径 |
|---|---|
| 应用源码/构建上下文 | `/home/Jessie/deploy-<commit-sha>/`（每次发布独立目录） |
| 当前应用 compose / env | `/home/Jessie/deploy-45c94c4/docker-compose.runtime.yml`、`app.env` |
| 备份目录 | `/home/Jessie/backups/` |
| 定时备份配置 | `/etc/cron.d/pi-backup`（每日 03:30，14 天滚动） |
| 定时任务配置 | `/etc/cron.d/pi-jobs`（每日 04:00 清理终止订单、08:00 磁盘告警） |
| 定时任务脚本 | `/home/Jessie/backup-pg.sh`、`/home/Jessie/scripts/` |
| 生产数据库容器 | `supabase-db`（库名 `postgres`，管理用 `-U supabase_admin`） |
| 应用容器 | `pi-app`（固定容器名） |
| 历史部署目录 | `/home/Jessie/deploy-d6f1413/`、`/home/Jessie/deploy-a5987ec/` 等，确认不再需要前不要删除 |

说明：`MAINTENANCE.md` 旧版本里提到的 `/volume2/docker` 路径和旧 `pi-backup` 容器已经不再是
当前发布口径；不要按旧路径操作。`deploy/nas/` 下是一次性建站脚本与初始说明，其中部分示例
凭据和旧路径属于历史资料，不要照抄。

## 4. 改代码 → 本地校验 → 部署

### 4.1 本地校验

在仓库根目录（当前环境需 Node 22；必要时先设置本机 Node PATH）：

```bash
npm test
node_modules/.bin/tsc --noEmit
node_modules/.bin/next lint
```

本地 `next build` 只能用一次性占位环境变量，不能读取生产 env：

```bash
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=placeholder-anon \
NEXT_PUBLIC_SITE_URL=http://localhost:3000 \
SUPABASE_INTERNAL_URL=http://localhost:54321 \
SUPABASE_SERVICE_ROLE_KEY=placeholder-service \
node_modules/.bin/next build
```

改了 `supabase/migrations/` 时额外执行：

```bash
cd tools/pglite-verify
npm install
node replay-migrations.mjs
node verify-00XX.mjs
```

### 4.2 提交与发布

代码以 GitHub 为准：`git@github.com:pimaker666/pi-system.git`，当前分支
`release/bulk-shipment-permission`。只显式 `git add <文件>`，严禁 `git add -A`、`git add .`、
`git stash`。用户明确要求提交/推送/部署时才执行对应步骤。

前端发布摘要（完整步骤以 `docs/RELEASE-RUNBOOK.md` 第三节为准）：

1. 从已提交的 `HEAD` 打 `git archive` 包，流式传到 NAS 并核对 md5，解包到
   `/home/Jessie/deploy-<sha>/`。
2. 从上一版目录复制 `app.env`（`chmod 600`）和 `docker-compose.runtime.yml`，
   把 compose 中绝对 `build.context` 改为新目录，并确认旧路径已消失。
3. `docker tag pi-system:latest pi-system:rollback-before-<sha>` 保留回滚镜像。
4. 在新目录构建：`docker compose --env-file app.env -f docker-compose.runtime.yml build pi-app`。
5. 给新镜像打 `release-<sha>-<时间戳>` 标签，`docker rm -f pi-app` 后用同一 compose
   命令 `up -d pi-app` 启动。**禁止**加 `--remove-orphans`（可能误停 Supabase 容器）。
6. 按第 7 节验收。前端改动必须重建镜像才生效；只改 NAS 源码目录无效。

### 4.3 数据库迁移

迁移文件必须可重复执行（生产没有应用级 `supabase_migrations` 表），方式见
`docs/RELEASE-RUNBOOK.md` 第二节，关键顺序：

1. `docker exec supabase-db pg_dump -U supabase_admin -d postgres -Fc -f /tmp/...`
   备份，流出到 `/home/Jessie/backups/`，核对容器与 NAS 文件 md5 一致。
2. 上传迁移 SQL 到容器并核对 md5。
3. 创建 `rehearsal_*` 隔离库，用 `pg_restore -U supabase_admin` 恢复备份
   （**不要加** `--no-owner` / `--no-acl`），应用迁移，再重复执行一次确认幂等，最后删库。
4. 经用户确认后对生产执行 `psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f ...`。
5. 应用 DDL 后执行 `notify pgrst, 'reload schema';`，让 PostgREST 刷新 schema 缓存。
6. 截止 2026-12-30 最近一次只读核对（2026-12-31 复核时 SSH 仍超时，状态未变），生产已应用到 `0217_customer_duplicate_match_precision.sql`
   （`0216_customer_collaborator_order_access.sql` 于 2026-12-25 应用，
   `0217_customer_duplicate_match_precision.sql` 于 2026-12-30 应用；对应备份为
   `/home/Jessie/backups/pi-system-db-before-0216-20261225T105608Z.dump` 与
   `/home/Jessie/backups/pi-system-db-before-0217-20261230T091805Z.dump`）。
   仓库已提交的 `0218_customer_acquisition_shop.sql`（含 `tools/pglite-verify/verify-0218.mjs`）
   是否已应用到生产尚未核实，按未应用对待、不可假定已上线。
   未跟踪的 `supabase/migrations/0213_merge_customers_refresh_snapshot.sql` 与
   `tools/pglite-verify/verify-0213.mjs` 仍是待处理文件，尚未提交、迁移或部署，不要擅自纳入。

## 5. 备份、定时任务与恢复

- 定时任务配置在 NAS 宿主机 `/etc/cron.d/pi-backup` 与 `/etc/cron.d/pi-jobs`；
  当前不要依赖旧 `pi-cron` 容器（历史上从未成功执行过任务）。
- 手动发布前备份统一写入 `/home/Jessie/backups/`，文件名形如
  `pi-system-db-before-<迁移号>-<UTC时间戳>.dump`。
- PostgreSQL 17 的 `pg_dump` 不支持 `-f -` / `-i`；需先写入容器 `/tmp`，再通过
  `docker exec supabase-db sh -c 'cat ...'` 流出并核对 md5。
- 恢复数据库属于高风险操作：必须确认目标备份、必要时先在隔离库验证，并取得用户明确确认；
  不要直接照着旧文档里的账号或脚本恢复。应用/镜像回滚见 `docs/RELEASE-RUNBOOK.md` 第五节。
- 清理 Docker 只用安全范围命令；不要执行 `docker system prune`、`docker volume prune`、
  `docker image prune -a`，也不要删除尚未确认回滚无用的旧部署目录与镜像。

## 6. 验收清单

- 镜像：`pi-system:latest` 的镜像 ID 与发布前不同，且与 `release-*` 标签一致。
- 容器：`docker inspect pi-app --format '{{.Config.WorkingDir}}'` 为 `/app`；
  compose 标签 `project.working_dir` 指向新部署目录；容器在 `supabase_default` 网络。
- 代码：在容器内用本次新增文案（上版本无）`grep -rl` `/app/.next` 命中。
- HTTP：`/login` 返回 200；受保护路由未登录返回 307 是登录守卫的正常行为；
  外部客户门户 `/portal/pi/create` 未登录也返回 307。
- 日志：`docker logs --since 5m pi-app` 无 error。
- 业务：容器、HTTP、RPC 正常不等于业务验收，仍需对应角色在浏览器实测关键流程
  （admin / sales / supervisor / finance，以及门户客户账号）。

## 7. 常见问题 / 已知坑

- `app.env` 的 `NEXT_PUBLIC_SUPABASE_URL` 必须是内网 Kong 地址
  `http://192.168.0.5:8000`，不能改公网域名，否则服务端请求可能 hairpin 失败。
- 文件传到 NAS 优先 `ssh host 'cat > /绝对路径' < 本地文件` 并核对 md5，不依赖 scp 默认路径。
- `pi-app` 使用固定 `container_name`，切换发布目录前先 `docker rm -f pi-app`，并确保已打回滚标签。
- 改了 `app.env` 或 compose 后务必检查 `build.context` 是否仍指向旧目录，避免构建出旧源码。
- 开 PI 报 `pi_items_product_id_fkey` 多与浏览器 localStorage `pi-cart` 残留已删产品 ID 有关；
  服务端已校验缺失置 null，用户侧清空购物车可恢复。
- 计算重量页输入框显示空白但总重量有值的历史原因是表格 auto 布局挤压，需要 `table-fixed` 与列宽约束。
- `next lint` 当前有 2 条历史 warning（`quote-client.tsx`、`product-profit-preview.tsx`），
  不要误认为本次改动新增。
- 文档：`README.md`、`DEPLOY-HK.md`、`deploy/nas/README-NAS.md` 属于早期资料；当前以
  `AGENTS.md`、`docs/RELEASE-RUNBOOK.md`、`AI-HANDOFF.md` 和本手册为准。
