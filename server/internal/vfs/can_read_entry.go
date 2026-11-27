package vfs

import (
	"context"
	"strings"
)

// CanReadEntry 轻量级判定访问主体是否对目标文件夹或文件具备实际 CanRead 权限（不加载子目录明细或版本列表）。
func (svc *Service) CanReadEntry(ctx context.Context, actor AccessContext, entryType string, entryID string) bool {
	if svc == nil || svc.pool == nil || strings.TrimSpace(entryID) == "" {
		return false
	}
	return svc.verifyCanReadEntryMetadata(ctx, actor, strings.TrimSpace(entryType), strings.TrimSpace(entryID)) == nil
}
