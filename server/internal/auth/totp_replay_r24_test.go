package auth_test

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
)

func TestVerifyAndClaimTOTPCodeAtomicAntiReplay(testObj *testing.T) {
	svc := auth.NewService(nil, "test-jwt-secret-key-minimum-32-bytes", security.NewBruteForceLimiter())
	bundle, err := security.GenerateTOTPSetupBundle("DocSpace", "owner@corp.local")
	if err != nil {
		testObj.Fatalf("GenerateTOTPSetupBundle failed: %v", err)
	}
	fixedNow := time.Date(2026, 11, 26, 12, 0, 10, 0, time.UTC)
	validCode, err := security.ComputeTOTPCodeAt(bundle.SecretBase32, fixedNow)
	if err != nil {
		testObj.Fatalf("ComputeTOTPCodeAt failed: %v", err)
	}

	var acceptedCount atomic.Int32
	var replayCount atomic.Int32
	var wg sync.WaitGroup
	for worker := 0; worker < 8; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ok, isReplay := svc.VerifyAndClaimTOTPCode("owner-id-1", bundle.SecretBase32, validCode, fixedNow)
			if ok {
				acceptedCount.Add(1)
			} else if isReplay {
				replayCount.Add(1)
			}
		}()
	}
	wg.Wait()

	if acceptedCount.Load() != 1 || replayCount.Load() != 7 {
		testObj.Fatalf("expected exactly 1 accepted and 7 replays, got accepted=%d replay=%d", acceptedCount.Load(), replayCount.Load())
	}

	nextStepTime := fixedNow.Add(30 * time.Second)
	nextCode, err := security.ComputeTOTPCodeAt(bundle.SecretBase32, nextStepTime)
	if err != nil {
		testObj.Fatalf("ComputeTOTPCodeAt next step failed: %v", err)
	}
	okNext, replayNext := svc.VerifyAndClaimTOTPCode("owner-id-1", bundle.SecretBase32, nextCode, nextStepTime)
	if !okNext || replayNext {
		testObj.Fatalf("expected next 30s step TOTP code to succeed, ok=%v replay=%v", okNext, replayNext)
	}
}
