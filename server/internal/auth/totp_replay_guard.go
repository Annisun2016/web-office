package auth

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/security"
)

const (
	MAX_TFA_JTI_FAILURES           = 5
	REPLAY_GUARD_CLEANUP_THRESHOLD = 2048
	MAX_REPLAY_GUARD_ENTRIES       = 16384
	REPLAY_GUARD_SWEEP_COOLDOWN    = 30 * time.Second
	TOTP_STEP_RECORD_TTL           = 15 * time.Minute
	DEFAULT_BF_MAX_ATTEMPTS        = 5
	DEFAULT_BF_WINDOW_SEC          = 300
	DEFAULT_BF_BLOCK_SEC           = 900
)

type totpStepEntry struct {
	lastUsedStep int64
	updatedAt    time.Time
}

type jtiFailureEntry struct {
	count     int
	expiresAt time.Time
}

type tfaReplayGuard struct {
	mu              sync.Mutex
	userSteps       map[string]totpStepEntry
	consumedJTIs    map[string]time.Time
	failedJTIs      map[string]*jtiFailureEntry
	lastStepsSweep  time.Time
	lastJTISweep    time.Time
}

var fallbackGuard = newTFAReplayGuard()

func newTFAReplayGuard() *tfaReplayGuard {
	return &tfaReplayGuard{
		userSteps:    make(map[string]totpStepEntry),
		consumedJTIs: make(map[string]time.Time),
		failedJTIs:   make(map[string]*jtiFailureEntry),
	}
}

func (svc *Service) replayGuard() *tfaReplayGuard {
	if svc == nil || svc.guard == nil {
		return fallbackGuard
	}
	return svc.guard
}

// VerifyAndClaimTOTPCode 校验用户 6 位动态口令并原子登记已消费时间步账本，阻断同时间步或回退时间步重放。
func (svc *Service) VerifyAndClaimTOTPCode(
	userID string,
	totpSecret string,
	submittedCode string,
	now time.Time,
) (bool, bool) {
	cleanCode := strings.TrimSpace(submittedCode)
	if len(cleanCode) != 6 {
		return false, false
	}
	return svc.replayGuard().VerifyAndClaimTOTP(userID, totpSecret, cleanCode, now)
}

// VerifyAndClaimTOTP 校验 RFC 6238 动态码并原子登记已使用时间步，阻断同时间步或回退时间步重放。
func (guard *tfaReplayGuard) VerifyAndClaimTOTP(
	userID string,
	secretBase32 string,
	submittedCode string,
	now time.Time,
) (bool, bool) {
	matchedStep, isValid := security.VerifyTOTPWithStep(secretBase32, submittedCode, now)
	if !isValid {
		return false, false
	}
	stepKey := buildUserSecretStepKey(userID, secretBase32)
	guard.mu.Lock()
	defer guard.mu.Unlock()

	if prev, hasPrev := guard.userSteps[stepKey]; hasPrev && matchedStep <= prev.lastUsedStep {
		return false, true
	}
	if _, exists := guard.userSteps[stepKey]; !exists {
		guard.maybeSweepStepsLocked(now)
	}
	guard.userSteps[stepKey] = totpStepEntry{
		lastUsedStep: matchedStep,
		updatedAt:    now,
	}
	return true, false
}

func buildUserSecretStepKey(userID string, secretBase32 string) string {
	cleanSecret := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secretBase32), " ", ""))
	secretDigest := sha256Hex(cleanSecret)
	if len(secretDigest) > 16 {
		secretDigest = secretDigest[:16]
	}
	return strings.TrimSpace(userID) + "|" + secretDigest
}

// IsJTIConsumedOrRevoked 判断 2FA 挑战令牌 JTI 是否已被消费或因连续输错超限而作废。
func (guard *tfaReplayGuard) IsJTIConsumedOrRevoked(jti string, now time.Time) bool {
	cleanJTI := strings.TrimSpace(jti)
	if cleanJTI == "" {
		return true
	}
	guard.mu.Lock()
	defer guard.mu.Unlock()

	if expAt, isConsumed := guard.consumedJTIs[cleanJTI]; isConsumed && now.Before(expAt) {
		return true
	}
	if failRec, hasFail := guard.failedJTIs[cleanJTI]; hasFail && now.Before(failRec.expiresAt) {
		if failRec.count >= MAX_TFA_JTI_FAILURES {
			return true
		}
	}
	return false
}

// ConsumeJTIAtomically 原子核销一次性 2FA 挑战令牌 JTI；若已被消费或已作废则返回 false。
func (guard *tfaReplayGuard) ConsumeJTIAtomically(jti string, expiresAt time.Time, now time.Time) bool {
	cleanJTI := strings.TrimSpace(jti)
	if cleanJTI == "" {
		return false
	}
	guard.mu.Lock()
	defer guard.mu.Unlock()

	guard.maybeSweepJTIsLocked(now)
	if expAt, isConsumed := guard.consumedJTIs[cleanJTI]; isConsumed && now.Before(expAt) {
		return false
	}
	if failRec, hasFail := guard.failedJTIs[cleanJTI]; hasFail && now.Before(failRec.expiresAt) && failRec.count >= MAX_TFA_JTI_FAILURES {
		return false
	}
	guard.consumedJTIs[cleanJTI] = normalizeJTIExpiry(expiresAt, now)
	delete(guard.failedJTIs, cleanJTI)
	return true
}

// RecordJTIFailure 累加单张挑战令牌失败次数；达到 5 次立即将该 JTI 作废并返回 true。
func (guard *tfaReplayGuard) RecordJTIFailure(jti string, expiresAt time.Time, now time.Time) bool {
	cleanJTI := strings.TrimSpace(jti)
	if cleanJTI == "" {
		return true
	}
	guard.mu.Lock()
	defer guard.mu.Unlock()

	guard.maybeSweepJTIsLocked(now)
	effectiveExp := normalizeJTIExpiry(expiresAt, now)
	rec, exists := guard.failedJTIs[cleanJTI]
	if !exists || !now.Before(rec.expiresAt) {
		rec = &jtiFailureEntry{count: 0, expiresAt: effectiveExp}
		guard.failedJTIs[cleanJTI] = rec
	}
	rec.count++
	if rec.count >= MAX_TFA_JTI_FAILURES {
		guard.consumedJTIs[cleanJTI] = effectiveExp
		return true
	}
	return false
}

func normalizeJTIExpiry(expiresAt time.Time, now time.Time) time.Time {
	if expiresAt.IsZero() || expiresAt.Before(now) {
		return now.Add(TFA_ENROLL_TTL)
	}
	return expiresAt.Add(time.Minute)
}

func (guard *tfaReplayGuard) maybeSweepStepsLocked(now time.Time) {
	curLen := len(guard.userSteps)
	if curLen < REPLAY_GUARD_CLEANUP_THRESHOLD {
		return
	}
	if guard.lastStepsSweep.IsZero() || now.Sub(guard.lastStepsSweep) >= REPLAY_GUARD_SWEEP_COOLDOWN || curLen >= MAX_REPLAY_GUARD_ENTRIES {
		cutoff := now.Add(-TOTP_STEP_RECORD_TTL)
		for key, entry := range guard.userSteps {
			if entry.updatedAt.Before(cutoff) {
				delete(guard.userSteps, key)
			}
		}
		guard.lastStepsSweep = now
	}
	for len(guard.userSteps) >= MAX_REPLAY_GUARD_ENTRIES {
		evictOldestStepEntryLocked(guard.userSteps)
	}
}

func evictOldestStepEntryLocked(entries map[string]totpStepEntry) {
	oldestKey := ""
	var oldestAt time.Time
	for key, entry := range entries {
		if oldestKey == "" || entry.updatedAt.Before(oldestAt) {
			oldestKey = key
			oldestAt = entry.updatedAt
		}
	}
	if oldestKey != "" {
		delete(entries, oldestKey)
	}
}

func (guard *tfaReplayGuard) maybeSweepJTIsLocked(now time.Time) {
	totalLen := len(guard.consumedJTIs) + len(guard.failedJTIs)
	if totalLen < REPLAY_GUARD_CLEANUP_THRESHOLD {
		return
	}
	if guard.lastJTISweep.IsZero() || now.Sub(guard.lastJTISweep) >= REPLAY_GUARD_SWEEP_COOLDOWN || totalLen >= MAX_REPLAY_GUARD_ENTRIES {
		guard.evictExpiredJTIsLocked(now)
		guard.lastJTISweep = now
	}
	for len(guard.consumedJTIs) >= MAX_REPLAY_GUARD_ENTRIES {
		evictEarliestConsumedJTILocked(guard.consumedJTIs)
	}
	for len(guard.failedJTIs) >= MAX_REPLAY_GUARD_ENTRIES {
		evictEarliestFailedJTILocked(guard.failedJTIs)
	}
}

func (guard *tfaReplayGuard) evictExpiredJTIsLocked(now time.Time) {
	for key, expAt := range guard.consumedJTIs {
		if !now.Before(expAt) {
			delete(guard.consumedJTIs, key)
		}
	}
	for key, rec := range guard.failedJTIs {
		if !now.Before(rec.expiresAt) {
			delete(guard.failedJTIs, key)
		}
	}
}

func evictEarliestConsumedJTILocked(entries map[string]time.Time) {
	victimKey := ""
	var earliest time.Time
	for key, expAt := range entries {
		if victimKey == "" || expAt.Before(earliest) {
			victimKey = key
			earliest = expAt
		}
	}
	if victimKey != "" {
		delete(entries, victimKey)
	}
}

func evictEarliestFailedJTILocked(entries map[string]*jtiFailureEntry) {
	victimKey := ""
	var earliest time.Time
	for key, rec := range entries {
		if victimKey == "" || rec.expiresAt.Before(earliest) {
			victimKey = key
			earliest = rec.expiresAt
		}
	}
	if victimKey != "" {
		delete(entries, victimKey)
	}
}

// CheckSensitiveActionAllowed 前置于密码或 TOTP 核验前检查当前客户端与账号作用域是否处于防爆破封禁期。
func (svc *Service) CheckSensitiveActionAllowed(ctx context.Context, scopeKey string, clientIP string) error {
	if svc == nil || svc.limiter == nil {
		return nil
	}
	now := time.Now().UTC()
	if isAllowed, retryAfter := svc.limiter.CheckAllowed(scopeKey, clientIP, now); !isAllowed {
		return apperr.TooManyRequests(fmt.Sprintf("验证尝试过于频繁，请 %d 秒后再试", int(retryAfter.Seconds())+1))
	}
	if isAllowed, retryAfter := svc.limiter.CheckAllowed(scopeKey+"|global", "global", now); !isAllowed {
		return apperr.TooManyRequests(fmt.Sprintf("验证尝试过于频繁，请 %d 秒后再试", int(retryAfter.Seconds())+1))
	}
	return nil
}

// RecordSensitiveActionFailure 记录敏感验证失败并根据门户防爆破策略更新封禁状态。
func (svc *Service) RecordSensitiveActionFailure(ctx context.Context, scopeKey string, clientIP string) bool {
	if svc == nil || svc.limiter == nil {
		return false
	}
	maxAttempts, windowDur, blockDur := svc.resolveBruteForcePolicy(ctx)
	now := time.Now().UTC()
	isIPBlocked := svc.limiter.RecordFailure(scopeKey, clientIP, maxAttempts, windowDur, blockDur, now)
	isGlobalBlocked := svc.limiter.RecordFailure(scopeKey+"|global", "global", maxAttempts*2, windowDur, blockDur, now)
	return isIPBlocked || isGlobalBlocked
}

// ResetSensitiveActionFailures 在敏感验证成功后清理当前客户端的连续失败计数。
func (svc *Service) ResetSensitiveActionFailures(scopeKey string, clientIP string) {
	if svc == nil || svc.limiter == nil {
		return
	}
	svc.limiter.Reset(scopeKey, clientIP)
}

// ResetTransientSecurityGuards 在整库灾备恢复后重置防爆破限流器与二次验证防重放缓存。
func (svc *Service) ResetTransientSecurityGuards() {
	if svc == nil {
		return
	}
	if svc.limiter != nil {
		svc.limiter.ClearAll()
	}
	guard := svc.replayGuard()
	guard.mu.Lock()
	guard.userSteps = make(map[string]totpStepEntry)
	guard.consumedJTIs = make(map[string]time.Time)
	guard.failedJTIs = make(map[string]*jtiFailureEntry)
	guard.lastStepsSweep = time.Time{}
	guard.lastJTISweep = time.Time{}
	guard.mu.Unlock()
}

func (svc *Service) resolveBruteForcePolicy(ctx context.Context) (int, time.Duration, time.Duration) {
	maxAttempts := DEFAULT_BF_MAX_ATTEMPTS
	windowSec := DEFAULT_BF_WINDOW_SEC
	blockSec := DEFAULT_BF_BLOCK_SEC
	if svc.pool != nil {
		if settings, err := loadPortalSettings(ctx, svc.pool); err == nil {
			if settings.BruteForceMaxAttempts >= 2 {
				maxAttempts = settings.BruteForceMaxAttempts
			}
			if settings.BruteForceWindowSec >= 10 {
				windowSec = settings.BruteForceWindowSec
			}
			if settings.BruteForceBlockSec >= 10 {
				blockSec = settings.BruteForceBlockSec
			}
		}
	}
	return maxAttempts, time.Duration(windowSec) * time.Second, time.Duration(blockSec) * time.Second
}
