package migrations

import "embed"

// FS 内嵌全部 PostgreSQL 17 版本化建表与索引迁移脚本。
//
//go:embed *.sql
var FS embed.FS
