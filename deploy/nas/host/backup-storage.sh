#!/bin/sh
# pi-system 上传文件（storage）打包备份
# - 由 backup-pg.sh 每周日调用；也可由 Mac 侧拉取脚本用 --if-stale N 触发
# - storage 目录只有 root 可读，这里通过 docker（alpine）只读挂载读取，不改动源数据
# - 校验通过才保留成品包，保留 28 天
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
set -u

BACKUP_DIR=/home/Jessie/backups
STORAGE_DIR=/volume2/docker/supabase/volumes/storage
KEEP_DAYS=28
IMAGE=alpine:3.20
STAMP=$(date +%Y%m%d-%H%M)
LOG=$BACKUP_DIR/storage-backup.log
TMP=$BACKUP_DIR/.tmp-storage-$STAMP.tgz
FINAL=$BACKUP_DIR/pi-storage-$STAMP.tgz

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >> "$LOG"; }

mkdir -p "$BACKUP_DIR"

# --if-stale N：N 天内已有成品包则直接跳过（Mac 侧每天调用时用）
if [ "${1:-}" = "--if-stale" ]; then
  N=${2:-7}
  if [ -n "$(find "$BACKUP_DIR" -maxdepth 1 -name 'pi-storage-*.tgz' -mtime -"$N" -print -quit 2>/dev/null)" ]; then
    log "SKIP: 已有 $N 天内的图片备份"
    exit 0
  fi
fi

trap 'rm -f "$TMP"' EXIT

if ! docker run --rm -v "$STORAGE_DIR":/mnt:ro "$IMAGE" tar -czf - -C /mnt . > "$TMP" 2>>"$LOG"; then
  log "FAILED: tar 打包失败，已丢弃本次备份"
  exit 1
fi

SIZE=$(wc -c < "$TMP" | tr -d ' ')
FILES=$(docker run --rm -v "$BACKUP_DIR":/bk:ro "$IMAGE" sh -c "tar -tzf /bk/$(basename "$TMP") | wc -l" 2>/dev/null | tr -d ' ')
if [ "${SIZE:-0}" -lt 1000000 ] || [ "${FILES:-0}" -lt 10 ]; then
  log "FAILED: 校验不通过 size=${SIZE:-0} files=${FILES:-0}，已丢弃"
  exit 1
fi

mv "$TMP" "$FINAL"
log "OK: $FINAL size=$SIZE files=$FILES"

find "$BACKUP_DIR" -maxdepth 1 -name 'pi-storage-*.tgz' -mtime +"$KEEP_DAYS" -print -delete >> "$LOG" 2>&1
