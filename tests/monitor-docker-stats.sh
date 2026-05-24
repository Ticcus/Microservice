#!/usr/bin/env bash

OUT_FILE="$1"
INTERVAL="${2:-2}"

if [ -z "$OUT_FILE" ]; then
  echo "Usage: ./tests/monitor-docker-stats.sh output-file.csv [interval-seconds]"
  exit 1
fi

echo "timestamp,name,cpu_percent,mem_usage,mem_percent,net_io,block_io" > "$OUT_FILE"

while true; do
  TIMESTAMP=$(date "+%Y-%m-%d %H:%M:%S")

  docker stats --no-stream \
    --format "{{.Name}},{{.CPUPerc}},{{.MemUsage}},{{.MemPerc}},{{.NetIO}},{{.BlockIO}}" \
    | while read line; do
        echo "$TIMESTAMP,$line" >> "$OUT_FILE"
      done

  sleep "$INTERVAL"
done
