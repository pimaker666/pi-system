#!/bin/sh
# pi-system 数据库备份恢复演练（每月 1 日随 backup-pg.sh 触发；也可手动执行）
# - 取最新一份 pi-system-daily-*.dump
# - 在 supabase-db 实例里建临时库，以 supabase_admin 原样 pg_restore（不加 --no-owner/--no-acl）
# - 核对恢复后的表/函数数量与关键业务表行数
# - 无论成败都删除临时库
# - 成功后更新 restore-drill.last（Mac 侧拉取脚本据此判断演练是否超期）
# 结果写入 /home/Jessie/backups/restore-drill.log
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
set -u

BACKUP_DIR=/home/Jessie/backups
LOG=$BACKUP_DIR/restore-drill.log
MARK=$BACKUP_DIR/restore-drill.last
DB=supabase-db
OWNER=supabase_admin
STAMP=$(date +%Y%m%d-%H%M)
TMPDB="pi_restore_drill_$STAMP"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >> "$LOG"; }

psql_db() { docker exec "$DB" psql -U "$OWNER" -d "$1" -At -v ON_ERROR_STOP=1 -c "$2"; }

mkdir -p "$BACKUP_DIR"

DUMP=$(ls -1t "$BACKUP_DIR"/pi-system-daily-*.dump 2>/dev/null | head -1)
if [ -z "$DUMP" ]; then
  log "FAILED: 没有找到 pi-system-daily-*.dump"
  exit 1
fi
BASE=$(basename "$DUMP")
SIZE=$(wc -c < "$DUMP" | tr -d ' ')
if [ "${SIZE:-0}" -lt 1000000 ]; then
  log "FAILED: $BASE 体积异常（${SIZE:-0} 字节）"
  exit 1
fi

log "=== 开始恢复演练：$BASE（$SIZE 字节） -> 临时库 $TMPDB ==="

ERRLOG=$BACKUP_DIR/.restore-drill-err-$STAMP.log
cleanup() {
  docker exec "$DB" psql -U "$OWNER" -d postgres -At -c "drop database if exists \"$TMPDB\";" >/dev/null 2>&1 || true
  rm -f "$ERRLOG"
}
trap cleanup EXIT INT TERM

if ! docker exec "$DB" psql -U "$OWNER" -d postgres -At -v ON_ERROR_STOP=1 -c "create database \"$TMPDB\" owner \"$OWNER\";" >>"$LOG" 2>&1; then
  log "FAILED: 创建临时库 $TMPDB 失败"
  exit 1
fi

# 原样恢复：保持属主与 ACL（不做 --no-owner/--no-acl），与真实恢复流程一致。
docker exec -i "$DB" pg_restore -U "$OWNER" -d "$TMPDB" < "$DUMP" 2>"$ERRLOG"
RC=$?
ERRS=0
if [ -f "$ERRLOG" ]; then
  ERRS=$(grep -ci 'error' "$ERRLOG" 2>/dev/null || true)
  [ -n "$ERRS" ] || ERRS=0
fi
if [ "$RC" != 0 ] || [ "$ERRS" != 0 ]; then
  log "FAILED: pg_restore 退出码 $RC，错误行 $ERRS；前 10 行错误如下："
  head -10 "$ERRLOG" >> "$LOG" 2>/dev/null || true
  exit 1
fi

TABLES=$(psql_db "$TMPDB" "select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE';" 2>/dev/null || true)
FUNCS=$(psql_db "$TMPDB" "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public';" 2>/dev/null || true)
ORDERS=$(psql_db "$TMPDB" "select count(*) from public.business_orders;" 2>/dev/null || true)
CUSTOMERS=$(psql_db "$TMPDB" "select count(*) from public.customers;" 2>/dev/null || true)
PRODUCTS=$(psql_db "$TMPDB" "select count(*) from public.products;" 2>/dev/null || true)
USERS=$(psql_db "$TMPDB" "select count(*) from auth.users;" 2>/dev/null || true)

FAILS=''
need_min() { # $1=名称 $2=值 $3=下限
  case "$2" in
    ''|*[!0-9]*) FAILS="$FAILS ${1}=无效(${2:-空})" ;;
    *)
      if [ "$2" -lt "$3" ]; then FAILS="$FAILS ${1}=${2}<${3}"; fi
      ;;
  esac
}
need_min TABLES "$TABLES" 90
need_min FUNCS "$FUNCS" 300
need_min ORDERS "$ORDERS" 1
need_min CUSTOMERS "$CUSTOMERS" 1
need_min PRODUCTS "$PRODUCTS" 1
need_min USERS "$USERS" 1

if [ -n "$FAILS" ]; then
  log "FAILED: 恢复后的关键指标不达标 dump=$BASE tables=$TABLES funcs=$FUNCS orders=$ORDERS customers=$CUSTOMERS products=$PRODUCTS users=$USERS；失败项：$FAILS"
  exit 1
fi

log "OK: 恢复演练通过 dump=$BASE tables=$TABLES funcs=$FUNCS orders=$ORDERS customers=$CUSTOMERS products=$PRODUCTS users=$USERS"
date '+%F %T' > "$MARK"
exit 0
