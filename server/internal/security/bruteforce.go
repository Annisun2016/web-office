package security

import (
	"strings"
	"sync"
	"time"
)

const (
	CLEANUP_THRESHOLD_BUCKETS = 2048
	MAX_LIMITER_BUCKETS       = 16384
	MIN_SWEEP_COOLDOWN        = 30 * time.Second
)

type attemptBucket struct {
	failures     []time.Time
	blockedUntil time.Time
	lastTouched  time.Time
}

// BruteForceLimiter 按 (email, clientIP) 组合对登录或外链尝试执行滑动时间窗限流与临时封禁。
// 内部采用 sync.Mutex 保护内存桶字典，带清扫最小间隔冷却（30s）与最大桶数容量驱逐保护（16384）。
type BruteForceLimiter struct {
	mu          sync.Mutex
	buckets     map[string]*attemptBucket
	lastSweepAt time.Time
}

// NewBruteForceLimiter 创建并发安全的防爆破限流器实例。
func NewBruteForceLimiter() *BruteForceLimiter {
	return &BruteForceLimiter{
		buckets: make(map[string]*attemptBucket),
	}
}

// CheckBlocked 判断目标账号与客户端 IP 当前是否处于防爆破封禁窗口内。
func (limiter *BruteForceLimiter) CheckBlocked(email string, clientIP string, now time.Time) (bool, time.Duration) {
	limiter.mu.Lock()
	defer limiter.mu.Unlock()

	bucketKey := buildLimiterKey(email, clientIP)
	bucket, hasBucket := limiter.buckets[bucketKey]
	if !hasBucket {
		return false, 0
	}
	if now.Before(bucket.blockedUntil) {
		return true, bucket.blockedUntil.Sub(now)
	}
	return false, 0
}

// CheckAllowed 前置于口令或动态码核验前判断是否允许继续尝试；若已被封禁返回 false 与剩余等待时长。
func (limiter *BruteForceLimiter) CheckAllowed(scopeKey string, clientIP string, now time.Time) (bool, time.Duration) {
	isBlocked, retryAfter := limiter.CheckBlocked(scopeKey, clientIP, now)
	return !isBlocked, retryAfter
}

// RecordFailure 记录一次认证失败；若窗口内失败次数达到阈值则立即触发封禁并返回是否被封禁。
func (limiter *BruteForceLimiter) RecordFailure(
	email string,
	clientIP string,
	maxAttempts int,
	window time.Duration,
	blockDuration time.Duration,
	now time.Time,
) bool {
	limiter.mu.Lock()
	defer limiter.mu.Unlock()

	bucketKey := buildLimiterKey(email, clientIP)
	bucket, hasBucket := limiter.buckets[bucketKey]
	if !hasBucket {
		limiter.maybeSweepAndEnforceCapLocked(now, window)
		bucket = &attemptBucket{}
		limiter.buckets[bucketKey] = bucket
	}
	cutoff := now.Add(-window)
	validFailures := make([]time.Time, 0, len(bucket.failures)+1)
	for _, ts := range bucket.failures {
		if ts.After(cutoff) {
			validFailures = append(validFailures, ts)
		}
	}
	validFailures = append(validFailures, now)
	bucket.failures = validFailures
	bucket.lastTouched = now
	if len(validFailures) >= maxAttempts {
		bucket.blockedUntil = now.Add(blockDuration)
		return true
	}
	return false
}

// Reset 认证成功后清理对应 (email, clientIP) 的历史失败记录。
func (limiter *BruteForceLimiter) Reset(email string, clientIP string) {
	limiter.mu.Lock()
	defer limiter.mu.Unlock()
	delete(limiter.buckets, buildLimiterKey(email, clientIP))
}

// ClearAll 在整库灾备恢复后原子清空全部内存封禁与失败计数桶。
func (limiter *BruteForceLimiter) ClearAll() {
	if limiter == nil {
		return
	}
	limiter.mu.Lock()
	defer limiter.mu.Unlock()
	limiter.buckets = make(map[string]*attemptBucket)
	limiter.lastSweepAt = time.Time{}
}

func (limiter *BruteForceLimiter) maybeSweepAndEnforceCapLocked(now time.Time, window time.Duration) {
	curSize := len(limiter.buckets)
	if curSize < CLEANUP_THRESHOLD_BUCKETS {
		return
	}
	canSweep := limiter.lastSweepAt.IsZero() || now.Sub(limiter.lastSweepAt) >= MIN_SWEEP_COOLDOWN || curSize >= MAX_LIMITER_BUCKETS
	if canSweep {
		limiter.evictExpiredLocked(now, window)
		limiter.lastSweepAt = now
	}
	for len(limiter.buckets) >= MAX_LIMITER_BUCKETS {
		if !limiter.evictSingleOldestBucketLocked(now) {
			break
		}
	}
}

func (limiter *BruteForceLimiter) evictExpiredLocked(now time.Time, window time.Duration) {
	cutoff := now.Add(-window)
	for key, bucket := range limiter.buckets {
		if now.Before(bucket.blockedUntil) {
			continue
		}
		if len(bucket.failures) == 0 || bucket.failures[len(bucket.failures)-1].Before(cutoff) {
			delete(limiter.buckets, key)
		}
	}
}

func (limiter *BruteForceLimiter) evictSingleOldestBucketLocked(now time.Time) bool {
	victimKey := ""
	var victimTime time.Time
	foundUnblocked := false
	for key, bucket := range limiter.buckets {
		isUnblocked := !now.Before(bucket.blockedUntil)
		if foundUnblocked && !isUnblocked {
			continue
		}
		if (isUnblocked && !foundUnblocked) || victimKey == "" || bucket.lastTouched.Before(victimTime) {
			victimKey = key
			victimTime = bucket.lastTouched
			foundUnblocked = isUnblocked
		}
	}
	if victimKey == "" {
		return false
	}
	delete(limiter.buckets, victimKey)
	return true
}

func buildLimiterKey(email string, clientIP string) string {
	return strings.ToLower(strings.TrimSpace(email)) + "|" + strings.TrimSpace(clientIP)
}
