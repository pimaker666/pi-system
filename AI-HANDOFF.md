# AI-HANDOFF — pi-system 交接手册

> 本文件面向任何接手维护 pi-system 的 AI 助手或新维护者。它补充并汇总仓库内已有文档，
> 让没有历史聊天记录、没有 Qoder 记忆的接手者也能安全继续工作。
>
> 当前状态快照：2026-12-31。接手后请先查看 `git status`、`git log -5` 与
> `docs/RELEASE-RUNBOOK.md`，以仓库和 NAS 的实际状态为准。

## 1. 先读哪些文件

按以下优先级阅读，遇到冲突时以更靠前的文件为准：

1. `AGENTS.md`：硬性红线与代码约定。
2. `docs/RELEASE-RUNBOOK.md`：生产发布、数据库备份演练、前端发布与回滚的唯一口令。
3. `AI-HANDOFF.md`（本文件）：项目结构、当前状态、历史坑与交接清单。
4. `MAINTENANCE.md`：更新后的日常运维手册。
5. `deploy/nas/README-NAS.md`：NAS 初次搭建背景；部分内容为历史部署方案，不要直接照此操作生产。
6. `README.md`、`DEPLOY-HK.md`：项目早期文档，功能范围和部署方式可能已过时。

## 2. 项目是什么

pi-system 是运行在公司 NAS 上的外贸业务管理系统，前端为 Next.js 15 App Router，
后端为自托管 Supabase（PostgreSQL + Auth + Storage + RLS + RPC）。系统已从早期单一
PI 生成工具扩展为完整的业务/财务/门户系统，当前主要模块包括：

- **账号与权限**：登录、账号审批、角色（含外部客户 `customer`）、权限配置、审批流。
- **产品库与品类**：产品库、产品品类、图片、财务标签、可对客户开放标记 `customer_visible`。
- **PI（形式发票）**：内部开具、历史、详情、PDF、公司抬头/档案快照、PI 导出。
- **客户 CRM**：私海/公海客户、客户分组、归属与共同跟进、重复客户检查/合并、客户回收站。
- **报价与计算工具**：报价计算、报价参数、重量计算与导出。
- **财务与提成**：利润核算、品类利润分析、成本结算、已结算订单汇总、提成规则/结清、
  日记账、费用报销、财务概览等。
- **物流**：物流与发货相关页面。
- **外部客户门户**（`/portal`）：客户开具 PI、PI 历史、重量计算、报价计算、产品库、
  产品品类、公司设置；客户只能看到 `customer_visible = true` 的产品，且数据按绑定客户隔离。

技术栈与关键目录：

| 组件 | 说明 |
|---|---|
| 前端/服务端 | Next.js 15 App Router、React 19、TypeScript、Tailwind、shadcn/ui |
| 数据访问 | Supabase JS、Server Actions（`src/lib/actions/`）、RLS、`security definer` RPC |
| 校验 | Zod（`src/schemas/`，`.strict()` / `.superRefine()`） |
| 数据库迁移 | `supabase/migrations/0001...0218`（生产没有应用级 `supabase_migrations` 表） |
| 测试 | `npm test` 使用 Node test runner（`tests/*.test.ts`） |
| 迁移演练 | `tools/pglite-verify/`（PGlite 全量重放 + `verify-XXXX.mjs` 功能演练） |
| 部署 | NAS Docker，`pi-system:latest`，容器 `pi-app`，部署目录 `deploy-<sha>` |

## 3. 仓库与运行环境

- Git 仓库：`git@github.com:pimaker666/pi-system.git`
- 当前开发分支：`release/bulk-shipment-permission`
- 当前已部署提交（最近一次只读核对记录）：`45c94c4`（2026-12-30 部署；2026-12-25/30 的 0216、0217 迁移已应用）
- 仓库最新业务提交：`5723644`（2026-12-30 18:30）；当前分支 HEAD 为其后的文档提交 `ea803cc`
  （2026-12-30 20:11）。`99f647c`、`4c1ad62`、`5723644` 及迁移
  `0218_customer_acquisition_shop.sql` 是否已部署/已应用尚未核实（2026-12-30、2026-12-31 复核时
  NAS SSH 连接均超时），不要假定已上线。
- 本机常用工作目录（Qoder worktree）：
  `/Users/yangxiaoling/.qoderwork/workspace/mtl06kuu69gd5i71/pi-payroll`
  （若在其他环境接手，使用自己的 clone 目录即可，不要假设该路径存在）
- 本机 Node：Node 22。当前开发机上如默认 `node` 不在 PATH，可先执行：
  `export PATH="/Users/yangxiaoling/.openclaw-bundle/node/bin:$PATH"`
- 生产 NAS：`Jessie@192.168.0.5`
- 生产域名：`https://pi.gainwinskincare.com`（Cloudflare Tunnel；不要改隧道配置）
- 生产编排：每个发布目录自带 `app.env`（权限 600）和 `docker-compose.runtime.yml`；
  入口容器名为 `pi-app`，与 Supabase 共用 `supabase_default` 网络。
- 生产数据库：容器 `supabase-db` 内的 `postgres` 库；管理操作使用
  `docker exec supabase-db psql -U supabase_admin -d postgres`。

### 敏感文件与访问边界

- `app.env`、`.env.production`、`.env.local`、`docker inspect` 的 `Config.Env` 含密钥：
  **任何人/任何 AI 都不得读取、打印、复制到聊天或写进仓库**。
- 本地构建用一次性占位环境变量，见第 6 节。
- 生产与 NAS 上的每一步操作都需要用户明确确认；一次授权只对当次有效。
- 只允许一个发布方操作发布；其他入口只做只读诊断。

## 4. 不可违反的红线

1. **数据库变更**：先 `pg_dump` 备份并核对容器内/NAS 文件 md5；在隔离库用
   `supabase_admin` 恢复（恢复时不要加 `--no-owner` / `--no-acl`），演练迁移并确认可重复执行，
   经用户确认后再应用生产。生产库没有 `supabase_migrations` 表，迁移文件必须幂等。
2. **迁移执行**：用 `psql -U supabase_admin`；不要用 `postgres`（owner 不符会失败）。
3. **前端发布**：必须重新构建 Docker 镜像，改 NAS 上源码目录本身不会影响运行容器。
4. **Git 操作**：只显式 `git add <文件>`，绝不 `git add -A` / `git add .` / `git stash`。
   不覆盖未提交改动，不擅自提交未跟踪文件。
5. **部署命令**：必须
   `docker compose --env-file app.env -f docker-compose.runtime.yml ...`；
   禁止加 `--remove-orphans`（会误停 Supabase 服务）。
6. **回滚保护**：替换容器前打回滚镜像标签；未确认新版本可用前不删除旧目录、旧镜像、旧备份。
7. **文件传输**：NAS 传输优先 `ssh host 'cat > /绝对路径' < 本地文件` 并核对 md5；
   不要假设 scp 可用（历史上海落错误目录）。
8. **RPC 权限**：新建/替换 RPC 后必须
   `revoke all ... from public, anon, authenticated, service_role`，再按需
   `grant execute ... to authenticated`；旧签名保留语义，不加默认值。
9. **字段可空性**：字段类型放宽成 `| null` 后，手工检查所有展示和汇总，显式区分 0 与 `—`，
   防止 `Number(null)` 静默变 0。

## 5. 当前生产状态（2026-12-30 发布后，2026-12-30 只读复核；2026-12-31 复核时 SSH 仍超时，当日 18:30 后提交未复核部署）

> 说明：2026-12-30 晚间文档同步及 2026-12-31 复核时 SSH 连接 `192.168.0.5:22` 均超时，以下部署/镜像/迁移记录
> 沿用 2026-12-30 最近一次只读核对结果。仓库随后新增提交 `99f647c`（区分已结算订单实收和毛利统计
> 口径）、`4c1ad62`（关联店铺作为客户获客渠道，新增迁移 `0218_customer_acquisition_shop.sql`
> 与 `tools/pglite-verify/verify-0218.mjs`）、`5723644`（新建客户必须选择获客渠道，新增
> `tests/customer-contact-validation.test.ts` 用例）；这些提交与 0218 迁移是否已部署/应用
> 需下次连通 NAS 后核实。

- 已部署提交：`45c94c4`（包含客户共同跟进/合并、重复建档审批与共同跟进依据区分、
  利润四象限剔除其他/其他费用等；其前序提交为 `ced44b3`）
- 当前发布目录：`/home/Jessie/deploy-45c94c4`
- 当前镜像：`pi-system:latest`
  `sha256:d0f22306db58614a6747de7ae02ee8d31c63bc6c5e4acc052b53dbc12a3f91d0`
- 发布标签：`pi-system:candidate-clean-45c94c4`（同镜像 ID）、`pi-system:candidate-45c94c4`
  （本次发布未见 `release-45c94c4-*` 标签）
- 回滚镜像：`pi-system:rollback-before-0217-45c94c4`
  （旧镜像 `sha256:4381eb6869171c206b81b179e83d7dfe58890cdd909fd86fdcd0a36c4e448ae0`，
  旧部署目录 `/home/Jessie/deploy-d6f1413`；上上版回滚镜像仍为 `pi-system:rollback-before-d6f1413`）
- 已应用生产迁移：`0214_customer_role_enum.sql`、`0215_customer_portal.sql`、
  `0216_customer_collaborator_order_access.sql`（2026-12-25 备份后应用）、
  `0217_customer_duplicate_match_precision.sql`（2026-12-30 备份后应用）；
  已在库内确认 0216/0217 相关函数（`can_access_business_customer`、
  `check_customer_duplicates_v2` 等）存在。
- 近期生产备份：
  `/home/Jessie/backups/pi-system-db-before-0217-20261230T091805Z.dump`、
  `/home/Jessie/backups/pi-system-db-before-0216-20261225T105608Z.dump`、
  `/home/Jessie/backups/pi-system-db-before-0215-20261224T094610Z.dump`
- **未跟踪、未部署的待处理文件**：
  - `supabase/migrations/0213_merge_customers_refresh_snapshot.sql`
  - `tools/pglite-verify/verify-0213.mjs`
  这些文件不属于已部署版本，未经用户单独确认不要提交、迁移或部署。
- **工作区改动**：2026-12-30 下午文档中列出的未提交改动（`settled-order-multi-view.tsx`、
  `settled-order-summary-view.tsx`、`settled-order-summary.ts`、`settled-order-summary.test.ts`）
  已提交为 `99f647c`；当前无未提交的已跟踪文件改动。

## 6. 日常开发与提交前检查

在仓库根目录执行：

```bash
export PATH="/Users/yangxiaoling/.openclaw-bundle/node/bin:$PATH"  # 仅当前开发机需要
npm test
node_modules/.bin/tsc --noEmit
node_modules/.bin/next lint
```

- 当前基线：`npm test` 共 154 项全部通过（2026-12-31 复核）；`next lint` 仍有两处历史警告
  （`quote-client.tsx` 的 `paramsVersion` 依赖、`product-profit-preview.tsx` 的 useMemo 依赖），
  新改动不要引入新警告。
- 本地构建使用占位变量，禁止读取真实 env：

```bash
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=placeholder-anon \
NEXT_PUBLIC_SITE_URL=http://localhost:3000 \
SUPABASE_INTERNAL_URL=http://localhost:54321 \
SUPABASE_SERVICE_ROLE_KEY=placeholder-service \
node_modules/.bin/next build
```

- 改了 `supabase/migrations/` 必须追加：

```bash
cd tools/pglite-verify
npm install
node replay-migrations.mjs      # 全量重放
node verify-00XX.mjs            # 针对本次迁移的功能演练
```

## 7. 发布流程（摘要，完整以 RELEASE-RUNBOOK 为准）

只在用户明确授权发布后执行，且先提交并推送到 GitHub：

1. **本地校验**：测试、类型检查、lint、占位构建；涉及迁移则重放和 verify。
2. **归档已提交源码**：

   ```bash
   SHA=$(git rev-parse --short HEAD)
   git archive --format=tar HEAD -o /tmp/pi-${SHA}.tar
   ssh Jessie@192.168.0.5 'mkdir -p /home/Jessie/deploy-'"$SHA"' && cat > /home/Jessie/pi-'"$SHA"'.tar' \
     < /tmp/pi-${SHA}.tar
   ssh Jessie@192.168.0.5 'md5sum /home/Jessie/pi-'"$SHA"'.tar && \
     tar -xf /home/Jessie/pi-'"$SHA"'.tar -C /home/Jessie/deploy-'"$SHA"
   ```

   核对 md5 与本地一致；不要用 `git archive` 之外的目录拷贝方式带入未跟踪文件。

3. **复制环境与编排**：从上一版部署目录复制 `app.env`（`chmod 600`）和
   `docker-compose.runtime.yml`，用 `sed` 把 compose 里的绝对 `build.context`
   改成新目录 `/home/Jessie/deploy-${SHA}`；`grep` 确认旧路径已消失。
4. **数据库迁移（若有）**：先备份到 `/home/Jessie/backups/` 并核对 md5 → 上传迁移 SQL
   并核对 md5 → 创建隔离库、`pg_restore -U supabase_admin`、应用迁移并重复执行一次 →
   删除隔离库 → 应用生产 → `notify pgrst, 'reload schema';`。
5. **构建与切换容器**：

   ```bash
   ssh Jessie@192.168.0.5 'docker tag pi-system:latest pi-system:rollback-before-'"$SHA"'
   ssh Jessie@192.168.0.5 'cd /home/Jessie/deploy-'"$SHA"' && \
     docker compose --env-file app.env -f docker-compose.runtime.yml build pi-app'
   ssh Jessie@192.168.0.5 'TS=$(date +%Y%m%d%H%M%S); \
     docker tag pi-system:latest pi-system:release-'"$SHA"'-$TS; \
     docker rm -f pi-app; cd /home/Jessie/deploy-'"$SHA"' && \
     docker compose --env-file app.env -f docker-compose.runtime.yml up -d pi-app'
   ```

6. **验收**：确认镜像 ID 改变、容器 `WorkingDir=/app`、compose 项目标签指向新目录、
   容器在 `supabase_default` 网络；容器内可 grep 到本次新增文案；`/login` 200，受保护页面
   未登录 307；`docker logs --since 5m pi-app` 无错误；最后让业务人员用对应角色做浏览器验收。

回滚：把 `pi-system:rollback-before-<sha>` 重新标为 `latest`，删除 `pi-app`，到旧目录用同一
compose 命令 `up -d pi-app`；数据库回滚使用本次发布前的备份。回滚同样需明确确认。

## 8. 已知坑与历史经验

- **app.env 内网地址**：`NEXT_PUBLIC_SUPABASE_URL` 必须是内网 Kong 地址
  `http://192.168.0.5:8000`，不能写成公网域名，否则服务端请求可能 hairpin 失败。
- **scp**：NAS 上 scp 可能落到 `/home/Jessie/Jessie/`；优先用 `ssh 'cat > 文件'` 并核对 md5。
- **PG 17 pg_dump**：不支持 `-f -` 与 `-i`，会得到 0 字节；先 dump 到容器内 `/tmp`，
  再 `docker exec ... sh -c 'cat ...'` 流出并核对 md5。
- **旧文档**：`README.md`、`DEPLOY-HK.md` 和 `deploy/nas/README-NAS.md` 含早期方案或示例凭据，
  不要照抄其中的部署步骤；生产以 `docs/RELEASE-RUNBOOK.md` 为准。
- **容器名冲突**：`pi-app` 使用固定 `container_name`，新 compose 项目启动前必须先
  `docker rm -f pi-app`，并提前保留回滚镜像。
- **PostgREST 缓存**：生产应用 DDL（新表/列/RPC/视图）后执行
  `notify pgrst, 'reload schema';`，避免 API 继续使用旧 schema 缓存。
- **旧购物车 product_id**：localStorage 的 `pi-cart` 可能保留已删除产品 ID，导致开 PI 外键报错；
  服务端已做缺失置 null 校验，用户侧清空购物车可恢复。
- **计算重量页输入框被挤窄**：历史上是 shadcn Table 自动布局问题，需 `table-fixed` + 列宽。
- **历史警告**：`next lint` 的 2 条 warning 不是本次改动引入；不要用删除检查来消除。
- **文档一致性**：`AI-HANDOFF.md` 与 `MAINTENANCE.md` 已按 2026-12-30 状态更新；
  以后每次发布或改变运维方式时同步更新。

## 9. 给接手 AI 的第一轮任务

收到交接后，先只做只读检查，不要修改文件、不要连生产做写操作：

1. 阅读第 1 节列出的文档。
2. 在仓库执行 `git status -sb`、`git log --oneline -5`，确认是否有未提交改动和待处理迁移。
3. 在不读取任何真实 env 的前提下，确认 Node 版本，并运行 `npm test`、`tsc --noEmit`、
   `next lint`（或说明环境缺依赖）。
4. 用自己的话向用户复述：当前已部署版本、发布需确认、数据库迁移需备份+隔离演练、
   前端需重建镜像、禁止读取密钥。
5. 等用户指定具体任务后，再按任务范围实施；不要主动部署或动生产。
